"""M3b: disabled torque-agent is removed only after 0 unsent events and the adapter OFF (real ansible-playbook, fake docker)."""
from __future__ import annotations

import unittest

from scripts.deploy.tests import test_pi4_agent_lifecycle_m2 as m2
from scripts.deploy.tests.test_pi4_agent_lifecycle_m2 import BARCODE, NFC, TORQUE


class Pi4TorqueRemovalM3bTests(m2.Pi4AgentLifecycleM2Tests):
    """Reuses the M2 harness; the inherited M2 cases are switched off below and run in their own file."""

    def kept(self, flow: m2.Flow, record: list[str]) -> None:
        self.assert_ok(flow)
        self.assertIn("agent-removal-incomplete", flow.finish.text)
        self.assertNotIn("agent-removal-deferred", flow.finish.text)
        self.assertEqual((self.dev.normal(TORQUE), self.dev.has_env(TORQUE)), (1, True))
        self.assertEqual(self.dev.read_record(), record)
        started = (self.dev.state / "started")
        self.assertTrue(started.exists() and started.read_text().split() == [f"{TORQUE}-c2"], "the stopped container is started again")

    def test_m3b_unsent_events_keep_torque(self) -> None:
        self.seed([NFC, TORQUE], record=[NFC, TORQUE])
        self.dev.adapter("off")
        (self.dev.state / "torque_outbox_count").write_text("3\n", encoding="utf-8")
        self.kept(self.flow([NFC], [NFC]), [NFC, TORQUE])
        self.assertNotIn("adapter --discover", self.dev.calls())

    def test_m3b_adapter_still_on_keeps_torque(self) -> None:
        self.seed([NFC, TORQUE], record=[NFC, TORQUE])
        self.dev.adapter("on")
        self.kept(self.flow([NFC], [NFC]), [NFC, TORQUE])

    def test_m3b_no_adapter_removes_torque_without_status(self) -> None:
        self.seed([NFC, TORQUE], record=[NFC, TORQUE])
        self.dev.adapter(None)
        flow = self.flow([NFC], [NFC])
        self.assert_ok(flow)
        self.assertEqual((self.dev.normal(TORQUE), self.dev.has_env(TORQUE)), (0, False))
        self.assertEqual(self.dev.read_record(), [NFC])
        self.assertIn("adapter --discover", self.dev.calls())
        self.assertNotIn("adapter --status", self.dev.calls())
        self.assertNotIn("systemctl", self.dev.calls())

    def test_m3b_barcode_is_removed_even_when_torque_is_kept(self) -> None:
        self.seed([NFC, BARCODE, TORQUE], record=[NFC, BARCODE, TORQUE])
        self.dev.adapter("on")
        flow = self.flow([NFC], [NFC])
        self.assert_ok(flow)
        self.assertIn("agent-removal-incomplete", flow.finish.text)
        self.assertEqual((self.dev.normal(BARCODE), self.dev.has_env(BARCODE)), (0, False))
        self.assertEqual((self.dev.normal(TORQUE), self.dev.has_env(TORQUE)), (1, True))
        self.assertEqual(self.dev.read_record(), [NFC, TORQUE])

    def test_m3b_leftover_env_without_container_skips_the_container_steps(self) -> None:
        self.seed([NFC], record=[NFC], envs=[NFC, TORQUE])
        self.dev.adapter("off")
        flow = self.flow([NFC], [NFC])
        self.assert_ok(flow)
        self.assertFalse(self.dev.has_env(TORQUE))
        self.assertNotIn("docker run", self.dev.calls())


for _name in dir(m2.Pi4AgentLifecycleM2Tests):
    if _name.startswith("test_") and _name not in Pi4TorqueRemovalM3bTests.__dict__:
        setattr(Pi4TorqueRemovalM3bTests, _name, None)


if __name__ == "__main__":
    unittest.main()
