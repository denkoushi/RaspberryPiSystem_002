"""The client-agent catalog loader and the rows derived from it."""
from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from scripts.deploy.terminal_profile_registry import (
    DEFAULT_CATALOG_PATH,
    RegistryError,
    load_registry,
)


class ClientAgentCatalogLoaderTest(unittest.TestCase):
    def test_rows_are_derived_for_every_catalog_agent(self) -> None:
        registry = load_registry()
        self.assertEqual(
            registry.client_agent_ids_in_catalog_order,
            ("nfc-agent", "barcode-agent", "torque-agent"),
        )
        profiles = dict(registry.component_profiles)
        selectors = {item.component: item for item in registry.component_host_selectors}
        for agent in registry.client_agents:
            with self.subTest(agent=agent.id):
                self.assertEqual(profiles[agent.component], ("kiosk",))
                self.assertEqual(selectors[agent.component], agent.host_selector)
                for path in (
                    agent.dockerfile,
                    agent.owned_prefix + "source.py",
                    f"infrastructure/ansible/roles/client/tasks/{agent.id}.yml",
                    agent.env_template,
                ):
                    self.assertEqual(registry.component_for(path), agent.component)
                self.assertEqual(agent.image_repository, "raspisys-" + agent.id)
                self.assertEqual(agent.short_name, agent.id.removesuffix("-agent"))

    def test_catalog_only_change_targets_kiosks(self) -> None:
        registry = load_registry()
        component = registry.component_for("scripts/deploy/client-agent-catalog.json")
        self.assertEqual(component, "client-agent-catalog")
        self.assertEqual(registry.profiles_for_components({component}), ["kiosk"])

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

    def test_missing_catalog_is_a_registry_error(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaisesRegex(RegistryError, "cannot be read"):
                load_registry(catalog_path=Path(directory) / "missing.json")


if __name__ == "__main__":
    unittest.main()
