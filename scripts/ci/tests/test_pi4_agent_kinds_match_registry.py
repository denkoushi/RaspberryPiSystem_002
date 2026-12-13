"""Agent kinds stay in one place: scripts/deploy/client-agent-catalog.json.

Everything that can be built from the catalog is built from it (Ansible, status-agent.conf,
the CI image matrix, the API and web via the generated shared-types file). What is left for
this test is the part the catalog cannot build:

- per-kind code that must exist for every kind (the status-agent checks, the compose part,
  the image build trigger, the client role's configuration and lifecycle includes), and
- places that must keep matching the catalog because they cannot read it (the torque
  compose healthcheck port), and
- the files that read the catalog must not grow a hand-written list of kinds again.

It fails with the file path and the missing/extra kinds. Places already checked by
scripts/deploy/tests/test_client_agent_contract_matrix.py (ALLOWED_DOCKER_SERVICES,
docker-compose.client.yml services, terminal-agent-health-probe.py tables, the per-kind
.env templates and client tasks) are not repeated. docs/runbooks/client-agent-addition.md
lists what a new kind needs, including what no test catches.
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
        cls.status_signals: dict[str, list[str]] = {
            item["shortName"]: item["statusSignals"] for item in raw["agents"].values()
        }
        cls.catalog = raw["agents"]
        cls.ids = list(cls.kinds)
        cls.shorts = [item["shortName"] for item in raw["agents"].values()]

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
    def test_status_agent_evaluations_match_catalog(self) -> None:
        path = "clients/status-agent/terminal_agent_health.py"
        health = _load("pi4_kinds_terminal_agent_health", path)
        self.check_set(f"{path} EVALUATED_AGENTS", health.EVALUATED_AGENTS, self.shorts)
        for short, signals in self.status_signals.items():
            try:
                observed = [o.signal for o in health.evaluate_agent(short, {"queueSize": 0})]
            except ValueError:
                self.issues.append(f"{path} evaluate_agent({short}) is missing")
            else:
                self.check_equal(f"{path} evaluate_agent({short}) signals", observed, signals)
            # Every kind also needs a peripheral report; a missing one reads as a failed probe.
            try:
                health._peripheral_report(short, {}, None)
            except ValueError:
                self.issues.append(f"{path} _peripheral_report({short}) is missing")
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

    def test_client_role_includes_every_kind(self) -> None:
        # The client role sets up each kind with its own pair of task files, chosen by the
        # catalog's host selector. A kind whose files exist but are never included is not set up.
        path = "infrastructure/ansible/roles/client/tasks/main.yml"
        includes = {str(t.get("ansible.builtin.include_tasks")): str(t.get("when", "")) for t in _yaml(path)
                    if t.get("ansible.builtin.include_tasks")}
        # The same test the release role uses (templates/client-agent-enabled-services.j2), as the
        # client role writes it. A negated or different test would set up the kind on the wrong hosts.
        conditions = {"non-empty-string": "{} is defined", "true": "{} | default(false) | bool"}
        for agent_id, item in self.catalog.items():
            selector = item["hostSelector"]
            expected = conditions[selector["match"]].format(selector["hostVar"])
            for task_file in (f"{agent_id}.yml", f"{agent_id}-lifecycle.yml"):
                if task_file not in includes:
                    self.issues.append(f"{path}: {task_file} is not included")
                else:
                    self.check_equal(f"{path} {task_file} when", includes[task_file], expected)
        self.finish()

    def test_compose_healthcheck_ports_match_catalog(self) -> None:
        # A compose healthcheck runs inside the container and names its port by hand. That is
        # only safe while the port cannot change: the catalog's default, and no host overriding it.
        template_dir = "infrastructure/ansible/roles/release_kiosk/templates/client-compose"
        overrides: dict[str, list] = {}

        def walk(node) -> None:
            if isinstance(node, dict):
                for key, value in node.items():
                    overrides.setdefault(key, []).append(value)
                    walk(value)
            elif isinstance(node, list):
                for value in node:
                    walk(value)

        # Every place a host's value can come from (encrypted vault files do not hold ports).
        sources = ["infrastructure/ansible/inventory.yml", "infrastructure/ansible/inventory-staging.yml",
                   "infrastructure/ansible/roles/client/defaults/main.yml"]
        for folder in ("group_vars", "host_vars"):
            sources += sorted(str(f.relative_to(ROOT)) for f in (ROOT / "infrastructure/ansible" / folder).rglob("*.yml"))
        for source in sources:
            text = _read(source)
            if not text.startswith("$ANSIBLE_VAULT"):
                walk(yaml.safe_load(text))
        compose = _yaml("infrastructure/docker/docker-compose.client.yml")["services"]
        port_re = r"(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\]):([^/'\"\s]+)/"
        for agent_id, item in self.catalog.items():
            path = f"{template_dir}/{agent_id}.yml.j2"
            if not (ROOT / path).is_file():
                self.issues.append(f"{path}: missing")
                continue
            found = [(path, port) for port in re.findall(port_re, _read(path))]
            found += [(f"infrastructure/docker/docker-compose.client.yml {agent_id}", port) for port in
                      re.findall(port_re, str((compose.get(agent_id) or {}).get("healthcheck") or ""))]
            for where, port in found:
                self.check_equal(f"{where} healthcheck port", port, str(item["defaultPort"]))
                variable = item["portVariable"]
                for value in overrides.get(variable, []) if variable else []:
                    self.check_equal(f"{variable} in the Ansible variables (fixed in {where})",
                                     str(value), str(item["defaultPort"]))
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
        # The three files read the generated names from shared-types and keep no literal list of kinds.
        expected = {
            "apps/api/src/services/clients/client-telemetry-alert-policy.ts": "TERMINAL_AGENTS",
            "apps/api/src/services/kiosk-inquiry/system-notice-sources.ts": "TERMINAL_AGENT_NOTICE_NAMES",
            "apps/web/src/pages/admin/ClientPeripheralChips.tsx": "TERMINAL_AGENT_ADMIN_LABELS",
            "apps/api/src/services/clients/client-peripheral-state.service.ts": "TERMINAL_AGENT_DISCONNECT_SIGNALS",
        }
        for path, name in expected.items():
            # Comments may name kinds; only code counts.
            text = re.sub(r"/\*.*?\*/|//[^\n]*", "", _read(path), flags=re.DOTALL)
            imported = " ".join(re.findall(
                r"""import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]@raspi-system/shared-types['"]""", text))
            if name not in re.findall(r"[A-Za-z_]+", imported):
                self.issues.append(f"{path}: {name} is not imported from @raspi-system/shared-types")
            # A hand-written list names two or more kinds, on one line or one per line. A single
            # name can be a signal or another word (reader, network), so it alone is not a list.
            named = {short: number for number, line in enumerate(text.splitlines(), start=1)
                     for short in self.shorts if re.search(rf"""(?:['"]{short}['"]|\b{short}\s*:)""", line)}
            if len(named) >= 2:
                lines = ", ".join(f"{short} (line {number})" for short, number in sorted(named.items()))
                self.issues.append(f"{path}: hard-coded agent kinds remain: {lines}")
        self.finish()


if __name__ == "__main__":
    unittest.main()
