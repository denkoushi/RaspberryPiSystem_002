import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import unittest

REPO = Path(__file__).resolve().parents[3]


class UpdateAllClientsHoldTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name)
        self.log = self.home / 'log'
        self.fake('python3', 'echo "python3 ${*:2}" >>"$LOG"; echo "$PPID" >"$HOME/pid"\n'
                             '[ -z "${INTERRUPT:-}" ] || { kill -INT 0; sleep 5; }\nexit "${RELEASE_EXIT:-0}"')
        # SIGINT などを受けた ssh は、自分で後始末して普通に終わることがある。
        self.fake('ssh', 'echo "ssh $*" >>"$LOG"\n'
                         'if [[ -n "${SET_SIGNAL:-}" && "$*" == *" set" ]]; then\n'
                         '  trap \'exit "${SSH_EXIT:-255}"\' "$SET_SIGNAL"; kill -s "$SET_SIGNAL" 0; sleep 5\n'
                         'fi\nexit "${SSH_EXIT:-0}"')

    def fake(self, name, body):
        path = self.home / 'bin' / name
        path.parent.mkdir(exist_ok=True)
        path.write_text(f'#!{shutil.which("bash")}\n{body}\n')
        path.chmod(0o755)

    def configure(self, text):
        config = self.home / '.config/pi5-merge-hold'
        config.parent.mkdir(exist_ok=True)
        config.write_text(text)

    def release(self, *args, **extra):
        self.log.write_text('')
        env = {'HOME': str(self.home), 'LOG': str(self.log),
               'PATH': f'{self.home}/bin:{os.environ["PATH"]}', **extra}
        result = subprocess.run([str(REPO / 'scripts/update-all-clients.sh'), *args], env=env,
                                capture_output=True, text=True, timeout=30, start_new_session=True,
                                # 親が SIGINT を無視していても、中断の試験が成り立つようにする。
                                preexec_fn=lambda: signal.signal(signal.SIGINT, signal.SIG_DFL))
        return result, self.log.read_text().splitlines()

    def assert_held_around_release(self, lines):
        self.assertEqual(len(lines), 3, lines)
        for line, command in ((lines[0], 'set'), (lines[2], 'clear')):
            self.assertIn('-o BatchMode=yes -o ConnectTimeout=5 ', line)
            self.assertTrue(line.endswith(
                f' pc-name python3 ~/repo/RaspberryPiSystem_002/scripts/release-gate/pc/merge_hold.py {command}'), line)
        self.assertEqual(lines[1], 'python3 main inv.yml --limit a b')

    def test_without_config_runs_only_the_release(self):
        result, lines = self.release('main', 'inv.yml', '--limit', 'a b', RELEASE_EXIT='7')
        self.assertEqual((result.returncode, lines), (7, ['python3 main inv.yml --limit a b']))
        self.assertEqual((self.home / 'pid').read_text().strip(), str(os.getpid()))  # exec のまま

    def test_holds_around_release_and_keeps_its_exit_code(self):
        self.configure('pc-name\n')
        for extra, code in (({}, 0), ({'RELEASE_EXIT': '7'}, 7)):
            with self.subTest(extra=extra):
                result, lines = self.release('main', 'inv.yml', '--limit', 'a b', **extra)
                self.assertEqual(result.returncode, code, result.stderr)
                self.assert_held_around_release(lines)

    def test_does_not_release_when_the_hold_cannot_be_set(self):
        self.configure('pc-name\n')
        result, lines = self.release('main', SSH_EXIT='255')
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual([line.split()[-1] for line in lines], ['set', 'clear'], lines)
        self.assertIn('[ERROR]', result.stderr)

    def test_interrupt_still_clears(self):
        self.configure('pc-name')  # 改行なしでも読む
        result, lines = self.release('main', 'inv.yml', '--limit', 'a b', INTERRUPT='1')
        self.assertIn(result.returncode, (130, -signal.SIGINT))
        self.assert_held_around_release(lines)

    def test_interrupt_while_setting_the_hold_never_releases(self):
        self.configure('pc-name\n')
        for name, code in (('INT', 130), ('TERM', 143), ('HUP', 129)):
            for ssh_exit in ('255', '0'):
                with self.subTest(signal=name, ssh_exit=ssh_exit):
                    result, lines = self.release('main', SET_SIGNAL=name, SSH_EXIT=ssh_exit)
                    self.assertEqual(result.returncode, code, result.stderr)
                    self.assertEqual([line.split()[-1] for line in lines], ['set', 'clear'], lines)

    def test_read_only_runs_and_unsafe_names_never_call_ssh(self):
        self.configure('pc-name\n')
        for args in (('--print-plan',), ('--status', 'x'), ('--status=x',), ('--agent-images',), ('--help',), ('-h',)):
            with self.subTest(args=args):
                self.assertEqual(self.release(*args)[1], ['python3 ' + ' '.join(args)])
        for name in ('', '-oProxyCommand=x', 'a b', 'a;b', '$(id)'):
            with self.subTest(name=name):
                self.configure(name + '\n')
                result, lines = self.release('main')
                self.assertEqual((result.returncode, lines), (1, []))
                self.assertIn('[ERROR]', result.stderr)


if __name__ == '__main__':
    unittest.main()
