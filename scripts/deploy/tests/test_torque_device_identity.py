from __future__ import annotations

import re
import unittest
from pathlib import Path

from jinja2 import Environment, StrictUndefined


ROOT = Path(__file__).resolve().parents[3]
CLIENT_ROLE = ROOT / "infrastructure/ansible/roles/client"


class TorqueDeviceIdentityContractTests(unittest.TestCase):
    def test_controller_rule_and_helper_target_only_the_configured_usb_adapter(self) -> None:
        rule = (CLIENT_ROLE / "templates/90-torque-bluetooth-adapter.rules.j2").read_text()
        helper = (CLIENT_ROLE / "templates/torque-bluetooth-adapter.sh.j2").read_text()

        for fragment in (
            'SUBSYSTEM=="bluetooth"',
            'ENV{DEVTYPE}=="host"',
            'ATTRS{idVendor}=="{{ torque_agent_bluetooth_adapter.usb_vendor_id }}"',
            'ATTRS{idProduct}=="{{ torque_agent_bluetooth_adapter.usb_product_id }}"',
            'torque-bluetooth-adapter@%k.service',
            'torque-bluetooth-guard.service',
        ):
            self.assertIn(fragment, rule)
        for fragment in (
            "^hci[0-9]+$",
            "--discover",
            "--self-test",
            "--probe",
            "expected exactly one configured external Bluetooth controller",
            "idVendor",
            "idProduct",
            '"${rfkill_device}" == "${controller_path}"',
            "run_btmgmt()",
            "torque-bluetooth operation=%s result=%s status=%s",
            "--kill-after=1",
            "cut -c1-240",
            "management info did not respond",
            "for _ in {1..3}",
            "run_btmgmt power-on",
            "for _ in {1..15}",
        ):
            self.assertIn(fragment, helper)
        self.assertNotIn("bluetoothctl", helper)
        self.assertNotIn("rfkill unblock bluetooth", helper)
        self.assertNotIn("/sys/class/bluetooth/hci1", helper)
        self.assertNotIn("2>/dev/null || true", helper)
        self.assertIn('[[ "${controller_name}" =~ ^hci[0-9]+$ ]] || continue', helper)
        discover_branch = helper.index('if [[ "${hci_name}" == \'--discover\' ]]')
        discover_exit = helper.index("exit 0", discover_branch)
        probe_branch = helper.index('if [[ "${hci_name}" == \'--probe\' ]]')
        probe_exit = helper.index("exit 0", probe_branch)
        rfkill_write = helper.index("printf '0\\n'", discover_exit)
        self.assertLess(discover_branch, discover_exit)
        self.assertLess(discover_exit, rfkill_write)
        self.assertLess(probe_branch, probe_exit)
        self.assertLess(probe_exit, rfkill_write)
        self.assertLess(rfkill_write, helper.index("run_btmgmt power-on"))

        unit = (CLIENT_ROLE / "templates/torque-bluetooth-adapter@.service.j2").read_text()
        self.assertIn("TimeoutStartSec=90", unit)
        self.assertIn("TimeoutStopSec=10", unit)

        guard_unit = (CLIENT_ROLE / "templates/torque-bluetooth-guard.service.j2").read_text()
        for fragment in (
            "ExecStart=/usr/local/libexec/torque-bluetooth-guard --poll-seconds 1 --command-timeout-seconds 4",
            "Restart=always",
            "RuntimeDirectory=torque-bluetooth-guard",
            "TimeoutStopSec=10",
        ):
            self.assertIn(fragment, guard_unit)

    def test_hid_rule_requires_full_wrench_identity_before_creating_by_id_link(self) -> None:
        rule = (CLIENT_ROLE / "templates/99-torque-wrench-hid.rules.j2").read_text()

        for fragment in (
            'SUBSYSTEM=="input"',
            'KERNEL=="event*"',
            'ATTRS{id/bustype}=="0005"',
            'ATTRS{id/vendor}=="{{ wrench.vendor_id }}"',
            'ATTRS{id/product}=="{{ wrench.product_id }}"',
            'ATTRS{name}=="{{ wrench.name }}"',
            'ATTRS{uniq}=="{{ wrench.uniq }}"',
            'SYMLINK+="input/by-id/{{ wrench.link_name }}"',
        ):
            self.assertIn(fragment, rule)
        self.assertNotIn('MODE="0666"', rule)

    def test_guard_unit_and_hid_permissions_are_opt_in(self) -> None:
        environment = Environment(undefined=StrictUndefined, trim_blocks=True, lstrip_blocks=True)
        environment.filters["bool"] = lambda value: str(value).lower() in {"1", "true", "yes", "on"}
        unit = environment.from_string((
            CLIENT_ROLE / "templates/torque-bluetooth-guard.service.j2"
        ).read_text())
        rule = environment.from_string((
            CLIENT_ROLE / "templates/99-torque-wrench-hid.rules.j2"
        ).read_text())
        identity = {
            "vendor_id": "1234", "product_id": "5678", "name": "wrench",
            "uniq": "AA:BB:CC:DD:EE:FF", "link_name": "fixture-event-kbd",
        }
        legacy_unit = unit.render()
        legacy_rule = rule.render(torque_agent_hid_links=[identity])
        for value in (None, False, True, "false", "true"):
            variables = {} if value is None else {"client_agents_hardened": value}
            hardened = value is True or value == "true"
            with self.subTest(mode=value):
                rendered_unit = unit.render(**variables)
                rendered_rule = rule.render(torque_agent_hid_links=[identity], **variables)
                if hardened:
                    for line in (
                        "Group=10001", "RuntimeDirectoryMode=0770",
                        "Environment=TORQUE_GUARD_RUNTIME_MODE=0770",
                    ):
                        self.assertIn(line + "\n", rendered_unit)
                        rendered_unit = rendered_unit.replace(line + "\n", "")
                    rendered_unit = rendered_unit.replace(
                        "# Keep the host guard root; only its intent directory is shared with the agent GID.\n", ""
                    )
                    self.assertEqual(rendered_rule.count('GROUP="input", MODE="0660", '), 2)
                    rendered_rule = rendered_rule.replace('GROUP="input", MODE="0660", ', "")
                else:
                    self.assertNotIn("Group=", rendered_unit)
                    self.assertNotIn("RuntimeDirectoryMode=", rendered_unit)
                    self.assertNotIn("TORQUE_GUARD_RUNTIME_MODE", rendered_unit)
                    self.assertNotIn("GROUP=", rendered_rule)
                    self.assertNotIn("MODE=", rendered_rule)
                self.assertEqual(rendered_unit, legacy_unit)
                self.assertEqual(rendered_rule, legacy_rule)
                for action in ("add", "change"):
                    self.assertIn(f'ACTION=="{action}"', rendered_rule)
                for key in ("id/vendor", "id/product", "name", "uniq"):
                    self.assertIn(f'ATTRS{{{key}}}==', rendered_rule)
                self.assertIn('SYMLINK+="input/by-id/fixture-event-kbd"', rendered_rule)

    def test_stonebase_inventory_uses_stable_identities_and_verified_parser(self) -> None:
        inventory = (ROOT / "infrastructure/ansible/inventory.yml").read_text()
        start = inventory.index("            raspi4-kensaku-stonebase01:")
        end = inventory.index("            raspi4-sessaku-01:", start)
        host = inventory[start:end]

        for fragment in (
            "torque_agent_enabled: true",
            'torque_agent_tls_verify_mode: "insecure"',
            'usb_vendor_id: "2357"',
            'usb_product_id: "0604"',
            'path: "/dev/input/by-id/bluetooth-TOHNICHI_702902S-event-kbd"',
            'parserProfile: "cem3-btla-hogp-v1"',
            'serialNumber: "702902S"',
        ):
            self.assertIn(fragment, host)
        self.assertIsNone(re.search(r"/dev/input/event[0-9]+", host))
        self.assertIsNone(re.search(r"\bhci[0-9]+\b", host))

    def test_configuration_task_validates_and_installs_both_identity_adapters(self) -> None:
        tasks = (CLIENT_ROLE / "tasks/torque-agent.yml").read_text()
        # The power-off unit start is shared with the standard release (M3).
        self.assertIn("torque_controller_power_off.yml", tasks)
        tasks += (CLIENT_ROLE / "tasks/torque_controller_power_off.yml").read_text()
        self.assertIn("torque_udev_apply.yml", tasks)
        tasks += (CLIENT_ROLE / "tasks/torque_udev_apply.yml").read_text()
        contract = (
            ROOT / "infrastructure/ansible/roles/torque_agent_contract/tasks/main.yml"
        ).read_text()
        self.assertIn("name: torque_agent_contract", tasks)
        for fragment in (
            "torque_agent_bluetooth_adapter.usb_vendor_id",
            "torque_agent_hid_links",
            "cem3-btla-hogp-v1",
            "serialNumber",
            "torque_agent_tls_verify_mode",
        ):
            self.assertIn(fragment, contract)
        for fragment in (
            "90-torque-bluetooth-adapter.rules",
            "99-torque-wrench-hid.rules",
            "torque-bluetooth-adapter@.service",
            "udevadm control --reload-rules",
            "udevadm trigger --subsystem-match=input --property-match=ID_BUS=bluetooth --action=add",
            "Discover the exact configured torque Bluetooth controller",
            "/usr/local/libexec/torque-bluetooth-adapter --discover",
            "Prepare and synchronously verify the exact torque Bluetooth controller",
            'torque_bluetooth_controller_name: "{{ torque_bluetooth_controller_discovery.stdout | trim }}"',
            "torque-bluetooth-adapter@{{ torque_bluetooth_controller_name }}.service",
            "Require successful exact torque Bluetooth controller preparation",
            "^ExecMainCode=(0|1)$",
            "ExecMainStatus=0",
            "state: started",
            "Start exact torque Bluetooth controller preparation without interruption",
            "Read bounded exact torque Bluetooth controller journal diagnostics",
            "--lines=80 --no-pager --output=short-iso",
        ):
            self.assertIn(fragment, tasks)
        self.assertNotIn(
            "udevadm trigger --subsystem-match=bluetooth --property-match=DEVTYPE=host --action=add",
            tasks,
        )
        self.assertNotRegex(
            tasks,
            r"torque-bluetooth-adapter@\{\{[^\n]+\n\s+state: restarted",
        )
        self.assertNotIn("ExecMainCode=exited", tasks)
        self.assertIn("Verify guard initialized the exact external controller OFF", tasks)
        self.assertIn(
            "(torque_bluetooth_guard_initial_status.stdout | from_json).powered | bool",
            tasks,
        )

if __name__ == "__main__":
    unittest.main()
