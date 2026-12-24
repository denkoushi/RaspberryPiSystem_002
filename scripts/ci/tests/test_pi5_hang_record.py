from pathlib import Path
import unittest

import yaml
from jinja2 import Environment


ROOT = Path(__file__).resolve().parents[3]
ANSIBLE = ROOT / 'infrastructure/ansible'
TASKS = ANSIBLE / 'roles/server/tasks'
PLAYBOOK = ANSIBLE / 'playbooks/prepare-pi5-hang-record.yml'
CONTRACTS = ROOT / 'scripts/ci/run-deploy-contracts-local.sh'
LINE = 'dtoverlay=ramoops-pi5,total-size=0x40000,console-size=0x20000'


class Pi5HangRecordTest(unittest.TestCase):
    def setUp(self):
        self.text = (TASKS / 'hang-record.yml').read_text()
        self.tasks = yaml.safe_load(self.text)
        self.defaults = yaml.safe_load((ANSIBLE / 'roles/server/defaults/main.yml').read_text())

    def test_values(self):
        self.assertEqual(self.defaults['pi5_hang_record_config_txt_line'], LINE)
        sysctls = self.defaults['pi5_hang_record_sysctls']
        self.assertEqual({k: v['present'] for k, v in sysctls.items()}, {
            'kernel.hung_task_timeout_secs': 20,
            'kernel.hung_task_check_interval_secs': 5,
            'kernel.hung_task_warnings': -1,
            'kernel.printk': '4 4 1 3',
        })
        self.assertEqual([v['absent'] for v in sysctls.values()], [120, 0, 10, '3 4 1 3'])

    def test_drop_in_has_no_automatic_reboot(self):
        template = (ANSIBLE / 'templates/pi5-hang-record-sysctl.conf.j2').read_text()
        rendered = Environment(trim_blocks=True).from_string(template).render(self.defaults)
        self.assertEqual(rendered.splitlines()[1:], [
            'kernel.hung_task_timeout_secs=20',
            'kernel.hung_task_check_interval_secs=5',
            'kernel.hung_task_warnings=-1',
            'kernel.printk=4 4 1 3',
        ])
        for text in (self.text, rendered, PLAYBOOK.read_text()):
            self.assertNotRegex(text, r'panic|ansible\.builtin\.reboot|systemctl reboot')

    def test_drop_in_is_read_after_the_os_printk_file(self):
        path = Path(self.defaults['pi5_hang_record_sysctl_path'])
        self.assertEqual(path.parent, Path('/etc/sysctl.d'))
        self.assertGreater(path.name, '98-rpi.conf')
        old = next(t for t in self.tasks if 'pi5_hang_record_old_sysctl_path' in str(t))
        self.assertEqual(old['ansible.builtin.file']['state'], 'absent')
        self.assertNotIn('when', old)

    def test_reuses_the_shared_config_txt_task(self):
        task = next(t for t in self.tasks if 'ansible.builtin.include_role' in t)
        self.assertEqual(task['ansible.builtin.include_role'],
                         {'name': 'release_kiosk', 'tasks_from': 'host-config-txt-line.yml'})
        self.assertRegex(LINE, task['vars']['release_kiosk_config_txt_key_regex'])
        self.assertEqual(task['when'], "pi5_hang_record_state == 'present'")

    def test_revert_removes_only_the_managed_line(self):
        block = next(t for t in self.tasks if 'block' in t)
        self.assertEqual(block['when'], "pi5_hang_record_state == 'absent'")
        facts = next(t for t in block['block'] if 'ansible.builtin.set_fact' in t)['ansible.builtin.set_fact']
        env = Environment()
        env.filters['b64decode'] = lambda value: value
        expression = facts['pi5_hang_record_kept_lines'].strip()[2:-2]
        kept = env.compile_expression(expression)(
            pi5_hang_record_config_txt={'content': f'dtparam=audio=on\n[all]\ndtoverlay=ramoops-pi5\n{LINE}\n'},
            pi5_hang_record_config_txt_line=LINE)
        self.assertEqual(kept, ['dtparam=audio=on', '[all]', 'dtoverlay=ramoops-pi5'])

    def test_only_the_dedicated_playbook_delivers_it(self):
        playbook = PLAYBOOK.read_text()
        self.assertRegex(playbook, r'hosts:\s*server')
        self.assertIn('pi5_hang_record_delivery_approved | default(false) | bool', playbook)
        self.assertNotIn('hang-record', (TASKS / 'main.yml').read_text())
        self.assertIn('playbooks/prepare-pi5-hang-record.yml', CONTRACTS.read_text())


if __name__ == '__main__':
    unittest.main()
