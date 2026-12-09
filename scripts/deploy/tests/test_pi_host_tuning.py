import importlib.util
import os
from pathlib import Path
from unittest import mock

import yaml

ROOT = Path(__file__).resolve().parents[3]
ROLES = ROOT / "infrastructure/ansible/roles"


def _text(path: str) -> str:
    return (ROLES / path).read_text()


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
    body = _text("release_kiosk/tasks/host-hdmi-4kp60.yml")
    assert "ansible.builtin.reboot" not in body
    assert "remote_src: true" in body
    inventory = yaml.safe_load((ROOT / "infrastructure/ansible/inventory.yml").read_text())
    kiosks = inventory["all"]["children"]["clients"]["children"]["kiosk"]["hosts"]
    assert [h for h, v in kiosks.items() if v.get("kiosk_hdmi_enable_4kp60")] == ["raspberrypi4"]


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
