import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


def load(name, relative):
    spec = importlib.util.spec_from_file_location(name, ROOT / relative)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


reader = load('read_pi5_status', 'pc/read_pi5_status.py')
entry = load('release_gate_entry_contract', 'pi5/release_gate_entry.py')

STATUS = {'schemaVersion': 1, 'observedAt': '2027-01-01T00:00:00Z', 'deploying': None,
          'checkoutSha': 'a' * 40, 'imageSha': None,
          'lastRun': {'runId': '20270101-000000-abcdef', 'state': 'failed'}, 'health': 'ng'}


def replying(output, code=0):
    return [sys.executable, '-c',
            f'import sys; sys.stdin.read(); sys.stdout.write({output!r}); sys.exit({code})']


class ReadPi5StatusTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.output = Path(directory.name) / 'status.json'

    def read(self, command, timeout=5):
        code = reader.main(['--output', str(self.output)], command, timeout)
        document = json.loads(self.output.read_text())
        self.assertRegex(document.pop('readAt'), r'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$')
        self.assertEqual(stat.S_IMODE(self.output.stat().st_mode), 0o644)
        self.assertEqual(os.listdir(self.output.parent), ['status.json'])
        return code, document

    def test_failure_replaces_previous_ok(self):
        self.assertEqual(self.read(replying(json.dumps(STATUS))),
                         (0, {'schemaVersion': 1, 'ok': True, 'status': STATUS}))
        refusal = json.dumps({'schemaVersion': 1, 'error': 'invalid_request'})
        for error, command, timeout in (
                ('unreachable', replying('', 255), 5), ('unreachable', ['/nonexistent'], 5),
                ('timeout', [sys.executable, '-c', 'import time; time.sleep(30)'], 0.2),
                ('refused', replying(refusal, 2), 5), ('invalid_response', replying(refusal, 0), 5),
                ('invalid_response', replying(json.dumps(STATUS), 1), 5),
                ('invalid_response', replying(json.dumps(STATUS) + ' ' * reader.MAX_OUTPUT), 5)):
            with self.subTest(error=error, command=command[-1][:80]):
                self.read(replying(json.dumps(STATUS)))
                self.assertEqual(self.read(command, timeout), (1, {'schemaVersion': 1, 'ok': False, 'error': error}))

    def test_strict_status_validation(self):
        changes = [{'extra': 1}, {'schemaVersion': True}, {'observedAt': 'now'}, {'deploying': 0},
                   {'checkoutSha': 'A' * 40}, {'imageSha': 'a' * 39}, {'health': 'unknown'},
                   {'lastRun': {'runId': 'x', 'state': 'failed'}},
                   {'lastRun': {'runId': '20270101-000000-abcdef', 'state': 'x'}},
                   {'lastRun': {**STATUS['lastRun'], 'log': 'x'}}]
        invalid = [json.dumps({**STATUS, **change}) for change in changes]
        invalid.append(json.dumps({key: value for key, value in STATUS.items() if key != 'health'}))
        invalid.append(json.dumps(STATUS)[:-1] + ',"health":"ok"}')
        invalid.extend(['[]', 'not json'])
        for output in invalid:
            with self.subTest(output=output), self.assertRaisesRegex(reader.ReadFailed, 'invalid_response'):
                reader.parse_reply(0, output.encode())

    def test_request_and_shared_shapes_match_entry(self):
        entry.check_request(reader.REQUEST)
        for name in ('SHA_PATTERN', 'RUN_ID_PATTERN', 'TIMESTAMP_FORMAT', 'RUN_STATES',
                     'HEALTH_VALUES', 'ERROR_CODES'):
            self.assertEqual(getattr(reader, name), getattr(entry, name), name)

    def test_real_entry_output_passes_validation(self):
        missing = self.output.parent / 'missing'

        def run(argv, **kwargs):
            unit = (b'Id=raspi-standard-release-20270101-000000-abcdef.service\n'
                    b'ActiveState=active\nSubState=running\nResult=success\n')
            return subprocess.CompletedProcess(argv, 0, unit, b'')

        def connect():
            raise OSError

        sources = entry.Sources(lock=missing, lock_table=missing, head=missing,
                                run=run, connect=connect)
        status = entry.collect_status(sources)
        self.assertEqual(reader.parse_reply(0, json.dumps(status).encode()), status)
        self.assertEqual(set(status), reader.STATUS_KEYS)

    def test_unwritable_output_fails_and_relative_path_is_rejected(self):
        self.output = self.output.parent / 'missing' / 'status.json'
        self.assertEqual(reader.main(['--output', str(self.output)], replying(json.dumps(STATUS))), 1)
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            reader.main(['--output', 'status.json'])


if __name__ == '__main__':
    unittest.main()
