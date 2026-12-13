"""Hard-coded Pi4 agent lists must match the client-agent catalog.

The canonical list of agent kinds (nfc-agent, barcode-agent, torque-agent) is
`agents` in scripts/deploy/client-agent-catalog.json. Many files repeat
the names. This test fails with the file path and the missing/extra kinds when a
kind is added to or removed from the catalog but one of those lists is not.
Places already checked by scripts/deploy/tests/test_client_agent_contract_matrix.py
(ALLOWED_DOCKER_SERVICES, docker-compose.client.yml services) are not repeated.
"""
from __future__ import annotations

import importlib.util
import json
import re
import sys
import unittest
from pathlib import Path
from types import ModuleType

import yaml

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts" / "ci"))



def _short(agent_id: str) -> str:
    return agent_id.removesuffix("-agent")


def _read(relative: str) -> str:
    return (ROOT / relative).read_text(encoding="utf-8")


def _yaml(relative: str):
    return yaml.safe_load(_read(relative))


def _load(name: str, relative: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name, ROOT / relative)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


class Pi4AgentKindsMatchRegistryTest(unittest.TestCase):
    maxDiff = None

    @classmethod
    def setUpClass(cls) -> None:
        raw = json.loads(_read("scripts/deploy/client-agent-catalog.json"))
        # JSON key order is the canonical order.
        cls.kinds: dict[str, str] = {
            agent_id: item["hostSelector"]["hostVar"] for agent_id, item in raw["agents"].items()
        }
        cls.ids = list(cls.kinds)
        cls.shorts = [_short(i) for i in cls.ids]

    def setUp(self) -> None:
        self.issues: list[str] = []

    def finish(self) -> None:
        if self.issues:
            self.fail("agent list drift from catalog:\n- " + "\n- ".join(sorted(self.issues)))

    def check_set(self, where: str, actual, expected=None) -> None:
        expected = set(self.ids if expected is None else expected)
        actual = set(actual)
        for name in sorted(expected - actual):
            self.issues.append(f"{where}: missing agent {name}")
        for name in sorted(actual - expected):
            self.issues.append(f"{where}: extra agent {name}")

    def check_order(self, where: str, actual) -> None:
        if list(actual) != self.ids:
            self.issues.append(f"{where}: {list(actual)} != catalog order {self.ids}")

    def check_equal(self, where: str, actual, expected) -> None:
        if actual != expected:
            self.issues.append(f"{where}: {actual!r} != expected {expected!r}")

    # ------------------------------------------------------------------ Python
    def test_python_scripts(self) -> None:
        path = "scripts/deploy/rolling_release/terminal_device_maintenance.py"
        maintenance = _load("pi4_kinds_device_maintenance", path)
        self.check_set(f"{path} AGENTS", maintenance.AGENTS)
        self.check_set(f"{path} STATUS_AGENT_NAMES keys", maintenance.STATUS_AGENT_NAMES, self.shorts)
        for short, agent_id in maintenance.STATUS_AGENT_NAMES.items():
            self.check_equal(f"{path} STATUS_AGENT_NAMES[{short}]", agent_id, f"{short}-agent")

        path = "clients/status-agent/terminal_agent_health.py"
        health = _load("pi4_kinds_terminal_agent_health", path)
        self.check_set(f"{path} AGENTS", health.AGENTS, self.shorts)
        for short, spec in health.AGENTS.items():
            self.check_equal(
                f"{path} AGENTS[{short}].enabled_key", spec.enabled_key,
                f"TERMINAL_AGENT_HEALTH_{short.upper()}_ENABLED",
            )

        path = "clients/status-agent/status-agent.py"
        defaults = re.findall(
            r'setdefault\("TERMINAL_AGENT_HEALTH_([A-Z0-9]+)_ENABLED",\s*"0"\)', _read(path)
        )
        self.check_set(f"{path} TERMINAL_AGENT_HEALTH_*_ENABLED defaults", {d.lower() for d in defaults}, self.shorts)
        self.finish()

    # ----------------------------------------------------------------- Ansible
    def test_release_kiosk_role(self) -> None:
        # The role builds every agent list from the catalog, so what is checked here is that
        # it reads the catalog and keeps no agent kind written out by hand.
        path = "infrastructure/ansible/roles/release_kiosk/vars/main.yml"
        variables = _yaml(path)
        self.assertIn("client-agent-catalog.json", str(variables["release_kiosk_client_agent_catalog"]))
        self.check_equal(
            f"{path} release_kiosk_known_agent_services", variables["release_kiosk_known_agent_services"],
            "{{ release_kiosk_client_agent_catalog.agents | list }}",
        )
        for name in ("release_kiosk_enabled_agent_services", "release_kiosk_agent_images",
                     "release_kiosk_rollback_agent_images", "release_kiosk_agent_staged_files"):
            self.assertIsInstance(variables[name], str, name)
        for agent_id in self.ids:
            for name in ("release_kiosk_known_agent_services", "release_kiosk_enabled_agent_services",
                         "release_kiosk_rollback_agent_images"):
                if agent_id in str(variables[name]):
                    self.issues.append(f"{path} {name} names {agent_id} by hand")
        # torque-agent has its own image variable; every other kind must not.
        self.check_equal(
            f"{path} release_kiosk_agent_images", re.findall(r"'([a-z0-9-]+-agent)'", variables["release_kiosk_agent_images"]),
            ["torque-agent"] if "torque-agent" in self.ids else [],
        )
        self.check_set(f"{path} agent host files", variables["release_kiosk_agent_host_files"], ["torque-agent"])

        path = "infrastructure/ansible/roles/release_kiosk/defaults/main.yml"
        defaults = _yaml(path)
        self.check_equal(
            f"{path} release_kiosk_agent_services", defaults["release_kiosk_agent_services"],
            "{{ release_kiosk_known_agent_services }}",
        )
        image_keys = {m.group(1) for k in defaults if (m := re.fullmatch(r"release_kiosk_([a-z0-9]+)_image", k))}
        self.check_set(f"{path} release_kiosk_<name>_image", image_keys, ["torque"])

        path = "infrastructure/ansible/roles/release_kiosk/tasks/prepare.yml"
        facts: dict = {}
        for task in _yaml(path):
            facts.update(task.get("ansible.builtin.set_fact") or {})
        self.check_equal(f"{path} release_kiosk_candidate_images", facts.get("release_kiosk_candidate_images"),
                         "{{ release_kiosk_agent_images }}")
        self.check_equal(f"{path} release_kiosk_rollback_images", facts.get("release_kiosk_rollback_images"),
                         "{{ release_kiosk_rollback_agent_images }}")

        path = "infrastructure/ansible/roles/release_kiosk/tasks/health_checks.yml"
        probes = [t for t in _yaml(path) if str(t.get("name", "")).startswith("Verify the Pi4 ") and "agent" in str(t["name"])
                  and "status-agent" not in str(t["name"])]
        self.check_equal(f"{path} agent health tasks", [t["name"] for t in probes], ["Verify the Pi4 agents"])
        self.assertIn("release_kiosk_known_agent_services", str(probes[0]["loop"]))

        template_dir = "infrastructure/ansible/roles/release_kiosk/templates/client-compose"
        self.check_set(f"{template_dir} per-agent parts", [f.name.removesuffix(".yml.j2") for f in (ROOT / template_dir).glob("*.yml.j2")])
        self.finish()

    def test_status_agent_and_common_role(self) -> None:
        path = "infrastructure/ansible/templates/status-agent.conf.j2"
        conf = _read(path)
        found = {}
        for line in conf.splitlines():
            m = re.match(r"TERMINAL_AGENT_HEALTH_([A-Z0-9]+)_ENABLED=", line)
            if m:
                found[m.group(1).lower()] = line
        self.check_set(f"{path} TERMINAL_AGENT_HEALTH_*_ENABLED", found, self.shorts)
        for agent_id, host_var in self.kinds.items():
            line = found.get(_short(agent_id))
            if line is not None and host_var not in line:
                self.issues.append(f"{path}: {agent_id} line does not use {host_var}")

        for path in ("infrastructure/ansible/playbooks/watch-cam.yml", "infrastructure/ansible/playbooks/zero-edge.yml"):
            plays = [p for p in _yaml(path) if "terminal_agent_maintenance_leases" in (p.get("vars") or {})]
            if not plays:
                self.issues.append(f"{path}: no play with agent flags found")
            for play in plays:
                flags = {k for k in play["vars"] if re.fullmatch(r"[a-z0-9]+_agent_(enabled|client_id)", k)}
                for agent_id, host_var in self.kinds.items():
                    if host_var not in flags:
                        self.issues.append(f"{path}: missing flag {host_var} for {agent_id}")
                for extra in sorted(flags - set(self.kinds.values())):
                    self.issues.append(f"{path}: extra agent flag {extra}")

        path = "infrastructure/ansible/roles/common/tasks/main.yml"
        built: dict[str, str] = {}
        for task in _yaml(path):
            for key, value in (task.get("ansible.builtin.set_fact") or {}).items():
                m = re.fullmatch(r"([a-z0-9]+)_agent_image_build_needed", key)
                if m:
                    built[f"{m.group(1)}-agent"] = str(value)
        self.check_set(f"{path} *_agent_image_build_needed", built)
        for agent_id, text in built.items():
            for needle in (f"^clients/{agent_id}/", f"Dockerfile\\.{agent_id}$"):
                if needle not in text:
                    self.issues.append(f"{path}: {agent_id}_image_build_needed does not look for {needle}")

        self.finish()

    # ---------------------------------------------------------------------- CI
    def test_ci_and_scripts(self) -> None:
        path = ".github/workflows/ci.yml"
        entries = []
        for job in (_yaml(path).get("jobs") or {}).values():
            include = ((job.get("strategy") or {}).get("matrix") or {}).get("include") or []
            if isinstance(include, str) and "outputs.pi4_agent_publish_matrix" in include:
                # The publish matrix is rendered from the catalog by classify_changes.py.
                include = _load("_kinds_classify_changes", "scripts/ci/classify_changes.py").pi4_agent_publish_matrix()
            if not isinstance(include, list):
                continue
            entries += [e for e in include if isinstance(e, dict) and re.fullmatch(r"infrastructure/docker/Dockerfile\.[a-z0-9]+-agent", str(e.get("dockerfile", "")))]
        self.check_set(f"{path} image build matrix", [e["service"] for e in entries])
        for entry in entries:
            agent_id = entry["service"]
            self.check_equal(f"{path} matrix[{agent_id}] repository", entry.get("repository"), f"raspisys-{agent_id}")
            self.check_equal(f"{path} matrix[{agent_id}] dockerfile", entry.get("dockerfile"), f"infrastructure/docker/Dockerfile.{agent_id}")

        self.finish()

    # --------------------------------------------------------------- API / Web
    def test_api_and_web(self) -> None:
        path = "apps/api/src/services/clients/client-telemetry-alert-policy.ts"
        match = re.search(r"TERMINAL_AGENTS\s*=\s*\[([^\]]*)\]\s*as const", _read(path))
        if match is None:
            self.issues.append(f"{path}: TERMINAL_AGENTS list not found")
        else:
            self.check_set(f"{path} TERMINAL_AGENTS", re.findall(r"""['"]([a-z0-9-]+)['"]""", match.group(1)), self.shorts)

        path = "apps/web/src/pages/admin/ClientPeripheralChips.tsx"
        match = re.search(r"PERIPHERAL_LABELS[^=]*=\s*\{(.*?)\};", _read(path), flags=re.DOTALL)
        if match is None:
            self.issues.append(f"{path}: PERIPHERAL_LABELS not found")
        else:
            self.check_set(f"{path} PERIPHERAL_LABELS keys", re.findall(r"""([A-Za-z0-9_]+|'[^']+'|"[^"]+")\s*:""", match.group(1).replace("'", "").replace('"', "")), self.shorts)

        path = "apps/api/src/services/kiosk-inquiry/system-notice-sources.ts"
        match = re.search(r"agentNames[^=]*=\s*\{(.*?)\};", _read(path), flags=re.DOTALL)
        if match is None:
            self.issues.append(f"{path}: agentNames not found")
        else:
            self.check_set(f"{path} agentNames keys", re.findall(r"""([A-Za-z0-9_]+)\s*:\s*['"]""", match.group(1)), self.shorts)
        self.finish()


if __name__ == "__main__":
    unittest.main()
