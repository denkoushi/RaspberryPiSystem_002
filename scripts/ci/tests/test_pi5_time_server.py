from pathlib import Path
import re
import unittest

try:
    import yaml
except ImportError:  # pragma: no cover
    yaml = None


ROOT = Path(__file__).resolve().parents[3]
ANSIBLE = ROOT / 'infrastructure/ansible'
TASKS = ANSIBLE / 'roles/server/tasks'
TEMPLATE = ANSIBLE / 'templates/pi5-chrony-time-server.conf.j2'
PLAYBOOK = ANSIBLE / 'playbooks/prepare-pi5-time-server.yml'
GROUP_VARS = ANSIBLE / 'group_vars/all.yml'
CONTRACTS = ROOT / 'scripts/ci/run-deploy-contracts-local.sh'


class Pi5TimeServerTest(unittest.TestCase):
    def test_task_file_contract(self):
        text = (TASKS / 'time-server.yml').read_text()
        self.assertRegex(text, r'ansible\.builtin\.apt:\s+name: chrony\s+state: present')
        self.assertRegex(text, r'confdir')
        self.assertIn('ansible.builtin.assert', text)
        self.assertIn('dest: /etc/chrony/conf.d/raspi-time-server.conf', text)
        self.assertIn('port 123 proto udp', text)
        self.assertIn('pi5_time_server_allowed_networks', text)
        self.assertRegex(text, r'name: chrony\s+enabled: true\s+state: started')
        self.assertNotIn('server_release_mode', text)

    def test_confdir_assert_pattern_matches_after_jinja(self):
        # Ansible reads the pattern through a Jinja string literal, where a
        # single '\b' becomes a backspace character and never matches.
        try:
            import jinja2
        except ImportError:  # pragma: no cover
            self.skipTest('jinja2 is not installed')
        text = (TASKS / 'time-server.yml').read_text()
        literal = re.search(r"is search\(('[^']*')\)", text).group(1)
        pattern = jinja2.Environment().compile_expression(literal)()
        self.assertRegex('# x\nconfdir /etc/chrony/conf.d\n', pattern)
        self.assertNotRegex('#confdir /etc/chrony/conf.d\nconfdir /etc/chrony/conf.dx\n', pattern)

    def test_main_import_after_wifi_reconnect(self):
        text = (TASKS / 'main.yml').read_text()
        self.assertRegex(text, r'import_tasks: time-server\.yml\n\s+when: server_release_mode == \'full\'')
        self.assertGreater(text.index('time-server.yml'), text.index('wifi-reconnect.yml'))

    def test_delivery_playbook_contract(self):
        text = PLAYBOOK.read_text()
        self.assertRegex(text, r'hosts:\s*server')
        self.assertIn('pi5_time_server_delivery_approved', text)
        self.assertIn('tasks_from: time-server.yml', text)

    def test_template_serves_lan_only_from_synced_clock(self):
        text = TEMPLATE.read_text()
        self.assertIn('allow {{', text)
        self.assertIsNone(re.search(r'^\s*local\b', text, re.M))
        self.assertIsNone(re.search(r'^\s*(pool|server)\b', text, re.M))

    def test_group_vars(self):
        text = GROUP_VARS.read_text()
        if yaml is not None:
            data = yaml.safe_load(text)
            self.assertEqual(data['pi5_time_server_allowed_networks'], ['192.168.10.0/24'])
            self.assertIn('123/udp', data['security_monitor_allowed_listen_ports'].split())
        else:
            self.assertRegex(text, r'pi5_time_server_allowed_networks:\s+- "192\.168\.10\.0/24"')
            self.assertRegex(text, r'security_monitor_allowed_listen_ports: "[^"]*\b123/udp\b')

    def test_static_contract_list(self):
        self.assertIn('playbooks/prepare-pi5-time-server.yml', CONTRACTS.read_text())


if __name__ == '__main__':
    unittest.main()
