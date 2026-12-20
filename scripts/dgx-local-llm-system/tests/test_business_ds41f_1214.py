import hashlib
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import business_ds41f_1214 as ds
import business_tensorfold as tf
from model_profiles import load_model_profile_manifest


class PreparedTests(unittest.TestCase):
    def test_plan_exit_zero_alone_does_not_authorize_stop(self):
        from unittest.mock import Mock
        runner = Mock(return_value=subprocess.CompletedProcess([], 0, 'preflight: clean\n', ''))
        ds._preflight(runner)
        self.assertEqual(runner.call_args.args[0], [*ds.SPARK, 'start', '--replace'])
        self.assertIn('config/business-ds41f-1214.local.json', ds.SPARK)
        for output in ('preflight: --apply would refuse:', '--apply would refuse: drift\npreflight: clean', ''):
            runner.return_value.stdout = output
            with self.assertRaisesRegex(RuntimeError, ds.UNPREPARED):
                ds._preflight(runner)

    def test_worker_marker_path_precedence(self):
        with patch.dict(os.environ, BLUE_REMOTE_WORKER_MARKER_PATH=''):
            self.assertEqual(tf.worker_marker_path(), Path('/srv/dgx/system-prod/state/blue-remote-worker.json'))
            os.environ['BLUE_REMOTE_WORKER_MARKER_PATH'] = '/env/worker.json'
            self.assertEqual(tf.worker_marker_path(), Path('/env/worker.json'))
            self.assertEqual(tf.worker_marker_path('/explicit/worker.json'), Path('/explicit/worker.json'))

    def test_prepare_uses_same_ssh_options_as_tensorfold(self):
        with tempfile.TemporaryDirectory() as directory, \
                patch.dict(os.environ, BLUE_REMOTE_WORKER_MARKER_PATH=str(Path(directory) / 'worker')), \
                patch.object(ds, 'check_prepared'), patch.object(subprocess, 'run') as run:
            ds.prepare('/local', '/remote snapshot')
            command = shlex.join(['bash', '-eu', '-c', ds._check_script(1, '/remote snapshot')])
            prefix = ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '--', ds.TARGET]
            run.assert_called_with([*prefix, command], check=True)
            tf.remote('true', runner=run)
            self.assertEqual(run.call_args.args[0][:-1], prefix)

    def test_verified_shards_and_rank_agreement_without_weight_hashing(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            config = root / ds.CONFIG
            config.parent.mkdir(parents=True)
            served = 'models--deepseek-ai--DeepSeek-V4.1-Flash-1214/snapshots/' + ds.REVISION
            site = root / 'config/site.json'
            site.parent.mkdir()
            site.write_text('{"shape":"tp2-direct"}')
            release_config = lambda snap: json.dumps(dict(shapes={'tp2-direct': {'nodes': 2}},
                container=dict(name='spark-ds41f', image='spark-ds41f:1214'), deployment=dict(launch_enabled=True),
                model='v41-flash-1214', host=dict(home=str(root)),
                models={'v41-flash-1214': dict(hub='{home}', snapshot=snap)},
                docker_run_args=['--network=host', '--gpus=all'],
                serve_args=['/models', '--served-model-name', ds.SERVED, '--host', '0.0.0.0',
                            '--port', '8000', '--enable-prefix-caching', '--mm-processor-cache-gb', '0']))
            config.write_text(release_config(served))
            guard = root / 'scripts/memguard-start.sh'
            guard.parent.mkdir()
            guard.write_text('patched')
            cache = root / 'cache/spark-ds41f/engram-264-v1'
            cache.mkdir(parents=True)
            (cache / 'engram-layer1-tp2-rank0-f9.packed').write_bytes(b'data')
            snapshot = root / 'models--deepseek-ai--DeepSeek-V4.1-Flash-1214/snapshots' / ds.REVISION
            snapshot.mkdir(parents=True)
            (snapshot / 'config.json').write_text('{}')
            weights = {f'model-{i:05d}-of-00048.safetensors': hashlib.sha256(str(i).encode()).hexdigest()
                       for i in range(17, 43)}
            for i, name in enumerate(weights, 17):
                (snapshot / name).write_text(str(i))
            (snapshot / 'model.safetensors.index.json').write_text(json.dumps({'weight_map': dict(enumerate(weights))}))
            marker = root / 'verified.json'
            business = root / ds.BUSINESS_CONFIG
            release = config.read_bytes()
            (root / 'bin').mkdir()
            for name, command in [('git', 'if [ "$1" = rev-parse ]; then echo abcdef; fi'),
                                  ('spark', 'echo preflight: clean'), ('docker', 'echo sha256:' + 'a' * 64), ('mountpoint', 'exit 0')]:
                path = root / 'bin' / name
                path.write_text('#!/bin/sh\n' + command + '\n')
                path.chmod(0o755)
            def local(script, target, runner):
                script = script.replace('/usr/local/sbin/spark-ds41f-memguard', 'bin/spark').replace(
                    '/srv/dgx/private-personal/comfyui/data/models/llm-serving/ds41f-cache-moved/engram-264-v1', str(cache))
                out = subprocess.run(['bash', '-eu', '-c', script], check=True, text=True, capture_output=True,
                                     env={**os.environ, 'PATH': str(root / 'bin') + os.pathsep + os.environ['PATH']})
                node = json.loads(out.stdout)
                if target:
                    # Engram cache file names are rank-specific on the real kit.
                    node['engram'] = {name.replace('rank0', 'rank1'): size for name, size in node['engram'].items()}
                if target and mismatch:
                    node['weightsRevision'] = 'different'
                return json.dumps(node)
            mismatch = False
            profile = load_model_profile_manifest(ROOT / 'model-registry.examples' / ds.DS41F_1214_PROFILE / 'manifest.json')
            with patch.object(ds, 'KIT', str(root)), patch.object(ds, 'PREPARED', str(marker)), \
                    patch.object(ds, '_preflight'), \
                    patch.object(ds, '_run', side_effect=local), patch.object(ds, '_observations', return_value=[IDLE, IDLE]), \
                    patch.dict(os.environ, BLUE_REMOTE_WORKER_MARKER_PATH=str(root / 'worker')):
                # A release serving another snapshot is refused before anything is written.
                other = root / 'models--deepseek-ai--DeepSeek-V4.1-Flash-1214/snapshots' / ('0' * 40)
                other.mkdir()
                # So is an absolute snapshot path, which would bypass the mounted hub.
                for wrong in (str(other.relative_to(root)), str(snapshot)):
                    config.write_text(release_config(wrong))
                    with self.assertRaises(subprocess.CalledProcessError):
                        local(ds._check_script(0, str(snapshot)), None, None)
                self.assertFalse(marker.exists() or business.exists())
                config.write_text(release_config(served))
                site.write_text('{"shape":"tp4-ring"}')
                with self.assertRaises(subprocess.CalledProcessError):
                    local(ds._check_script(0, str(snapshot)), None, None)
                site.write_text('{"shape":"tp2-direct"}')
                business.symlink_to(config)
                with self.assertRaises(subprocess.CalledProcessError):
                    local(ds._check_script(0, str(snapshot)), None, None)
                business.unlink()
                with patch.dict(os.environ, DGX_PRIVATE_SHARED_DS41F_1214_ENABLED='true'):
                    local(ds._check_script(0, str(snapshot)), None, None)
                    docker = json.loads(business.read_text())['docker_run_args']
                    self.assertEqual(docker[-2:], ['-e', 'VLLM_SERVER_DEV_MODE=1'])
                with patch.dict(os.environ, DGX_PRIVATE_SHARED_DS41F_1214_ENABLED='false'):
                    local(ds._check_script(0, str(snapshot)), None, None)
                data = json.loads(marker.read_text())
                self.assertEqual(data['weights'], weights)
                self.assertEqual(config.read_bytes(), release)
                cluster = json.loads(business.read_text())
                docker = cluster['docker_run_args']
                self.assertNotIn('VLLM_SERVER_DEV_MODE=1', docker)
                self.assertFalse(cluster['host']['defragment_before_start'])
                with patch.dict(os.environ, DGX_PRIVATE_SHARED_DS41F_1214_ENABLED='true'):
                    with self.assertRaisesRegex(RuntimeError, ds.UNPREPARED):
                        ds.check_prepared(profile)
                self.assertEqual(docker[docker.index('--log-driver') + 1], 'none')
                self.assertIn('dgx.profile=' + profile.id, docker)
                generated = business.read_bytes()
                for wrong in (generated.replace(b'127.0.0.1', b'0.0.0.0'), generated.replace(b'none', b'json-file')):
                    business.write_bytes(wrong)
                    marker.write_text(json.dumps({**data, 'configSha256': hashlib.sha256(wrong).hexdigest()}))
                    with self.assertRaisesRegex(RuntimeError, ds.UNPREPARED):
                        ds.check_prepared(profile)
                business.write_bytes(generated)
                marker.write_text(json.dumps(data))
                assets = ds.check_prepared(profile)
                self.assertEqual(assets['host'], '127.0.0.1')
                self.assertEqual(assets['modelSources'], [str(root)] * 2)
                self.assertEqual([sorted(e) for e in assets['engrams']],
                                 [['engram-layer1-tp2-rank0-f9.packed'], ['engram-layer1-tp2-rank1-f9.packed']])
                self.assertEqual(assets['weightsRevision'], 'sha256:' + hashlib.sha256(
                    json.dumps(weights, sort_keys=True).encode()).hexdigest())
                self.assertTrue(assets['prefixCaching'])
                self.assertEqual(assets['mmProcessorCacheGiB'], 0)
                self.assertFalse(assets['requestResponseLogging'])
                mismatch = True
                with self.assertRaisesRegex(RuntimeError, ds.UNPREPARED):
                    ds.check_prepared(profile)
                mismatch = False
                for invalid in ({}, {**weights, next(iter(weights)): 'short'}, dict(list(weights.items())[1:])):
                    marker.write_text(json.dumps({**data, 'weights': invalid}))
                    with self.assertRaisesRegex(RuntimeError, ds.UNPREPARED):
                        ds.check_prepared(profile)
                marker.write_text(json.dumps(data))
                os.utime(marker, (1, 1))
                with self.assertRaisesRegex(RuntimeError, ds.UNPREPARED):
                    ds.check_prepared(profile)
                marker.write_text(json.dumps(data))
                (snapshot / next(iter(weights))).unlink()
                with self.assertRaisesRegex(RuntimeError, ds.UNPREPARED):
                    ds.check_prepared(profile)


IDLE = dict(status='absent', running=False, gpuReleased=True, closed=True, guardStopped=True, now='2026-12-18T10:00:00Z')


class RuntimeTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / 'worker.json'
        self.assets = dict(weightsRevision='sha256:weights', imageId='sha256:image', snapshots=['/a', '/b'], modelSources=['/hub-a', '/hub-b'],
                           prefixCaching=True, mmProcessorCacheGiB=0, requestResponseLogging=False, host='127.0.0.1')
        self.generation = 'a' * 32
        env = patch.dict(os.environ, BLUE_REMOTE_WORKER_MARKER_PATH=str(self.path),
                         BLUE_MODEL_PROFILE_ID=ds.DS41F_1214_PROFILE, BLUE_SERVER_ADAPTER=ds.ADAPTER,
                         DGX_DS41F_1214_ASSETS=ds.asset_digest(self.assets))
        env.start()
        self.addCleanup(env.stop)
        self.nodes = [dict(running=True, gpuReleased=False, labels={'dgx.profile': ds.DS41F_1214_PROFILE},
                           closed=i == 1, listenerOwned=i == 0, steady=True, guardStopped=False, id=f'id{i}',
                           startedAt='2026-12-18T10:00:01Z', image=self.assets['imageId'], logDriver='none',
                           mounts=[dict(Source=path, Destination='/hub', RW=False),
                                   dict(Source='/kit/cache', Destination='/cache', RW=True)])
                      for i, path in enumerate(self.assets['modelSources'])]
        log = patch.object(ds, 'START_LOG', str(self.path.parent / 'startup.log'))
        log.start()
        self.addCleanup(log.stop)
        observations = patch.object(ds, '_observations', return_value=[IDLE, IDLE])
        self.inspect = observations.start()
        self.addCleanup(observations.stop)
        prepared = patch.object(ds, 'check_prepared', return_value=self.assets)
        prepared.start()
        self.addCleanup(prepared.stop)

    def launch(self):
        with patch.object(subprocess, 'Popen') as launch:
            launch.return_value.pid = 12345
            ds.start(self.generation)
            self.assertEqual(launch.call_args.args[0][-2:], ['start', '--apply'])
            self.assertNotIn('--replace', launch.call_args.args[0])
            self.path.with_name('ds41f-1214-started').write_text(self.generation)
            self.assertTrue(launch.call_args.kwargs['start_new_session'])
            launch.return_value.stdin.write.assert_called_once_with(b'go\n')
            self.assertIn(ds.BUSINESS_CONFIG, launch.call_args.args[0])
            self.assertEqual(launch.call_args.kwargs['stdout'].name, ds.START_LOG)
            self.assertEqual(launch.call_args.kwargs['stderr'], subprocess.STDOUT)
        self.inspect.return_value = self.nodes

    def test_bind_both_ranks_and_collect_unverified_isolation_only(self):
        self.launch()
        result = ds.runtime_status(self.generation, bind=True)
        self.assertEqual([r['rank'] for r in result['ranks']], [0, 1])
        self.assertNotIn('privateSharing', result)
        evidence = result['privateSharingEvidence']
        self.assertFalse(evidence['isolationVerified'])
        self.assertEqual(evidence['logDriver'], 'none')
        self.assertEqual(evidence['host'], '127.0.0.1')
        self.assertTrue(evidence['ranks'][1]['mounts'][1]['RW'])
        self.assertEqual(json.loads(self.path.read_text())['ranks'][1][0], 'id1')

    def shared_launch(self):
        self.assets.update(kitRevision='kit', memguardSha256='script', configSha256='config', sharingPrepared=True)
        # Sanitized business-cluster.json fields and the actual tp2-direct
        # recipe.resolve / config.expected_command outputs (kit 585cf27ce).
        fixture = json.loads((ROOT / 'tests/fixtures/business-ds41f-1214.json').read_text())
        docker = fixture['container']['docker_run_args']
        env = [f'{k}={v}' for k, v in fixture['environment'].items()] + [docker[docker.index('-e') + 1]]
        for rank, node in enumerate(self.nodes):
            hub, cache = fixture['resolvedMounts']
            node.update(path='vllm', args=['serve', *fixture['commands'][rank]], env=env.copy(),
                        mounts=[dict(Source=self.assets['modelSources'][rank], Destination=hub[1], RW=hub[2]=='rw'),
                                dict(Source=cache[0].replace('{checkout}', ds.KIT), Destination=cache[1], RW=cache[2]=='rw')])
        flags = patch.dict(os.environ, DGX_DS41F_1214_ASSETS=ds.asset_digest(self.assets),
            DGX_PRIVATE_SHARED_DS41F_1214_ENABLED='1',
            DGX_PRIVATE_SHARED_DS41F_1214_WEIGHTS_REVISION='', DGX_PRIVATE_SHARED_DS41F_1214_RUNTIME_IDENTITY='')
        flags.start()
        self.addCleanup(flags.stop)
        self.launch()
        pending = ds.runtime_status(self.generation, bind=True, selection_revision=3)
        self.assertNotIn('privateSharingEvidence', pending)
        pins = ds.runtime_identity()
        self.assertEqual(pins['weightsRevision'], self.assets['weightsRevision'])
        os.environ.update(DGX_PRIVATE_SHARED_DS41F_1214_WEIGHTS_REVISION=pins['weightsRevision'],
                          DGX_PRIVATE_SHARED_DS41F_1214_RUNTIME_IDENTITY=pins['runtimeIdentity'])

    def test_ready_requires_steady_owned_listener_and_kit_success(self):
        self.launch()
        for rank, change in [(0, dict(listenerOwned=False)), (1, dict(steady=False)), (1, dict(closed=False))]:
            with patch.dict(self.nodes[rank], change), self.assertRaisesRegex(RuntimeError, 'mismatch'):
                ds.require_running(self.generation, bind=True)
        with patch.object(ds, '_launcher_stopped', return_value=False), self.assertRaises(ValueError):
            ds.require_running(self.generation)
        self.path.with_name('ds41f-1214-started').unlink()
        with self.assertRaisesRegex(RuntimeError, 'kit_start_failed'):
            ds.require_running(self.generation)

    def test_no_sharing_with_premature_or_stale_pins(self):
        self.shared_launch()
        ds._receipt(self.path).unlink()
        self.assertNotIn('privateSharingEvidence', ds.runtime_status(self.generation, selection_revision=3))
        self.path.unlink()
        self.inspect.return_value = [IDLE, IDLE]
        self.launch()
        ds.runtime_status(self.generation, bind=True, selection_revision=3)
        with self.assertRaisesRegex(RuntimeError, ds.UNPREPARED):
            ds.runtime_identity()

    def test_sharing_requires_both_pins_and_bound_revision(self):
        self.shared_launch()
        def inspect(revision=3):
            return ds.runtime_status(self.generation, selection_revision=revision).get('privateSharingEvidence')
        self.assertIsNone(inspect())  # Pinning the command line is not an isolation test.
        proof = self.path.with_name('ds41f-1214-isolation.json')
        verified = dict(json.loads(ds._receipt(self.path).read_text()), noRequestPersistence=True,
                        prefixResetVerified=True, cedIsolationVerified=True, priorityVerified=True)
        for key in verified:
            proof.write_text(json.dumps({**verified, key: 1}))
            self.assertIsNone(inspect())
        proof.write_text(json.dumps(verified))
        self.assertEqual(inspect(), ds.sharing_evidence(self.generation))
        self.assertTrue(self.inspect.call_args.kwargs['sharing'])
        with patch.object(ds, '_launcher_stopped', return_value=False):
            self.assertIsNone(inspect())
        for revision in (None, 4, 3.0):
            self.assertIsNone(inspect(revision))
        for key in ('WEIGHTS_REVISION', 'RUNTIME_IDENTITY'):
            for value in ('', 'wrong'):
                with patch.dict(os.environ, {'DGX_PRIVATE_SHARED_DS41F_1214_' + key: value}):
                    self.assertIsNone(inspect())
        for key in ('kitRevision', 'configSha256', 'imageId', 'memguardSha256'):
            changed = dict(self.assets, **{key: 'changed'})
            self.assertNotEqual(ds._runtime_identity(changed, self.nodes), inspect()['runtimeIdentity'])
        with patch.dict(self.nodes[1], env=['VLLM_SERVER_DEV_MODE=1', 'VLLM_OTHER=1']):
            self.assertIsNone(inspect())
        self.inspect.return_value = [self.nodes[0], IDLE]
        self.assertIsNone(inspect())

    def test_unsafe_rank_configuration_cannot_be_pinned(self):
        self.shared_launch()
        for node in self.nodes:
            args = node['args']
            for key in ds.CACHE_ENV:
                with patch.dict(node, env=[e for e in node['env'] if not e.startswith(key + '=')] + [key + '=/cache/../tmp']):
                    with self.assertRaisesRegex(RuntimeError, ds.UNPREPARED):
                        ds.runtime_identity()
            for changes in (dict(args=['serve', '/models', *args[2:]]), dict(args=args + ['--enable-log-requests']), dict(args=args + ['--enable-log-outputs']),
                            dict(args=[a for a in args if a != '--enable-prefix-caching']),
                            dict(args=args + ['--mm-processor-cache-gb', '1']),
                            dict(args=args + ['--kv-transfer-config', '{}']), dict(path='sh'),
                            dict(env=[]), dict(closed=not node['closed']),
                            dict(mounts=node['mounts'] + [dict(Source='/logs', Destination='/logs', RW=True)])):
                with self.subTest(rank=node['id'], changes=changes), patch.dict(node, changes), patch.dict(
                        os.environ, DGX_PRIVATE_SHARED_DS41F_1214_RUNTIME_IDENTITY=ds._runtime_identity(
                            self.assets, self.nodes)):
                    with self.assertRaisesRegex(RuntimeError, ds.UNPREPARED):
                        ds.runtime_identity()
                    status = ds.runtime_status(self.generation, selection_revision=3)
                    self.assertNotIn('privateSharingEvidence', status)
            with patch.dict(node):
                del node['args']
                self.assertNotIn('privateSharingEvidence', ds.runtime_status(self.generation, selection_revision=3))

    def test_no_rebinding_after_restart_or_wrong_generation(self):
        self.launch()
        with self.assertRaisesRegex(RuntimeError, 'generation_mismatch'):
            ds.runtime_status('old')
        ds.runtime_status(self.generation, bind=True)
        for key, value in (('id', 'replacement'), ('startedAt', '2026-12-18T10:01:01Z'), ('image', 'wrong')):
            with patch.dict(self.nodes[1], {key: value}), self.assertRaisesRegex(RuntimeError, 'generation_mismatch'):
                ds.runtime_status(self.generation, bind=True)
        self.inspect.return_value = [self.nodes[0], IDLE]
        self.assertEqual(ds.runtime_status(self.generation)['failureReason'], 'business_rank_exited')

    def test_existing_private_marker_or_unowned_rank_blocks_replacement(self):
        self.path.write_text('{"adapter":"ds41f_1214_tp2"}')
        with patch.object(subprocess, 'Popen') as launch:
            with self.assertRaisesRegex(RuntimeError, 'stop_unverified'):
                ds.start(self.generation)
            with self.assertRaisesRegex(RuntimeError, 'generation_mismatch'):
                ds.stop(self.generation)
            self.path.unlink()
            self.inspect.return_value = self.nodes
            with self.assertRaisesRegex(RuntimeError, 'stop_unverified'):
                ds.start(self.generation)
            launch.assert_not_called()

    def test_no_launch_before_pid_is_durable(self):
        original = ds.replace_active_payload
        def save(path, marker):
            if 'pid' in marker:
                raise OSError('interrupted')
            original(path, marker)
        with patch.object(subprocess, 'Popen') as launch, patch.object(ds, 'replace_active_payload', side_effect=save):
            with self.assertRaises(OSError):
                ds.start(self.generation)
            launch.return_value.stdin.write.assert_not_called()
            command = launch.call_args.args[0]
        result = subprocess.run(command[:5] + ['true'], input=b'')
        self.assertNotEqual(result.returncode, 0)
        ds.stop(self.generation)
        self.assertFalse(self.path.exists())

    def test_interrupted_start_stops_guard_before_first_container(self):
        self.launch()
        self.inspect.side_effect = [[dict(IDLE, guardStopped=False), IDLE], [IDLE, IDLE]]
        with patch.object(subprocess, 'run') as run, patch.object(ds, '_run'):
            ds.stop(self.generation)
            self.assertEqual(run.call_args.args[0], [*ds.SPARK, 'stop', '--apply', '--parallel'])
        self.assertFalse(self.path.exists())

    def test_stop_removes_only_same_exited_pair_after_checking_both(self):
        self.launch()
        for i, node in enumerate(self.nodes):
            node['id'] = str(i) * 64
        exited = [dict(node, **dict(IDLE, status='exited')) for node in self.nodes]
        with patch.object(subprocess, 'run'), patch.object(ds, '_run') as run:
            for other in (self.nodes[1], dict(exited[1], id='c'*64), dict(exited[1], labels={})):
                self.inspect.side_effect = [self.nodes, [exited[0], other]]
                with self.assertRaises(RuntimeError):
                    ds.stop(self.generation)
                self.assertTrue(self.path.exists())
                self.assertFalse(any(c.args[0].startswith('docker rm') for c in run.call_args_list))
            self.inspect.side_effect = [self.nodes, exited, [IDLE, IDLE]]
            ds.stop(self.generation)
            self.assertEqual([c.args[:2] for c in run.call_args_list[-2:]],
                             [('docker rm ' + '0'*64, None), ('docker rm ' + '1'*64, ds.TARGET)])
            self.assertFalse(self.path.exists())

    def test_unmarked_stop_after_disabling_switch_checks_active_1214_only(self):
        state = self.path.with_name('active.json')
        with patch.dict(os.environ, BUSINESS_DS41F_1214_SWITCH_ENABLED='false',
                        DGX_ACTIVE_MODEL_STATE_PATH=str(state)):
            state.write_text('{"modelProfileId":"other"}')
            ds.verify_unmarked_stop()
            self.inspect.assert_not_called()
            state.write_text(json.dumps({'activeProfileId': ds.DS41F_1214_PROFILE}))
            self.inspect.return_value = [IDLE, self.nodes[1]]
            with self.assertRaisesRegex(RuntimeError, 'stop_unverified'):
                ds.verify_unmarked_stop()
            self.inspect.return_value = [dict(IDLE, closed=False), IDLE]
            ds.verify_unmarked_stop()
            self.assertTrue(ds.runtime_status(self.generation)['apiListenerClosed'])

    def test_pending_marker_survives_interrupted_start_and_failed_stop_proof(self):
        with patch.object(subprocess, 'Popen', side_effect=OSError('failed')), self.assertRaises(OSError):
            ds.start(self.generation)
        self.assertTrue(self.path.exists())
        with patch.object(subprocess, 'run') as run:
            with patch.object(ds.fcntl, 'flock', side_effect=BlockingIOError), patch.object(os, 'killpg') as kill:
                self.inspect.return_value = self.nodes
                with self.assertRaisesRegex(RuntimeError, 'stop_unverified'):
                    ds.stop(self.generation)
                kill.assert_not_called()
                self.assertEqual(run.call_args.args[0][0], 'flock')
                run.reset_mock()
            for leftover in (dict(IDLE, guardStopped=False), dict(IDLE, closed=False), self.nodes[1]):
                self.inspect.return_value = [IDLE, leftover]
                with self.assertRaisesRegex(RuntimeError, 'stop_unverified'):
                    ds.stop(self.generation)
                self.assertTrue(self.path.exists())
            self.inspect.side_effect = [[IDLE, IDLE], subprocess.CalledProcessError(255, 'ssh')]
            with self.assertRaises(subprocess.CalledProcessError):
                ds.stop(self.generation)
            self.assertTrue(self.path.exists())
            self.inspect.side_effect = None
            self.inspect.return_value = [IDLE, IDLE]
            ds.stop(self.generation)
            run.assert_not_called()
            self.assertFalse(self.path.exists())

    def test_rank_skew_is_pending_but_loss_of_first_rank_or_launcher_is_terminal(self):
        self.launch()
        with self.assertRaisesRegex(RuntimeError, 'generation_mismatch'):
            ds.require_running('old', bind=True)
        self.inspect.return_value = [IDLE, IDLE]
        with self.assertRaisesRegex(RuntimeError, 'rank_exited'):
            ds.require_running(self.generation, bind=True)
        self.inspect.return_value = [self.nodes[0], IDLE]
        with patch.object(ds, '_launcher_stopped', return_value=False):
            with self.assertRaisesRegex(ValueError, 'not ready'):
                ds.require_running(self.generation, bind=True)
            self.assertIsNone(ds.runtime_status(self.generation)['failureReason'])
            self.inspect.return_value = [IDLE, IDLE]
            with self.assertRaisesRegex(RuntimeError, 'rank_exited'):
                ds.require_running(self.generation)
        with self.assertRaisesRegex(RuntimeError, 'rank_exited'):
            ds.require_running(self.generation)

    def test_unbound_foreign_container_never_receives_cluster_stop(self):
        self.launch()
        with patch.object(subprocess, 'run') as run:
            for key, value in [('labels', {}), ('image', 'wrong'), ('startedAt', '2026-12-18T09:59:00Z'),
                               ('mounts', []), ('logDriver', 'json-file')]:
                with patch.dict(self.nodes[1], {key: value}), self.assertRaisesRegex(RuntimeError, 'generation_mismatch'):
                    ds.stop(self.generation)
            run.assert_not_called()
            self.assertTrue(self.path.exists())

    def test_descendant_lock_retains_marker_until_retry_without_signalling_reused_pid(self):
        self.launch()
        self.inspect.return_value = [IDLE, IDLE]
        with patch.object(ds.fcntl, 'flock', side_effect=BlockingIOError), \
                patch.object(os, 'getpgid', side_effect=ProcessLookupError), patch.object(os, 'killpg') as kill, \
                patch.object(subprocess, 'run') as run:
            run.return_value.returncode = 1
            self.assertFalse(ds.runtime_status(self.generation)['launcherStopped'])
            with self.assertRaisesRegex(RuntimeError, 'stop_unverified'):
                ds.stop(self.generation)
            kill.assert_not_called()
            self.assertEqual(run.call_args.args[0][0], 'flock')
            self.assertTrue(self.path.exists())
        self.inspect.side_effect = [self.nodes, [IDLE, IDLE]]
        with patch.object(subprocess, 'run') as run, patch.object(ds, '_run'):
            ds.stop(self.generation)
            self.assertEqual(run.call_args.args[0], [*ds.SPARK, 'stop', '--apply', '--parallel'])
            self.assertFalse(self.path.exists())

    def test_remove_by_id_only_after_both_stopped_then_require_absence(self):
        previous = [dict(IDLE, status=status, id=str(i)*64, startedAt='2026-12-18T09:00:00Z')
                    for i, status in enumerate(('exited', 'created'))]
        with patch.object(ds, '_run') as run:
            self.inspect.return_value = [previous[0], self.nodes[1]]
            with self.assertRaisesRegex(RuntimeError, 'stop_unverified'):
                ds.start(self.generation)
            run.assert_not_called()
            self.inspect.return_value = previous
            with self.assertRaisesRegex(RuntimeError, 'stop_unverified'):
                ds.start(self.generation)
            self.assertFalse(self.path.exists())
            run.reset_mock()
            self.inspect.side_effect = [previous, [IDLE, IDLE]]
            self.launch()
            self.assertEqual([c.args[:2] for c in run.call_args_list],
                             [('docker rm ' + '0'*64, None), ('docker rm ' + '1'*64, ds.TARGET)])

    def test_unmarked_stop_requires_both_idle(self):
        self.inspect.return_value = [IDLE, self.nodes[1]]
        with self.assertRaisesRegex(RuntimeError, 'stop_unverified'):
            ds.verify_empty()
        self.inspect.return_value = [IDLE, IDLE]
        ds.verify_empty()

    def test_gpu_process_on_either_node_retains_marker(self):
        self.launch()
        ds.runtime_status(self.generation, bind=True)
        for i in range(2):
            stopped = [IDLE, IDLE]
            stopped[i] = dict(IDLE, gpuReleased=False)
            self.inspect.side_effect = [self.nodes, stopped]
            with patch.object(subprocess, 'run'), patch.object(ds, '_run'), self.assertRaisesRegex(RuntimeError, 'stop_unverified'):
                ds.stop(self.generation)
            self.assertTrue(self.path.exists())


class ObservationTests(unittest.TestCase):
    def test_listener_membership_and_worker_cache_only_for_same_generation(self):
        def output(port):
            raw = json.dumps({'status': 'running', 'pid': 123})
            return raw + '\nsteady\n' + port + '\nnow\n'
        with patch.object(ds, '_worker_cache', None), patch.object(ds, '_run', side_effect=[
                output('owned'), output('closed'), output('other'),
                output('other'), output('closed'), output('owned'), output('closed')]) as run:
            self.assertTrue(ds._steady(ds._observations(worker_key='a')))
            self.assertFalse(ds._steady(ds._observations(worker_key='a')))
            self.assertEqual(run.call_count, 3)
            self.assertFalse(ds._steady(ds._observations(worker_key='b')))
            self.assertTrue(ds._steady(ds._observations(sharing=True)))
            self.assertEqual(run.call_count, 7)

    def test_socket_cgroup_matches_full_docker_id_without_sudo(self):
        cid = 'a' * 64
        script = ds.OBSERVE[ds.OBSERVE.index('listeners='):ds.OBSERVE.index('# Intersect GPU')]
        def inspect(name, rows):
            env = dict(os.environ, name=name, rows=rows)
            return subprocess.run(['bash', '-eu', '-c', 'ss() { echo "$rows"; }\n' + script],
                                  env=env, check=True, capture_output=True, text=True).stdout.strip()
        row = 'LISTEN 0 10 127.0.0.1:8000 0.0.0.0:* cgroup:/system.slice/docker-' + cid + '.scope'
        self.assertNotIn('sudo', script)
        self.assertEqual(inspect(cid, row), 'owned')
        self.assertEqual(inspect('', row), 'other')
        self.assertEqual(inspect(cid, row + '\n' + row.replace(cid, 'b'*64)), 'other')
        self.assertEqual(inspect(cid, row.replace('127.0.0.1', '*')), 'other')
        self.assertEqual(inspect(cid, row.split(' cgroup:')[0]), 'other')

    def test_gpu_filter_uses_owned_pids_without_arguments(self):
        with tempfile.TemporaryDirectory() as folder:
            for command, body in {
                'docker': '''case "$*" in
                    "ps -a"*) ;;
                    "ps "*) echo business ;;
                    "top business -eo pid,comm") printf "PID COMMAND\\n123 vllm\\n456 other\\n" ;;
                    *) exit 1 ;;
                esac''',
                'nvidia-smi': 'printf "123\\n789\\n"',
                'systemctl': 'echo inactive',
                'ss': 'exit 0',
            }.items():
                path = Path(folder) / command
                path.write_text('#!/bin/sh\n' + body + '\n')
                path.chmod(0o755)
            def observe(script, target, runner):
                return subprocess.run(['bash', '-eu', '-c', script], capture_output=True, check=True, text=True,
                                      env={'PATH': folder + os.pathsep + os.environ['PATH']}).stdout
            with patch.object(ds, '_run', side_effect=observe), patch('sys.stderr') as stderr:
                nodes = ds._observations()
                self.assertFalse(ds._gpu_free(nodes))
                self.assertEqual(nodes[0]['gpuProcesses'], ['123 vllm'])
                stderr.write.assert_any_call('123 vllm')
                (Path(folder) / 'nvidia-smi').write_text('#!/bin/sh\necho 789\n')
                self.assertTrue(ds._gpu_free(ds._observations()))

    def test_failed_guard_is_stopped_and_gpu_processes_are_independent_of_docker(self):
        def output(gpu):
            return '{"status":"absent","pid":0}\nfailed\nclosed\n' + (gpu + '\n' if gpu else '') + '2026-12-18T10:00:00Z\n'
        with patch.object(ds, '_run', side_effect=[output(''), output('123 vllm')]) as run:
            nodes = ds._observations()
            self.assertTrue(ds._clear(nodes))
            self.assertEqual([n['gpuReleased'] for n in nodes], [True, False])
            self.assertEqual([call.args[1] for call in run.call_args_list], [None, ds.TARGET])
            self.assertIn('nvidia-smi --query-compute-apps=pid', ds.OBSERVE)
