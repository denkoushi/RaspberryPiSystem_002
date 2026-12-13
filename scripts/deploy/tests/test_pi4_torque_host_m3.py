"""M3: the torque host files ride the standard Pi4 release (real release_kiosk task files, real ansible-playbook).

The controller helper is replaced by a fake that prints what the real one prints
(scripts/deploy/tests/test_torque_bluetooth_adapter.py pins those messages).
"""
from __future__ import annotations

import shutil
import tempfile
import unittest
from pathlib import Path

import yaml

from scripts.deploy.tests import test_pi4_agent_lifecycle_m2 as m2

TASKS = m2.TASKS
CLIENT_TASKS = m2.ROOT / "infrastructure/ansible/roles/client/tasks"
NFC, TORQUE = m2.NFC, m2.TORQUE


def when_expression(task: dict) -> str:
    when = task["when"]
    return " and ".join(f"({item})" for item in ([when] if isinstance(when, str) else when))


GUARD_UNIT = "/etc/systemd/system/torque-bluetooth-guard.service"
TORQUE_DESTS = [
    "/usr/local/libexec/torque-bluetooth-adapter",
    "/etc/systemd/system/torque-bluetooth-adapter@.service",
    "/usr/local/libexec/torque-bluetooth-guard",
    GUARD_UNIT,
    "/etc/udev/rules.d/90-torque-bluetooth-adapter.rules",
    "/etc/udev/rules.d/99-torque-wrench-hid.rules",
]
DISCOVERY = {
    "one": "echo hci0",
    "none": "echo 'expected exactly one configured external Bluetooth controller; found 0' >&2; exit 8",
    "two": "echo 'expected exactly one configured external Bluetooth controller; found 2' >&2; exit 8",
}


def names(path: Path) -> list[str]:
    return [task.get("name", "") for task in yaml.safe_load(path.read_text(encoding="utf-8"))]


@unittest.skipUnless(shutil.which("ansible-playbook"), "ansible-core is required")
class Pi4TorqueHostM3Tests(unittest.TestCase):
    ansible = m2.Pi4AgentLifecycleM2Tests.ansible

    def setUp(self) -> None:
        self.root = Path(tempfile.mkdtemp(prefix="pi4-torque-host-m3-"))
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.dev = m2.Device(self.root)
        self.runs = 0
        self.stage = self.root / "stage"
        self.stage.mkdir()

    def helper(self, discovery: str) -> Path:
        helper = self.stage / "torque-bluetooth-adapter"
        helper.write_text(f"#!/bin/sh\n[ \"$1\" = --discover ] || exit 2\n{DISCOVERY[discovery]}\n", encoding="utf-8")
        helper.chmod(0o755)
        return helper

    def variables(self, services: list[str], cutover: bool = False, **extra: object) -> dict:
        variables = {
            "release_kiosk_services": services,
            "release_torque_cutover": cutover,
            "release_kiosk_stage_dir": str(self.stage),
        }
        variables.update(extra)
        return variables

    # ---- prepare: refuse an ambiguous controller before any change ----
    def prepare_discovery(self, discovery: str, services: list[str], cutover: bool = False) -> m2.Run:
        self.helper(discovery)
        tasks = [
            m2.task_named(TASKS / "prepare.yml", "Find the exact torque Bluetooth controller with the staged helper before any change"),
            m2.task_named(TASKS / "prepare.yml", "Refuse an ambiguous torque Bluetooth controller before any change"),
        ]
        return self.ansible(tasks, self.variables(services, cutover))

    def test_prepare_lets_one_or_no_adapter_through_and_stops_on_two(self) -> None:
        for discovery in ("one", "none"):
            with self.subTest(discovery):
                run = self.prepare_discovery(discovery, [NFC, TORQUE])
                self.assertEqual(run.rc, 0, run.text)
        run = self.prepare_discovery("two", [NFC, TORQUE])
        self.assertNotEqual(run.rc, 0)
        self.assertIn("ambiguous or unreadable", run.text)

    def test_prepare_skips_the_controller_without_torque_and_in_torque_cutover(self) -> None:
        for services, cutover in (([NFC], False), ([TORQUE], True)):
            with self.subTest(services=services, cutover=cutover):
                run = self.prepare_discovery("two", services, cutover)
                self.assertEqual(run.rc, 0, run.text)

    # ---- prepare: the six host files join the backed-up file transaction ----
    def staged_dests(self, services: list[str], cutover: bool = False) -> list[str]:
        task = m2.task_named(TASKS / "prepare.yml", "Define the Pi4 staged file transaction")
        variables = self.variables(
            services, cutover,
            status_agent_user="status", manage_kiosk_browser=False,
            release_kiosk_candidate_compose=str(self.stage / "compose.yml"),
            release_kiosk_project_dir=str(self.dev.project),
        )
        run = self.ansible([task], variables, {"dests": "release_kiosk_files | map(attribute='dest') | list",
                                               "srcs": "release_kiosk_files | map(attribute='src') | list"})
        self.assertEqual(run.rc, 0, run.text)
        for src in run.data["srcs"]:
            self.assertTrue(src.startswith(str(self.stage)), src)
        return [dest for dest in run.data["dests"] if dest in TORQUE_DESTS]

    def test_torque_host_files_are_staged_only_for_a_standard_torque_release(self) -> None:
        self.assertEqual(self.staged_dests([NFC, TORQUE]), TORQUE_DESTS)
        self.assertEqual(self.staged_dests([NFC]), [])
        self.assertEqual(self.staged_dests([TORQUE], cutover=True), [])

    # ---- switch: power OFF and check only when the files changed or torque is new ----
    def switch_decisions(self, discovery: str, *, changed: list[str], install: bool = False) -> m2.Run:
        helper = self.helper(discovery)
        path = TASKS / "torque_host.yml"
        tasks = [
            m2.task_named(path, "Find which torque host files this release changed"),
            m2.task_named(path, "Find the exact torque Bluetooth controller"),
            m2.task_named(path, "Remember the exact torque Bluetooth controller"),
        ]
        tasks[1]["ansible.builtin.command"] = f"{helper} --discover"
        results = [{"item": {"dest": dest}, "changed": dest in changed} for dest in TORQUE_DESTS]
        variables = self.variables(
            [NFC, TORQUE],
            release_kiosk_install={"results": results},
            release_kiosk_install_services=[TORQUE] if install else [],
        )
        dump = {
            "changed": "release_kiosk_torque_host_changed",
            "controller": "release_kiosk_torque_controller",
            "power_off": when_expression(m2.task_named(path, "Power the exact torque Bluetooth controller OFF for changed or new torque host files")),
            "status": when_expression(m2.task_named(path, "Require the torque guard to keep the controller OFF")),
        }
        return self.ansible(tasks, variables, dump)

    def test_an_unchanged_release_only_keeps_the_guard_running(self) -> None:
        run = self.switch_decisions("one", changed=[])
        self.assertEqual(run.rc, 0, run.text)
        self.assertEqual(run.data, {"changed": False, "controller": "hci0", "power_off": False, "status": False})

    def test_a_changed_file_powers_the_controller_off_and_checks_it(self) -> None:
        run = self.switch_decisions("one", changed=["/etc/udev/rules.d/90-torque-bluetooth-adapter.rules"])
        self.assertEqual(run.rc, 0, run.text)
        self.assertEqual((run.data["changed"], run.data["power_off"], run.data["status"]), (True, True, True))

    def test_a_new_torque_install_powers_off_even_when_no_file_reports_a_change(self) -> None:
        run = self.switch_decisions("one", changed=[], install=True)
        self.assertEqual(run.rc, 0, run.text)
        self.assertEqual((run.data["power_off"], run.data["status"]), (True, True))

    def test_the_guard_counts_as_introduced_only_when_systemd_does_not_know_it(self) -> None:
        task = m2.task_named(TASKS / "switch.yml", "Remember whether this release introduces the torque guard")
        for lines, expected in ((["LoadState=not-found", "ActiveState=inactive", "UnitFileState="], True),
                                (["LoadState=loaded", "ActiveState=active", "UnitFileState=enabled"], False)):
            with self.subTest(lines=lines):
                run = self.ansible([task], self.variables([NFC, TORQUE], release_kiosk_torque_guard_before={"stdout_lines": lines}),
                                   {"introduced": "release_kiosk_torque_guard_introduced"})
                self.assertEqual(run.rc, 0, run.text)
                self.assertEqual(run.data["introduced"], expected)

    # ---- rollback: the guard goes back to its earlier state; unproven stops keep the files ----
    def test_rollback_returns_the_guard_to_its_captured_state(self) -> None:
        block = m2.task_named(TASKS / "rollback.yml", "Return the torque guard to its state before the release")
        restore = block["block"][0]["ansible.builtin.systemd"]
        cases = (
            (["LoadState=loaded", "ActiveState=active", "UnitFileState=enabled"], True, "restarted", True),
            (["LoadState=loaded", "ActiveState=active", "UnitFileState=enabled"], False, "started", True),
            (["LoadState=loaded", "ActiveState=inactive", "UnitFileState=disabled"], True, "stopped", False),
        )
        for lines, changed, state, enabled in cases:
            with self.subTest(lines=lines, changed=changed):
                variables = self.variables([NFC, TORQUE], release_kiosk_torque_guard_before={"stdout_lines": lines},
                                           release_kiosk_torque_host_changed=changed)
                set_vars = {"name": "Vars", "ansible.builtin.set_fact": {key: value for key, value in block["vars"].items()}}
                run = self.ansible([set_vars], variables, {"state": restore["state"].strip()[2:-2], "enabled": restore["enabled"][3:-3]})
                self.assertEqual(run.rc, 0, run.text)
                self.assertEqual((run.data["state"].strip(), run.data["enabled"]), (state, enabled))

    def test_rollback_keeps_torque_files_when_the_new_guard_was_not_proven_stopped(self) -> None:
        task = m2.task_named(TASKS / "rollback.yml", "Remove newly introduced Pi4 files without a backup")
        keep = task["when"][-1]
        for flag, expected in ((True, False), (False, True)):
            with self.subTest(keep_files=flag):
                run = self.ansible([], self.variables([NFC, TORQUE], release_kiosk_rollback_torque_keep_files=flag,
                                                      item={"item": {"dest": GUARD_UNIT}}),
                                   {"remove": keep})
                self.assertEqual(run.rc, 0, run.text)
                self.assertEqual(run.data["remove"], expected)

    def test_no_adapter_skips_power_off_and_two_adapters_stop(self) -> None:
        run = self.switch_decisions("none", changed=TORQUE_DESTS, install=True)
        self.assertEqual(run.rc, 0, run.text)
        self.assertEqual((run.data["controller"], run.data["power_off"], run.data["status"]), ("", False, False))
        self.assertNotEqual(self.switch_decisions("two", changed=[]).rc, 0)

    # ---- wiring ----
    def test_rollback_stops_an_introduced_guard_first_and_reapplies_restored_files_before_agents(self) -> None:
        order = names(TASKS / "rollback.yml")
        stop = order.index("Stop the torque guard this release introduced before removing its files")
        restore = order.index("Restore backed-up Pi4 release files")
        rules = order.index("Apply the restored torque udev rules")
        guard = order.index("Return the torque guard to its state before the release")
        agents = order.index("Restore Pi4 agents from the captured image tags without restarting torque ownership")
        self.assertLess(stop, restore)
        self.assertLess(restore, rules)
        self.assertLess(rules, guard)
        self.assertLess(guard, agents)

    def test_switch_applies_torque_host_files_before_compose_and_one_power_off_file_is_shared(self) -> None:
        order = names(TASKS / "switch.yml")
        self.assertLess(order.index("Create the torque helper directory"), order.index("Install the staged Pi4 release files with standard backups"))
        self.assertLess(order.index("Capture the torque guard state for rollback"), order.index("Install the staged Pi4 release files with standard backups"))
        self.assertLess(order.index("Apply the torque host files before Compose recreation"),
                        order.index("Recreate only enabled Pi4 agents from pre-pulled images"))
        self.assertNotIn("torque-bluetooth-guard", (TASKS / "agents_hardened_prep.yml").read_text(encoding="utf-8"))
        for path in (CLIENT_TASKS / "torque-agent.yml", TASKS / "torque_host.yml"):
            self.assertIn("torque_controller_power_off.yml", path.read_text(encoding="utf-8"))
        self.assertNotIn("--power-off", (CLIENT_TASKS / "torque-agent.yml").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
