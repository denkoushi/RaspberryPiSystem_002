import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[3]
ROLE = ROOT / 'infrastructure/ansible/roles/kiosk'
TEMPLATES = ROLE / 'templates'
SCRIPT = TEMPLATES / 'kiosk-display-self-heal.sh.j2'

STUB = '''#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
command = Path(sys.argv[0]).name
args = sys.argv[1:]
output = 'STUB_LOGS' if command == 'logger' else 'STUB_CALLS'
with open(os.environ[output], 'a') as stream:
    stream.write(json.dumps([command] + args) + '\\n')
if command == 'pgrep':
    if os.environ.get('STUB_LABWC') != '1':
        sys.exit(1)
    print('4242')
elif command == 'stat':
    print('kiosk-display ' + os.environ['STUB_UID'])
elif command in ('runuser', 'timeout'):
    rest = args[3:] if command == 'runuser' else args[1:]
    os.execvp(rest[0], rest)
elif command == 'wlr-randr':
    if args == ['--json']:
        print(os.environ['STUB_JSON'])
    elif '--on' in args:
        counter = Path(os.environ['STUB_COUNTER'])
        count = int(counter.read_text()) + 1 if counter.exists() else 1
        counter.write_text(str(count))
        sys.exit(0 if count > int(os.environ.get('STUB_ON_FAILURES', '0')) else 1)
'''


class KioskDisplaySelfHealTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.bin_dir = self.root / 'bin'
        self.bin_dir.mkdir()
        for name in ('pgrep', 'stat', 'runuser', 'timeout', 'wlr-randr', 'logger'):
            path = self.bin_dir / name
            path.write_text(STUB)
            path.chmod(0o755)
        self.calls = self.root / 'calls.jsonl'
        self.logs = self.root / 'logs.jsonl'
        self.script = self.root / 'watchdog.sh'
        self.script.write_text(SCRIPT.read_text())
        self.drm = self.root / 'drm'
        self.drm.mkdir()
        runtime = self.root / 'run/1001'
        runtime.mkdir(parents=True)
        # AF_UNIX paths are short-limited; bind via relative chdir.
        self.sock = socket.socket(socket.AF_UNIX)
        self.addCleanup(self.sock.close)
        cwd = os.getcwd()
        os.chdir(runtime)
        try:
            self.sock.bind('wayland-0')
        finally:
            os.chdir(cwd)
        (runtime / 'wayland-0.lock').write_text('')
        self.env = dict(os.environ,
                        PATH=str(self.bin_dir) + os.pathsep + os.environ['PATH'],
                        DRM_SYSFS_ROOT=str(self.drm), RUNTIME_ROOT=str(self.root / 'run'),
                        RETRY_DELAY_SECONDS='0', STUB_CALLS=str(self.calls),
                        STUB_LOGS=str(self.logs), STUB_LABWC='1', STUB_UID='1001',
                        STUB_COUNTER=str(self.root / 'counter'))
        self.set_outputs(connector='connected', enabled=False)

    def set_outputs(self, connector, enabled):
        connector_dir = self.drm / 'card1-HDMI-A-1'
        connector_dir.mkdir(exist_ok=True)
        (connector_dir / 'status').write_text(connector + '\n')
        self.env['STUB_JSON'] = json.dumps([{'name': 'HDMI-A-1', 'enabled': enabled}])

    def run_watchdog(self):
        result = subprocess.run(['/bin/bash', str(self.script)], env=self.env,
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = [json.loads(line) for line in self.calls.read_text().splitlines()] if self.calls.exists() else []
        logs = [json.loads(line)[3] for line in self.logs.read_text().splitlines()] if self.logs.exists() else []
        return [c for c in calls if c[0] == 'wlr-randr'], logs

    def on_calls(self, calls):
        return [c for c in calls if '--on' in c]

    def test_bash_syntax(self):
        self.assertNotIn('{{', self.script.read_text())
        subprocess.run(['/bin/bash', '-n', str(self.script)], check=True)

    def test_connected_disabled_is_re_enabled(self):
        calls, logs = self.run_watchdog()
        self.assertEqual(self.on_calls(calls), [['wlr-randr', '--output', 'HDMI-A-1', '--on', '--preferred']])
        self.assertEqual(logs, ['re-enabled HDMI-A-1 on attempt 1'])

    def test_disconnected_disabled_is_left_alone(self):
        self.set_outputs('disconnected', False)
        calls, logs = self.run_watchdog()
        self.assertEqual(self.on_calls(calls), [])
        self.assertEqual(logs, [])

    def test_all_enabled_is_left_alone(self):
        self.set_outputs('connected', True)
        calls, logs = self.run_watchdog()
        self.assertEqual(self.on_calls(calls), [])
        self.assertEqual(logs, [])

    def test_no_compositor_exits_silently(self):
        self.env['STUB_LABWC'] = '0'
        self.assertEqual(self.run_watchdog(), ([], []))

    def test_retries_until_success(self):
        self.env['STUB_ON_FAILURES'] = '2'
        calls, logs = self.run_watchdog()
        self.assertEqual(len(self.on_calls(calls)), 3)
        self.assertEqual(logs, ['re-enabled HDMI-A-1 on attempt 3'])

    def test_gives_up_after_three_attempts(self):
        self.env['STUB_ON_FAILURES'] = '9'
        calls, logs = self.run_watchdog()
        self.assertEqual(len(self.on_calls(calls)), 3)
        self.assertEqual(logs, ['could not re-enable HDMI-A-1 after 3 attempts'])

    def test_units_and_delivery(self):
        timer = (TEMPLATES / 'kiosk-display-self-heal.timer.j2').read_text().splitlines()
        for line in ('OnBootSec=2min', 'OnUnitActiveSec=30s', 'AccuracySec=5s',
                     'Unit=kiosk-display-self-heal.service', 'WantedBy=timers.target'):
            self.assertIn(line, timer)
        service = (TEMPLATES / 'kiosk-display-self-heal.service.j2').read_text().splitlines()
        for line in ('Type=oneshot', 'TimeoutStartSec=60', 'User=root',
                     'ExecStart=/usr/local/bin/kiosk-display-self-heal.sh'):
            self.assertIn(line, service)
        tasks = (ROLE / 'tasks/display-self-heal.yml').read_text()
        self.assertIn('enabled: "{{ kiosk_display_self_heal_enabled | bool }}"', tasks)
        self.assertIn('kiosk_display_self_heal_enabled: true', (ROLE / 'defaults/main.yml').read_text())
        self.assertIn('import_tasks: display-self-heal.yml', (ROLE / 'tasks/main.yml').read_text())
        release = (ROOT / 'infrastructure/ansible/roles/release_kiosk/tasks/main.yml').read_text()
        self.assertIn('tasks_from: display-self-heal', release)


if __name__ == '__main__':
    unittest.main()
