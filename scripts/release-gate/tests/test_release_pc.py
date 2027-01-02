import contextlib
import fcntl
import importlib.util
import io
import json
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
import pwd
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]


def load(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / 'pc' / f'{name}.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


gate, call, release = load('verify_gate'), load('release_call'), load('release')
SHA = 'a' * 40
REQUEST = json.dumps({'schemaVersion': 1, 'sha': SHA}).encode()
RUN = '20270102-000000-abcdef'
RUNNING = 'b' * 40


def quiet(function, *args, **kwargs):
    output = io.StringIO()
    with contextlib.redirect_stdout(output), contextlib.redirect_stderr(io.StringIO()):
        code = function(*args, **kwargs)
    return code, output.getvalue()


def replying(value, code=0):
    return [sys.executable, '-c',
            f'import sys; sys.stdin.read(); sys.stdout.write({json.dumps(value)!r}); sys.exit({code})']


class Base(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.tmp = Path(directory.name)
        self.results = self.tmp / 'results'
        self.results.mkdir()


class VerifyGateTest(Base):
    def run_gate(self, raw=REQUEST, argv=(), env={}, tip=SHA, fail=()):
        self.commands = []

        def command(argv, timeout):
            self.commands.append(argv)
            if argv[0] == 'bash' and 'up' in argv:
                state = self.tmp / 'sites/19/state.json'
                state.write_text(json.dumps({'sha': SHA, 'startedAt': 'now'}))
            if any(word in argv for word in fail):
                raise gate.GateError('step_failed(1)')

        def install(git, sha, base):
            (base / 'sites/19/bin').mkdir(parents=True, exist_ok=True)
            return base / 'sites/19/bin'

        with mock.patch.object(gate, 'command', command), mock.patch.object(gate, 'install_scripts', install), \
                mock.patch.object(gate, 'output', lambda argv: tip.encode()):
            return quiet(gate.main, list(argv), env, raw, self.tmp, self.results)

    def result(self):
        return json.loads((self.results / f'{SHA}.json').read_text())

    def test_passes_with_site_command_forms(self):
        self.assertEqual(self.run_gate()[0], 0)
        self.assertTrue(self.result()['passed'])
        prefix = ['bash', str(self.tmp / 'sites/19/bin/remote.sh'), '--site', '19']
        remote = [c[4:] for c in self.commands if c[:4] == prefix]
        self.assertEqual(remote, [['up', SHA, 'release-gate aaaaaaa'], ['run', 'scenarios/three-screens.mjs'],
                                  ['run', 'scenarios/offline-recovery.mjs'], ['run', 'scenarios/two-terminals.mjs'],
                                  ['status'], ['down']])

    def test_failures_are_recorded_and_site_is_stopped(self):
        for word in ('up', 'scenarios/two-terminals.mjs', 'status', 'down'):
            with self.subTest(word):
                self.assertEqual(self.run_gate(fail=(word,))[0], 1)
                self.assertFalse(self.result()['passed'])
                self.assertEqual(self.commands[-1][-1], 'down')

    def test_refusals(self):
        for raw, argv, env in ((b'x', (), {}), (b'{"schemaVersion":1,"sha":"main"}', (), {}),
                               (REQUEST[:-1] + b',"path":"/"}', (), {}), (REQUEST, ('x',), {}),
                               (REQUEST, (), {'SSH_ORIGINAL_COMMAND': 'id'})):
            self.assertEqual(self.run_gate(raw, argv, env)[0], 2)
            self.assertEqual(self.commands, [])
        self.assertEqual(self.run_gate(tip='b' * 40)[0], 1)
        self.assertFalse(any(c[0] == 'bash' for c in self.commands))
        with open(self.tmp / 'lock', 'a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            self.assertEqual(self.run_gate()[0], 3)

    def test_installs_scripts_of_the_sha(self):
        repo = self.tmp / 'work'
        (repo / 'scripts/verification-site').mkdir(parents=True)
        (repo / 'scripts/verification-site/remote.sh').write_text('new')
        git = ['git', '-C', str(repo), '-c', 'user.name=t', '-c', 'user.email=t@example.invalid']
        for args in (['init', '-q'], ['add', '-A'], ['commit', '-qm', 't']):
            subprocess.run([*git, *args], check=True, capture_output=True)
        for _ in range(2):
            target = gate.install_scripts(git, 'HEAD', self.tmp)
            self.assertEqual((target / 'remote.sh').read_text(), 'new')
        self.assertEqual(os.listdir(target.parent), ['bin'])


class ReleaseCallTest(Base):
    def run_call(self, reply=None, code=0, raw=REQUEST, env={}, **result):
        document = {'schemaVersion': 1, 'sha': SHA, 'passed': True,
                    'finishedAt': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'), **result}
        path = self.results / f'{SHA}.json'
        if not path.is_symlink():
            path.write_text(json.dumps(document))
            path.chmod(0o644)
        config = self.tmp / 'config.json'
        config.write_text(json.dumps({'verificationUser': pwd.getpwuid(os.getuid()).pw_name}))
        config.chmod(0o644)
        reply = reply or {'schemaVersion': 1, 'started': True, 'runId': RUN}
        code, output = quiet(call.main, [], env, raw, config, self.results, replying(reply, code),
                             30, os.getuid())
        return code, json.loads(output)

    def test_starts_and_relays(self):
        self.assertEqual(self.run_call(), (0, {'schemaVersion': 1, 'started': True, 'runId': RUN}))
        self.assertEqual(self.run_call({'schemaVersion': 1, 'error': 'busy'}, 2)[1]['error'], 'busy')
        self.assertEqual(self.run_call({'secret': 'x'})[1]['error'], 'invalid_response')
        self.assertEqual(self.run_call(code=255)[1]['error'], 'unreachable')

    def test_refusals(self):
        old = (datetime.now(timezone.utc) - timedelta(hours=7)).strftime('%Y-%m-%dT%H:%M:%SZ')
        for kwargs, error in (({'passed': False}, 'not_verified'), ({'sha': 'b' * 40}, 'not_verified'),
                              ({'finishedAt': old}, 'verification_expired'),
                              ({'env': {'SSH_ORIGINAL_COMMAND': 'id'}}, 'command_not_allowed'),
                              ({'raw': b'{}'}, 'invalid_request')):
            self.assertEqual(self.run_call(**kwargs), (2, {'schemaVersion': 1, 'error': error}))
        path = self.results / f'{SHA}.json'
        path.rename(self.tmp / 'real.json')
        path.symlink_to(self.tmp / 'real.json')
        self.assertEqual(self.run_call()[1]['error'], 'not_verified')
        with self.assertRaises(call.Refused):
            call.read_json(self.tmp / 'real.json', os.getuid() + 1, 'not_verified')


class ReleaseClientTest(Base):
    def test_ssh_forms_and_wait(self):
        with mock.patch.object(release.subprocess, 'run') as run:
            run.return_value.returncode = 3
            self.assertEqual(release.main(['verify', SHA]), 3)
        self.assertEqual(run.call_args.args[0], [*release.SSH, 'pi5-verify'])
        self.assertEqual(json.loads(run.call_args.kwargs['input']), {'schemaVersion': 1, 'sha': SHA})
        # gate を通らずに始める指定は無い。
        with mock.patch.object(release.subprocess, 'run') as run, self.assertRaises(SystemExit):
            quiet(release.main, ['start', SHA])
        run.assert_not_called()
        status, hold = self.tmp / 'status.json', self.tmp / 'hold.json'
        run_id = '20270102-000000-abcdef'

        def write(state):
            status.write_text(json.dumps({
                'ok': True, 'readAt': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
                'status': {'imageSha': RUNNING, 'deploying': False, 'health': 'ok',
                           'lastRetainedRun': {'runId': run_id, 'state': state}}}))

        def held():
            return release.merge_hold.read(release.merge_hold.run_path(hold))['held']

        for state, code in (('succeeded', 0), ('failed', 1)):
            write(state)
            self.assertEqual(quiet(release.main, ['wait', SHA, '--run-id', run_id], status=status)[0], code)
        self.assertEqual(quiet(release.main, ['wait', SHA, '--run-id', 'x', '--timeout', '0'], status=status)[0], 1)

        started = json.dumps({'schemaVersion': 1, 'started': True, 'runId': run_id}).encode()
        refused = json.dumps({'schemaVersion': 1, 'error': 'stopped'}).encode()
        unknown = json.dumps({'schemaVersion': 1, 'error': 'start_unknown'}).encode()
        for replies, code, still_held in (
                ([(1, b'')], 1, False),
                ([(0, b''), (2, refused)], 2, False),
                ([(0, b''), (0, started)], 0, False),
                ([(0, b''), (2, unknown)], 2, True),
                ([(0, b''), (2, b'{"schemaVersion":1,"error":"unreachable"}')], 2, True),
                ([(0, b''), (2, b'{"schemaVersion":1,"error":"internal_error"}')], 2, True)):
            write('succeeded')
            release.merge_hold.write(release.merge_hold.run_path(hold), False, datetime.now(timezone.utc))
            results = [mock.Mock(returncode=rc, stdout=out) for rc, out in [(0, b''), *replies]]
            with mock.patch.object(release.subprocess, 'run', side_effect=results) as run:
                self.assertEqual(quiet(release.main, ['run', SHA], status=status, hold=hold)[0], code)
            self.assertEqual(run.call_args_list[0].args[0], [*release.GATE, '--ref', SHA, '--base', RUNNING])
            self.assertEqual(run.call_args_list[0].kwargs, {'cwd': release.ROOT})
            self.assertEqual(held(), still_held)
        # gate が合格でなければ、検証場にも Pi5 にも進まず、印は外す。
        for gate_code, code in ((1, 1), (2, 2), (143, 2)):
            release.merge_hold.write(release.merge_hold.run_path(hold), False, datetime.now(timezone.utc))
            with mock.patch.object(release.subprocess, 'run', return_value=mock.Mock(returncode=gate_code)) as run:
                self.assertEqual(quiet(release.main, ['run', SHA], status=status, hold=hold)[0], code)
            run.assert_called_once()
            self.assertFalse(held())
        # 今の本番の版が分からなければ、gate も流さない。
        fresh = json.loads(status.read_text())
        for broken in ({**fresh, 'ok': False}, {**fresh, 'readAt': '2027-01-01T00:00:00Z'}, {**fresh, 'readAt': '2999-01-01T00:00:00Z'},
                       {**fresh, 'status': {**fresh['status'], 'imageSha': 'main'}},
                       {**fresh, 'status': {**fresh['status'], 'deploying': True}}):
            status.write_text(json.dumps(broken))
            with mock.patch.object(release.subprocess, 'run') as run:
                self.assertEqual(quiet(release.main, ['run', SHA], status=status, hold=hold)[0], 2)
            run.assert_not_called()
            self.assertFalse(held())
        # gate の後で本番の版が変わるか Mac の印が付いたら、始めない。
        def changed():
            document = json.loads(status.read_text())
            document['status']['imageSha'] = 'c' * 40
            status.write_text(json.dumps(document))

        def mac_holds(held):
            release.merge_hold.write(hold, held, datetime.now(timezone.utc))

        def held_and_cleared():
            mac_holds(True)
            mac_holds(False)

        for change in (changed, lambda: mac_holds(True), held_and_cleared):
            write('succeeded')
            hold.unlink(missing_ok=True)
            release.merge_hold.write(release.merge_hold.run_path(hold), False, datetime.now(timezone.utc))

            def during_verify(argv, **kwargs):
                if argv[-1] == 'pi5-verify':
                    change()
                return mock.Mock(returncode=0, stdout=b'')

            with mock.patch.object(release.subprocess, 'run', side_effect=during_verify) as run:
                self.assertEqual(quiet(release.main, ['run', SHA], status=status, hold=hold)[0], 2)
            self.assertEqual(run.call_count, 2)
            self.assertFalse(held())
        release.merge_hold.write(hold, False, datetime.now(timezone.utc))
        write('succeeded')
        release.merge_hold.write(release.merge_hold.run_path(hold), True, datetime.now(timezone.utc))
        with mock.patch.object(release.subprocess, 'run') as run:
            self.assertEqual(quiet(release.main, ['run', SHA], status=status, hold=hold)[0], 2)
            run.assert_not_called()
        # run の途中で Mac が付けた印は、run が終わっても残る。
        release.merge_hold.write(release.merge_hold.run_path(hold), False, datetime.now(timezone.utc))

        def verify_fails(argv, **kwargs):
            if argv[-1] != 'pi5-verify':
                return mock.Mock(returncode=0, stdout=b'')
            release.merge_hold.write(hold, True, datetime.now(timezone.utc))
            return mock.Mock(returncode=1, stdout=b'')

        with mock.patch.object(release.subprocess, 'run', side_effect=verify_fails):
            self.assertEqual(quiet(release.main, ['run', SHA], status=status, hold=hold)[0], 1)
        self.assertTrue(release.merge_hold.read(hold)['held'])
