"""Hard-coded Pi4 agent lists must match the registry (clientAgents).

The canonical list of agent kinds (nfc-agent, barcode-agent, torque-agent) is
`clientAgents` in scripts/deploy/terminal-profile-registry.json. Many files repeat
the names. This test fails with the file path and the missing/extra kinds when a
kind is added to or removed from the registry but one of those lists is not.
Places already checked by scripts/deploy/tests/test_client_agent_contract_matrix.py
(ALLOWED_DOCKER_SERVICES, docker-compose.client.yml services) are not repeated.
"""
from __future__ import annotations

import json
import re
import sys
import unittest
from pathlib import Path
from types import ModuleType

import yaml

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts" / "ci"))

import classify_changes
from scripts.deploy.terminal_profile_registry import load_registry
from scripts.deploy.tests.test_client_agent_contract_matrix import _load_script_module


def _short(agent_id: str) -> str:
    return agent_id.removesuffix("-agent")


def _read(relative: str) -> str:
    return (ROOT / relative).read_text(encoding="utf-8")


def _yaml(relative: str):
    return yaml.safe_load(_read(relative))


def _load(name: str, relative: str) -> ModuleType:
    return _load_script_module(name, ROOT / relative)


class Pi4AgentKindsMatchRegistryTest(unittest.TestCase):
    maxDiff = None

    @classmethod
    def setUpClass(cls) -> None:
        registry_path = "scripts/deploy/terminal-profile-registry.json"
        registry = load_registry(ROOT / registry_path)
        # load_registry validates the contracts but sorts them by id. The JSON key
        # order of clientAgents is the canonical order (deploy lists follow it).
        order = list(json.loads(_read(registry_path))["clientAgents"])
        cls.kinds: dict[str, str] = {
            agent_id: registry.client_agent(agent_id).host_selector.host_var for agent_id in order
        }
        cls.ids = list(cls.kinds)
        cls.shorts = [_short(i) for i in cls.ids]

    def setUp(self) -> None:
        self.issues: list[str] = []

    def finish(self) -> None:
        if self.issues:
            self.fail("agent list drift from registry:\n- " + "\n- ".join(sorted(self.issues)))

    def check_set(self, where: str, actual, expected=None) -> None:
        expected = set(self.ids if expected is None else expected)
        actual = set(actual)
        for name in sorted(expected - actual):
            self.issues.append(f"{where}: missing agent {name}")
        for name in sorted(actual - expected):
            self.issues.append(f"{where}: extra agent {name}")

    def check_order(self, where: str, actual) -> None:
        if list(actual) != self.ids:
            self.issues.append(f"{where}: {list(actual)} != registry order {self.ids}")

    def check_equal(self, where: str, actual, expected) -> None:
        if actual != expected:
            self.issues.append(f"{where}: {actual!r} != expected {expected!r}")

    # ------------------------------------------------------------------ Python
    def test_python_scripts(self) -> None:
        path = "scripts/deploy/release_artifact_contract.py"
        contract = _load("pi4_kinds_release_artifact_contract", path)
        self.check_order(f"{path} PI4_AGENT_SERVICES", contract.PI4_AGENT_SERVICES)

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
        path = "infrastructure/ansible/roles/release_kiosk/vars/main.yml"
        variables = _yaml(path)
        self.check_order(f"{path} release_kiosk_known_agent_services", variables["release_kiosk_known_agent_services"])
        images = variables["release_kiosk_agent_images"]
        self.check_set(f"{path} release_kiosk_agent_images", images)
        for agent_id, value in images.items():
            self.check_equal(
                f"{path} release_kiosk_agent_images[{agent_id}]", value,
                f"{{{{ release_kiosk_{_short(agent_id)}_image }}}}",
            )
        pairs = re.findall(
            r"\['([a-z0-9-]+)'\] if \(\s*\(?\s*(\w+)", str(variables["release_kiosk_enabled_agent_services"])
        )
        self.check_set(f"{path} release_kiosk_enabled_agent_services", [n for n, _ in pairs])
        for name, host_var in pairs:
            if name in self.kinds:
                self.check_equal(f"{path} release_kiosk_enabled_agent_services[{name}] host var", host_var, self.kinds[name])

        path = "infrastructure/ansible/roles/release_kiosk/defaults/main.yml"
        defaults = _yaml(path)
        self.check_order(f"{path} release_kiosk_agent_services", defaults["release_kiosk_agent_services"])
        image_keys = {m.group(1) for k in defaults if (m := re.fullmatch(r"release_kiosk_([a-z0-9]+)_image", k))}
        self.check_set(f"{path} release_kiosk_<name>_image", image_keys, self.shorts)

        path = "infrastructure/ansible/roles/release_kiosk/tasks/prepare.yml"
        facts: dict = {}
        for task in _yaml(path):
            facts.update(task.get("ansible.builtin.set_fact") or {})
        candidate = facts.get("release_kiosk_candidate_images", {})
        rollback = facts.get("release_kiosk_rollback_images", {})
        self.check_set(f"{path} release_kiosk_candidate_images", candidate)
        self.check_set(f"{path} release_kiosk_rollback_images", rollback)
        for agent_id, value in candidate.items():
            self.check_equal(
                f"{path} release_kiosk_candidate_images[{agent_id}]", value,
                f"{{{{ release_kiosk_{_short(agent_id)}_image }}}}",
            )
        for agent_id, value in rollback.items():
            if not str(value).endswith(f"-{agent_id}"):
                self.issues.append(f"{path} release_kiosk_rollback_images[{agent_id}]: {value!r} does not end with -{agent_id}")

        path = "infrastructure/ansible/roles/release_kiosk/tasks/health_checks.yml"
        counts: dict[str, int] = {}
        for task in _yaml(path):
            if str(task.get("name", "")).startswith("Verify the Pi4 ") and "agent" in str(task["name"]):
                for agent_id in re.findall(r"'([a-z0-9-]+-agent)' in", json.dumps(task.get("when"))):
                    counts[agent_id] = counts.get(agent_id, 0) + 1
        self.check_set(f"{path} per-agent health tasks", counts)
        for agent_id, count in counts.items():
            if count != 1:
                self.issues.append(f"{path}: {agent_id} has {count} health tasks, expected 1")

        path = "infrastructure/ansible/roles/release_kiosk/templates/client-compose.yml.j2"
        sections = re.findall(
            r"\{%-? *if '([a-z0-9-]+)' in compose_services *-?%\}\n  \1:\n", _read(path)
        )
        self.check_set(f"{path} service sections", sections)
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

        path = "scripts/ci/tests/test_agent_guard_inputs_literal.py"
        match = re.search(r"INPUT_LINE = re\.compile\(r\"\^\\s\*\(([^)]*)\)", _read(path))
        if match is None:
            self.issues.append(f"{path}: INPUT_LINE input names not found")
        else:
            self.check_equal(f"{path} INPUT_LINE host vars", sorted(match.group(1).split("|")), sorted(self.kinds.values()))
        self.finish()

    # ---------------------------------------------------------------------- CI
    def test_ci_and_scripts(self) -> None:
        path = ".github/workflows/ci.yml"
        entries = []
        for job in (_yaml(path).get("jobs") or {}).values():
            include = ((job.get("strategy") or {}).get("matrix") or {}).get("include") or []
            entries += [e for e in include if isinstance(e, dict) and re.fullmatch(r"infrastructure/docker/Dockerfile\.[a-z0-9]+-agent", str(e.get("dockerfile", "")))]
        self.check_set(f"{path} image build matrix", [e["service"] for e in entries])
        for entry in entries:
            agent_id = entry["service"]
            self.check_equal(f"{path} matrix[{agent_id}] repository", entry.get("repository"), f"raspisys-{agent_id}")
            self.check_equal(f"{path} matrix[{agent_id}] dockerfile", entry.get("dockerfile"), f"infrastructure/docker/Dockerfile.{agent_id}")

        path = "scripts/ci/classify_changes.py"
        artifacts = {a.service: a for a in classify_changes.PI4_AGENT_ARTIFACTS}
        self.check_set(f"{path} PI4_AGENT_ARTIFACTS", artifacts)
        for agent_id, artifact in artifacts.items():
            self.check_equal(f"{path} [{agent_id}] dockerfile", artifact.dockerfile, f"infrastructure/docker/Dockerfile.{agent_id}")
            self.check_equal(f"{path} [{agent_id}] owned_prefixes", tuple(artifact.owned_prefixes), (f"clients/{agent_id}",))
        self.check_set(f"{path} PI4_AGENT_SERVICE_NAMES", classify_changes.PI4_AGENT_SERVICE_NAMES)
        templates = re.findall(r"infrastructure/ansible/templates/([a-z0-9]+-agent)\.env\.j2", _read(path))
        self.check_set(f"{path} agent env templates", templates)

        path = "scripts/ci/deploy_impact_contract.py"
        text = _read(path)
        self.check_set(f"{path} clients/<agent>/poetry.lock", re.findall(r'"clients/([a-z0-9]+-agent)/poetry\.lock"', text))
        # haizen-agent is not a Pi4 agent kind and only lists pyproject.toml, so only missing is checked.
        self.check_set(
            f"{path} clients/<agent>/pyproject.toml",
            set(re.findall(r'"clients/([a-z0-9]+-agent)/pyproject\.toml"', text)) - {"haizen-agent"},
        )

        path = "scripts/deploy/signage-release-artifact.py"
        match = re.search(r"forbidden = \(([^)]*)\)", _read(path))
        if match is None:
            self.issues.append(f"{path}: forbidden list not found")
        else:
            self.check_set(f"{path} forbidden clients/<agent>/", re.findall(r'"clients/([a-z0-9]+-agent)/"', match.group(1)))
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
