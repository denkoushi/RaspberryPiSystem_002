import importlib.util
import os
import unittest
from pathlib import Path
from unittest import mock

import yaml
from jinja2 import Environment

ROOT = Path(__file__).resolve().parents[3]
ROLES = ROOT / "infrastructure/ansible/roles"


def _text(path: str) -> str:
    return (ROLES / path).read_text()


class KioskJournaldTest(unittest.TestCase):
    def test_persistent_journal_limits(self):
        tasks = yaml.safe_load(_text("release_kiosk/tasks/host-journald.yml"))[0]["block"]
        assert_idx, assert_task = next(
            (i, task) for i, task in enumerate(tasks)
            if "ansible.builtin.assert" in task
            and "kiosk_storage_type" in str(task["ansible.builtin.assert"].get("that", ""))
        )
        copy_idx, copy_task = next(
            (i, task) for i, task in enumerate(tasks)
            if task.get("ansible.builtin.copy", {}).get("dest") ==
            "/etc/systemd/journald.conf.d/50-raspi-persistent.conf"
        )
        self.assertLess(assert_idx, copy_idx)

        group_vars = yaml.safe_load((ROOT / "infrastructure/ansible/group_vars/all.yml").read_text())
        valid_storage_types = group_vars["kiosk_valid_storage_types"]
        env = Environment(keep_trailing_newline=True)
        assert_expr = env.compile_expression(assert_task["ansible.builtin.assert"]["that"][0])
        self.assertTrue(assert_expr(kiosk_valid_storage_types=valid_storage_types))
        for valid in (None, "sd", "ssd"):
            self.assertTrue(assert_expr(kiosk_storage_type=valid, kiosk_valid_storage_types=valid_storage_types))
        for invalid in ("nvme", "", "SSD", 123, False, []):
            with self.subTest(invalid=invalid):
                self.assertFalse(assert_expr(kiosk_storage_type=invalid, kiosk_valid_storage_types=valid_storage_types))

        template = env.from_string(copy_task["ansible.builtin.copy"]["content"])
        original = """# Managed by Ansible (roles/release_kiosk/tasks/host-journald.yml).
[Journal]
Storage=persistent
SystemMaxUse=200M
SystemKeepFree=1G
SyncIntervalSec=5m
"""
        self.assertEqual(template.render(), original)
        self.assertEqual(template.render(kiosk_storage_type=None), original)
        self.assertEqual(template.render(kiosk_storage_type="sd"), original)
        self.assertEqual(template.render(kiosk_storage_type="ssd"), original.replace("200M", "2G"))


def test_pi5_cgroup_memory_is_imported_after_journald_and_env_gated():
    main = yaml.safe_load(_text("release_pi5/tasks/main.yml"))
    steps = main[0]["block"] if "block" in main[0] else main
    names = [s.get("ansible.builtin.import_tasks") for s in steps]
    assert "host-journald.yml" in names
    index = names.index("host-journald.yml")
    cgroup = steps[index + 1]
    assert cgroup["ansible.builtin.import_tasks"] == "host-cgroup-memory.yml"
    assert cgroup["when"] == "lookup('ansible.builtin.env', 'PI5_CGROUP_MEMORY_ENABLE') == 'true'"

    body = _text("release_pi5/tasks/host-cgroup-memory.yml")
    assert "ansible.builtin.reboot" not in body
    assert "backup: true" not in body
    assert "remote_src: true" in body
    assert "rescue:" in body


def test_pi5_cgroup_env_is_forwarded_and_validated():
    spec = importlib.util.spec_from_file_location("standard_release", ROOT / "scripts/deploy/standard-ansible-release.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    with mock.patch.dict(os.environ, {"PI5_CGROUP_MEMORY_ENABLE": "true"}, clear=True):
        assert module.cgroup_memory_environment() == {"PI5_CGROUP_MEMORY_ENABLE": "true"}
    with mock.patch.dict(os.environ, {"PI5_CGROUP_MEMORY_ENABLE": "yes"}, clear=True):
        try:
            module.cgroup_memory_environment()
        except module.UsageError:
            pass
        else:
            raise AssertionError("invalid value accepted")


def test_signage_swappiness_uses_sysctl_w_only():
    health = yaml.safe_load(_text("release_signage/tasks/health.yml"))
    names = [s.get("ansible.builtin.import_tasks") for s in health]
    assert names.index("host-swappiness.yml") == names.index("host-status-agent-storage.yml") + 1
    body = _text("release_signage/tasks/host-swappiness.yml")
    assert "/etc/sysctl.d/90-raspi-signage-swappiness.conf" in body
    assert "vm.swappiness=100" in body
    assert "sysctl, -w, vm.swappiness=100" in body
    assert "--system" not in body
    assert "/proc/sys/vm/swappiness" in body
    assert "rescue:" in body


def test_kiosk_rpi_swap_upgrade_is_wired_and_limited():
    main = yaml.safe_load(_text("release_kiosk/tasks/main.yml"))
    steps = main[0]["block"][1]["block"]
    step = next(s for s in steps if s["name"] == "Converge the Pi4 kiosk rpi-swap package")
    assert step["block"][0]["ansible.builtin.include_role"] == {"name": "kiosk", "tasks_from": "rpi-swap-upgrade"}
    assert step["rescue"]
    body = _text("kiosk/tasks/rpi-swap-upgrade.yml")
    assert "only_upgrade: true" in body
    assert "dpkg, --compare-versions" in body
    assert "version_type" not in body
    assert "apt-get, -s, --no-install-recommends, install, --only-upgrade, rpi-swap" in body
    assert "^Remv " in body
    assert "ansible.builtin.reboot" not in body


def test_hermes_egress_memory_limit_is_128m():
    compose = yaml.safe_load((ROOT / "infrastructure/docker/docker-compose.phase3.yml").read_text())
    for name in ("business-hermes-egress", "business-hermes-chat-egress"):
        assert compose["services"][name]["mem_limit"] == "128m"


def test_kiosk_hdmi_4kp60_is_opt_in_post_task_without_reboot():
    playbook = (ROOT / "infrastructure/ansible/playbooks/deploy-release-standard.yml").read_text()
    assert playbook.index("tasks_from: host-journald") < playbook.index("tasks_from: host-hdmi-4kp60")
    tasks = yaml.safe_load(_text("release_kiosk/tasks/host-hdmi-4kp60.yml"))
    assert tasks[0]["when"] == "kiosk_hdmi_enable_4kp60 | default(false) | bool"
    assert tasks[0]["rescue"]
    assert tasks[0]["block"][0]["ansible.builtin.include_tasks"] == "host-config-txt-line.yml"
    body = _text("release_kiosk/tasks/host-hdmi-4kp60.yml") + _text("release_kiosk/tasks/host-config-txt-line.yml")
    assert "ansible.builtin.reboot" not in body
    assert "remote_src: true" in body
    inventory = yaml.safe_load((ROOT / "infrastructure/ansible/inventory.yml").read_text())
    kiosks = inventory["all"]["children"]["clients"]["children"]["kiosk"]["hosts"]
    assert [h for h, v in kiosks.items() if v.get("kiosk_hdmi_enable_4kp60")] == ["raspberrypi4"]


def test_kiosk_disable_onboard_wifi_is_opt_in_post_task_without_reboot():
    playbook = (ROOT / "infrastructure/ansible/playbooks/deploy-release-standard.yml").read_text()
    assert (
        playbook.index("tasks_from: host-hdmi-4kp60")
        < playbook.index("tasks_from: host-disable-onboard-wifi")
        < playbook.index("tasks_from: host-timesyncd")
    )
    tasks = yaml.safe_load(_text("release_kiosk/tasks/host-disable-onboard-wifi.yml"))
    assert tasks[0]["when"] == "kiosk_disable_onboard_wifi | default(false) | bool"
    assert tasks[0]["rescue"]
    assert tasks[0]["block"][0]["ansible.builtin.include_tasks"] == "host-config-txt-line.yml"
    body = _text("release_kiosk/tasks/host-disable-onboard-wifi.yml") + _text("release_kiosk/tasks/host-config-txt-line.yml")
    assert "ansible.builtin.reboot" not in body
    assert "remote_src: true" in body
    inventory = yaml.safe_load((ROOT / "infrastructure/ansible/inventory.yml").read_text())
    kiosks = inventory["all"]["children"]["clients"]["children"]["kiosk"]["hosts"]
    assert [h for h, v in kiosks.items() if v.get("kiosk_disable_onboard_wifi")] == ["raspi4-assembly-01"]


def test_signage_desktop_trim_is_post_health_and_reversible():
    health = yaml.safe_load(_text("release_signage/tasks/health.yml"))
    names = [s.get("ansible.builtin.import_tasks") for s in health]
    assert names.index("host-desktop-trim.yml") == names.index("host-swappiness.yml") + 1
    body = _text("release_signage/tasks/host-desktop-trim.yml")
    assert "rescue:" in body
    assert "labwc -C /etc/xdg/raspisys-signage-labwc" in body
    # The stock labwc environment carries the xauth Xwayland wrapper that feh needs.
    assert "src: /etc/xdg/labwc/environment" in body
    assert "raspisys-signage" in body
    assert "--global" in body and "mask" in body and "unmask" in body
    for unit in (
        "wayvnc.service", "wayvnc-control.service", "cups.service", "cups.socket",
        "cups.path", "cups-browsed.service", "ModemManager.service",
    ):
        assert unit in body
    assert "rpd-labwc" in body
    assert "wf-panel-pi" in body
    assert "pgrep -u {{ release_signage_dt_user }} -x kanshi" in body
    assert "/var/lib/raspisys-signage-desktop-trim" in body
    assert "units-before.txt" in body
    assert "failed" in body
    assert "Hidden=true" not in body
    assert "/etc/raspisystem-signage" not in body
    assert "release_signage_dt_lightdm.results | selectattr('changed')" in body
    assert "name: lightdm.service" in body
    defaults = yaml.safe_load(_text("release_signage/defaults/main.yml"))
    assert defaults["release_signage_desktop_trim_enabled"] is False
    inventory = yaml.safe_load((ROOT / "infrastructure/ansible/inventory.yml").read_text())
    host = inventory["all"]["children"]["clients"]["children"]["signage"]["hosts"]["raspberrypi3"]
    assert host["release_signage_desktop_trim_enabled"] is True
    assert host["release_signage_display_mode"] == "kms"


def test_signage_display_mode_selects_lightdm_start_and_health_checks():
    defaults = yaml.safe_load(_text("release_signage/defaults/main.yml"))
    assert defaults["release_signage_display_mode"] == "x11"
    services = defaults["release_signage_services"]
    switch = yaml.safe_load(_text("release_signage/tasks/switch.yml"))
    lightdm = next(task for task in switch if task.get("ansible.builtin.systemd", {}).get("name") == "lightdm.service")
    health = yaml.safe_load(_text("release_signage/tasks/health_checks.yml"))[0]
    desktop = next(task for task in yaml.safe_load(_text("release_signage/tasks/health.yml"))
                   if task.get("ansible.builtin.import_tasks") == "host-desktop-trim.yml")
    env = Environment()
    env.filters["bool"] = bool
    health_loop = env.compile_expression(health["loop"].strip()[2:-2].strip())
    for mode, expects_lightdm in [("x11", True), ("kms", False)]:
        facts = dict(release_signage_active_display_mode=mode, release_signage_services=services,
                     release_signage_services_stopped=True)
        assert all(env.compile_expression(test)(**facts) for test in lightdm["when"]) == expects_lightdm
        assert env.compile_expression(desktop["when"])(**facts) == expects_lightdm
        assert health_loop(**facts) == (["lightdm.service"] if expects_lightdm else []) + services


def test_signage_kms_disables_lightdm_and_rollback_restores_x11_before_starting_units():
    _, enable, restore = yaml.safe_load(_text("signage/tasks/display-mode.yml"))
    assert enable["when"] == "signage_host_display_mode == 'kms'"
    assert {"name": "lightdm.service", "state": "stopped", "enabled": False} in [
        task.get("ansible.builtin.systemd") for task in enable["block"]
    ]
    assert "signage_host_display_mode == 'x11'" in restore["when"]
    assert {"name": "lightdm.service", "enabled": True} in [
        task.get("ansible.builtin.systemd") for task in restore["block"]
    ]
    rollback = yaml.safe_load(_text("release_signage/tasks/rollback.yml"))
    names = [task["name"] for task in rollback]
    restore_task = names.index("Restore X11 host settings before restoring the previous payloads")
    assert rollback[restore_task]["vars"]["signage_host_display_mode"] == "x11"
    assert restore_task < names.index("Start the restored Pi3 display manager")


def test_signage_rollback_marks_only_an_attempted_inactive_kms_service():
    probe, marker, *_ = yaml.safe_load(_text("release_signage/tasks/rollback.yml"))
    assert probe["ansible.builtin.command"] == "systemctl is-active signage-lite.service"
    assert probe["failed_when"] is False
    assert marker["ansible.builtin.copy"]["dest"] == "/etc/raspisystem-signage/kms-failed"
    env = Environment()
    env.filters["bool"] = bool
    should_probe = env.compile_expression(probe["when"])
    conditions = [env.compile_expression(condition) for condition in marker["when"]]
    assert not should_probe()
    assert not all(condition() for condition in conditions)
    for rc, expected in [(0, False), (1, False), (3, True), (4, True)]:
        facts = dict(release_signage_kms_attempted=True, release_signage_kms_service={"rc": rc})
        assert should_probe(**facts)
        assert all(condition(**facts) for condition in conditions) == expected


def test_signage_kms_preflight_requires_both_installed_packages_and_honors_failure_marker():
    _, packages, _, effective, _ = yaml.safe_load(_text("signage/tasks/kms-preflight.yml"))
    assert packages["loop"] == ["python3-kms++", "python3-pil"]
    env = Environment()
    assert env.compile_expression(packages["when"])(release_signage_display_mode="kms")
    assert not env.compile_expression(packages["when"])()
    failed = env.compile_expression(packages["failed_when"])
    assert failed(signage_kms_package={"rc": 1, "stdout": ""})
    assert failed(signage_kms_package={"rc": 0, "stdout": "config-files"})
    assert not failed(signage_kms_package={"rc": 0, "stdout": "installed"})
    select = env.from_string(effective["ansible.builtin.set_fact"]["signage_active_display_mode"])
    assert select.render(signage_kms_failed_marker={"skipped": True}) == "x11"
    for exists, expected in [(False, "kms"), (True, "x11")]:
        assert select.render(release_signage_display_mode="kms", signage_kms_failed_marker={"stat": {"exists": exists}}) == expected


def test_kiosk_timesyncd_asks_pi5_lan_first_then_pool():
    playbook = (ROOT / "infrastructure/ansible/playbooks/deploy-release-standard.yml").read_text()
    assert playbook.index("tasks_from: host-hdmi-4kp60") < playbook.index("tasks_from: host-timesyncd")
    assert playbook.index("tasks_from: host-timesyncd") < playbook.index("release_pi4_finished: true")
    tasks = yaml.safe_load(_text("release_kiosk/tasks/host-timesyncd.yml"))
    assert tasks[0]["rescue"]
    copy = next(s for s in tasks[0]["block"] if "ansible.builtin.copy" in s)["ansible.builtin.copy"]
    assert copy["dest"] == "/etc/systemd/timesyncd.conf.d/50-raspi-pi5-first.conf"
    group_vars = yaml.safe_load((ROOT / "infrastructure/ansible/group_vars/all.yml").read_text())
    rendered = Environment().from_string(copy["content"]).render(local_network=group_vars["local_network"])
    ntp = next(line for line in rendered.splitlines() if line.startswith("NTP="))
    servers = ntp.removeprefix("NTP=").split()
    # The Tailscale ACL lets kiosks reach the Pi5 on tcp:443 only, so the LAN address must be first.
    assert servers[0] == "192.168.10.229"
    assert servers[1:] == [f"{i}.debian.pool.ntp.org" for i in range(4)]
    assert "current_network" not in copy["content"]
