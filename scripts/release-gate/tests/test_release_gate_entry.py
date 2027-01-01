import contextlib
import dataclasses
import fcntl
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[3]
SOURCE = ROOT / 'scripts/release-gate/pi5/release_gate_entry.py'
spec = importlib.util.spec_from_file_location('release_gate_entry', SOURCE)
entry = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = entry
spec.loader.exec_module(entry)

SHA = 'a' * 40
REQUEST = b'{"schemaVersion":1,"command":"status"}'
HEALTHY = {'status': 'ok', 'checks': {'database': {'status': 'ok'}}}


def unit(run_id='20270101-000000-abcdef', active='active', sub='exited', result='success'):
    return (f'Result={result}\nId=raspi-standard-release-{run_id}.service\n'
            f'ActiveState={active}\nSubState={sub}\n')


class Response:
    def __init__(self, status, body):
        self.status, self.body = status, body

    def read(self, amount=None):
        return self.body


class Connection:
    def __init__(self, status=200, body=HEALTHY):
        self.response = Response(status, json.dumps(body).encode())

    def request(self, method, path, headers=None):
        pass

    def getresponse(self):
        return self.response

    def close(self):
        pass


class ReleaseGateEntryTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        self.lock, self.table = root / 'lock', root / 'locks'
        self.lock.touch()
        self.table.write_text('')
        self.image = (0, SHA.encode() + b'\n')
        self.units = ''
        self.returncode = 0
        self.sources = entry.Sources(lock=self.lock, lock_table=self.table, run=self.run_command, connect=Connection)

    def run_command(self, argv, **kwargs):
        self.assertEqual((kwargs['env'], kwargs['timeout']), ({'LC_ALL': 'C'}, 5))
        self.assertNotIn('shell', kwargs)
        if argv == entry.IMAGE_SHA_COMMAND:
            return subprocess.CompletedProcess(argv, self.image[0], self.image[1], b'')
        self.assertEqual(argv[0], '/usr/bin/systemctl')
        return subprocess.CompletedProcess(argv, self.returncode, self.units.encode(), b'')

    def lock_line(self, waiting=False, offset=0, kind='FLOCK'):
        info = self.lock.stat()
        arrow = '-> ' if waiting else ''
        return (f'1: {arrow}{kind}  ADVISORY  WRITE 10 {os.major(info.st_dev):02x}:'
                f'{os.minor(info.st_dev):02x}:{info.st_ino + offset} 0 EOF\n')

    def call(self, data=REQUEST, argv=(), environ=None, sources=None, close=True, timeout=5):
        read, write = os.pipe()
        os.write(write, data)
        if close:
            os.close(write)
        output = io.StringIO()
        try:
            with contextlib.redirect_stdout(output):
                code = entry.main(list(argv), environ or {}, sources or self.sources, read, timeout)
        finally:
            os.close(read)
            if not close:
                os.close(write)
        self.assertEqual(output.getvalue().count('\n'), 1)
        return code, json.loads(output.getvalue())

    def status(self):
        code, reply = self.call()
        self.assertEqual(code, 0)
        return reply

    def test_rejected_requests(self):
        cases = [
            ('command_not_allowed', {'environ': {'SSH_ORIGINAL_COMMAND': 'sh'}}),
            ('command_not_allowed', {'argv': ['--help']}),
            ('command_not_allowed', {'data': b'{"schemaVersion":1,"command":"start"}'}),
            ('invalid_request', {'data': b'{"schemaVersion":1,"command":"status","x":1}'}),
            ('invalid_request', {'data': b'{"schemaVersion":1,"command":"x","command":"status"}'}),
            ('unsupported_version', {'data': b'{"schemaVersion":true,"command":"status"}'}),
            ('unsupported_version', {'data': b'{"schemaVersion":1.0,"command":"status"}'}),
            ('request_too_large', {'data': REQUEST + b' ' * 4096}),
            ('request_timeout', {'close': False, 'timeout': 0.05}),
            ('invalid_request', {'data': b'{secret'}),
            ('invalid_request', {'data': b'[1]'}),
            ('invalid_request', {'data': REQUEST.decode().encode('utf-16')}),
        ]
        for expected, options in cases:
            with self.subTest(expected=expected, options=options):
                self.assertEqual(self.call(**options), (2, {'schemaVersion': 1, 'error': expected}))

    def test_status_reads_all_materials(self):
        reply = self.status()
        self.assertRegex(reply.pop('observedAt'), r'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$')
        self.assertEqual(reply, {'schemaVersion': 1, 'deploying': False, 'imageSha': SHA,
                                 'lastRetainedRun': None, 'health': 'ok'})

    def test_deploying_combinations(self):
        running, done = unit(active='active', sub='running'), unit()
        for units, returncode, table, expected in (
                (done, 0, '', False), (running, 0, '', True), (done, 0, 'held', True),
                (done, 0, 'waiting', True), (done, 0, 'other', False), (done, 0, 'posix', False),
                (done, 1, '', None), (done, 1, 'held', True), (running, 0, 'broken', True),
                (done, 0, 'broken', None), ('Id=other.service\n', 0, '', None),
                ('Id=raspi-standard-release-20270101-000000-abcdef.service\n', 0, '', None)):
            with self.subTest(units=units, returncode=returncode, table=table):
                self.units, self.returncode = units, returncode
                self.table.write_text({'': '', 'held': self.lock_line(), 'waiting': self.lock_line(waiting=True),
                                       'other': self.lock_line(offset=1), 'posix': self.lock_line(kind='POSIX'),
                                       'broken': 'broken\n'}[table])
                self.assertIs(self.status()['deploying'], expected)

    def test_missing_or_symlinked_lock_is_unknown(self):
        self.lock.unlink()
        self.assertIsNone(self.status()['deploying'])
        self.lock.symlink_to(self.table)
        self.assertIsNone(self.status()['deploying'])

    def test_real_lock_is_observed_without_taking_it(self):
        sources = dataclasses.replace(self.sources, lock_table=Path('/proc/locks'))
        holder = subprocess.Popen(
            [sys.executable, '-c', 'import fcntl,sys\nf=open(sys.argv[1]); fcntl.flock(f,fcntl.LOCK_EX)\n'
             'print(flush=True); sys.stdin.read()', str(self.lock)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        with holder:
            holder.stdout.readline()
            self.assertIs(entry.lock_held(sources), True)
            holder.stdin.close()
        self.assertIs(entry.lock_held(sources), False)
        with mock.patch.object(fcntl, 'flock', side_effect=AssertionError), \
                mock.patch.object(fcntl, 'lockf', side_effect=AssertionError):
            self.assertIs(self.call(sources=sources)[1]['deploying'], False)
        # Another process can take the lock non-blocking while the table is being read.
        original = entry.read_file

        def take_while_reading(path):
            with self.lock.open() as stream:
                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return original(path)

        with mock.patch.object(entry, 'read_file', take_while_reading):
            self.assertIs(entry.lock_held(sources), False)

    def test_last_retained_run_is_newest_remaining_unit(self):
        for options, expected in (({'sub': 'running'}, 'running'), ({}, 'succeeded'),
                                  ({'active': 'failed', 'sub': 'failed', 'result': 'exit-code'}, 'failed'),
                                  ({'result': 'signal'}, 'failed'),
                                  ({'active': 'inactive', 'sub': 'dead'}, 'unknown')):
            with self.subTest(expected=expected):
                self.units = unit('20270102-000000-abcdef', **options) + '\n' + unit()
                self.assertEqual(self.status()['lastRetainedRun'], {'runId': '20270102-000000-abcdef', 'state': expected})

    def test_run_that_left_no_unit_is_not_reported(self):
        # A newer release without --detach succeeded: its unit is gone, only the older failure remains.
        self.units = unit(active='failed', sub='failed', result='exit-code')
        reply = self.status()
        self.assertNotIn('lastRun', reply)
        self.assertEqual(reply['lastRetainedRun'], {'runId': '20270101-000000-abcdef', 'state': 'failed'})
        self.assertEqual(reply['imageSha'], SHA)

    def test_unreadable_version_is_null(self):
        for image in ((1, b''), (1, SHA.encode()), (0, b'secret\n'), (0, b'\xff'), (0, SHA.encode() + b'\n\n')):
            with self.subTest(image=image):
                self.image = image
                self.assertIsNone(self.status()['imageSha'])

    def test_copied_values_match_the_release_scripts(self):
        release = (ROOT / 'scripts/deploy/standard-ansible-release.py').read_text()
        self.assertIn('UNIT_PREFIX = "raspi-standard-release-"\n', release)
        self.assertIn(f'RUN_ID = re.compile(r"^{entry.RUN_ID_PATTERN}$")', release)
        self.assertIn('REMOTE_ROOT = Path("/opt/RaspberryPiSystem_002")\n', release)
        self.assertIn('exec 9>>logs/deploy/fleet-release-state.lock', release)
        self.assertEqual(str(entry.Sources().lock),
                         '/opt/RaspberryPiSystem_002/logs/deploy/fleet-release-state.lock')

    def test_health_failures_are_ng(self):
        def broken():
            raise OSError('secret path')

        for connect in (broken, lambda: Connection(302), lambda: Connection(body=[]),
                        lambda: Connection(body={'status': 'ok', 'checks': {'database': {'status': 'error'}}})):
            sources = dataclasses.replace(self.sources, connect=connect)
            self.assertEqual(self.call(sources=sources)[1]['health'], 'ng')

    def test_unexpected_exception_text_is_not_printed(self):
        def broken(*args, **kwargs):
            raise RuntimeError('secret path')

        reply = self.call(sources=dataclasses.replace(self.sources, run=broken))
        self.assertEqual(reply, (2, {'schemaVersion': 1, 'error': 'internal_error'}))

    def test_isolated_script_refuses_arguments(self):
        result = subprocess.run([sys.executable, '-I', str(SOURCE), 'x'], capture_output=True, env={}, timeout=10)
        self.assertEqual((result.returncode, result.stderr), (2, b''))
        self.assertIn(b'command_not_allowed', result.stdout)


if __name__ == '__main__':
    unittest.main()
