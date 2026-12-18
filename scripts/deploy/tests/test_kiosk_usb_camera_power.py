from pathlib import Path
import re
import unittest

import yaml


ROLES = Path(__file__).resolve().parents[3] / "infrastructure/ansible/roles"
RULE = "90-kiosk-usb-camera-power.rules"


class KioskUsbCameraPowerTest(unittest.TestCase):
    def test_c270_rule_acts_after_uvcvideo_binds(self) -> None:
        rule_lines = [
            line
            for line in (ROLES / "kiosk/files" / RULE).read_text().splitlines()
            if line and not line.startswith("#")
        ]
        self.assertEqual(len(rule_lines), 1)
        keys = dict(re.findall(r'(\S+?)(?:==|\+=|=)"([^"]*)"', rule_lines[0]))
        self.assertEqual(
            keys,
            {
                "ACTION": "bind",
                "SUBSYSTEM": "usb",
                "ENV{DEVTYPE}": "usb_interface",
                "DRIVER": "uvcvideo",
                "ATTRS{idVendor}": "046d",
                "ATTRS{idProduct}": "0825",
                "RUN": "/bin/sh -c 'echo on > /sys%p/../power/control'",
            },
        )

    def test_c270_rule_is_installed_by_provisioning_and_release(self) -> None:
        install, reload_rules, apply_now = yaml.safe_load(
            (ROLES / "kiosk/tasks/usb-camera-power.yml").read_text()
        )
        self.assertEqual(
            install["ansible.builtin.copy"],
            {
                "src": RULE,
                "dest": f"/etc/udev/rules.d/{RULE}",
                "owner": "root",
                "group": "root",
                "mode": "0644",
            },
        )
        self.assertNotIn("when", reload_rules)
        self.assertEqual(reload_rules["ansible.builtin.command"], "udevadm control --reload-rules")
        shell = apply_now["ansible.builtin.shell"]
        self.assertIn('= 046d ]', shell)
        self.assertIn('= 0825 ]', shell)
        self.assertIn('echo on > "$dev/power/control"', shell)

        provision = yaml.safe_load((ROLES / "kiosk/tasks/main.yml").read_text())
        shared = next(
            task for task in provision if task.get("ansible.builtin.import_tasks") == "usb-camera-power.yml"
        )
        self.assertIn("'kiosk' in group_names", shared["when"])
        self.assertIn("terminal_release_mode | default('full') == 'full'", shared["when"])

        release = yaml.safe_load((ROLES / "release_kiosk/tasks/main.yml").read_text())
        release_steps = release[0]["block"][1]["block"]
        step = next(s for s in release_steps if s["name"] == "Converge the Pi4 kiosk USB camera power rule")
        self.assertEqual(step["when"], "manage_kiosk_browser | default(false) | bool")
        self.assertEqual(
            step["block"][0]["ansible.builtin.include_role"],
            {"name": "kiosk", "tasks_from": "usb-camera-power"},
        )
        self.assertIn("ansible.builtin.debug", step["rescue"][0])


if __name__ == "__main__":
    unittest.main()
