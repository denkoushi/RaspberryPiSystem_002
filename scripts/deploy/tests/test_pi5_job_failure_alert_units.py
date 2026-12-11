import pathlib
import unittest

import yaml
from jinja2 import Environment, StrictUndefined


ROOT = pathlib.Path(__file__).resolve().parents[3]
TEMPLATES = ROOT / "infrastructure/ansible/templates"
ALERT_TEMPLATE = TEMPLATES / "pi5-job-failure-alert@.service.j2"
WATCHED_SERVICES = ("security-monitor.service.j2", "storage-maintenance.service.j2")
MONITORING_TASKS = ROOT / "infrastructure/ansible/roles/server/tasks/monitoring.yml"


def unit_section(text: str) -> str:
    return text.split("[Service]", 1)[0]


class Pi5JobFailureAlertUnitTests(unittest.TestCase):
    def test_watched_services_queue_the_alert_on_failure(self) -> None:
        for name in WATCHED_SERVICES:
            with self.subTest(name=name):
                text = (TEMPLATES / name).read_text(encoding="utf-8")
                self.assertIn("OnFailure=pi5-job-failure-alert@%n.service\n", unit_section(text))

    def test_alert_unit_writes_the_named_inbox_alert(self) -> None:
        rendered = (
            Environment(undefined=StrictUndefined)
            .from_string(ALERT_TEMPLATE.read_text(encoding="utf-8"))
            .render(alert_script_path="/opt/RaspberryPiSystem_002/scripts/generate-alert.sh")
        )
        self.assertIn(
            'ExecStart=/bin/bash /opt/RaspberryPiSystem_002/scripts/generate-alert.sh pi5-scheduled-job-failed:%i '
            '"Pi5 の定期処理 %i が失敗しました。" "service=%i;failureType=service-failed"',
            rendered,
        )
        self.assertIn("Type=oneshot", rendered)

    def test_monitoring_installs_the_alert_unit_before_the_watched_units_and_reloads(self) -> None:
        tasks = yaml.safe_load(MONITORING_TASKS.read_text(encoding="utf-8"))
        names = [task["name"] for task in tasks]
        alert_index = names.index("Deploy Pi5 scheduled job failure alert service")
        alert = tasks[alert_index]
        self.assertEqual(alert["ansible.builtin.template"]["dest"], "/etc/systemd/system/pi5-job-failure-alert@.service")
        self.assertNotIn("when", alert)
        self.assertLess(alert_index, names.index("Deploy security monitor service"))
        self.assertLess(alert_index, names.index("Deploy storage maintenance service"))
        for reload in ("Reload systemd daemon if security monitor units changed", "Reload systemd daemon if storage maintenance units changed"):
            with self.subTest(reload=reload):
                self.assertIn("pi5_job_failure_alert_unit is changed", " ".join(tasks[names.index(reload)]["when"]))


if __name__ == "__main__":
    unittest.main()
