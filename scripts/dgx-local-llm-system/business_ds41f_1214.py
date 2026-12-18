"""Business-only spark-ds41f launcher and two-rank evidence."""
from __future__ import annotations

from datetime import datetime
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import signal
import subprocess
import sys

from active_model_state import DS41F_1214_PROFILE, business_ds41f_1214_switch_enabled, replace_active_payload
from business_qwen38 import _run
from business_tensorfold import ROOT, TARGET

ADAPTER = 'business_spark_ds41f_1214'
KIT = '/home/ubudgxkoushi/projects/spark-ds41f'
CONFIG = 'releases/spark-ds41f-1214/cluster.json'
SPARK = ['bin/spark', '--cluster-config', CONFIG, 'cluster']
SERVED = 'deepseek-v4.1-flash'
REVISION = '8108c1f477ea07125394e8be834696f6f9b13cfe'
PREPARED = ROOT + '/state/ds41f-1214-prepared.json'
UNPREPARED = 'business_ds41f_1214_unprepared'

# Each operator-verified marker pins the checkout, patched script, release,
# image ID, Engram file sizes and 26 filename -> SHA-256 pairs. Reject shards
# changed since verification without reading the weight contents at startup.
CHECK = r'''
test -x bin/spark
test -x /usr/local/sbin/spark-ds41f-memguard
dirty=$(git status --porcelain)
test -z "$dirty"
python3 -I - "$@" <<'VERIFY'
import hashlib, json, re, subprocess, sys
from pathlib import Path

marker, config, revision, rank = sys.argv[1:]
stamp = Path(marker)
data = json.loads(stamp.read_text())
snapshot = Path(data['snapshot'])
assert snapshot.is_absolute() and snapshot.parts[-3:] == (
    'models--deepseek-ai--DeepSeek-V4.1-Flash-1214', 'snapshots', revision)
assert (snapshot / 'config.json').stat().st_size > 0
index = json.loads((snapshot / 'model.safetensors.index.json').read_text())['weight_map']
names = set(index.values())
weights = data['weights']
assert isinstance(weights, dict) and len(weights) == 26
for i in range(17, 43):
    matches = [n for n in names if re.fullmatch(fr'model-{i:05d}(-of-[0-9]+)?\.safetensors', n)]
    assert len(matches) == 1 and re.fullmatch('[0-9a-f]{64}', weights[matches[0]])
for name in names:
    shard = snapshot / name
    assert Path(name).name == name and shard.is_file() and shard.stat().st_size > 0
    if name in weights:
        assert max(shard.stat().st_ctime_ns, shard.lstat().st_ctime_ns) <= stamp.stat().st_mtime_ns
cache = Path('cache/spark-ds41f/engram-264-v1')
if rank == '0':
    subprocess.run(['mountpoint', '-q', '--', cache], check=True)
    assert cache.samefile('/srv/dgx/private-personal/comfyui/data/models/llm-serving/ds41f-cache-moved/engram-264-v1')
assert isinstance(data['engram'], dict) and data['engram']
for name, size in data['engram'].items():
    assert not Path(name).is_absolute() and '..' not in Path(name).parts
    assert (cache / name).is_file() and (cache / name).stat().st_size == size > 0
image = subprocess.check_output(['docker', 'image', 'inspect', '-f', '{{.Id}}', 'spark-ds41f:1214'], text=True).strip()
assert re.fullmatch(r'sha256:[0-9a-f]{64}', image) and image == data['imageId']
assert subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip() == data['kitRevision']
assert hashlib.sha256(Path('scripts/memguard-start.sh').read_bytes()).hexdigest() == data['memguardSha256']
raw = Path(config).read_bytes()
assert hashlib.sha256(raw).hexdigest() == data['configSha256']
assert b'tp2-direct' in raw and b'spark-ds41f:1214' in raw and b'--network=host' in raw
def arrays(obj):
    if isinstance(obj, list):
        yield obj
    elif isinstance(obj, dict):
        for child in obj.values():
            yield from arrays(child)
args, = (a for a in arrays(json.loads(raw)) if '--served-model-name' in a)
def option(name):
    assert args.count(name) == 1
    return args[args.index(name) + 1]
assert '/models' in args and option('--served-model-name') == 'deepseek-v4.1-flash'
assert option('--port') == '8000'
print(json.dumps({**{k:data[k] for k in ('imageId','kitRevision','configSha256','memguardSha256','engram')},
    'weightsRevision':'sha256:' + hashlib.sha256(json.dumps(weights, sort_keys=True).encode()).hexdigest(),
    'snapshot':str(snapshot.resolve(strict=True)), 'host':option('--host'),
    'prefixCaching':'--enable-prefix-caching' in args,
    'mmProcessorCacheGiB':float(option('--mm-processor-cache-gb')),
    'requestResponseLogging':any(str(a).startswith('--enable-log-requests') for a in args)}))
VERIFY
'''


def check_prepared(profile=None, *, runner=subprocess.run) -> dict:
    if profile is not None and (
            profile.id != DS41F_1214_PROFILE or profile.backend != 'blue'
            or profile.launcher_hints.get('blueServerAdapter') != ADAPTER
            or profile.launcher_hints.get('blueServerMode') != 'container'
            or set(profile.declared_capabilities) != {'text', 'vision'}
            or profile.served_alias != 'system-prod-primary'
            or profile.runtime_profile.get('openaiModelId') != profile.served_alias
            or profile.runtime_profile.get('openaiBaseUrl') != 'http://127.0.0.1:8000/v1'
            or profile.source_model_ref != 'deepseek-ai/DeepSeek-V4.1-Flash-1214@' + REVISION):
        raise RuntimeError(UNPREPARED)
    try:
        nodes = []
        for rank, target in enumerate((None, TARGET)):
            script = f'cd {KIT}\nset -- {PREPARED} {CONFIG} {REVISION} {rank}\n' + CHECK
            nodes.append(json.loads(_run(script, target, runner)))
        snapshots = [n.pop('snapshot') for n in nodes]
        if nodes[0] != nodes[1]:
            raise ValueError('rank mismatch')
        assets = {**nodes[0], 'snapshots': snapshots}
        if profile is not None:
            path = _marker_path()
            if os.path.lexists(path):
                previous = json.loads(path.read_text())
                if previous.get('adapter') == 'ds41f_1214_tp2':
                    raise RuntimeError(UNPREPARED)
                if previous.get('adapter') == ADAPTER and previous.get('business') is True:
                    return assets
            if not _launcher_stopped(path) or not _clear(_observations()):
                raise RuntimeError(UNPREPARED)
        return assets
    except (AttributeError, KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError) as error:
        raise RuntimeError(UNPREPARED) from error


INSPECT = r'''{"id":{{json .Id}},"startedAt":{{json .State.StartedAt}},"status":{{json .State.Status}},"pid":{{.State.Pid}},"image":{{json .Image}},"logDriver":{{json .HostConfig.LogConfig.Type}},"mounts":{{json .Mounts}}}'''
OBSERVE = r'''
name=$(docker ps -a --filter 'name=^/spark-ds41f$' --format '{{.Names}}')
if test -n "$name"; then
    docker inspect -f ''' + shlex.quote(INSPECT) + r''' "$name"
else
    echo '{"status":"absent","pid":0}'
fi
systemctl show -p ActiveState --value spark-ds41f-memguard.service
listeners=$(ss -H -ltn 'sport = :8000')
if test -n "$listeners"; then echo open; else echo closed; fi
date -u +%FT%T.%6NZ
'''


def _observations():
    nodes = []
    for target in (None, TARGET):
        raw, guard, listener, now = _run(OBSERVE, target, subprocess.run).splitlines()
        node = json.loads(raw)
        running = node['status'] == 'running'
        if (node['status'] not in ('running', 'absent', 'exited', 'created') or running != (node['pid'] > 0)
                or listener not in ('open', 'closed') or not guard):
            raise RuntimeError('business_runtime_status_unavailable')
        nodes.append(dict(node, running=running, closed=listener == 'closed', guardStopped=guard == 'inactive', now=now))
    return nodes


def _clear(nodes):
    return all(not n['running'] and n['closed'] and n['guardStopped'] for n in nodes)


def _marker_path():
    return Path(os.environ.get('BLUE_REMOTE_WORKER_MARKER_PATH') or ROOT + '/state/blue-remote-worker.json')


def _lock(path):
    return path.with_name('ds41f-1214.lock')


def _launcher_stopped(path):
    try:
        with _lock(path).open('r') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except FileNotFoundError:
        return True
    except BlockingIOError:
        return False


def _owned(marker, generation):
    return (marker.get('business') is True and marker.get('adapter') == ADAPTER
            and generation and marker.get('generation') == generation)


def _evidence(marker, nodes):
    assets = marker['assets']
    return {'generation': marker['generation'], 'weightsRevision': assets['weightsRevision'],
            'runtimeIdentity': 'vllm:ds41f_1214_tp2:8000', 'prefixCaching': assets['prefixCaching'],
            'prefixCacheIsolation': 'unverified', 'mmProcessorCacheGiB': assets['mmProcessorCacheGiB'],
            'requestResponseLogging': assets['requestResponseLogging'], 'logDriver': nodes[0]['logDriver'],
            'host': assets['host'], 'port': 8000, 'ownerExclusive': False,
            'persistsConversations': None, 'isolationVerified': False,
            'ranks': [{'rank': i, 'logDriver': n['logDriver'], 'mounts': [
                {k: m[k] for k in ('Source', 'Destination', 'RW')} for m in n['mounts']]}
                for i, n in enumerate(nodes)]}


def runtime_status(generation, *, bind=False, marker_path=None):
    path = Path(marker_path) if marker_path else _marker_path()
    try:
        marker = json.loads(path.read_text())
    except FileNotFoundError:
        marker = {}
    if marker.get('adapter') == ADAPTER and not _owned(marker, generation):
        raise RuntimeError('business_runtime_generation_mismatch')
    nodes = _observations()
    result = {'generation': generation, 'prepared': True, 'failureReason': None,
              'launcherStopped': _launcher_stopped(path),
              'watchdogStopped': all(n['guardStopped'] for n in nodes),
              'apiListenerClosed': all(n['closed'] for n in nodes),
              'ranks': [{'rank': i, 'generation': generation, 'running': n['running'],
                         'gpuReleased': not n['running']} for i, n in enumerate(nodes)]}
    if result['launcherStopped'] and _clear(nodes):
        return result
    if not _owned(marker, generation):
        raise RuntimeError('business_runtime_generation_mismatch')
    assets = marker['assets']
    bindings = marker['ranks']
    if nodes[0]['running'] and nodes[1]['running'] and nodes[0]['id'] == nodes[1]['id']:
        raise RuntimeError('business_rank_state_inconsistent')
    changed = False
    for i, node in enumerate(nodes):
        if not node['running']:
            continue
        identity = [node['id'], node['startedAt']]
        if (not node['id'] or node['image'] != assets['imageId']
                or datetime.fromisoformat(node['startedAt'].replace('Z', '+00:00')) <
                   datetime.fromisoformat(marker['since'][i].replace('Z', '+00:00'))
                or not any(m['Destination'] == '/models' and m['Source'] == assets['snapshots'][i]
                           for m in node['mounts'])
                or bindings[i] not in (None, identity)):
            raise RuntimeError('business_runtime_generation_mismatch')
        if bind and bindings[i] is None:
            bindings[i] = identity
            changed = True
    if changed:
        replace_active_payload(str(path), marker)
    if not all(n['running'] for n in nodes):
        if result['launcherStopped'] or all(bindings):
            result['failureReason'] = 'business_rank_state_inconsistent'
    elif all(bindings):
        if nodes[0]['closed'] and result['launcherStopped']:
            result['failureReason'] = 'business_api_listener_closed'
        result['privateSharingEvidence'] = _evidence(marker, nodes)
    return result


def require_running(generation, *, bind=False):
    status = runtime_status(generation, bind=bind)
    if (not status['prepared'] or status['failureReason'] or status['apiListenerClosed']
            or not all(r['running'] for r in status['ranks'])):
        raise ValueError('runtime not ready')


def asset_digest(assets):
    return hashlib.sha256(json.dumps(assets, sort_keys=True).encode()).hexdigest()


def start(generation):
    if (os.environ.get('BLUE_MODEL_PROFILE_ID') != DS41F_1214_PROFILE
            or os.environ.get('BLUE_SERVER_ADAPTER') != ADAPTER
            or not re.fullmatch('[0-9a-f]{32}', generation)):
        raise RuntimeError(UNPREPARED)
    assets = check_prepared()
    if asset_digest(assets) != os.environ.get('DGX_DS41F_1214_ASSETS'):
        raise RuntimeError(UNPREPARED)
    path = _marker_path()
    with _lock(path).open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        nodes = _observations()
        if os.path.lexists(path) or not _clear(nodes):
            raise RuntimeError('business_runtime_stop_unverified')
        marker = {'business': True, 'adapter': ADAPTER, 'generation': generation, 'assets': assets,
                  'since': [n['now'] for n in nodes], 'ranks': [None, None], 'lockFd': lock.fileno()}
        replace_active_payload(str(path), marker)
        process = subprocess.Popen([*SPARK, 'start', '--apply', '--replace'], cwd=KIT,
            env={**os.environ, 'HF_HUB_OFFLINE': '1'}, start_new_session=True, pass_fds=(lock.fileno(),),
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        marker['pid'] = process.pid
        replace_active_payload(str(path), marker)


def stop(generation):
    from resource_state import verify_blue_stopped
    path = _marker_path()
    marker = json.loads(path.read_text())
    if not _owned(marker, generation or marker.get('generation')):
        raise RuntimeError('business_runtime_generation_mismatch')
    with _lock(path).open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            # Only cancel the detached group still holding our exact lock.
            pid = marker['pid']
            if not (type(pid) is int and pid > 1 and os.getpgid(pid) == pid
                    and os.path.samefile(f"/proc/{pid}/fd/{marker['lockFd']}", _lock(path))):
                raise RuntimeError('business_runtime_stop_unverified')
            os.killpg(pid, signal.SIGTERM)
            subprocess.run(['flock', '-w', '8', str(lock.fileno())], pass_fds=(lock.fileno(),), check=True)
        # Never stop a replacement under the same private kit name.
        for node, binding in zip(_observations(), marker['ranks']):
            if node['running'] and binding and binding != [node['id'], node['startedAt']]:
                raise RuntimeError('business_runtime_generation_mismatch')
        subprocess.run([*SPARK, 'stop', '--apply'], cwd=KIT, timeout=90, check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    verify_blue_stopped(str(path), 'spark-ds41f')
    if json.loads(path.read_text()) != marker:
        raise RuntimeError('business_runtime_generation_mismatch')
    path.unlink()


if __name__ == '__main__':
    try:
        if not business_ds41f_1214_switch_enabled():
            raise RuntimeError('business_ds41f_1214_switch_disabled')
        {'start': start, 'stop': stop}[sys.argv[1]](os.environ.get('DGX_BUSINESS_GENERATION', ''))
    except (RuntimeError, subprocess.SubprocessError, OSError, KeyError, ValueError, TypeError) as error:
        print(str(error) if isinstance(error, RuntimeError) else 'business_runtime_control_failed', file=sys.stderr)
        sys.exit(1)
