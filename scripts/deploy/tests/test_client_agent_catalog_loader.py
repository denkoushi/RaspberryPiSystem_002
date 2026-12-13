"""The client-agent catalog loader and the rows derived from it."""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts" / "ci"))

import classify_changes  # noqa: E402
from scripts.deploy import release_artifact_contract  # noqa: E402
from scripts.deploy.terminal_profile_registry import (  # noqa: E402
    DEFAULT_CATALOG_PATH,
    RegistryError,
    load_registry,
)


class ClientAgentCatalogLoaderTest(unittest.TestCase):
    def test_outputs_follow_the_catalog_by_convention(self) -> None:
        registry = load_registry()
        catalog = json.loads(DEFAULT_CATALOG_PATH.read_text(encoding="utf-8"))["agents"]
        inventory = yaml.safe_load(
            (ROOT / "infrastructure/ansible/inventory.yml").read_text(encoding="utf-8")
        )
        hosts: dict[str, dict] = {}

        def walk(node: dict, inherited: dict) -> None:
            variables = {**inherited, **(node.get("vars") or {})}
            for host, host_vars in (node.get("hosts") or {}).items():
                hosts.setdefault(host, {}).update({**variables, **(host_vars or {})})
            for child in (node.get("children") or {}).values():
                walk(child or {}, variables)

        walk(inventory["all"], {})
        self.assertTrue(hosts)
        for agent_id, item in catalog.items():
            component = item["component"]
            with self.subTest(agent=agent_id):
                for path in (
                    f"clients/{agent_id}/x.py",
                    f"infrastructure/docker/Dockerfile.{agent_id}",
                    f"infrastructure/ansible/roles/client/tasks/{agent_id}.yml",
                    item["envTemplate"],
                ):
                    self.assertEqual(registry.component_for(path), component)
                self.assertEqual(registry.profiles_for_components({component}), ["kiosk"])
                selector = item["hostSelector"]
                for host, host_vars in hosts.items():
                    value = host_vars.get(selector["hostVar"])
                    expected = (
                        value is True
                        if selector["match"] == "true"
                        else isinstance(value, str) and bool(value.strip())
                    )
                    self.assertEqual(
                        registry.components_apply_to_host({component}, host_vars), expected, host
                    )
                self.assertIn(
                    agent_id, classify_changes.pi4_agent_services_for_path(f"clients/{agent_id}/x.py")
                )
        self.assertEqual(
            list(release_artifact_contract.PI4_AGENT_SERVICES), list(catalog)
        )

    def test_duplicate_catalog_key_is_rejected(self) -> None:
        text = DEFAULT_CATALOG_PATH.read_text(encoding="utf-8")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "catalog.json"
            path.write_text(text.replace('"agents": {', '"agents": {"nfc-agent": {}, ', 1), encoding="utf-8")
            with self.assertRaisesRegex(RegistryError, "duplicate key"):
                load_registry(catalog_path=path)

    def test_unknown_catalog_field_is_rejected(self) -> None:
        payload = json.loads(DEFAULT_CATALOG_PATH.read_text(encoding="utf-8"))
        payload["extra"] = 1
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "catalog.json"
            path.write_text(json.dumps(payload), encoding="utf-8")
            with self.assertRaises(RegistryError):
                load_registry(catalog_path=path)

    def test_invalid_display_names_are_rejected(self) -> None:
        bad_values = (
            {"adminChip": "NFC"},
            {"adminChip": "NFC", "notice": "x", "extra": "y"},
            {"adminChip": "", "notice": "x"},
            {"adminChip": " NFC", "notice": "x"},
            {"adminChip": "NFC", "notice": "a\nb"},
            {"adminChip": "NFC", "notice": "a\tb"},
            {"adminChip": "NFC", "notice": 1},
            "NFC",
        )
        for bad in bad_values:
            with self.subTest(bad=bad):
                payload = json.loads(DEFAULT_CATALOG_PATH.read_text(encoding="utf-8"))
                payload["agents"]["nfc-agent"]["displayNames"] = bad
                with tempfile.TemporaryDirectory() as directory:
                    path = Path(directory) / "catalog.json"
                    path.write_text(json.dumps(payload), encoding="utf-8")
                    with self.assertRaisesRegex(RegistryError, "displayNames"):
                        load_registry(catalog_path=path)

    def test_invalid_peripheral_disconnect_is_rejected(self) -> None:
        bad_values = (
            {"signal": "reader"},
            {"signal": "reader", "alert": "true"},
            {"signal": "Reader", "alert": True},
            {"signal": "reader", "alert": True, "extra": 1},
            "reader",
        )
        for bad in bad_values:
            with self.subTest(bad=bad):
                payload = json.loads(DEFAULT_CATALOG_PATH.read_text(encoding="utf-8"))
                payload["agents"]["nfc-agent"]["peripheralDisconnect"] = bad
                with tempfile.TemporaryDirectory() as directory:
                    path = Path(directory) / "catalog.json"
                    path.write_text(json.dumps(payload), encoding="utf-8")
                    with self.assertRaisesRegex(RegistryError, "peripheralDisconnect"):
                        load_registry(catalog_path=path)

    def test_port_variable_must_match_port_policy(self) -> None:
        cases = (
            ("torque-agent", "torque_agent_local_port"),
            ("barcode-agent", None),
        )
        for agent_id, port_variable in cases:
            with self.subTest(agent=agent_id):
                payload = json.loads(DEFAULT_CATALOG_PATH.read_text(encoding="utf-8"))
                payload["agents"][agent_id]["portVariable"] = port_variable
                with tempfile.TemporaryDirectory() as directory:
                    path = Path(directory) / "catalog.json"
                    path.write_text(json.dumps(payload), encoding="utf-8")
                    with self.assertRaisesRegex(RegistryError, "portVariable must be null exactly when portPolicy is fixed"):
                        load_registry(catalog_path=path)

    def test_duplicate_short_names_are_rejected(self) -> None:
        payload = json.loads(DEFAULT_CATALOG_PATH.read_text(encoding="utf-8"))
        payload["agents"]["barcode-agent"]["shortName"] = payload["agents"]["nfc-agent"]["shortName"]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "catalog.json"
            path.write_text(json.dumps(payload), encoding="utf-8")
            with self.assertRaisesRegex(RegistryError, "shortName values must be unique"):
                load_registry(catalog_path=path)

    def test_missing_catalog_is_a_registry_error(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaisesRegex(RegistryError, "cannot be read"):
                load_registry(catalog_path=Path(directory) / "missing.json")


if __name__ == "__main__":
    unittest.main()
