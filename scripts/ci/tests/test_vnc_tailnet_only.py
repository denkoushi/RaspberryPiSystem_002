from pathlib import Path
import unittest

import yaml


ANSIBLE = Path(__file__).resolve().parents[3] / 'infrastructure/ansible'


def walk(tasks):
    for task in tasks:
        yield task
        for key in ('block', 'rescue', 'always'):
            yield from walk(task.get(key, []))


def load(path):
    return yaml.safe_load((ANSIBLE / path).read_text())


class VncTailnetOnlyTest(unittest.TestCase):
    def setUp(self):
        self.tasks = {t['name']: t for t in walk(load('roles/kiosk/tasks/vnc-tailnet-only.yml'))}

    def test_release_kiosk_includes_it_with_rescue(self):
        block = next(t for t in walk(load('roles/release_kiosk/tasks/main.yml'))
                     if t.get('name') == 'Converge the Pi4 kiosk VNC tailnet limit')
        include = block['block'][0]['ansible.builtin.include_role']
        self.assertEqual((include['name'], include['tasks_from']), ('kiosk', 'vnc-tailnet-only'))
        self.assertTrue(block['rescue'])

    def test_drop_in_denies_all_but_the_allowed_variable(self):
        content = self.tasks['Deploy the wayvnc drop-in']['ansible.builtin.copy']['content']
        self.assertIn('IPAddressDeny=any', content)
        self.assertIn('IPAddressAllow=localhost {{ ufw_vnc_allowed_networks', content)

    def test_restart_only_when_changed_and_running(self):
        self.assertEqual(self.tasks['Restart the running wayvnc to apply the drop-in']['when'],
                         ['kiosk_vnc_dropin is changed', 'kiosk_vnc_active_before.rc | default(1) == 0'])

    def test_enforcement_is_probed_before_the_drop_in(self):
        names = list(self.tasks)
        self.assertLess(names.index('Verify that the kernel enforces IPAddressDeny'),
                        names.index('Deploy the wayvnc drop-in'))

    def test_rescue_restores_only_a_rewritten_drop_in(self):
        for name in ('Restore the previous wayvnc drop-in', 'Remove the new wayvnc drop-in'):
            self.assertIn('kiosk_vnc_dropin | default({}) is changed', self.tasks[name]['when'])

    def test_retired_vnc_allow_rules_are_deleted(self):
        task = next(t for t in load('roles/server/tasks/security.yml')
                    if t['name'] == 'Remove retired VNC allow rules')
        self.assertIn('ufw delete allow from', task['ansible.builtin.command'])
        self.assertIn('ufw_vnc_retired_networks', task['loop'])
        self.assertEqual(load('group_vars/all.yml')['ufw_vnc_retired_networks'],
                         ['192.168.10.0/24', '192.168.128.0/24'])

    def test_vnc_is_tailnet_only_and_lan_ssh_stays(self):
        variables = load('group_vars/all.yml')
        self.assertEqual(variables['ufw_vnc_allowed_networks'], ['100.64.0.0/10'])
        self.assertIn('192.168.10.0/24', variables['ufw_ssh_allowed_networks'])


if __name__ == '__main__':
    unittest.main()
