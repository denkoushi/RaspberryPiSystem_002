from pathlib import Path
import shlex
import subprocess
import tempfile
import unittest

from jinja2 import Environment, StrictUndefined
import yaml


ROOT = Path(__file__).resolve().parents[3]
DELIVERY_PLAYBOOK = ROOT / 'infrastructure/ansible/playbooks/prepare-pi5-security-scans.yml'
SERVER_TASKS = ROOT / 'infrastructure/ansible/roles/server/tasks'


class Pi5SecurityScansDeliveryTest(unittest.TestCase):
    def test_delivery_playbook_applies_only_malware_tasks_to_pi5(self):
        delivery = DELIVERY_PLAYBOOK.read_text()
        self.assertRegex(delivery, r'hosts:\s*raspberrypi5\n')
        self.assertIn('tasks_from: malware.yml', delivery)
        self.assertEqual(delivery.count('tasks_from:'), 1)
        self.assertNotIn('server_release_mode', delivery)

    def test_standard_release_still_skips_malware_tasks(self):
        self.assertRegex(
            (SERVER_TASKS / 'main.yml').read_text(),
            r"import_tasks: malware\.yml\n\s+when: server_release_mode == 'full'")
        self.assertNotIn('server_release_mode', (SERVER_TASKS / 'malware.yml').read_text())
        last = yaml.safe_load((SERVER_TASKS / 'malware.yml').read_text())[-1]
        self.assertEqual(last['ansible.builtin.import_tasks'], 'malware-files.yml')

    def test_server_replaces_rkhunter_with_package_integrity(self):
        tasks = (yaml.safe_load((SERVER_TASKS / 'malware-files.yml').read_text())
                 + yaml.safe_load((SERVER_TASKS / 'malware.yml').read_text()))
        crons = {task['ansible.builtin.cron']['name']: task for task in tasks
                 if 'ansible.builtin.cron' in task}
        old = crons['Daily rkhunter scan']
        self.assertEqual(old['ansible.builtin.cron'], {
            'name': 'Daily rkhunter scan', 'user': 'root', 'state': 'absent'})
        self.assertNotIn('when', old)
        removal = next(task for task in tasks
                       if task.get('name') == 'Remove server rkhunter scripts, schedules and local configuration')
        self.assertEqual(removal['ansible.builtin.file']['state'], 'absent')
        self.assertEqual(removal['loop'], ['/usr/local/bin/rkhunter-scan.sh', '/etc/rkhunter.conf.local',
                                           '/etc/cron.d/rkhunter-weekly', '/usr/local/bin/rkhunter-weekly-scan.sh'])
        self.assertNotIn('when', removal)
        package = next(task for task in tasks if task.get('ansible.builtin.apt', {}).get('name') == 'rkhunter')
        self.assertEqual(package['ansible.builtin.apt'], {'name': 'rkhunter', 'state': 'absent', 'purge': True})
        self.assertNotIn('when', package)
        self.assertFalse((ROOT / 'infrastructure/ansible/templates/rkhunter.conf.local.j2').exists())
        deploy = next(task for task in tasks if task.get('ansible.builtin.template', {}).get('dest') == '/usr/local/bin/package-integrity-scan.sh')
        self.assertEqual(deploy['when'], 'package_integrity_enabled | default(false)')
        self.assertEqual(deploy['ansible.builtin.template'], {
            'src': '{{ playbook_dir }}/../templates/package-integrity-scan.sh.j2',
            'dest': '/usr/local/bin/package-integrity-scan.sh', 'owner': 'root', 'group': 'root', 'mode': '0755'})
        self.assertIn('{{ package_integrity_log_dir }}', tasks[0]['loop'])
        self.assertNotIn('{{ rkhunter_log_dir }}', tasks[0]['loop'])

    def test_server_stops_unused_clamd_and_removes_weekly_scan(self):
        tasks = (yaml.safe_load((SERVER_TASKS / 'malware-files.yml').read_text())
                 + yaml.safe_load((SERVER_TASKS / 'malware.yml').read_text()))
        by_name = {task.get('name'): task for task in tasks}
        freshclam = by_name['Ensure ClamAV signature updater is enabled']['ansible.builtin.systemd']
        self.assertEqual(freshclam, {'name': 'clamav-freshclam', 'state': 'started', 'enabled': True})
        daemon = by_name['Stop the unused ClamAV daemon']['ansible.builtin.systemd']
        self.assertEqual(daemon, {'name': 'clamav-daemon', 'state': 'stopped', 'enabled': False})
        self.assertNotIn('failed_when', by_name['Stop the unused ClamAV daemon'])
        socket = by_name['Stop the unused ClamAV daemon socket']
        self.assertEqual(socket['ansible.builtin.systemd'],
                         {'name': 'clamav-daemon.socket', 'state': 'stopped', 'enabled': False})
        self.assertIn('Could not find the requested service', ' '.join(socket['failed_when']))
        weekly = by_name['Remove the duplicate weekly ClamAV job']
        self.assertEqual(weekly['ansible.builtin.file']['state'], 'absent')
        self.assertEqual(weekly['loop'], ['/etc/cron.d/clamav-weekly', '/usr/local/bin/clamav-weekly-scan.sh'])

    def test_nightly_scans_run_in_sequence_from_one_schedule(self):
        tasks = yaml.safe_load((SERVER_TASKS / 'malware-files.yml').read_text())
        by_name = {task['name']: task for task in tasks}
        old = by_name['Remove the separate nightly scan schedules']
        self.assertEqual(old['ansible.builtin.cron'], {'name': '{{ item }}', 'user': 'root', 'state': 'absent'})
        self.assertEqual(old['loop'], ['Daily ClamAV scan', 'Daily Trivy scan',
                                       'Daily Trivy image scan', 'Daily package integrity check'])
        weekly = by_name['Remove the hand-placed weekly Trivy job']
        self.assertEqual(weekly['ansible.builtin.file']['state'], 'absent')
        self.assertEqual(weekly['loop'], ['/etc/cron.d/trivy-weekly', '/usr/local/bin/trivy-weekly-scan.sh'])
        self.assertNotIn('when', old)
        self.assertNotIn('when', weekly)
        task = by_name['Schedule nightly security scans in sequence']
        cron = task['ansible.builtin.cron']
        self.assertEqual(cron['name'], 'Nightly security scans')
        self.assertNotIn(cron['name'], old['loop'])
        self.assertEqual(cron['user'], 'root')
        self.assertNotIn('when', task)
        for index, field in enumerate(('minute', 'hour', 'day', 'month', 'weekday')):
            self.assertEqual(cron[field], '{{ nightly_security_scan_cron.split()[' + str(index) + '] }}')

        environment = Environment(undefined=StrictUndefined)
        expression = task['vars']['nightly_security_scan_scripts'].strip()[2:-2]
        evaluate = environment.compile_expression(expression)
        names = ('clamav-scan.sh', 'trivy-scan.sh', 'trivy-image-scan.sh', 'package-integrity-scan.sh')
        every = ['/usr/local/bin/' + name for name in names]
        flags = {'clamav_server_enabled': True, 'trivy_enabled': True, 'package_integrity_enabled': True}
        for enabled, expected in ((flags, every), ({**flags, 'trivy_enabled': False}, [every[0], every[3]]),
                                  ({}, [])):
            with self.subTest(enabled=enabled):
                scripts = evaluate(**enabled)
                self.assertEqual(scripts, expected)
                render = lambda value: environment.from_string(value).render(nightly_security_scan_scripts=scripts)
                self.assertEqual(render(cron['state']), 'present' if expected else 'absent')
                job = render(cron['job'])
                self.assertEqual(job, "/usr/bin/flock -n -o /run/raspisys-nightly-security-scans.lock "
                                      f"/bin/sh -c '{'; '.join(expected)}' >/dev/null 2>&1")
                self.assertNotIn('&&', job)
                self.assertNotIn('%', job)

    def test_package_integrity_variables_and_review_source(self):
        ansible = ROOT / 'infrastructure/ansible'
        production = yaml.safe_load((ansible / 'group_vars/all.yml').read_text())
        for group in ('all', 'staging'):
            with self.subTest(group=group):
                variables = yaml.safe_load((ansible / f'group_vars/{group}.yml').read_text())
                self.assertTrue(variables['package_integrity_enabled'])
                self.assertEqual(variables['nightly_security_scan_cron'], '30 23 * * *')
                for prefix in ('clamav_server_scan', 'trivy_scan', 'trivy_image_scan', 'package_integrity'):
                    self.assertNotIn(prefix + '_cron', variables)
                self.assertEqual(variables['package_integrity_log_file'], 'package-integrity-scan.log')
                self.assertEqual(len(variables['package_integrity_allowed_paths']), 13)
                self.assertEqual(variables['package_integrity_allowed_paths'], production['package_integrity_allowed_paths'])
                for key in ('rkhunter_server_enabled', 'rkhunter_server_cron',
                            'rkhunter_server_allow_dev_files', 'rkhunter_server_allow_hidden_files',
                            'rkhunter_log_dir', 'rkhunter_log_file'):
                    self.assertNotIn(key, variables)
                self.assertEqual(variables['package_integrity_expected_contents'], [])
                self.assertFalse(any(key.startswith('rkhunter') for key in variables))
        # Staging inherits the review sources from all.yml and supplies its own log directory.
        scans = next(value['scans'] for value in production.values()
                     if isinstance(value, dict) and 'scans' in value)
        source = next(scan for scan in scans if scan['name'] == 'package-integrity')
        self.assertEqual(source, {
            'name': 'package-integrity',
            'paths': ['{{ package_integrity_log_dir }}/{{ package_integrity_log_file }}*'],
            'start': 'Starting package integrity check...', 'end': 'Package integrity check completed.'})
        self.assertNotIn('rkhunter', [scan['name'] for scan in scans])

    def run_package_scan(self, output='', error='', exit_code=0, previous='', allowed=None, expected=None):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        tmp = Path(directory.name)
        (tmp / 'stdout').write_text(output)
        (tmp / 'stderr').write_text(error)
        dpkg = tmp / 'dpkg'
        dpkg.write_text(f'''#!/bin/bash
[[ "$#" == 1 && "$1" == --verify ]] || exit 99
cat "{tmp}/stdout"
cat "{tmp}/stderr" >&2
exit {exit_code}
''')
        alert = tmp / 'alert'
        alert.write_text(f'''#!/bin/bash
printf '%s\\n' "$1" >> "{tmp}/alerts"
printf '%s' "$2" > "{tmp}/title"
printf '%s' "$3" > "{tmp}/body"
''')
        for executable in (dpkg, alert):
            executable.chmod(0o755)
        log = tmp / 'log/scan.log'
        if previous:
            log.parent.mkdir()
            log.write_text(previous)
        variables = yaml.safe_load((ROOT / 'infrastructure/ansible/group_vars/all.yml').read_text())
        variables.update(package_integrity_log_dir=str(log.parent), package_integrity_log_file=log.name,
                         alert_script_path=str(alert))
        if allowed is not None:
            variables['package_integrity_allowed_paths'] = allowed
        if expected is not None:
            variables['package_integrity_expected_contents'] = expected
        environment = Environment(undefined=StrictUndefined)
        environment.filters['quote'] = shlex.quote
        script = environment.from_string(
            (ROOT / 'infrastructure/ansible/templates/package-integrity-scan.sh.j2').read_text()).render(**variables)
        run = tmp / 'scan.sh'
        run.write_text(script)
        subprocess.run(['bash', '-n', str(run)], check=True, capture_output=True, text=True)
        # Replace only the executable and systemd availability; never run the host's package verifier.
        run.write_text(script.replace('/usr/bin/dpkg', shlex.quote(str(dpkg))).replace('command -v systemd-run', 'false'))
        subprocess.run(['bash', str(run)], check=True, capture_output=True, text=True)
        self.assertIn('Starting package integrity check...', log.read_text())
        self.assertIn('Package integrity check completed.', log.read_text())
        return tmp, log

    def test_allowed_package_differences_and_dpkg_warnings_do_not_alert(self):
        paths = yaml.safe_load((ROOT / 'infrastructure/ansible/group_vars/all.yml').read_text())['package_integrity_allowed_paths']
        output = ''.join(f'??5?????? {"c" if path.startswith("/etc/") else " "} {path}\n' for path in paths)
        warning = 'dpkg: warning: unrelated metadata warning\n'
        tmp, log = self.run_package_scan(output, error=warning)
        self.assertFalse((tmp / 'alerts').exists())
        self.assertIn(output, log.read_text())
        self.assertIn(warning, log.read_text())

    def test_unallowed_differences_and_missing_paths_raise_one_warning(self):
        differences = ['??5??????   /usr/bin/changed program', 'missing     /usr/bin/deleted program',
                       'missing   c /etc/missing config', '??5?????? c /etc/login.defs.extra']
        output = '??5?????? c /etc/login.defs\nmissing   c /etc/skel/.bashrc\n' + '\n'.join(differences) + '\n'
        tmp, _ = self.run_package_scan(output, error='dpkg: warning: ignored\n', exit_code=1)
        self.assertEqual((tmp / 'alerts').read_text().splitlines(), ['package-integrity-warning'])
        self.assertEqual((tmp / 'title').read_text(), 'パッケージの改ざん確認で差分が見つかりました')
        self.assertEqual((tmp / 'body').read_text().splitlines(), differences)

    def test_expected_content_requires_exact_bytes(self):
        expected_content = "operator ALL=(ALL) NOPASSWD: ALL\n"
        for actual in (expected_content, expected_content.rstrip('\n'),
                       expected_content + '\n', 'intruder ALL=(ALL) NOPASSWD: ALL\n',
                       expected_content + '\x00', None):
            with self.subTest(actual=actual), tempfile.TemporaryDirectory() as directory:
                path = Path(directory) / "010_pi-nopasswd"
                if actual is not None:
                    path.write_bytes(actual.encode())
                    path.chmod(0o440)
                line = f'{"missing  " if actual is None else "??5??????"} c {path}'
                tmp, _ = self.run_package_scan(line + '\n', expected=[
                    {'path': str(path), 'content': expected_content}])
                if actual == expected_content:
                    self.assertFalse((tmp / 'alerts').exists())
                else:
                    self.assertEqual((tmp / 'alerts').read_text().splitlines(), ['package-integrity-warning'])
                    self.assertEqual((tmp / 'body').read_text(), line)

    def test_expected_content_and_paths_are_shell_quoted(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "config's [x] $(unused)"
            content = "login'user $(unused) \"quoted\"\n\n"
            path.write_text(content)
            tmp, _ = self.run_package_scan(f'??5?????? c {path}\n', expected=[
                {'path': str(path), 'content': content}])
            self.assertFalse((tmp / 'alerts').exists())

    def test_previous_package_differences_do_not_alert(self):
        tmp, log = self.run_package_scan(previous='[old] Starting package integrity check...\n??5??????   /usr/bin/old\n[old] Package integrity check completed.\n')
        self.assertFalse((tmp / 'alerts').exists())
        self.assertIn('/usr/bin/old', log.read_text())

    def test_failed_package_scan_without_differences_alerts_error(self):
        tmp, log = self.run_package_scan(error='dpkg: error: cannot read database\n', exit_code=2)
        self.assertEqual((tmp / 'alerts').read_text().splitlines(), ['package-integrity-scan-error'])
        self.assertEqual((tmp / 'title').read_text(), 'パッケージの改ざん確認でエラーが発生しました')
        self.assertEqual((tmp / 'body').read_text(), f'詳細ログ: {log}')
        self.assertIn('dpkg: error:', log.read_text())

    def test_allowed_paths_with_spaces_are_literal_and_fully_matched(self):
        allowed = "/opt/config's [x] $(unused)"
        changed = '/opt/config file.extra'
        tmp, _ = self.run_package_scan(
            f'??5?????? c {allowed}\nmissing     /opt/config file\n??5??????   {changed}\n',
            allowed=[allowed, '/opt/config file'])
        self.assertEqual((tmp / 'body').read_text(), f'??5??????   {changed}')

    def test_package_warning_body_is_limited_after_filtering(self):
        differences = [f'??5??????   /usr/bin/changed-{index}' for index in range(55)]
        tmp, _ = self.run_package_scan('??5?????? c /etc/login.defs\n' * 60 + '\n'.join(differences) + '\n')
        self.assertEqual((tmp / 'alerts').read_text().splitlines(), ['package-integrity-warning'])
        self.assertEqual((tmp / 'body').read_text().splitlines(), differences[:50])

    def test_empty_allow_list_still_reports_differences(self):
        tmp, _ = self.run_package_scan('missing     /usr/bin/deleted\n', allowed=[])
        self.assertEqual((tmp / 'alerts').read_text().splitlines(), ['package-integrity-warning'])


if __name__ == '__main__':
    unittest.main()
