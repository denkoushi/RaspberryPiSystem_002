"""Release-only hardening gates and stopped SQLite queue migration contracts."""
from __future__ import annotations

import io
import json
import os
import re
import subprocess
import tarfile
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import yaml
from jinja2 import Environment, StrictUndefined

ROOT = Path(__file__).resolve().parents[3]
TASKS = ROOT / 'infrastructure/ansible/roles/release_kiosk/tasks'


class ClientAgentsHardenedPrepTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tasks = yaml.safe_load((TASKS / 'agents_hardened_prep.yml').read_text())
        cls.storage = cls.tasks[1]['block'][0]
        cls.script = cls.storage['ansible.builtin.shell'].split("<<'PY'\n", 1)[1].rsplit('\nPY', 1)[0]

    def test_hardened_includes_and_all_blocks_skip_false_or_missing_flag(self):
        environment = Environment(undefined=StrictUndefined)
        environment.filters['bool'] = lambda value: str(value).lower() in {'true', '1', 'yes', 'on'}
        for filename, phase in [('prepare.yml', 'prepare'), ('switch.yml', 'switch')]:
            tasks = yaml.safe_load((TASKS / filename).read_text())
            includes = [task for task in tasks if task.get('ansible.builtin.include_tasks') == 'agents_hardened_prep.yml']
            self.assertEqual(len(includes), 1)
            self.assertEqual(includes[0]['vars']['release_kiosk_hardened_phase'], phase)
            for task in [includes[0], *self.tasks]:
                conditions = task['when']
                condition = conditions[0] if isinstance(conditions, list) else conditions
                expression = environment.compile_expression(condition)
                for variables in ({}, {'client_agents_hardened': False}, {'client_agents_hardened': 'false'}):
                    self.assertFalse(expression(**variables))
                self.assertTrue(expression(client_agents_hardened=True))

    def test_switch_prep_skips_torque_cutover(self):
        environment = Environment(undefined=StrictUndefined)
        environment.filters['bool'] = lambda value: str(value).lower() in {'true', '1', 'yes', 'on'}
        tasks = yaml.safe_load((TASKS / 'switch.yml').read_text())
        include = next(task for task in tasks if task.get('ansible.builtin.include_tasks') == 'agents_hardened_prep.yml')
        expressions = [environment.compile_expression(condition) for condition in include['when']]

        def runs(**variables):
            return all(expression(**variables) for expression in expressions)

        self.assertTrue(runs(client_agents_hardened=True))
        self.assertTrue(runs(client_agents_hardened=True, release_torque_cutover=False))
        self.assertFalse(runs(client_agents_hardened=True, release_torque_cutover=True))

    def test_inventory_enables_every_pi4_kiosk(self):
        inventory = yaml.safe_load((ROOT / 'infrastructure/ansible/inventory.yml').read_text())
        enabled = []

        def walk(group):
            for host, variables in (group.get('hosts') or {}).items():
                if variables and variables.get('client_agents_hardened') is True:
                    enabled.append(host)
            for child in (group.get('children') or {}).values():
                walk(child)

        for group in inventory.values():
            walk(group)
        self.assertEqual(sorted(enabled), sorted([
            'raspberrypi4',
            'raspi4-robodrill01',
            'raspi4-fjv60-80',
            'raspi4-kensaku-stonebase01',
            'raspi4-sessaku-01',
            'raspi4-assembly-01',
            'raspi4-kensaku-02',
            'raspi4-assembly-02',
            'raspi4-sendai-01',
        ]))

    def test_prepare_gate_and_switch_prep_precede_recreation(self):
        prepare = (TASKS / 'prepare.yml').read_text()
        self.assertLess(prepare.index('agents_hardened_prep.yml'), prepare.index('Render the candidate Pi4 Compose'))
        switch = (TASKS / 'switch.yml').read_text()
        for boundary in ('create --force-recreate', 'up -d --no-build'):
            self.assertLess(switch.index('agents_hardened_prep.yml'), switch.index(boundary))
        # M3: the torque host files ride the staged file transaction and torque_host.yml applies them.
        for boundary in ('create --force-recreate', 'up -d --no-build'):
            self.assertLess(switch.index('torque_host.yml'), switch.index(boundary))
        self.assertLess(switch.index('Install the staged Pi4 release files'), switch.index('torque_host.yml'))
        vars_text = (TASKS.parent / 'vars/main.yml').read_text()
        for expected in ('torque-bluetooth-guard.service.j2', '99-torque-wrench-hid.rules.j2'):
            self.assertIn(expected, vars_text)
        torque_host = (TASKS / 'torque_host.yml').read_text()
        for expected in ('torque_udev_apply.yml', 'daemon_reload: true'):
            self.assertIn(expected, torque_host)
        self.assertIn('udevadm settle --timeout=30', (TASKS.parent.parent / 'client/tasks/torque_udev_apply.yml').read_text())

    def test_group_checks_only_require_enabled_services(self):
        task = next(task for task in self.tasks[0]['block']
                    if task['name'] == 'Read numeric groups required by enabled agents')
        self.assertEqual(task['when'], 'item.services | intersect(release_kiosk_enabled_services) | length > 0')
        self.assertEqual({item['name']: item['services'] for item in task['loop']}, {
            'plugdev': ['nfc-agent'], 'dialout': ['barcode-agent'], 'video': ['hand-agent'],
            'input': ['nfc-agent', 'torque-agent'],
        })

    def test_host_group_validation_and_gid_facts(self):
        environment = Environment(undefined=StrictUndefined)
        environment.tests['match'] = lambda value, pattern: re.match(pattern, value) is not None
        environment.filters['combine'] = lambda left, right: {**left, **right}
        tasks = self.tasks[0]['block']
        check = next(task for task in tasks if 'ansible.builtin.assert' in task)
        save = next(task for task in tasks if
                    'release_kiosk_hardened_gids' in task.get('ansible.builtin.set_fact', {}))
        self.assertLess(tasks.index(check), tasks.index(save))
        self.assertEqual(save['loop'], check['loop'])
        self.assertEqual(save['when'], check['when'])
        conditions = [environment.compile_expression(condition)
                      for condition in check['ansible.builtin.assert']['that']]

        def valid(item):
            return all(condition(item=item) for condition in conditions)

        variables = {}
        expression = save['ansible.builtin.set_fact']['release_kiosk_hardened_gids'].strip()[2:-2]
        store = environment.compile_expression(expression)
        for name, gid in [('plugdev', '64'), ('dialout', '24'), ('input', '996')]:
            item = {'rc': 0, 'stdout': f'{name}:x:{gid}:', 'item': {'name': name}}
            self.assertTrue(valid(item))
            variables['release_kiosk_hardened_gids'] = store(item=item, **variables)
        self.assertEqual(variables['release_kiosk_hardened_gids'], {
            'plugdev': '64', 'dialout': '24', 'input': '996',
        })
        for rc, stdout in [(2, ''), (0, ''), (0, 'input:x'), (0, 'input:x::'),
                           (0, 'input:x:abc:'), (0, 'input:x:996bad:'), (0, 'input:x:-1:')]:
            with self.subTest(rc=rc, stdout=stdout):
                self.assertFalse(valid({'rc': rc, 'stdout': stdout}))
        skip = environment.compile_expression(save['when'])
        self.assertFalse(skip(item={'skipped': True}))

    def test_pcsc_socket_uses_host_supplementary_gids(self):
        task = next(task for task in self.tasks[0]['block']
                    if task['name'] == 'Require PC/SC socket access for the hardened NFC user')
        environment = Environment(undefined=StrictUndefined)
        expression = environment.compile_expression(task['ansible.builtin.assert']['that'][0])
        for gid, expected in [(64, True), (996, True), (46, False), (104, False), (24, False)]:
            with self.subTest(gid=gid):
                self.assertEqual(expression(
                    release_kiosk_hardened_gids={'plugdev': '64', 'input': '996'},
                    release_kiosk_hardened_pcscd={'stat': {'exists': True, 'gid': gid}},
                ), expected)
        for stat in ({'exists': False}, {'exists': True, 'roth': True, 'woth': True}):
            self.assertTrue(expression(
                release_kiosk_hardened_gids={'plugdev': '64', 'input': '996'},
                release_kiosk_hardened_pcscd={'stat': stat},
            ))

    def run_storage(self, *, volumes=('actual-labeled-volume',), containers=('old-container',),
                    running=True, mounted=False, queue=True, service='nfc-agent',
                    cp_error=None, stray=False, record=None, created_labels=None):
        calls = [] if record is None else record
        archive_buffer = io.BytesIO()
        with tarfile.open(fileobj=archive_buffer, mode='w') as archive:
            for suffix in (('', '-wal', '-shm') if queue else ()):
                content = ('queue' + suffix).encode()
                member = tarfile.TarInfo('data/nfc-agent-queue.db' + suffix)
                member.size = len(content)
                archive.addfile(member, io.BytesIO(content))
            if stray:
                member = tarfile.TarInfo('data/nfc-agent-queue.db-wal')
                member.size = 3
                archive.addfile(member, io.BytesIO(b'wal'))
        archive = archive_buffer.getvalue()

        def run(argv, **kwargs):
            calls.append((argv, kwargs))
            command = argv[1]
            result = b''
            rc = 0
            if command == 'volume':
                if argv[2] == 'inspect':
                    labels = created_labels if created_labels is not None else {
                        'com.docker.compose.project': 'fixture-project',
                        'com.docker.compose.volume': service + '-data',
                        'com.docker.compose.version': '2.39.4',
                    }
                    result = json.dumps([{'Labels': labels}]).encode()
                else:
                    result = '\n'.join(volumes).encode()
            elif command == 'compose':
                result = b'2.39.4\n'
            elif command == 'ps':
                result = '\n'.join(containers).encode()
            elif command == 'inspect':
                result = json.dumps([{'State': {'Running': running}, 'Mounts':
                    [{'Destination': '/app/nfc-agent/data'}] if mounted else []}]).encode()
            elif command == 'cp':
                result = archive
                rc = 1 if cp_error else 0
            return SimpleNamespace(stdout=result, returncode=rc, args=argv,
                                   stderr=(cp_error or '').encode())

        with mock.patch.dict(os.environ, AGENT_PROJECT='fixture-project', AGENT_SERVICE=service,
                             AGENT_CONTAINER_FILTERS=json.dumps(['label=com.docker.compose.project=fixture-project',
                                                                 'label=com.docker.compose.oneoff=False']),
                             AGENT_IMAGE='fixture-candidate'), mock.patch('subprocess.run', side_effect=run):
            try:
                exec(compile(self.script, '<hardened-storage-task>', 'exec'), {})
            except SystemExit as error:
                if error.code != 0:
                    raise
        return calls

    def test_fresh_terminal_creates_compose_volume_before_chown(self):
        for service in ('nfc-agent', 'torque-agent'):
            with self.subTest(service=service):
                calls = self.run_storage(volumes=(), containers=(), service=service)
                volume = 'fixture-project_' + service + '-data'
                self.assertEqual([argv[1] for argv, _ in calls],
                                 ['volume', 'ps', 'compose', 'volume', 'volume', 'run'])
                self.assertIn('label=com.docker.compose.project=fixture-project', calls[0][0])
                self.assertIn('label=com.docker.compose.volume=' + service + '-data', calls[0][0])
                self.assertEqual(calls[2][0], ['docker', 'compose', 'version', '--short'])
                self.assertEqual(calls[3][0], ['docker', 'volume', 'create',
                    '--label', 'com.docker.compose.project=fixture-project',
                    '--label', 'com.docker.compose.volume=' + service + '-data',
                    '--label', 'com.docker.compose.version=2.39.4', volume])
                self.assertEqual(calls[4][0], ['docker', 'volume', 'inspect', volume])
                self.assertEqual(calls[5][0], ['docker', 'run', '--rm', '--network', 'none',
                    '--user', '0:0', '--mount', 'type=volume,src=' + volume + ',dst=/data',
                    '--entrypoint', 'chown', 'fixture-candidate', '-R', '10001:10001', '/data'])

    def test_fresh_terminal_rejects_conflicting_volume_before_chown(self):
        for labels in ({}, {'com.docker.compose.project': 'other-project',
                            'com.docker.compose.volume': 'nfc-agent-data'},
                       {'com.docker.compose.project': 'fixture-project',
                        'com.docker.compose.volume': 'other-data'}):
            with self.subTest(labels=labels):
                with self.assertRaisesRegex(SystemExit, 'Conflicting Compose data volume'):
                    self.run_storage(volumes=(), containers=(), created_labels=labels,
                                     record=(calls := []))
                self.assertNotIn('run', [argv[1] for argv, _ in calls])

    def test_absent_volume_with_existing_container_fails_before_stopping(self):
        with self.assertRaisesRegex(SystemExit, 'no Compose data volume'):
            self.run_storage(volumes=())

    def test_old_data_without_queue_database_fails_before_volume_mutation(self):
        for running in (False, True):
            with self.subTest(running=running):
                with self.assertRaisesRegex(SystemExit, 'no queue database'):
                    self.run_storage(queue=False, stray=True, running=running, record=(calls := []))
                commands = [argv[1] for argv, _ in calls]
                self.assertNotIn('run', commands)
                self.assertEqual(commands.count('start'), 1 if running else 0)

    def test_ambiguous_volume_fails_before_stopping_writers(self):
        with self.assertRaisesRegex(SystemExit, 'exactly one Compose data volume'):
            self.run_storage(volumes=('one', 'two'))

    def test_legacy_queue_copy_is_after_stop_and_before_recursive_chown(self):
        calls = self.run_storage()
        commands = [argv[1] for argv, _ in calls]
        self.assertLess(commands.index('stop'), commands.index('cp'))
        maintenance = [(argv, options) for argv, options in calls if argv[1] == 'run']
        self.assertEqual(len(maintenance), 2)
        for argv, _ in maintenance:
            self.assertIn('type=volume,src=actual-labeled-volume,dst=/data', argv)
            self.assertEqual(argv[argv.index('--user') + 1], '0:0')
        self.assertEqual(maintenance[-1][0][-3:], ['-R', '10001:10001', '/data'])
        self.copy_script = maintenance[0][0][-1]
        self.archive = maintenance[0][1]['input']
        # Exercise the actual maintenance program with a temporary volume path.
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory)
            with mock.patch('pathlib.Path', return_value=target), mock.patch('sys.stdin',
                            SimpleNamespace(buffer=io.BytesIO(self.archive))):
                exec(self.copy_script, {})
            for suffix in ('', '-wal', '-shm'):
                self.assertEqual((target / ('nfc-agent-queue.db' + suffix)).read_bytes(), ('queue' + suffix).encode())
            (target / 'nfc-agent-queue.db').write_bytes(b'existing-volume-queue')
            with mock.patch('pathlib.Path', return_value=target), mock.patch('sys.stdin',
                            SimpleNamespace(buffer=io.BytesIO(self.archive))):
                exec(self.copy_script, {})
            self.assertEqual((target / 'nfc-agent-queue.db').read_bytes(), b'existing-volume-queue')

    def test_missing_or_already_hardened_old_queue_only_chowns(self):
        for options in ({'containers': ()}, {'mounted': True},
                        {'service': 'torque-agent'}):
            with self.subTest(options=options):
                calls = self.run_storage(**options)
                self.assertNotIn('cp', [argv[1] for argv, _ in calls])
                maintenance = [argv for argv, _ in calls if argv[1] == 'run']
                self.assertEqual(len(maintenance), 1)
                self.assertIn('chown', maintenance[0])

    def test_stopped_legacy_container_queue_is_also_migrated(self):
        calls = self.run_storage(running=False)
        commands = [argv[1] for argv, _ in calls]
        self.assertNotIn('stop', commands)
        self.assertNotIn('exec', commands)
        self.assertIn('cp', commands)
        self.assertEqual(commands.count('run'), 2)

    def test_missing_queue_or_data_directory_only_chowns(self):
        for running in (False, True):
            for options in ({'queue': False}, {'cp_error':
                    'Error response from daemon: Could not find the file /app/nfc-agent/data/. in container old-container'}):
                with self.subTest(running=running, options=options):
                    calls = self.run_storage(running=running, **options)
                    commands = [argv[1] for argv, _ in calls]
                    self.assertIn('cp', commands)
                    self.assertNotIn('exec', commands)
                    maintenance = [argv for argv, _ in calls if argv[1] == 'run']
                    self.assertEqual(len(maintenance), 1)
                    self.assertIn('chown', maintenance[0])

    def test_other_copy_errors_fail_without_volume_mutation(self):
        for running in (False, True):
            with self.subTest(running=running), self.assertRaises(subprocess.CalledProcessError):
                self.run_storage(running=running, cp_error='Error response from daemon: permission denied')

    def test_prepare_supplies_client_defaults_for_all_host_policy_templates(self):
        task = self.tasks[0]['block'][0]
        self.assertEqual(task['when'], "'torque-agent' in release_kiosk_services")
        defaults = yaml.safe_load((TASKS.parent.parent / 'client/defaults/main.yml').read_text())
        environment = Environment(undefined=StrictUndefined)
        environment.filters['bool'] = bool
        expression = environment.compile_expression(
            task['ansible.builtin.set_fact']['torque_agent_hid_links'][3:-3])
        host_files = yaml.safe_load((TASKS.parent / 'vars/main.yml').read_text())['release_kiosk_torque_host_files']
        templates = [{'src': item['source'].removeprefix('templates/')} for item in host_files
                     if item['source'] in ('templates/torque-bluetooth-guard.service.j2', 'templates/99-torque-wrench-hid.rules.j2')]
        self.assertEqual(len(templates), 2)
        override = [{'vendor_id': '1234', 'product_id': '5678', 'name': 'wrench',
                     'uniq': 'aa:bb', 'link_name': 'torque-wrench'}]
        for variables in ({}, {'torque_agent_hid_links': override}):
            links = expression(**variables)
            self.assertEqual(links, variables.get('torque_agent_hid_links', defaults['torque_agent_hid_links']))
            for template in templates:
                source = (TASKS.parent.parent / 'client/templates' / template['src']).read_text()
                rendered = environment.from_string(source).render(
                    client_agents_hardened=True, torque_agent_hid_links=links)
                if template['src'].endswith('rules.j2') and variables:
                    self.assertIn('input/by-id/torque-wrench', rendered)

    def test_guard_group_is_ensured_before_stopping_anything(self):
        block = self.tasks[0]['block']
        names = [task['name'] for task in block]
        index = names.index('Ensure the host group for the hardened torque guard exists')
        self.assertLess(index, names.index('Read numeric groups required by enabled agents'))
        include = block[index]
        self.assertEqual(include['when'], "'torque-agent' in release_kiosk_services")
        self.assertTrue(include['ansible.builtin.include_tasks'].endswith('/client/tasks/agents_hardened_group.yml'))
        group_tasks = yaml.safe_load((TASKS.parent.parent / 'client/tasks/agents_hardened_group.yml').read_text())
        create = group_tasks[-1]['ansible.builtin.group']
        self.assertEqual((create['name'], create['gid']), ('kiosk-agent', 10001))
        self.assertEqual(group_tasks[-1]['when'], 'client_agents_hardened_gid_group.rc == 2')
        guard = (TASKS.parent.parent / 'client/templates/torque-bluetooth-guard.service.j2').read_text()
        self.assertIn('Group=10001', guard)

    def test_guard_must_stay_running_after_hardened_start(self):
        torque = yaml.safe_load((TASKS / 'torque_host.yml').read_text())
        names = [task['name'] for task in torque]
        start = names.index('Start the torque guard before Compose recreation')
        check = names.index('Require the torque guard to stay running')
        self.assertEqual(check, start + 1)
        self.assertTrue(torque[check]['ansible.builtin.include_tasks'].endswith('/client/tasks/torque_guard_running.yml'))
        running = yaml.safe_load((TASKS.parent.parent / 'client/tasks/torque_guard_running.yml').read_text())
        environment = Environment(undefined=StrictUndefined)
        first_until = [environment.compile_expression(c) for c in running[0]['until']]
        second_failed = environment.compile_expression(running[2]['failed_when'])
        first = {'stdout_lines': ['MainPID=4242', 'ActiveState=active']}
        self.assertTrue(all(c(torque_guard_first=first) for c in first_until))
        for lines in (['MainPID=0', 'ActiveState=activating'], ['MainPID=0', 'ActiveState=failed']):
            self.assertFalse(all(c(torque_guard_first={'stdout_lines': lines}) for c in first_until))
        environment.filters['sort'] = sorted
        second_failed = environment.compile_expression(running[2]['failed_when'])
        self.assertFalse(second_failed(torque_guard_first=first,
                                       torque_guard_second={'stdout_lines': ['ActiveState=active', 'MainPID=4242']}))
        for lines in (['ActiveState=active', 'MainPID=4300'], ['ActiveState=failed', 'MainPID=0']):
            self.assertTrue(second_failed(torque_guard_first=first, torque_guard_second={'stdout_lines': lines}))

    def test_client_role_ensures_guard_group_and_running_on_hardened_hosts(self):
        tasks = yaml.safe_load((TASKS.parent.parent / 'client/tasks/torque-agent.yml').read_text())
        names = [task['name'] for task in tasks]
        group = names.index('Ensure the host group for the hardened torque guard exists')
        self.assertLess(group, names.index('Deploy torque Bluetooth guard systemd unit'))
        running = names.index('Require the torque guard to stay running')
        self.assertLess(names.index('Restart fail-closed torque Bluetooth guard after release changes'), running)
        for index in (group, running):
            self.assertEqual(tasks[index]['when'], 'client_agents_hardened | default(false) | bool')
