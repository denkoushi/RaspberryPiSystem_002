from pathlib import Path
import unittest

import yaml


ANSIBLE = Path(__file__).resolve().parents[3] / 'infrastructure/ansible'
UNITS = ['wayvnc.service', 'wayvnc-control.service']


def walk(tasks):
    for task in tasks:
        yield task
        for key in ('block', 'rescue', 'always'):
            yield from walk(task.get(key, []))


def load(path):
    return yaml.safe_load((ANSIBLE / path).read_text())


class VncDisabledTest(unittest.TestCase):
    def test_release_kiosk_includes_it_with_rescue(self):
        block = next(t for t in walk(load('roles/release_kiosk/tasks/main.yml'))
                     if t.get('name') == 'Converge the Pi4 kiosk VNC disable')
        include = block['block'][0]['ansible.builtin.include_role']
        self.assertEqual((include['name'], include['tasks_from']), ('kiosk', 'vnc-disable'))
        self.assertTrue(block['rescue'])

    def test_both_units_are_stopped_disabled_and_masked(self):
        tasks = {t['name']: t for t in load('roles/kiosk/tasks/vnc-disable.yml')}
        picked = tasks['Pick the wayvnc units that exist']['ansible.builtin.set_fact']
        for unit in UNITS:
            self.assertIn(f"'{unit}'", picked['kiosk_vnc_existing_units'])
        systemd = tasks['Stop, disable and mask wayvnc']['ansible.builtin.systemd']
        self.assertEqual((systemd['state'], systemd['enabled'], systemd['masked']),
                         ('stopped', False, True))

    def test_pi5_masks_the_units_and_no_rule_allows_vnc(self):
        variables = load('group_vars/all.yml')
        self.assertLessEqual(set(UNITS), set(variables['server_unused_systemd_units_to_mask']))
        self.assertEqual(variables['ufw_vnc_retired_networks'],
                         ['192.168.10.0/24', '192.168.128.0/24', '100.64.0.0/10'])
        commands = [t.get('ansible.builtin.command', '') for t in load('roles/server/tasks/security.yml')]
        vnc = [c for c in commands if 'port 5900' in c]
        self.assertEqual(len(vnc), 1)
        self.assertTrue(vnc[0].startswith('ufw delete allow'))
        self.assertIn('192.168.10.0/24', variables['ufw_ssh_allowed_networks'])


if __name__ == '__main__':
    unittest.main()
