from pathlib import Path
import unittest

from jinja2 import Environment, StrictUndefined
import yaml


ROOT = Path(__file__).resolve().parents[3]
ANSIBLE = ROOT / 'infrastructure/ansible'
CONF = '/etc/ssh/sshd_config.d/00-security-hardening.conf'


class KioskSshHardeningTest(unittest.TestCase):
    def setUp(self):
        self.release = yaml.safe_load((ANSIBLE / 'roles/release_kiosk/tasks/main.yml').read_text())
        self.tasks = yaml.safe_load((ANSIBLE / 'roles/kiosk/tasks/ssh-hardening.yml').read_text())
        self.variables = yaml.safe_load((ANSIBLE / 'group_vars/all.yml').read_text())

    def find_block(self, tasks):
        for task in tasks:
            if task.get('name') == 'Converge the Pi4 kiosk SSH hardening':
                return task
            for key in ('block', 'rescue', 'always'):
                if key in task:
                    found = self.find_block(task[key])
                    if found:
                        return found
        return None

    def test_release_kiosk_includes_ssh_hardening_with_rescue(self):
        block = self.find_block(self.release)
        self.assertIsNotNone(block)
        include = block['block'][0]['ansible.builtin.include_role']
        self.assertEqual((include['name'], include['tasks_from']), ('kiosk', 'ssh-hardening'))
        self.assertTrue(block['rescue'])

    def test_signage_and_zero_edge_include_ssh_hardening(self):
        signage = yaml.safe_load((ANSIBLE / 'roles/release_signage/tasks/main.yml').read_text())
        zero_edge = yaml.safe_load((ANSIBLE / 'playbooks/zero-edge.yml').read_text())
        block = next(t for t in signage[0]['block']
                     if t['name'] == 'Converge the Pi3 Signage SSH hardening')
        self.assertTrue(block['rescue'])
        for task in (block['block'][0], zero_edge[0]['tasks'][-1]):
            include = task['ansible.builtin.include_role']
            self.assertEqual((include['name'], include['tasks_from']), ('kiosk', 'ssh-hardening'))

    def test_validation_precedes_reload_and_reload_only_on_change(self):
        inner = self.tasks[0]['block']
        template_index = next(i for i, t in enumerate(inner) if 'ansible.builtin.template' in t)
        validate_index = next(i for i, t in enumerate(inner)
                              if t.get('ansible.builtin.command') == '/usr/sbin/sshd -t')
        reload_index = next(i for i, t in enumerate(inner) if 'ansible.builtin.systemd' in t)
        self.assertLess(template_index, validate_index)
        self.assertLess(validate_index, reload_index)
        template = inner[template_index]
        self.assertEqual(template['ansible.builtin.template']['dest'], CONF)
        self.assertTrue(template['ansible.builtin.template']['src'].endswith('templates/sshd-hardening.conf.j2'))
        self.assertNotIn('notify', template)
        systemd = inner[reload_index]
        self.assertEqual(systemd['ansible.builtin.systemd']['state'], 'reloaded')
        self.assertEqual(systemd['when'], f"{template['register']} is changed")
        self.assertEqual(self.tasks[0]['rescue'][-1]['ansible.builtin.fail']['msg'][:20], 'SSH hardening failed')

    def test_password_authentication_is_off_in_rendered_drop_in(self):
        self.assertEqual(self.variables['ssh_password_authentication'], 'no')
        source = (ANSIBLE / 'templates/sshd-hardening.conf.j2').read_text()
        rendered = Environment(undefined=StrictUndefined).from_string(source).render(**self.variables)
        self.assertIn('PasswordAuthentication no', rendered)
        self.assertIn('KbdInteractiveAuthentication no', rendered)


if __name__ == '__main__':
    unittest.main()
