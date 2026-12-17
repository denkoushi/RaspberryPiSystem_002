from pathlib import Path
import re

import yaml


ROLES = Path(__file__).resolve().parents[3] / "infrastructure/ansible/roles"
RULE = "90-kiosk-usb-camera-power.rules"


def test_c270_rule_targets_only_the_usb_device():
    rule_lines = [
        line
        for line in (ROLES / "kiosk/files" / RULE).read_text().splitlines()
        if line and not line.startswith("#")
    ]
    assert len(rule_lines) == 1
    keys = dict(re.findall(r'(\S+?)(?:==|=)"([^"]*)"', rule_lines[0]))
    assert keys == {
        "ACTION": "add",
        "SUBSYSTEM": "usb",
        "ENV{DEVTYPE}": "usb_device",
        "ATTR{idVendor}": "046d",
        "ATTR{idProduct}": "0825",
        "TEST": "power/control",
        "ATTR{power/control}": "on",
    }
    assert 'ATTR{power/control}="on"' in rule_lines[0]


def test_c270_rule_is_installed_by_provisioning_and_release():
    install, apply = yaml.safe_load((ROLES / "kiosk/tasks/usb-camera-power.yml").read_text())
    assert install["ansible.builtin.copy"] == {
        "src": RULE,
        "dest": f"/etc/udev/rules.d/{RULE}",
        "owner": "root",
        "group": "root",
        "mode": "0644",
    }
    assert apply["when"] == f"{install['register']}.changed"
    assert apply["loop"][0] == "udevadm control --reload-rules"
    assert "--attr-match=idVendor=046d --attr-match=idProduct=0825 --action=add" in apply["loop"][1]

    provision = yaml.safe_load((ROLES / "kiosk/tasks/main.yml").read_text())
    shared = next(task for task in provision if task.get("ansible.builtin.import_tasks") == "usb-camera-power.yml")
    assert "'kiosk' in group_names" in shared["when"]
    assert "terminal_release_mode | default('full') == 'full'" in shared["when"]

    release = yaml.safe_load((ROLES / "release_kiosk/tasks/main.yml").read_text())
    release_steps = release[0]["block"][1]["block"]
    step = next(s for s in release_steps if s["name"] == "Converge the Pi4 kiosk USB camera power rule")
    assert step["when"] == "manage_kiosk_browser | default(false) | bool"
    assert step["block"][0]["ansible.builtin.include_role"] == {"name": "kiosk", "tasks_from": "usb-camera-power"}
    assert step["rescue"][0]["ansible.builtin.debug"]
