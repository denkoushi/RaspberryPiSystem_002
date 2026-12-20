"""Business-only spark-ds41f launcher and two-rank evidence."""
from __future__ import annotations

import fcntl
import hashlib
import json
import os
import re
import shlex
import signal
import subprocess
import sys
import time
from pathlib import Path

from active_model_state import request_timeout, DS41F_1214_PROFILE, business_ds41f_1214_switch_enabled, replace_active_payload
from business_qwen38 import _run, build_sharing_evidence
from business_tensorfold import ROOT, TARGET, ssh_command, started_since, worker_marker_path

ADAPTER = 'business_spark_ds41f_1214'
KIT = '/home/ubudgxkoushi/projects/spark-ds41f'
CONFIG = 'releases/spark-ds41f-1214/cluster.json'
BUSINESS_CONFIG = 'config/business-ds41f-1214.local.json'
START_LOG = ROOT + '/logs/business-ds41f-1214-start.log'
SPARK = ['bin/spark', '--cluster-config', BUSINESS_CONFIG, '--shape', 'tp2-direct', 'cluster']
SERVED = 'deepseek-v4.1-flash'
BASE_URL = 'http://127.0.0.1:8000'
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
import hashlib, json, os, re, subprocess, sys, tempfile
from pathlib import Path

marker, config, business_config, revision, rank, profile, sharing, switching, *prepare = sys.argv[1:]
stamp = Path(marker)
data = {'snapshot': prepare[0], 'weights': {}} if prepare else json.loads(stamp.read_text())
snapshot = Path(data['snapshot'])
assert snapshot.is_absolute() and snapshot.parts[-3:] == (
    'models--deepseek-ai--DeepSeek-V4.1-Flash-1214', 'snapshots', revision)
assert (snapshot / 'config.json').stat().st_size > 0
index = json.loads((snapshot / 'model.safetensors.index.json').read_text())['weight_map']
names = set(index.values())
weights = data['weights']
assert isinstance(weights, dict)
def modified(shard):
    return max(shard.stat().st_ctime_ns, shard.lstat().st_ctime_ns)
verified = {}
for i in range(17, 43):
    matches = [n for n in names if re.fullmatch(fr'model-{i:05d}(-of-[0-9]+)?\.safetensors', n)]
    name, = matches
    if prepare:
        shard = snapshot / name
        verified[name] = modified(shard)
        digest = hashlib.sha256()
        with shard.open('rb') as stream:
            for block in iter(lambda: stream.read(8 * 1024 * 1024), b''):
                digest.update(block)
        weights[name] = digest.hexdigest()
    assert re.fullmatch('[0-9a-f]{64}', weights[name])
assert len(weights) == 26
for name in names:
    shard = snapshot / name
    assert Path(name).name == name and shard.is_file() and shard.stat().st_size > 0
    if name in weights and not prepare:
        assert modified(shard) <= stamp.stat().st_mtime_ns
cache = Path('cache/spark-ds41f/engram-264-v1')
if rank == '0':
    subprocess.run(['mountpoint', '-q', '--', cache], check=True)
    assert cache.samefile('/srv/dgx/private-personal/comfyui/data/models/llm-serving/ds41f-cache-moved/engram-264-v1')
if prepare:
    data['engram'] = {str(p.relative_to(cache)): p.stat().st_size for p in cache.rglob('*') if p.is_file()}
assert isinstance(data['engram'], dict) and data['engram']
for name, size in data['engram'].items():
    assert not Path(name).is_absolute() and '..' not in Path(name).parts
    assert (cache / name).is_file() and (cache / name).stat().st_size == size > 0
image = subprocess.check_output(['docker', 'image', 'inspect', '-f', '{{.Id}}', 'spark-ds41f:1214'], text=True).strip()
assert re.fullmatch(r'sha256:[0-9a-f]{64}', image)
raw = Path(config).read_bytes()
assert b'tp2-direct' in raw and b'spark-ds41f:1214' in raw
def arrays(obj):
    if isinstance(obj, list):
        yield obj
    elif isinstance(obj, dict):
        for child in obj.values():
            yield from arrays(child)
cluster = json.loads(raw)
# The remote doctor independently resolves the site recipe on each node.
assert json.loads(Path('config/site.json').read_text())['shape'] == 'tp2-direct'
assert cluster['shapes']['tp2-direct']['nodes'] == 2
cluster['default_shape'] = 'tp2-direct'
# The optional VM compaction shell is outside the memguard sudoers policy.
cluster['host']['defragment_before_start'] = False
assert cluster['container']['name'] == 'spark-ds41f' and cluster['container']['image'] == 'spark-ds41f:1214'
assert cluster['deployment']['launch_enabled'] is True
# The kit mounts the selected model's hub at /hub; refuse a release that serves
# any snapshot other than the verified one before the current model is stopped.
model = cluster['models'][cluster['model']]
hub = model['hub'].replace('{home}', os.path.expandvars(cluster['host']['home']))
assert Path(hub).is_absolute() and '$' not in hub
relative = Path(model['snapshot'])
assert relative.parts == snapshot.parts[-3:]
served = (Path(hub) / relative).resolve(strict=True)
assert served.is_relative_to(Path(hub).resolve(strict=True)) and served == snapshot.resolve(strict=True)
docker, = (a for a in arrays(cluster) if '--network=host' in a)
assert not any(arg.startswith('--log-driver') or 'dgx.profile=' in arg for arg in docker)
docker.extend(['--log-driver', 'none', '--label', 'dgx.profile=' + profile])
# The loopback reset endpoint is needed even after private sharing is withdrawn.
if sharing == '1' or switching == '1':
    docker.extend(['-e', 'VLLM_SERVER_DEV_MODE=1'])
args, = (a for a in arrays(cluster) if '--served-model-name' in a)
def option(name):
    assert args.count(name) == 1
    return args[args.index(name) + 1]
assert '/models' in args and option('--served-model-name') == 'deepseek-v4.1-flash'
assert option('--port') == '8000' and option('--host') in ('0.0.0.0', '127.0.0.1')
assert not any(str(a).startswith(('--host=', '--enable-log-requests', '--enable-log-outputs')) for a in args)
args[args.index('--host') + 1] = '127.0.0.1'
expected = json.dumps(cluster, indent=2).encode()
dest = Path(business_config)
assert not dest.is_absolute() and dest.resolve() == Path.cwd() / dest and not dest.is_symlink()
subprocess.run(['git', 'check-ignore', '-q', '--', dest], check=True)
pins = dict(sharingPrepared=sharing == '1', imageId=image, kitRevision=subprocess.check_output(['git','rev-parse','HEAD'], text=True).strip(),
            memguardSha256=hashlib.sha256(Path('scripts/memguard-start.sh').read_bytes()).hexdigest(),
            configSha256=hashlib.sha256(expected).hexdigest())
if prepare:
    data.update(pins)
    stamp.parent.mkdir(parents=True, exist_ok=True)
    for path, content in ((dest, expected), (stamp, json.dumps(data, sort_keys=True).encode())):
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
            tmp.write(content)
        if path == stamp:
            assert all(modified(snapshot / n) == t for n, t in verified.items())
        Path(tmp.name).replace(path)
assert dest.is_file() and not dest.is_symlink() and dest.read_bytes() == expected and all(data[k] == v for k, v in pins.items())
print(json.dumps({**{k:data[k] for k in ('imageId','kitRevision','configSha256','memguardSha256','engram')},
    'preparedAt':stamp.stat().st_mtime_ns, 'sharingPrepared':sharing == '1', 'weightsRevision':'sha256:' + hashlib.sha256(json.dumps(weights, sort_keys=True).encode()).hexdigest(),
    'snapshot':str(snapshot.resolve(strict=True)), 'modelSource':hub, 'host':option('--host'),
    'prefixCaching':'--enable-prefix-caching' in args,
    'mmProcessorCacheGiB':float(option('--mm-processor-cache-gb')),
    'requestResponseLogging':any(str(a).startswith('--enable-log-requests') for a in args)}))
VERIFY
'''


def _check_script(rank, *snapshot):
    args = [PREPARED, CONFIG, BUSINESS_CONFIG, REVISION, str(rank), DS41F_1214_PROFILE,
            '1' if sharing_enabled() else '0', '1' if business_ds41f_1214_switch_enabled() else '0', *snapshot]
    return f'cd {shlex.quote(KIT)}\nset -- {shlex.join(args)}\n' + CHECK


def _pins_configured():
    return any(os.environ.get('DGX_PRIVATE_SHARED_DS41F_1214_' + key, '').strip()
               for key in ('WEIGHTS_REVISION', 'RUNTIME_IDENTITY'))


def prepare(local_snapshot, remote_snapshot):
    """Run once on idle node1: business_ds41f_1214.py prepare NODE1_SNAPSHOT NODE2_SNAPSHOT."""
    if os.path.lexists(worker_marker_path()):
        raise RuntimeError('business_runtime_stop_unverified')
    if sharing_enabled() and _pins_configured():
        raise RuntimeError(UNPREPARED)
    # Hashing the full shards is an operator action outside the request timeout.
    for rank, snapshot in enumerate((local_snapshot, remote_snapshot)):
        command = ['bash', '-eu', '-c', _check_script(rank, snapshot)]
        if rank:
            command = ssh_command(TARGET, shlex.join(command))
        subprocess.run(command, check=True)
    check_prepared()


def _preflight(runner):
    # cluster.py returns 0 even when the plan would refuse --apply.
    plan = runner([*SPARK, 'start', '--replace'], cwd=KIT, check=True, text=True,
                  capture_output=True, timeout=request_timeout(120),
                  env={**os.environ, 'HF_HUB_OFFLINE': '1'})
    if ('preflight: clean' not in plan.stdout.splitlines()
            or any(s in plan.stdout + plan.stderr for s in ('--apply would refuse', 'ERROR:'))):
        raise RuntimeError(UNPREPARED)


def check_prepared(profile=None, *, runner=subprocess.run) -> dict:
    if profile is not None and (
            profile.id != DS41F_1214_PROFILE or profile.backend != 'blue'
            or profile.launcher_hints.get('blueServerAdapter') != ADAPTER
            or profile.launcher_hints.get('blueServerMode') != 'container'
            or set(profile.declared_capabilities) != {'text', 'vision'}
            or profile.served_alias != 'system-prod-primary'
            or profile.runtime_profile.get('openaiModelId') != profile.served_alias
            or profile.runtime_profile.get('openaiBaseUrl') != BASE_URL + '/v1'
            or profile.source_model_ref != 'deepseek-ai/DeepSeek-V4.1-Flash-1214@' + REVISION):
        raise RuntimeError(UNPREPARED)
    try:
        nodes = []
        for rank, target in enumerate((None, TARGET)):
            nodes.append(json.loads(_run(_check_script(rank), target, runner)))
        prepared_at = [n.pop('preparedAt') for n in nodes]
        snapshots = [n.pop('snapshot') for n in nodes]
        sources = [n.pop('modelSource') for n in nodes]
        # Each rank builds its own Engram cache (file names carry the rank), so
        # sizes are verified per node and only the remaining pins must agree.
        engrams = [n.pop('engram') for n in nodes]
        if nodes[0] != nodes[1]:
            raise ValueError('rank mismatch')
        assets = {**nodes[0], 'preparedAt': prepared_at, 'snapshots': snapshots, 'modelSources': sources, 'engrams': engrams}
        if profile is not None:
            path = worker_marker_path()
            if sharing_enabled() and _pins_configured():
                pins = sharing_evidence(None)
                if not pins or not _verified_pins(path, assets, pins):
                    raise RuntimeError(UNPREPARED)
            own_marker = False
            if os.path.lexists(path):
                previous = json.loads(path.read_text())
                if previous.get('adapter') == 'ds41f_1214_tp2':
                    raise RuntimeError(UNPREPARED)
                own_marker = previous.get('adapter') == ADAPTER and previous.get('business') is True
            if not own_marker and (not _launcher_stopped(path) or not _clear(_observations())):
                raise RuntimeError(UNPREPARED)
            _preflight(runner)
        return assets
    except (AttributeError, KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError) as error:
        raise RuntimeError(UNPREPARED) from error


INSPECT = r'''{"id":{{json .Id}},"startedAt":{{json .State.StartedAt}},"status":{{json .State.Status}},"pid":{{.State.Pid}},"created":{{json .Created}},"labels":{{json .Config.Labels}},"image":{{json .Image}},"logDriver":{{json .HostConfig.LogConfig.Type}},"mounts":{{json .Mounts}}}'''
OBSERVE = r'''
name=$(docker ps -a --no-trunc --filter 'name=^/spark-ds41f$' --format '{{.ID}}')
if test -n "$name"; then
    docker inspect -f ''' + shlex.quote(INSPECT) + r''' "$name"
else
    echo '{"status":"absent","pid":0}'
fi
guard=$(systemctl show -p ActiveState --value spark-ds41f-memguard.service)
if test "$guard" = active; then
    settings=$(systemctl show -p Environment --value spark-ds41f-memguard.service)
    case " $settings " in *" MEMGUARD_PHASE=steady "*) guard=steady;; esac
fi
echo "$guard"
# Host networking shares the port table, but each socket retains its cgroup.
listeners=$(ss -H -O -ltn --cgroup 'sport = :8000')
if test -z "$listeners"; then
    echo closed
else
    printf '%s\n' "$listeners" | python3 -I -c '
import re, sys
rows = [line.split() for line in sys.stdin]
cid = sys.argv[1]
owned = re.fullmatch("[0-9a-f]{64}", cid) and rows and all(
    len(row) >= 6 and row[3] == "127.0.0.1:8000" and
    any(field in ("cgroup:/system.slice/docker-" + cid + ".scope", "cgroup:/docker/" + cid)
        for field in row[5:]) for row in rows)
print("owned" if owned else "other")' "$name"
fi
# Intersect GPU users with the business containers. Never inspect command lines.
gpu=$(nvidia-smi --query-compute-apps=pid --format=csv,noheader,nounits | tr '\n' ' ')
containers=$(docker ps --filter 'name=^/system-prod-trtllm$' --filter 'name=^/system-prod-trtllm-rank1$' \
    --filter 'name=^/business-dsv41-1017-exl3-tf$' --filter 'name=^/spark-ds41f$' --format '{{.ID}}')
for id in $containers; do
    members=$(docker top "$id" -eo pid,comm)
    printf '%s\n' "$members" | awk -v gpu="$gpu" 'BEGIN {split(gpu, p); for (i in p) used[p[i]]=1}
        $1 in used {print $1, $2}'
done
date -u +%FT%T.%6NZ
'''


_worker_cache = None


def _observations(*, sharing=False, worker_key=None):
    global _worker_cache
    script = 'set -o pipefail\n' + OBSERVE
    if sharing:
        inspect = (INSPECT[:-1] + '{{if and .State.Running (eq (index .Config.Labels "dgx.profile") "'
                   + DS41F_1214_PROFILE + '")}},"path":{{json .Path}},"args":{{json .Args}},'
                   '"env":{{json .Config.Env}}{{end}}}')
        script = script.replace(INSPECT, inspect)
    nodes = []
    for target in (None, TARGET):
        cache = _worker_cache
        if target and worker_key and cache and cache[0] == worker_key and time.monotonic() < cache[1]:
            nodes.append(cache[2])
            continue
        raw, guard, listener, *rows, now = _run(script, target, subprocess.run).splitlines()
        node = json.loads(raw)
        running = node['status'] == 'running'
        if (node['status'] not in ('running', 'absent', 'exited', 'created') or running != (node['pid'] > 0)
                or not guard):
            raise RuntimeError('business_runtime_status_unavailable')
        owned = running and listener == 'owned'
        if any(not re.fullmatch(r'\d+ \S+', row) for row in rows):
            raise RuntimeError('business_runtime_status_unavailable')
        nodes.append(dict(node, running=running, closed=listener == 'closed', listenerOwned=owned,
                          steady=guard == 'steady', guardStopped=guard in ('inactive', 'failed'),
                          gpuReleased=not running and not rows, gpuProcesses=rows, now=now))
        if target and worker_key and running and nodes[-1]['steady'] and nodes[-1]['closed']:
            _worker_cache = (worker_key, time.monotonic() + 5, nodes[-1])
    return nodes


def _gpu_free(nodes):
    for node in nodes:
        for process in node.get('gpuProcesses', []):
            print(process, file=sys.stderr)
    return all(n['gpuReleased'] for n in nodes)


def _clear(nodes):
    return all(not n['running'] and n['closed'] and n['guardStopped'] for n in nodes)


def _lock(path):
    return path.with_name('ds41f-1214.lock')


def _launcher_group(path, marker):
    pid = marker.get('pid')
    fd = marker.get('lockFd')
    try:
        if (type(pid) is int and pid > 1 and type(fd) is int and os.getpgid(pid) == pid
                and os.path.samefile(f'/proc/{pid}/fd/{fd}', _lock(path))):
            return pid
    except (ProcessLookupError, FileNotFoundError):
        pass
    return None


def _launcher_stopped(path):
    try:
        with _lock(path).open('r') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except FileNotFoundError:
        return True
    except BlockingIOError:
        # Descendants may keep the lock after the original launcher exits.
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


def sharing_enabled():
    return os.environ.get('DGX_PRIVATE_SHARED_DS41F_1214_ENABLED', '') in {'true', '1'}


def sharing_evidence(generation):
    weights = os.environ.get('DGX_PRIVATE_SHARED_DS41F_1214_WEIGHTS_REVISION', '').strip()
    runtime = os.environ.get('DGX_PRIVATE_SHARED_DS41F_1214_RUNTIME_IDENTITY', '').strip()
    if not sharing_enabled() or not weights or not runtime:
        return None
    return build_sharing_evidence(generation, weights, runtime)


def _runtime_identity(assets, nodes):
    # Pin the complete reviewed launch, including image defaults and rank-specific
    # arguments. Container IDs and start times are fenced separately by the marker.
    kit = {key: assets[key] for key in ('kitRevision', 'configSha256', 'memguardSha256', 'imageId')}
    ranks = [{'path': n['path'], 'args': n['args'], 'env': sorted(n['env']),
              'mounts': sorted((m['Destination'], m['Source'], m['RW']) for m in n['mounts'])}
             for n in nodes]
    return 'vllm:ds41f_1214_tp2:8000:sha256:' + asset_digest(dict(kit, ranks=ranks))


def _receipt(path):
    return path.with_name('ds41f-1214-identity.json')


def _verified_pins(path, assets, expected):
    try:
        return json.loads(_receipt(path).read_text()) == {
            'assets': asset_digest(assets), 'weightsRevision': expected['weightsRevision'],
            'runtimeIdentity': expected['runtimeIdentity']}
    except (OSError, ValueError, KeyError, TypeError):
        return False


def _isolation_verified(path, assets, expected):
    # Supplied separately after testing this prepared image. runtime-identity
    # attests only to launch configuration, never to cache contents or behavior.
    try:
        proof = json.loads(path.with_name('ds41f-1214-isolation.json').read_text())
        return (proof['assets'] == asset_digest(assets)
                and proof['weightsRevision'] == expected['weightsRevision']
                and proof['runtimeIdentity'] == expected['runtimeIdentity']
                and all(proof[key] is True for key in
                        ('noRequestPersistence', 'prefixResetVerified', 'cedIsolationVerified', 'priorityVerified')))
    except (OSError, ValueError, KeyError, TypeError):
        return False


def runtime_identity():
    path = worker_marker_path()
    marker = json.loads(path.read_text())
    assets = marker['assets']
    if (not sharing_enabled() or not marker.get('sharingCandidate') or not assets.get('sharingPrepared')
            or not _owned(marker, marker.get('generation')) or not _launcher_stopped(path)
            or type(marker.get('selectionRevision')) is not int or not _launch_ok(path, marker['generation'])
            or check_prepared() != assets):
        raise RuntimeError(UNPREPARED)
    nodes = _observations(sharing=True)
    for rank, node in enumerate(nodes):
        if not node['running'] or _rank_identity(marker, rank, node) != marker['ranks'][rank]:
            raise RuntimeError('business_runtime_generation_mismatch')
    pins = {'weightsRevision': assets['weightsRevision'], 'runtimeIdentity': _runtime_identity(assets, nodes)}
    if not _sharing_inspected(assets, nodes, pins) or json.loads(path.read_text()) != marker:
        raise RuntimeError(UNPREPARED)
    # A new prepare invalidates the receipt, even for identical weights.
    replace_active_payload(str(_receipt(path)), {'assets': asset_digest(assets), **pins})
    return pins


JIT = '/cache/spark-ds41f/jit'
CACHE_ENV = {'TILELANG_CACHE_DIR': JIT + '/tilelang', 'CUDA_CACHE_PATH': JIT + '/nv-compute',
             'TRITON_CACHE_DIR': JIT + '/triton', 'VLLM_CACHE_ROOT': JIT + '/vllm',
             'VLLM_CACHE_DIR': JIT + '/vllm', 'XDG_CACHE_HOME': JIT}


def _steady(nodes):
    return (len(nodes) == 2 and all(n.get('steady') and n['running'] for n in nodes)
            and not nodes[0]['closed'] and nodes[0].get('listenerOwned') is True and nodes[1]['closed'])


def _sharing_inspected(assets, nodes, expected):
    try:
        if (not _steady(nodes) or assets.get('sharingPrepared') is not True
                or assets['weightsRevision'] != expected['weightsRevision']
                or assets['host'] != '127.0.0.1' or assets['prefixCaching'] is not True
                or type(assets['mmProcessorCacheGiB']) not in (int, float)
                or assets['mmProcessorCacheGiB'] != 0 or assets['requestResponseLogging'] is not False):
            return False
        for rank, node in enumerate(nodes):
            args = [a.replace('_', '-') if a.startswith('--') else a for a in node['args']]
            env = node['env']
            mounts = node['mounts']
            model = '/hub/models--deepseek-ai--DeepSeek-V4.1-Flash-1214/snapshots/' + REVISION
            if (node['path'] != 'vllm' or args[:2] != ['serve', model]
                    or len(mounts) != 2
                    or not any(m['Destination'] == '/hub' and m['Source'] == assets['modelSources'][rank]
                               and m['RW'] is False for m in mounts)
                    or not any(m['Destination'] == '/cache' and m['Source'] == KIT + '/cache'
                               and m['RW'] is True for m in mounts)
                    or any([e for e in env if e.startswith(key + '=')] != [key + '=' + value]
                           for key, value in CACHE_ENV.items())
                    or [e for e in env if e.startswith('VLLM_SERVER_DEV_MODE=')] != ['VLLM_SERVER_DEV_MODE=1']
                    or any(e.startswith(('VLLM_LOGGING_CONFIG_PATH=', 'VLLM_TRACE_FUNCTION=',
                                         'VLLM_MEDIA_CACHE=', 'VLLM_V1_USE_OUTLINES_CACHE=',
                                         'VLLM_DEBUG_DUMP_PATH=', 'SPARK_DS41F_ENGRAM_TIMELINE=',
                                         'VLLM_ENABLE_RESPONSES_API_STORE=')) for e in env)):
                return False
            options = {'--node-rank': str(rank), '--nnodes': '2', '--tensor-parallel-size': '2',
                       '--mm-processor-cache-gb': '0', '--enable-prefix-caching': None}
            options.update({'--host': '127.0.0.1', '--port': '8000', '--served-model-name': SERVED})
            if args.count('--headless') != rank:
                return False
            for name, value in options.items():
                if args.count(name) != 1 or (value is not None and args[args.index(name) + 1] != value):
                    return False
            if any(a.startswith(('--enable-log-', '--no-disable-log-', '--log-config', '--kv-transfer',
                                 '--kv-offloading-', '--no-enable-prefix-caching', '--config', '--middleware', '--otlp-'))
                   or (a.startswith('--') and '=' in a) for a in args):
                return False
        return _runtime_identity(assets, nodes) == expected['runtimeIdentity']
    except (AttributeError, IndexError, KeyError, TypeError, ValueError):
        return False


def _rank_identity(marker, rank, node):
    assets = marker['assets']
    identity = [node['id'], node['startedAt']]
    started = node['created'] if node.get('status') == 'created' else node['startedAt']
    if (not node['id'] or node['image'] != assets['imageId']
            or (node.get('labels') or {}).get('dgx.profile') != DS41F_1214_PROFILE
            or node['logDriver'] != 'none'
            or not started_since(started, marker['since'][rank])
            or not any(m['Destination'] == '/hub' and m['Source'] == assets['modelSources'][rank]
                       and m['RW'] is False for m in node['mounts'])
            or marker['ranks'][rank] not in (None, identity)):
        raise RuntimeError('business_runtime_generation_mismatch')
    return identity


def runtime_status(generation, *, bind=False, marker_path=None, selection_revision=None, ready=False):
    path = worker_marker_path(marker_path)
    try:
        marker = json.loads(path.read_text())
    except FileNotFoundError:
        marker = {}
    if marker.get('adapter') == ADAPTER and not _owned(marker, generation):
        raise RuntimeError('business_runtime_generation_mismatch')
    expected = sharing_evidence(generation) if type(selection_revision) is int and not bind else None
    # Only a bound ready generation can reuse node 2. Launch/stop proofs are always live.
    worker_key = None
    if ready and not bind and not expected and _owned(marker, generation) and all(marker['ranks']):
        worker_key = (generation, asset_digest(marker['ranks']))
    nodes = _observations(sharing=expected is not None, worker_key=worker_key)
    result = {'generation': generation, 'prepared': True, 'failureReason': None,
              'launcherStopped': _launcher_stopped(path), 'steady': _steady(nodes),
              'watchdogStopped': all(n['guardStopped'] for n in nodes),
              'apiListenerClosed': all(n['closed'] for n in nodes),
              'ranks': [{'rank': i, 'generation': generation, 'running': n['running'],
                         'gpuReleased': n['gpuReleased']} for i, n in enumerate(nodes)]}
    if marker_path is not None:
        _gpu_free(nodes)
    if not _owned(marker, generation):
        if (not bind and result['launcherStopped'] and result['watchdogStopped']
                and all(not n['running'] for n in nodes)):
            # CP asks whether the 1214 listener remains, not whether TTS is listening.
            result['apiListenerClosed'] = True
            return result
        raise RuntimeError('business_runtime_generation_mismatch')
    bindings = marker['ranks']
    if nodes[0]['running'] and nodes[1]['running'] and nodes[0]['id'] == nodes[1]['id']:
        raise RuntimeError('business_rank_state_inconsistent')
    changed = False
    for i, node in enumerate(nodes):
        if not node['running']:
            # An exited rank from this generation is terminal even before binding.
            if result['launcherStopped'] or bindings[i] or (
                    node.get('status') == 'exited' and started_since(node['startedAt'], marker['since'][i])):
                result['failureReason'] = 'business_rank_exited'
            continue
        identity = _rank_identity(marker, i, node)
        if bind and bindings[i] is None:
            bindings[i] = identity
            changed = True
    if changed:
        if sharing_enabled() and type(selection_revision) is int:
            marker.setdefault('selectionRevision', selection_revision)
        replace_active_payload(str(path), marker)
    if ready and (not all(bindings) or not result['launcherStopped']):
        result['failureReason'] = 'business_runtime_generation_mismatch'
    if all(n['running'] for n in nodes) and all(bindings):
        if nodes[0]['closed'] and result['launcherStopped']:
            result['failureReason'] = 'business_api_listener_closed'
        elif result['launcherStopped'] and not _launch_ok(path, generation):
            result['failureReason'] = 'business_kit_start_failed'
        elif result['launcherStopped'] and not result['steady']:
            result['failureReason'] = 'business_runtime_guard_or_listener_mismatch'
        if not sharing_enabled():
            result['privateSharingEvidence'] = _evidence(marker, nodes)
        # Do not attest while the detached launcher can still write its startup log.
        elif (expected and result['launcherStopped'] and not result['failureReason']
              and type(marker.get('selectionRevision')) is int and marker['selectionRevision'] == selection_revision
              and marker.get('sharingCandidate') and _verified_pins(path, marker['assets'], expected)
              and _isolation_verified(path, marker['assets'], expected)
              and _sharing_inspected(marker['assets'], nodes, expected)):
            result['privateSharingEvidence'] = expected
    return result


def require_running(generation, *, bind=False, selection_revision=None):
    status = runtime_status(generation, bind=bind, selection_revision=selection_revision)
    if status['failureReason']:
        raise RuntimeError(status['failureReason'])
    if (not status['prepared'] or not status['launcherStopped'] or not status['steady'] or status['apiListenerClosed']
            or not all(r['running'] for r in status['ranks'])):
        raise ValueError('runtime not ready')


def asset_digest(assets):
    return hashlib.sha256(json.dumps(assets, sort_keys=True).encode()).hexdigest()


def _launch_ok(path, generation):
    try:
        return path.with_name('ds41f-1214-started').read_text() == generation
    except OSError:
        return False


def _stopped_identity(node):
    if not node['running'] and node.get('status') in ('created', 'exited'):
        return [node['id'], node['startedAt'], node['status']]
    return None


def _remove_stopped(nodes):
    # Check both nodes before removing either. A non-forced rm by full ID
    # cannot delete a running container or a replacement with the same name.
    if len(nodes) != 2 or not _clear(nodes) or not _gpu_free(nodes):
        raise RuntimeError('business_runtime_stop_unverified')
    removals = []
    for target, node in zip((None, TARGET), nodes):
        if node['status'] == 'absent':
            continue
        if not _stopped_identity(node) or not re.fullmatch('[0-9a-f]{64}', node['id']):
            raise RuntimeError('business_runtime_stop_unverified')
        removals.append((target, node['id']))
    for target, cid in removals:
        _run('docker rm ' + cid, target, subprocess.run)
    if removals:
        nodes = _observations()
        if not _clear(nodes) or not _gpu_free(nodes) or any(n['status'] != 'absent' for n in nodes):
            raise RuntimeError('business_runtime_stop_unverified')
    return nodes


def start(generation):
    if (os.environ.get('BLUE_MODEL_PROFILE_ID') != DS41F_1214_PROFILE
            or os.environ.get('BLUE_SERVER_ADAPTER') != ADAPTER
            or not re.fullmatch('[0-9a-f]{32}', generation)):
        raise RuntimeError(UNPREPARED)
    assets = check_prepared()
    if asset_digest(assets) != os.environ.get('DGX_DS41F_1214_ASSETS'):
        raise RuntimeError(UNPREPARED)
    path = worker_marker_path()
    with _lock(path).open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        nodes = _observations()
        if os.path.lexists(path):
            raise RuntimeError('business_runtime_stop_unverified')
        nodes = _remove_stopped(nodes)
        pins = sharing_evidence(generation)
        unconfigured = not _pins_configured()
        marker = {'business': True, 'adapter': ADAPTER, 'generation': generation, 'assets': assets,
                  'sharingCandidate': sharing_enabled() and assets.get('sharingPrepared') is True
                      and (unconfigured or bool(pins and _verified_pins(path, assets, pins))),
                  'since': [n['now'] for n in nodes], 'ranks': [None, None], 'lockFd': lock.fileno()}
        replace_active_payload(str(path), marker)
        # No --replace: even a racing container must never become a rollback target.
        # The shell holds the lock through the kit exit and publishes success only on 0.
        # EOF before PID publication (including parent death) must not start the kit.
        command = ['bash', '-c', 'read -r go && test "$go" = go || exit 1; '
                   'result=$1; shift; "$@" && printf %s "$DGX_BUSINESS_GENERATION" > "$result"',
                   'ds41f-launch', str(path.with_name('ds41f-1214-started')), *SPARK, 'start', '--apply']
        with open(START_LOG, 'wb') as log:
            process = subprocess.Popen(command, cwd=KIT,
                env={**os.environ, 'HF_HUB_OFFLINE': '1', 'DGX_BUSINESS_GENERATION': generation},
                start_new_session=True, pass_fds=(lock.fileno(),),
                stdin=subprocess.PIPE, stdout=log, stderr=subprocess.STDOUT)
        with process.stdin:
            marker['pid'] = process.pid
            replace_active_payload(str(path), marker)
            process.stdin.write(b'go\n')


def verify_unmarked_stop():
    path = worker_marker_path()
    if not business_ds41f_1214_switch_enabled():
        # An already running or pending generation can outlive its enable flags.
        active = Path(os.environ.get('DGX_ACTIVE_MODEL_STATE_PATH') or ROOT + '/state/active-model-profile.json')
        try:
            state = json.loads(active.read_text())
        except (FileNotFoundError, ValueError):
            state = {}
        if (not path.with_name('ds41f-1214-started').exists() and _launcher_stopped(path)
                and not any(isinstance(state, dict) and state.get(k) == DS41F_1214_PROFILE for k in
                            ('modelProfileId', 'activeProfileId', 'selectedBusinessProfileId'))):
            return
    verify_empty()


def verify_empty():
    nodes = _observations()
    # An unrelated listener (e.g. TTS) is not a running 1214 rank.
    if (not _gpu_free(nodes) or any(n['running'] or not n['guardStopped'] for n in nodes)
            or not _launcher_stopped(worker_marker_path())):
        raise RuntimeError('business_runtime_stop_unverified')


def cancel_launcher(generation):
    path = worker_marker_path()
    if _launcher_stopped(path):
        return
    marker = json.loads(path.read_text())
    if not _owned(marker, generation):
        raise RuntimeError('business_runtime_generation_mismatch')
    pid = _launcher_group(path, marker)
    if not pid:
        # Never signal a recycled pid. The caller must still prove lock release.
        return
    try:
        os.killpg(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass


def stop(generation):
    path = worker_marker_path()
    marker = json.loads(path.read_text())
    if not _owned(marker, generation or marker.get('generation')):
        raise RuntimeError('business_runtime_generation_mismatch')
    with _lock(path).open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            cancel_launcher(marker['generation'])
            if subprocess.run(['flock', '-w', '8', str(lock.fileno())], pass_fds=(lock.fileno(),)).returncode:
                raise RuntimeError('business_runtime_stop_unverified')
        if json.loads(path.read_text()) != marker:
            raise RuntimeError('business_runtime_generation_mismatch')
        # The kit name is shared with private 1214. An interrupted launch may
        # precede binding, so verify its label, image, mount and start time too.
        before = _observations()
        # The kit arms both startup guards before creating either container.
        owned = any(marker['ranks']) or (marker.get('pid') and any(not n['guardStopped'] for n in before))
        for i, node in enumerate(before):
            stopped = _stopped_identity(node)
            if stopped and stopped == marker.get('preexisting', [None, None])[i]:
                raise RuntimeError('business_runtime_generation_mismatch')
            if node['running'] or stopped:
                if marker['ranks'][i] is None and not marker.get('pid'):
                    raise RuntimeError('business_runtime_stop_unverified')
                _rank_identity(marker, i, node)
                owned = True
        if owned:
            for target in (None, TARGET):
                _run(f'cd {shlex.quote(KIT)}; test -f {BUSINESS_CONFIG} && test ! -L {BUSINESS_CONFIG} '
                     f'&& test ! -L config || exit 1', target, subprocess.run)
            subprocess.run([*SPARK, 'stop', '--apply', '--parallel'], cwd=KIT, timeout=150, check=True,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        stopped = _observations()
        for i, node in enumerate(stopped):
            if node.get('status') != 'absent':
                if not _stopped_identity(node) or node['id'] != before[i].get('id'):
                    raise RuntimeError('business_runtime_stop_unverified')
                _rank_identity(marker, i, node)
        _remove_stopped(stopped)
        if json.loads(path.read_text()) != marker:
            raise RuntimeError('business_runtime_generation_mismatch')
        path.with_name('ds41f-1214-started').unlink(missing_ok=True)
        path.unlink()


if __name__ == '__main__':
    try:
        if sys.argv[1] == 'verify-empty':
            verify_unmarked_stop()
            sys.exit(0)
        if sys.argv[1] == 'prepare':
            prepare(*sys.argv[2:])
            sys.exit(0)
        if sys.argv[1] == 'runtime-identity':
            print(json.dumps(runtime_identity(), sort_keys=True))
            sys.exit(0)
        if sys.argv[1] == 'start' and not business_ds41f_1214_switch_enabled():
            raise RuntimeError('business_ds41f_1214_switch_disabled')
        {'start': start, 'stop': stop}[sys.argv[1]](os.environ.get('DGX_BUSINESS_GENERATION', ''))
    except (RuntimeError, subprocess.SubprocessError, OSError, KeyError, ValueError, TypeError) as error:
        print(str(error) if isinstance(error, RuntimeError) else 'business_runtime_control_failed', file=sys.stderr)
        sys.exit(1)
