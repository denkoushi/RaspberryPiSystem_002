import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import business_ds41f_1214 as ds
from model_profiles import load_model_profile_manifest


class PreparedTests(unittest.TestCase):
    def test_verified_shards_and_rank_agreement_without_weight_hashing(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            config = root / ds.CONFIG
            config.parent.mkdir(parents=True)
            config.write_text(json.dumps(dict(shape='tp2-direct', image='spark-ds41f:1214',
                docker_run_args=['--network=host', '--gpus=all'],
                serve_args=['/models', '--served-model-name', ds.SERVED, '--host', '0.0.0.0',
                            '--port', '8000', '--enable-prefix-caching', '--mm-processor-cache-gb', '0'])))
            guard = root / 'scripts/memguard-start.sh'
            guard.parent.mkdir()
            guard.write_text('patched')
            cache = root / 'cache/spark-ds41f/engram-264-v1'
            cache.mkdir(parents=True)
            (cache / 'static').write_bytes(b'data')
            snapshot = root / 'models--deepseek-ai--DeepSeek-V4.1-Flash-1214/snapshots' / ds.REVISION
            snapshot.mkdir(parents=True)
            (snapshot / 'config.json').write_text('{}')
            weights = {f'model-{i:05d}-of-00048.safetensors': f'{i:064x}' for i in range(17, 43)}
            for name in weights:
                (snapshot / name).write_text('fixture')
            (snapshot / 'model.safetensors.index.json').write_text(json.dumps({'weight_map': dict(enumerate(weights))}))
            marker = root / 'verified.json'
            data = dict(snapshot=str(snapshot), weights=weights, imageId='sha256:' + 'a' * 64,
                        kitRevision='abcdef', engram={'static': 4},
                        configSha256=hashlib.sha256(config.read_bytes()).hexdigest(),
                        memguardSha256=hashlib.sha256(guard.read_bytes()).hexdigest())
            marker.write_text(json.dumps(data))
            (root / 'bin').mkdir()
            for name, command in [('git', 'if [ "$1" = rev-parse ]; then echo abcdef; fi'),
                                  ('spark', 'exit 1'), ('docker', 'echo ' + data['imageId']), ('mountpoint', 'exit 0')]:
                path = root / 'bin' / name
                path.write_text('#!/bin/sh\n' + command + '\n')
                path.chmod(0o755)
            def local(script, target, runner):
                script = script.replace('/usr/local/sbin/spark-ds41f-memguard', 'bin/spark').replace(
                    '/srv/dgx/private-personal/comfyui/data/models/llm-serving/ds41f-cache-moved/engram-264-v1', str(cache))
                out = subprocess.run(['bash', '-eu', '-c', script], check=True, text=True, capture_output=True,
                                     env={**os.environ, 'PATH': str(root / 'bin') + os.pathsep + os.environ['PATH']})
                node = json.loads(out.stdout)
                if target and mismatch:
                    node['weightsRevision'] = 'different'
                return json.dumps(node)
            mismatch = False
            profile = load_model_profile_manifest(ROOT / 'model-registry.examples' / ds.DS41F_1214_PROFILE / 'manifest.json')
            with patch.object(ds, 'KIT', str(root)), patch.object(ds, 'PREPARED', str(marker)), \
                    patch.object(ds, '_run', side_effect=local), patch.object(ds, '_observations', return_value=[IDLE, IDLE]), \
                    patch.dict(os.environ, BLUE_REMOTE_WORKER_MARKER_PATH=str(root / 'worker')):
                assets = ds.check_prepared(profile)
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
                (snapshot / next(iter(weights))).unlink()
                with self.assertRaisesRegex(RuntimeError, ds.UNPREPARED):
                    ds.check_prepared(profile)


IDLE = dict(running=False, closed=True, guardStopped=True, now='2026-12-18T10:00:00Z')


class RuntimeTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / 'worker.json'
        self.assets = dict(weightsRevision='sha256:weights', imageId='sha256:image', snapshots=['/a', '/b'],
                           prefixCaching=True, mmProcessorCacheGiB=0, requestResponseLogging=False, host='0.0.0.0')
        self.generation = 'a' * 32
        env = patch.dict(os.environ, BLUE_REMOTE_WORKER_MARKER_PATH=str(self.path),
                         BLUE_MODEL_PROFILE_ID=ds.DS41F_1214_PROFILE, BLUE_SERVER_ADAPTER=ds.ADAPTER,
                         DGX_DS41F_1214_ASSETS=ds.asset_digest(self.assets))
        env.start()
        self.addCleanup(env.stop)
        self.nodes = [dict(running=True, closed=i == 1, guardStopped=False, id=f'id{i}',
                           startedAt='2026-12-18T10:00:01Z', image=self.assets['imageId'], logDriver='json-file',
                           mounts=[dict(Source=path, Destination='/models', RW=False),
                                   dict(Source='/kit/cache', Destination='/cache', RW=True)])
                      for i, path in enumerate(self.assets['snapshots'])]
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
            self.assertEqual(launch.call_args.args[0], [*ds.SPARK, 'start', '--apply', '--replace'])
            self.assertTrue(launch.call_args.kwargs['start_new_session'])
        self.inspect.return_value = self.nodes

    def test_bind_both_ranks_and_collect_unverified_isolation_only(self):
        self.launch()
        result = ds.runtime_status(self.generation, bind=True)
        self.assertEqual([r['rank'] for r in result['ranks']], [0, 1])
        self.assertNotIn('privateSharing', result)
        evidence = result['privateSharingEvidence']
        self.assertFalse(evidence['isolationVerified'])
        self.assertEqual(evidence['logDriver'], 'json-file')
        self.assertEqual(evidence['host'], '0.0.0.0')
        self.assertTrue(evidence['ranks'][1]['mounts'][1]['RW'])
        self.assertEqual(json.loads(self.path.read_text())['ranks'][1][0], 'id1')

    def test_no_rebinding_after_restart_or_wrong_generation(self):
        self.launch()
        with self.assertRaisesRegex(RuntimeError, 'generation_mismatch'):
            ds.runtime_status('old')
        ds.runtime_status(self.generation, bind=True)
        for key, value in (('id', 'replacement'), ('startedAt', '2026-12-18T10:01:01Z'), ('image', 'wrong')):
            with patch.dict(self.nodes[1], {key: value}), self.assertRaisesRegex(RuntimeError, 'generation_mismatch'):
                ds.runtime_status(self.generation, bind=True)
        self.inspect.return_value = [self.nodes[0], IDLE]
        self.assertEqual(ds.runtime_status(self.generation)['failureReason'], 'business_rank_state_inconsistent')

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

    def test_pending_marker_survives_interrupted_start_and_failed_stop_proof(self):
        with patch.object(subprocess, 'Popen', side_effect=OSError('failed')), self.assertRaises(OSError):
            ds.start(self.generation)
        self.assertTrue(self.path.exists())
        with patch.object(subprocess, 'run') as run:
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
            self.assertEqual(run.call_args.args[0], [*ds.SPARK, 'stop', '--apply'])
            self.assertFalse(self.path.exists())
