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

ROOT = Path(__file__).resolve().parents[3]
SOURCE = ROOT / 'scripts/release-gate/pi5/start_release.py'
spec = importlib.util.spec_from_file_location('start_release', SOURCE)
helper = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = helper
spec.loader.exec_module(helper)
entry = helper.entry

SHA, OLD = 'a' * 40, 'b' * 40
RUN_ID = '20270102-000000-abcdef'
START = json.dumps({'schemaVersion': 1, 'command': 'start', 'sha': SHA}).encode()


def check(name, conclusion='success', number=1, status='completed', app='github-actions'):
    return {'id': number, 'name': name, 'status': status, 'conclusion': conclusion, 'app': {'slug': app}}


PASSED = [check('ci-required', number=1), check('codeql', number=2), check('gitleaks', number=3),
          check('torque-release-required', 'skipped', 4)]


def call(function, data, *args):
    read, write = os.pipe()
    os.write(write, data)
    os.close(write)
    output = io.StringIO()
    try:
        with contextlib.redirect_stdout(output):
            code = function(read, *args)
    finally:
        os.close(read)
    return code, json.loads(output.getvalue())


class StartReleaseTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = root = Path(directory.name)
        self.config = root / 'release.json'
        self.write_config(limit='server:kiosk', checkout=str(root), user='deploy')
        (root / 'fleet').touch()
        (root / 'locks').write_text('')
        self.retention = root / 'retention.json'
        self.current(OLD)
        self.runs, self.statuses = list(PASSED), []
        self.units, self.git = '', {}
        self.launched = (0, json.dumps({'runId': RUN_ID, 'detached': True}) + '\nsecret\n')
        self.calls = []
        sources = entry.Sources(lock=root / 'fleet', lock_table=root / 'locks', run=self.run_command)
        self.host = helper.Host(config=self.config, stop=root / 'stop', guard=root / 'guard',
                                log=root / 'log/start.log', retention=self.retention, owner=os.getuid(),
                                sources=sources, run=self.run_command, fetch=self.fetch)

    def write_config(self, **value):
        self.config.write_text(json.dumps(value))
        self.config.chmod(0o644)

    def current(self, sha):
        self.retention.write_text(json.dumps({'current': {'api': {'releaseSha': sha}, 'web': {'releaseSha': sha}}}))

    def fetch(self, url):
        self.assertTrue(url.startswith(f'{helper.API}/{SHA}/'))
        page = int(url.rsplit('=', 1)[1])
        if '/statuses?' in url:
            return self.statuses
        return {'total_count': len(self.runs), 'check_runs': self.runs[(page - 1) * 100:page * 100]}

    def run_command(self, argv, **kwargs):
        if argv[0] == '/usr/bin/systemctl':
            return subprocess.CompletedProcess(argv, 0, self.units.encode(), b'')
        self.assertEqual(argv[:4], ['/usr/sbin/runuser', '-u', 'deploy', '--'])
        self.assertEqual(kwargs['cwd'], str(self.root))
        self.assertEqual(kwargs['env'], {
            'HOME': '/home/deploy', 'USER': 'deploy', 'LOGNAME': 'deploy', 'LANG': 'C.UTF-8',
            'PATH': '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'})
        command = argv[4:]
        self.calls.append(command)
        if command[0] == '/bin/bash':
            os.write(kwargs['stdout'].fileno(), self.launched[1].encode())
            return subprocess.CompletedProcess(argv, self.launched[0])
        code, output = self.git.get(command[1], (0, SHA + '\n' if command[1] == 'rev-parse' else ''))
        return subprocess.CompletedProcess(argv, code, output.encode(), b'')

    def start(self, data=None, argv=()):
        return call(lambda fd: helper.main(list(argv), self.host, fd),
                    json.dumps({'sha': SHA}).encode() if data is None else data)

    def refused(self, expected):
        self.assertEqual(self.start(), (2, {'schemaVersion': 1, 'error': expected}))
        self.assertIn(expected, entry.START_ERRORS)
        self.assertFalse([command for command in self.calls if command[0] == '/bin/bash'])

    def test_starts_the_normal_release_only(self):
        self.assertEqual(self.start(), (0, {'schemaVersion': 1, 'started': True, 'runId': RUN_ID}))
        self.assertEqual(self.calls, [
            ['/usr/bin/git', 'fetch', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main'],
            ['/usr/bin/git', 'rev-parse', '--verify', 'refs/remotes/origin/main'],
            ['/usr/bin/git', 'merge-base', '--is-ancestor', OLD, SHA],
            ['/usr/bin/git', 'status', '--porcelain'],
            ['/usr/bin/git', 'checkout', '--detach', SHA],
            ['/bin/bash', 'scripts/update-all-clients.sh', 'main', 'infrastructure/ansible/inventory.yml',
             '--limit', 'server:kiosk', '--detach']])
        self.assertIn('secret', self.host.log.read_text())
        self.assertEqual(self.host.log.stat().st_mode & 0o777, 0o600)

    def test_stop_mark(self):
        self.host.stop.touch()
        self.refused('stopped')
        self.host = dataclasses.replace(self.host, stop=self.config / 'stop')  # cannot be checked
        self.refused('stopped')

    def test_bad_config(self):
        good = {'limit': 'server', 'checkout': str(self.root), 'user': 'deploy'}
        for change in ({'limit': '-e'}, {'limit': '@file'}, {'limit': 'a b'}, {'limit': ''}, {'limit': 1},
                       {'user': 'root'}, {'user': '-x'}, {'checkout': 'relative'}, {'extra': 1}):
            with self.subTest(change=change):
                self.write_config(**{**good, **change})
                self.refused('bad_config')
        self.write_config(**good)
        self.config.chmod(0o666)
        self.refused('bad_config')
        self.config.chmod(0o644)
        self.host = dataclasses.replace(self.host, owner=os.getuid() + 1)
        self.refused('bad_config')
        self.config.unlink()
        self.refused('bad_config')

    def test_bad_request(self):
        for data in (b'', b'x', b'[]', b'{"sha":1}', b'{"sha":"main"}',
                     json.dumps({'sha': SHA, 'limit': 'all'}).encode()):
            with self.subTest(data=data):
                self.assertEqual(self.start(data)[1]['error'], 'invalid_request')
        self.assertEqual(self.start(argv=['--limit'])[1]['error'], 'invalid_request')
        self.assertEqual(self.calls, [])

    def test_only_one_start_at_a_time(self):
        with self.host.guard.open('w') as holder:
            fcntl.flock(holder, fcntl.LOCK_EX)
            self.refused('busy')

    def test_running_or_unknown_release(self):
        self.units = (f'Result=success\nId=raspi-standard-release-{RUN_ID}.service\n'
                      'ActiveState=active\nSubState=running\n')
        self.refused('release_running')
        self.units = 'broken'
        self.refused('release_unknown')
        self.units = ''
        (self.root / 'locks').write_text('broken\n')
        self.refused('release_unknown')
        info = (self.root / 'fleet').stat()
        (self.root / 'locks').write_text(f'1: FLOCK  ADVISORY  WRITE 10 {os.major(info.st_dev):02x}:'
                                         f'{os.minor(info.st_dev):02x}:{info.st_ino} 0 EOF\n')
        self.refused('release_running')

    def test_git_refusals(self):
        for step, reply, expected in (('fetch', (1, ''), 'fetch_failed'), ('rev-parse', (0, OLD), 'not_main_tip'),
                                      ('merge-base', (1, ''), 'not_forward'), ('merge-base', (128, ''), 'not_forward'),
                                      ('status', (0, ' M x\n'), 'dirty_checkout'), ('status', (1, ''), 'dirty_checkout'),
                                      ('checkout', (1, ''), 'checkout_failed')):
            with self.subTest(step=step, reply=reply):
                self.git = {step: reply}
                self.refused(expected)

    def test_same_or_unknown_current_version(self):
        self.current(SHA)
        self.refused('not_forward')
        self.retention.unlink()
        self.refused('current_unknown')

    def test_checks(self):
        for runs, statuses, expected in (
                ([item for item in PASSED if item['name'] != 'codeql'], [], 'checks_not_passed'),
                ([*PASSED, check('ci-required', 'failure', 9)], [], 'checks_not_passed'),
                ([*PASSED, check('gitleaks', None, 9, 'in_progress')], [], 'checks_not_passed'),
                ([*PASSED, check('codeql', 'skipped', 9)], [], 'checks_not_passed'),
                ([*PASSED, check('codeql', 'failure', 9, app='other')], [], 'checks_not_passed'),
                (PASSED, [{'id': 1, 'context': 'deploy-impact', 'state': 'pending'}], 'checks_not_passed'),
                ([check('ci-required', 'failure', 0), *PASSED], [], None),
                ([check(f'n{i}', number=100 + i) for i in range(100)] + PASSED, [], None),
                (PASSED, {'message': 'rate limit'}, 'checks_unreadable')):
            with self.subTest(expected=expected, count=len(runs)):
                self.runs, self.statuses = runs, statuses
                if expected:
                    self.refused(expected)
                else:
                    self.assertEqual(self.start()[0], 0)
                    self.calls.clear()

        def broken(url):
            raise OSError('secret')

        for fetch in (broken, lambda url: {'total_count': 2, 'check_runs': []}):
            self.host = dataclasses.replace(self.host, fetch=fetch)
            self.refused('checks_unreadable')

    def test_launcher_failures(self):
        line = json.dumps({'runId': RUN_ID, 'detached': True})
        for launched, expected in (((1, 'secret'), 'start_failed'), ((1, line), 'start_unknown'),
                                   ((0, 'secret'), 'start_unknown')):
            with self.subTest(expected=expected):
                self.launched = launched
                self.assertEqual(self.start(), (2, {'schemaVersion': 1, 'error': expected}))

    def entry_call(self, data=START, argv=('release',), reply=(0, b''), environ=None):
        def run(command, **kwargs):
            self.assertEqual(command, ['/usr/bin/sudo', '-n', '/usr/bin/python3', '-I',
                                       '/usr/local/lib/release-gate/start_release.py'])
            self.assertEqual((json.loads(kwargs['input']), kwargs['env'], kwargs['timeout']),
                             ({'sha': SHA}, {'LC_ALL': 'C'}, 840))
            self.calls.append(command)
            return subprocess.CompletedProcess(command, reply[0], reply[1], b'secret')

        sources = entry.Sources(run=run)
        return call(lambda fd: entry.main(list(argv), environ or {}, sources, fd), data)

    def test_entry_relays_only_the_fixed_replies(self):
        started = {'schemaVersion': 1, 'started': True, 'runId': RUN_ID}
        self.assertEqual(self.entry_call(reply=(0, json.dumps(started).encode())), (0, started))
        refusal = {'schemaVersion': 1, 'error': 'stopped'}
        self.assertEqual(self.entry_call(reply=(2, json.dumps(refusal).encode())), (2, refusal))
        for reply in ((1, b''), (0, b'secret'), (0, b'[]'), (2, b'{"schemaVersion":1,"error":"secret"}'),
                      (0, json.dumps({**started, 'x': 1}).encode())):
            with self.subTest(reply=reply):
                self.assertEqual(self.entry_call(reply=reply)[1]['error'], 'start_unknown')

    def test_entry_refuses_start(self):
        extra = json.dumps({'schemaVersion': 1, 'command': 'start', 'sha': SHA, 'limit': 'all'}).encode()
        for options, expected in (
                ({'argv': ()}, 'invalid_request'),
                ({'argv': (), 'data': b'{"schemaVersion":1,"command":"start"}'}, 'command_not_allowed'),
                ({'argv': ('release', 'x')}, 'command_not_allowed'),
                ({'environ': {'SSH_ORIGINAL_COMMAND': 'release'}}, 'command_not_allowed'),
                ({'data': extra}, 'invalid_request'),
                ({'data': START.replace(SHA.encode(), b'main')}, 'invalid_request')):
            with self.subTest(options=options):
                self.assertEqual(self.entry_call(**options), (2, {'schemaVersion': 1, 'error': expected}))
        self.assertEqual(self.calls, [])

    def test_isolated_script_loads_its_siblings(self):
        result = subprocess.run([sys.executable, '-I', '-B', str(SOURCE), 'x'], capture_output=True, env={},
                                stdin=subprocess.DEVNULL, timeout=10)
        self.assertEqual((result.returncode, result.stderr), (2, b''))
        self.assertIn(b'invalid_request', result.stdout)


if __name__ == '__main__':
    unittest.main()
