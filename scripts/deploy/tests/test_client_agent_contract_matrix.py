"""One fail-closed matrix for all terminal client-agent integration boundaries."""
from __future__ import annotations

import importlib.util
import itertools
import json
import re
import sys
import unittest
from pathlib import Path
from types import ModuleType

import yaml
from jinja2 import Environment, StrictUndefined, Undefined, UndefinedError

from scripts.deploy.terminal_profile_registry import load_registry


ROOT = Path(__file__).resolve().parents[3]
TERMINAL_REPOSITORY = "/opt/RaspberryPiSystem_002"


def _load_script_module(name: str, path: Path) -> ModuleType:
    specification = importlib.util.spec_from_file_location(name, path)
    assert specification is not None and specification.loader is not None
    module = importlib.util.module_from_spec(specification)
    sys.modules[name] = module
    specification.loader.exec_module(module)
    return module


def _compose_service_block(compose: str, service: str) -> str | None:
    match = re.search(
        rf"^  {re.escape(service)}:\n(.*?)(?=^  [a-z][a-z0-9-]*:\n|^volumes:|\Z)",
        compose,
        flags=re.MULTILINE | re.DOTALL,
    )
    return None if match is None else match.group(0)


class ClientAgentContractMatrixTest(unittest.TestCase):
    maxDiff = None

    @classmethod
    def setUpClass(cls) -> None:
        cls.registry = load_registry()
        cls.manifest = _load_script_module(
            "client_agent_contract_runtime_manifest",
            ROOT / "scripts/deploy/terminal-runtime-manifest.py",
        )
        cls.health = _load_script_module(
            "client_agent_contract_health_probe",
            ROOT / "scripts/deploy/terminal-agent-health-probe.py",
        )
        cls.compose = (
            ROOT / "infrastructure/docker/docker-compose.client.yml"
        ).read_text(encoding="utf-8")
        cls.common_tasks = (
            ROOT / "infrastructure/ansible/roles/common/tasks/main.yml"
        ).read_text(encoding="utf-8")
        cls.client_main = (
            ROOT / "infrastructure/ansible/roles/client/tasks/main.yml"
        ).read_text(encoding="utf-8")

    def test_client_agent_hardening_defaults_to_false_in_both_roles(self) -> None:
        for role in ("client", "release_kiosk"):
            with self.subTest(role=role):
                defaults = yaml.safe_load((
                    ROOT / f"infrastructure/ansible/roles/{role}/defaults/main.yml"
                ).read_text())
                self.assertIs(defaults["client_agents_hardened"], False)

    def test_client_compose_legacy_and_least_privilege_contracts(self) -> None:
        static = yaml.safe_load(self.compose)
        environment = Environment(undefined=StrictUndefined)
        environment.filters["to_json"] = json.dumps
        environment.filters["bool"] = lambda value: str(value).lower() in {"1", "true", "yes", "on"}
        def mandatory(value, msg):
            if isinstance(value, Undefined):
                raise UndefinedError(msg)
            return value

        environment.filters["mandatory"] = mandatory
        template = environment.from_string((
            ROOT / "infrastructure/ansible/roles/release_kiosk/templates/client-compose.yml.j2"
        ).read_text(encoding="utf-8"))
        legacy_mounts = {
            "nfc-agent": ["nfc-agent-data:/data", "/run/pcscd:/run/pcscd:ro"],
            "barcode-agent": None,
            "torque-agent": ["torque-agent-data:/data", "/dev/input:/dev/input",
                             "/run/torque-bluetooth-guard:/run/torque-bluetooth-guard"],
        }
        hardened_contract = {
            "nfc-agent": (["64", "996"], ["c 189:* rw", "c 13:* rw"],
                          ["nfc-agent-data:/data", "nfc-agent-data:/app/nfc-agent/data",
                           "/run/pcscd:/run/pcscd:ro",
                           "/dev/bus/usb:/dev/bus/usb:ro", "/dev/input:/dev/input:ro"]),
            "barcode-agent": (["24"], ["c 166:* rw", "c 188:* rw"], ["/dev:/dev:ro"]),
            "torque-agent": (["996"], ["c 13:* rw"],
                             ["torque-agent-data:/data", "/dev/input:/dev/input:ro",
                              "/run/torque-bluetooth-guard:/run/torque-bluetooth-guard"]),
        }
        # Every service selection in both modes, including a missing inventory
        # variable and string booleans as Ansible accepts them.
        for size in range(1, 4):
            for selected in itertools.combinations(hardened_contract, size):
                for value in (None, False, True, "false", "true"):
                    variables = {} if value is None else {"client_agents_hardened": value}
                    hardened = value is True or value == "true"
                    render_variables = dict(
                        release_kiosk_services=selected,
                        release_kiosk_project_dir=TERMINAL_REPOSITORY,
                        release_kiosk_compose_images={name: f"fixture/{name}:test" for name in selected},
                        **variables,
                    )
                    if hardened:
                        for gids in (None, {}, {"plugdev": "64", "dialout": "24"}):
                            if gids is not None:
                                render_variables["release_kiosk_hardened_gids"] = gids
                            # Missing input only affects services requiring that group.
                            if gids and "nfc-agent" not in selected and "torque-agent" not in selected:
                                continue
                            with self.assertRaisesRegex(UndefinedError, "Hardened agents require host"):
                                template.render(**render_variables)
                        render_variables["release_kiosk_hardened_gids"] = {
                            "plugdev": "64", "dialout": "24", "input": "996",
                        }
                    rendered = yaml.safe_load(template.render(**render_variables))
                    self.assertEqual(set(rendered["services"]), set(selected))
                    expected_volumes = {
                        name: None for name in ("nfc-agent-data", "torque-agent-data")
                        if name.removesuffix("-data") in selected
                    }
                    self.assertEqual(rendered["volumes"], expected_volumes or None)
                    for name in selected:
                        with self.subTest(service=name, selected=selected, mode=value):
                            service = rendered["services"][name]
                            expected_logging = {
                                "driver": "json-file",
                                "options": {"max-size": "10m", "max-file": "3"},
                            }
                            self.assertEqual(service["logging"], expected_logging)
                            self.assertEqual(static["services"][name]["logging"], expected_logging)
                            reference = dict(static["services"][name])
                            if name == "torque-agent":
                                # Static provisioning exposes the optional pin directory;
                                # flag-off release templates retain their previous mounts.
                                self.assertIn("/etc/raspi-client:/etc/raspi-client:ro", reference["volumes"])
                                reference["volumes"] = [mount for mount in reference["volumes"]
                                                        if mount != "/etc/raspi-client:/etc/raspi-client:ro"]
                            reference.pop("build")
                            reference.pop("profiles", None)
                            reference["image"] = f"fixture/{name}:test"
                            reference["env_file"] = [f"{TERMINAL_REPOSITORY}/clients/{name}/.env"]
                            for key in ("image", "env_file", "network_mode", "restart", "healthcheck"):
                                self.assertEqual(service.get(key), reference.get(key))
                            self.assertNotIn("cap_add", service)
                            if hardened:
                                groups, rules, mounts = hardened_contract[name]
                                self.assertNotIn("privileged", service)
                                self.assertNotIn("devices", service)
                                self.assertEqual(service["user"], "10001:10001")
                                self.assertEqual(service["security_opt"], ["no-new-privileges:true"])
                                self.assertEqual(service["cap_drop"], ["ALL"])
                                self.assertEqual(service["group_add"], groups)
                                self.assertEqual(service["device_cgroup_rules"], rules)
                                self.assertEqual(service["volumes"], mounts)
                            else:
                                self.assertEqual(service, reference)
                                self.assertIs(service["privileged"], True)
                                self.assertEqual(service["user"], "0:0")
                                self.assertEqual(service.get("volumes"), legacy_mounts[name])
                                if name == "nfc-agent":
                                    self.assertEqual(service["devices"], ["/dev/bus/usb:/dev/bus/usb"])
                                else:
                                    self.assertNotIn("devices", service)
                                for key in ("cap_drop", "security_opt", "group_add", "device_cgroup_rules"):
                                    self.assertNotIn(key, service)

    def test_default_mode_matches_the_pre_hardening_stanzas_plus_root_user(self) -> None:
        """Keep the previous device contract with explicit root and bounded logs."""
        static = yaml.safe_load(self.compose)
        previous = {
            "nfc-agent": {
                "network_mode": "host", "privileged": True,
                "devices": ["/dev/bus/usb:/dev/bus/usb"],
                "env_file": ["../../clients/nfc-agent/.env"],
                "volumes": ["nfc-agent-data:/data", "/run/pcscd:/run/pcscd:ro"],
                "restart": "unless-stopped",
            },
            "barcode-agent": {
                "network_mode": "host", "privileged": True,
                "env_file": ["../../clients/barcode-agent/.env"],
                "restart": "unless-stopped",
            },
            "torque-agent": {
                "network_mode": "host", "privileged": True,
                "env_file": ["../../clients/torque-agent/.env"],
                "volumes": ["torque-agent-data:/data", "/dev/input:/dev/input",
                            "/run/torque-bluetooth-guard:/run/torque-bluetooth-guard"],
                "restart": "unless-stopped",
            },
        }
        for name, expected in previous.items():
            with self.subTest(service=name):
                service = dict(static["services"][name])
                service.pop("build")
                service.pop("profiles", None)
                service.pop("healthcheck", None)
                self.assertEqual(service.pop("logging"), {
                    "driver": "json-file", "options": {"max-size": "10m", "max-file": "3"},
                })
                self.assertEqual(service.pop("user"), "0:0")
                if name == "torque-agent":
                    self.assertIn("/etc/raspi-client:/etc/raspi-client:ro", service["volumes"])
                    service["volumes"] = [mount for mount in service["volumes"]
                                          if mount != "/etc/raspi-client:/etc/raspi-client:ro"]
                self.assertEqual(service, expected)

    def test_client_agent_images_run_as_dedicated_users_with_writable_data(self) -> None:
        for name in ("nfc-agent", "barcode-agent", "torque-agent"):
            with self.subTest(service=name):
                dockerfile = (ROOT / f"infrastructure/docker/Dockerfile.{name}").read_text()
                runtime = dockerfile.split("AS runtime\n", 1)[1]
                self.assertIn("groupadd --gid 10001 agent", runtime)
                self.assertIn("useradd --uid 10001 --gid 10001", runtime)
                self.assertIn("chown 10001:10001 /data", runtime)
                self.assertIn("chmod 0750 /data", runtime)
                self.assertIn("USER 10001:10001\n", runtime)
        nfc = (ROOT / "infrastructure/docker/Dockerfile.nfc-agent").read_text()
        self.assertIn("chown 10001:10001 /app/nfc-agent/data", nfc)

    def test_client_agent_contract_matrix(self) -> None:
        """Report every missing/extra integration in one actionable failure."""

        issues: list[str] = []
        agents = {agent.id: agent for agent in self.registry.client_agents}
        agent_ids = set(agents)
        if not agent_ids:
            issues.append("registry: clientAgents is empty")

        def compare_set(boundary: str, actual: set[str]) -> None:
            missing = sorted(agent_ids - actual)
            extra = sorted(actual - agent_ids)
            for agent_id in missing:
                issues.append(f"{agent_id}: missing from {boundary}")
            for agent_id in extra:
                issues.append(f"{agent_id}: extra definition in {boundary}")

        compare_set("terminal-runtime-manifest allowlist", set(self.manifest.ALLOWED_DOCKER_SERVICES))
        compare_set("terminal-agent-health-probe ports", set(self.health._AGENTS))
        compare_set("terminal-agent-health-probe port environment", set(self.health._PORT_ENVIRONMENT))
        compare_set("terminal-agent-health-probe endpoint", set(self.health._ENDPOINTS))
        compare_set("terminal-agent-health-probe response validator", set(self.health._RESPONSE_VALIDATORS))

        fixed_port_agents = {
            agent.id for agent in agents.values() if agent.port_policy == "fixed"
        }
        if set(self.health._FIXED_PORT_AGENTS) != fixed_port_agents:
            issues.append(
                "port policy: fixed agents differ between registry and health probe "
                f"(registry={sorted(fixed_port_agents)}, "
                f"probe={sorted(self.health._FIXED_PORT_AGENTS)})"
            )

        compose_services: set[str] = set()
        for agent_id, agent in sorted(agents.items()):
            compose_services.add(agent.compose_service)
            relative_env = agent.runtime_env_path.removeprefix(
                f"{TERMINAL_REPOSITORY}/"
            )
            config = (
                ROOT
                / "infrastructure/ansible/roles/client/tasks"
                / f"{agent_id}.yml"
            )
            lifecycle = config.with_name(f"{agent_id}-lifecycle.yml")
            template = ROOT / agent.env_template
            for boundary, path in (
                ("configuration task", config),
                ("lifecycle task", lifecycle),
                ("environment template", template),
            ):
                if not path.is_file():
                    issues.append(f"{agent_id}: missing {boundary}: {path.relative_to(ROOT)}")

            if self.health._AGENTS.get(agent_id) != agent.default_port:
                issues.append(
                    f"{agent_id}: default port differs between registry and health probe"
                )
            if self.health._PORT_ENVIRONMENT.get(agent_id) != agent.port_environment:
                issues.append(
                    f"{agent_id}: port environment differs between registry and health probe"
                )
            if self.health._ENDPOINTS.get(agent_id) != agent.health_endpoint:
                issues.append(
                    f"{agent_id}: health endpoint differs between registry and health probe"
                )
            if self.health._RESPONSE_VALIDATORS.get(agent_id) != agent.response_validator:
                issues.append(
                    f"{agent_id}: response validator differs between registry and health probe"
                )

            block = _compose_service_block(self.compose, agent.compose_service)
            if block is None:
                issues.append(f"{agent_id}: missing Compose service {agent.compose_service}")
            elif f"../../{relative_env}" not in block:
                issues.append(
                    f"{agent_id}: Compose service does not use {relative_env}"
                )

            if config.is_file():
                configuration = config.read_text(encoding="utf-8")
                if Path(agent.env_template).name not in configuration:
                    issues.append(
                        f"{agent_id}: configuration task does not distribute {agent.env_template}"
                    )
                if f'{{{{ repo_path }}}}/{relative_env}' not in configuration:
                    issues.append(
                        f"{agent_id}: configuration task destination differs from runtimeEnvPath"
                    )
                if "docker compose" in configuration:
                    issues.append(
                        f"{agent_id}: configuration task owns container lifecycle"
                    )

            if lifecycle.is_file():
                lifecycle_text = lifecycle.read_text(encoding="utf-8")
                if agent.compose_service not in lifecycle_text:
                    issues.append(
                        f"{agent_id}: lifecycle task does not select Compose service"
                    )
                if agent.health_endpoint not in lifecycle_text:
                    issues.append(
                        f"{agent_id}: lifecycle health check differs from registry endpoint"
                    )
                if (
                    f"default({agent.default_port})" not in lifecycle_text
                    and f":{agent.default_port}{agent.health_endpoint}" not in lifecycle_text
                ):
                    issues.append(
                        f"{agent_id}: lifecycle default port differs from registry"
                    )

            template_text = template.read_text(encoding="utf-8") if template.is_file() else ""
            if f"{agent.port_environment}=" not in template_text:
                issues.append(
                    f"{agent_id}: environment template does not define {agent.port_environment}"
                )
            if f"default({agent.default_port})" not in template_text:
                issues.append(
                    f"{agent_id}: environment template default port differs from registry"
                )

            runtime_fact = f"{agent_id.replace('-', '_')}_runtime_recreate_needed"
            classification_pattern = "^" + agent.env_template.replace(".", r"\.") + "$"
            if classification_pattern not in self.common_tasks:
                issues.append(
                    f"{agent_id}: runtime recreate classification omits {agent.env_template}"
                )
            if runtime_fact not in self.common_tasks:
                issues.append(f"{agent_id}: missing runtime recreate fact")
            if f"include_tasks: {agent_id}.yml" not in self.client_main:
                issues.append(f"{agent_id}: client role omits configuration task")
            if f"include_tasks: {agent_id}-lifecycle.yml" not in self.client_main:
                issues.append(f"{agent_id}: client role omits lifecycle task")

            for path in (
                f"clients/{agent_id}/source.py",
                agent.env_template,
                f"infrastructure/ansible/roles/client/tasks/{agent_id}.yml",
                f"infrastructure/ansible/roles/client/tasks/{agent_id}-lifecycle.yml",
                f"infrastructure/docker/Dockerfile.{agent_id}",
            ):
                if self.registry.component_for(path) != agent.component:
                    issues.append(
                        f"{agent_id}: impact mapping for {path} is not {agent.component}"
                    )

            affected_profiles = self.registry.profiles_for_components({agent.component})
            if not affected_profiles:
                issues.append(f"{agent_id}: component does not select a terminal profile")

        service_blocks = set(yaml.safe_load(self.compose)["services"])
        compare_set("Compose services", service_blocks)
        if len(compose_services) != len(agent_ids):
            issues.append("registry: clientAgents reuses a Compose service name")

        if issues:
            self.fail("client-agent contract matrix drift:\n- " + "\n- ".join(sorted(issues)))

    # ---- Hard-coded agent lists must match the registry (clientAgents) ----

    def _kinds(self) -> dict[str, object]:
        # Keep the order of the registry JSON (the canonical order); the loaded
        # registry sorts agents by id.
        raw = json.loads((ROOT / "scripts/deploy/terminal-profile-registry.json").read_text())
        by_id = {agent.id: agent for agent in self.registry.client_agents}
        return {agent_id: by_id[agent_id] for agent_id in raw["clientAgents"]}

    @staticmethod
    def _short(agent_id: str) -> str:
        return agent_id.removesuffix("-agent")

    def _check_set(self, issues: list[str], where: str, actual, expected) -> None:
        actual, expected = set(actual), set(expected)
        for name in sorted(expected - actual):
            issues.append(f"{where}: missing agent {name}")
        for name in sorted(actual - expected):
            issues.append(f"{where}: extra agent {name}")

    def _check_order(self, issues: list[str], where: str, actual, expected) -> None:
        if list(actual) != list(expected):
            issues.append(f"{where}: order/content {list(actual)} != registry {list(expected)}")

    def _read(self, relative: str) -> str:
        return (ROOT / relative).read_text(encoding="utf-8")

    def _yaml(self, relative: str):
        return yaml.safe_load(self._read(relative))

    def test_agent_lists_in_python_scripts_match_registry(self) -> None:
        issues: list[str] = []
        kinds = self._kinds()
        ids = list(kinds)
        shorts = [self._short(i) for i in ids]

        contract = _load_script_module(
            "client_agent_contract_release_artifact",
            ROOT / "scripts/deploy/release_artifact_contract.py",
        )
        self._check_order(
            issues, "scripts/deploy/release_artifact_contract.py PI4_AGENT_SERVICES",
            contract.PI4_AGENT_SERVICES, ids,
        )

        maintenance = _load_script_module(
            "client_agent_contract_device_maintenance",
            ROOT / "scripts/deploy/rolling_release/terminal_device_maintenance.py",
        )
        where = "scripts/deploy/rolling_release/terminal_device_maintenance.py"
        self._check_set(issues, f"{where} AGENTS", maintenance.AGENTS, ids)
        self._check_set(
            issues, f"{where} STATUS_AGENT_NAMES keys",
            maintenance.STATUS_AGENT_NAMES, shorts,
        )
        for short, agent_id in maintenance.STATUS_AGENT_NAMES.items():
            if agent_id != f"{short}-agent":
                issues.append(f"{where} STATUS_AGENT_NAMES: {short} maps to {agent_id}")

        self._check_set(
            issues, "scripts/deploy/terminal-runtime-manifest.py ALLOWED_DOCKER_SERVICES",
            self.manifest.ALLOWED_DOCKER_SERVICES, ids,
        )

        health = _load_script_module(
            "client_agent_contract_status_agent_health",
            ROOT / "clients/status-agent/terminal_agent_health.py",
        )
        self._check_set(
            issues, "clients/status-agent/terminal_agent_health.py AGENTS",
            health.AGENTS, shorts,
        )
        for agent_id in kinds:
            spec = health.AGENTS.get(self._short(agent_id))
            expected_key = f"TERMINAL_AGENT_HEALTH_{self._short(agent_id).upper()}_ENABLED"
            if spec is not None and spec.enabled_key != expected_key:
                issues.append(
                    f"clients/status-agent/terminal_agent_health.py AGENTS: {agent_id} "
                    f"enabled_key {spec.enabled_key} != {expected_key}"
                )

        if issues:
            self.fail("agent list drift from registry:\n- " + "\n- ".join(sorted(issues)))

    def test_agent_lists_in_ansible_match_registry(self) -> None:
        issues: list[str] = []
        kinds = self._kinds()
        ids = list(kinds)

        vars_path = "infrastructure/ansible/roles/release_kiosk/vars/main.yml"
        variables = self._yaml(vars_path)
        self._check_order(
            issues, f"{vars_path} release_kiosk_known_agent_services",
            variables["release_kiosk_known_agent_services"], ids,
        )
        self._check_set(
            issues, f"{vars_path} release_kiosk_agent_images",
            variables["release_kiosk_agent_images"], ids,
        )
        expression = str(variables["release_kiosk_enabled_agent_services"])
        pairs = re.findall(r"\['([a-z0-9-]+)'\] if \(\s*\(?\s*(\w+)", expression)
        self._check_set(
            issues, f"{vars_path} release_kiosk_enabled_agent_services",
            [name for name, _ in pairs], ids,
        )
        for name, host_var in pairs:
            if name in kinds and host_var != kinds[name].host_selector.host_var:
                issues.append(
                    f"{vars_path} release_kiosk_enabled_agent_services: {name} uses "
                    f"{host_var}, registry hostSelector.hostVar is {kinds[name].host_selector.host_var}"
                )

        defaults_path = "infrastructure/ansible/roles/release_kiosk/defaults/main.yml"
        defaults = self._yaml(defaults_path)
        self._check_order(
            issues, f"{defaults_path} release_kiosk_agent_services",
            defaults["release_kiosk_agent_services"], ids,
        )
        for agent_id in ids:
            key = f"release_kiosk_{self._short(agent_id)}_image"
            if key not in defaults:
                issues.append(f"{defaults_path}: missing {key} for {agent_id}")

        prepare_path = "infrastructure/ansible/roles/release_kiosk/tasks/prepare.yml"
        prepare = self._read(prepare_path)
        match = re.search(
            r"release_kiosk_candidate_images:\n((?:\s+[a-z0-9-]+: .*\n)+)", prepare
        )
        if match is None:
            issues.append(f"{prepare_path}: release_kiosk_candidate_images map not found")
        else:
            self._check_set(
                issues, f"{prepare_path} release_kiosk_candidate_images",
                re.findall(r"^\s+([a-z0-9-]+):", match.group(1), flags=re.MULTILINE), ids,
            )

        compose_path = "infrastructure/ansible/roles/release_kiosk/templates/client-compose.yml.j2"
        self._check_set(
            issues, f"{compose_path} compose_services sections",
            re.findall(r"\{%-?\s*if '([a-z0-9-]+)' in compose_services", self._read(compose_path)),
            ids,
        )

        conf_path = "infrastructure/ansible/templates/status-agent.conf.j2"
        conf = self._read(conf_path)
        for agent_id, agent in kinds.items():
            key = f"TERMINAL_AGENT_HEALTH_{self._short(agent_id).upper()}_ENABLED"
            line = next((l for l in conf.splitlines() if l.startswith(f"{key}=")), None)
            if line is None:
                issues.append(f"{conf_path}: missing {key} for {agent_id}")
            elif agent.host_selector.host_var not in line:
                issues.append(
                    f"{conf_path}: {key} does not use {agent.host_selector.host_var} for {agent_id}"
                )
        found = set(re.findall(r"^TERMINAL_AGENT_HEALTH_([A-Z0-9]+)_ENABLED=", conf, flags=re.MULTILINE))
        self._check_set(
            issues, f"{conf_path} TERMINAL_AGENT_HEALTH_*_ENABLED",
            {n.lower() for n in found}, {self._short(i) for i in ids},
        )

        if issues:
            self.fail("ansible agent list drift from registry:\n- " + "\n- ".join(sorted(issues)))

    def test_agent_lists_in_ci_api_and_compose_match_registry(self) -> None:
        issues: list[str] = []
        kinds = self._kinds()
        ids = list(kinds)
        shorts = {self._short(i) for i in ids}

        ts_path = "apps/api/src/services/clients/client-telemetry-alert-policy.ts"
        match = re.search(r"TERMINAL_AGENTS\s*=\s*\[([^\]]*)\]\s*as const", self._read(ts_path))
        if match is None:
            issues.append(f"{ts_path}: TERMINAL_AGENTS list not found")
        else:
            self._check_set(
                issues, f"{ts_path} TERMINAL_AGENTS",
                re.findall(r"'([a-z0-9-]+)'", match.group(1)), shorts,
            )

        classify_path = "scripts/ci/classify_changes.py"
        classify = self._read(classify_path)
        for agent_id, agent in kinds.items():
            for needle in (
                f'service="{agent_id}"',
                f'dockerfile="infrastructure/docker/Dockerfile.{agent_id}"',
                f'owned_prefixes=("clients/{agent_id}",)',
                f'"{agent.env_template}"',
            ):
                if needle not in classify:
                    issues.append(f"{classify_path}: missing {needle} for {agent_id}")
        self._check_set(
            issues, f"{classify_path} PI4_AGENT_ARTIFACTS services",
            re.findall(r'service="([a-z0-9-]+-agent)"', classify), ids,
        )

        impact_path = "scripts/ci/deploy_impact_contract.py"
        impact = self._read(impact_path)
        for agent_id in ids:
            for name in ("pyproject.toml", "poetry.lock"):
                needle = f'"clients/{agent_id}/{name}"'
                if needle not in impact:
                    issues.append(f"{impact_path}: missing {needle} for {agent_id}")

        signage_path = "scripts/deploy/signage-release-artifact.py"
        signage = self._read(signage_path)
        for agent_id in ids:
            if f'"clients/{agent_id}/"' not in signage:
                issues.append(f'{signage_path}: forbidden list missing "clients/{agent_id}/"')

        compose_path = "infrastructure/docker/docker-compose.client.yml"
        self._check_set(
            issues, f"{compose_path} services",
            set(yaml.safe_load(self._read(compose_path))["services"]), ids,
        )

        if issues:
            self.fail("CI/API/compose agent list drift from registry:\n- " + "\n- ".join(sorted(issues)))


if __name__ == "__main__":
    unittest.main()
