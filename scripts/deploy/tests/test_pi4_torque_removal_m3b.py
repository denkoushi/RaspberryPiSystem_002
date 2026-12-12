"""M3b: disabled torque-agent is removed only after 0 unsent events and the adapter OFF (real ansible-playbook, fake docker)."""
from __future__ import annotations

import os
import unittest

from scripts.deploy.tests import test_pi4_agent_lifecycle_m2 as m2
from scripts.deploy.tests.test_pi4_agent_lifecycle_m2 import BARCODE, NFC, TORQUE


class Pi4TorqueRemovalM3bTests(m2.Pi4AgentLifecycleM2Tests):
    """Reuses the M2 harness; the inherited M2 cases are switched off below and run in their own file."""

    def kept(self, flow: m2.Flow, record: list[str], started: list[str], reason: str | None = None) -> None:
        self.assert_ok(flow)
        self.assertIn("agent-removal-incomplete", flow.finish.text)
        self.assertNotIn("agent-removal-deferred", flow.finish.text)
        self.assertEqual((self.dev.normal(TORQUE), self.dev.has_env(TORQUE)), (1, True))
        self.assertEqual(self.dev.read_record(), record)
        path = self.dev.state / "started"
        self.assertEqual(path.read_text().split() if path.exists() else [], started)
        if reason is not None:
            self.assertIn(reason, flow.finish.text)

    def test_m3b_unsent_events_keep_torque(self) -> None:
        self.seed([NFC, TORQUE], record=[NFC, TORQUE])
        self.dev.adapter("off")
        self.dev.outbox(3)
        self.kept(self.flow([NFC], [NFC]), [NFC, TORQUE], [f"{TORQUE}-c2"], "3 unsent torque events remain")
        self.assertNotIn("adapter --discover", self.dev.calls())

    def test_m3b_adapter_still_on_keeps_torque(self) -> None:
        self.seed([NFC, TORQUE], record=[NFC, TORQUE])
        self.dev.adapter("on")
        self.kept(self.flow([NFC], [NFC]), [NFC, TORQUE], [f"{TORQUE}-c2"], 'powered')

    def test_m3b_adapter_on_only_after_the_wait_keeps_torque(self) -> None:
        self.seed([NFC, TORQUE], record=[NFC, TORQUE])
        self.dev.adapter("off on")
        self.kept(self.flow([NFC], [NFC]), [NFC, TORQUE], [f"{TORQUE}-c2"], "still be OFF after the wait")

    def test_m3b_failed_docker_stop_keeps_torque(self) -> None:
        self.seed([NFC, TORQUE], record=[NFC, TORQUE])
        self.dev.adapter("off")
        (self.dev.state / "fail_stop").write_text("", encoding="utf-8")
        self.kept(self.flow([NFC], [NFC]), [NFC, TORQUE], [f"{TORQUE}-c2"], "Stop the running normal torque containers")

    def test_m3b_unreadable_volume_keeps_torque(self) -> None:
        self.seed([NFC, TORQUE], record=[NFC, TORQUE])
        self.dev.adapter("off")
        (self.dev.state / "no_volume").write_text("", encoding="utf-8")
        self.kept(self.flow([NFC], [NFC]), [NFC, TORQUE], [f"{TORQUE}-c2"], "/data volume of container")

    def test_m3b_only_the_container_that_was_running_is_started_again(self) -> None:
        self.seed([NFC], record=[NFC, TORQUE], envs=[NFC, TORQUE])
        self.dev.container(TORQUE)  # torque-agent-c2 stays stopped from before
        self.dev.stop_container(f"{TORQUE}-c2")
        self.dev.container(TORQUE)  # torque-agent-c3 runs
        self.dev.adapter("on")
        variables = self.base_vars([NFC], [NFC])
        classified = self.classify([NFC], [NFC])
        self.assertEqual(classified.rc, 0, classified.text)
        variables.update({m2.FACT_VARS[k].split()[0]: v for k, v in classified.data.items()})
        finish = self.ansible(m2.TASKS / "agent_lifecycle_finish.yml", variables)
        self.assertEqual(finish.rc, 0, finish.text)
        self.assertIn("agent-removal-incomplete", finish.text)
        self.assertEqual((self.dev.state / "started").read_text().split(), [f"{TORQUE}-c3"])

    def test_m3b_no_container_but_the_data_volume_keeps_torque(self) -> None:
        self.seed([NFC], record=[NFC, TORQUE], envs=[NFC, TORQUE])
        (self.dev.state / "volume").write_text("", encoding="utf-8")
        flow = self.flow([NFC], [NFC])
        self.assert_ok(flow)
        self.assertIn("unsent events cannot be verified", flow.finish.text)
        self.assertTrue(self.dev.has_env(TORQUE))
        self.assertEqual(self.dev.read_record(), [NFC, TORQUE])

    def test_m3b_no_container_and_no_volume_removes_the_env(self) -> None:
        self.seed([NFC], record=[NFC, TORQUE], envs=[NFC, TORQUE])
        self.dev.adapter("off")
        flow = self.flow([NFC], [NFC])
        self.assert_ok(flow)
        self.assertFalse(self.dev.has_env(TORQUE))
        self.assertEqual(self.dev.read_record(), [NFC])
        self.assertNotIn("docker run", self.dev.calls())

    def test_m3b_unwritten_record_leaves_the_stopped_torque_for_the_next_release(self) -> None:
        self.seed([NFC, TORQUE], record=[NFC, TORQUE])
        self.dev.adapter("off")
        os.chmod(self.dev.etc, 0o555)  # the record write fails after a good quiesce
        broken = self.flow([NFC], [NFC])
        os.chmod(self.dev.etc, 0o755)
        self.assert_ok(broken)
        self.assertIn("agent-record-unwritten", broken.finish.text)
        self.assertNotIn("agent-removal-incomplete", broken.finish.text)
        self.assertFalse((self.dev.state / "started").exists())
        self.assertEqual((self.dev.normal(TORQUE), self.dev.has_env(TORQUE)), (1, True))
        retry = self.flow([NFC], [NFC])
        self.assert_ok(retry)
        self.assertEqual((self.dev.normal(TORQUE), self.dev.has_env(TORQUE)), (0, False))
        self.assertEqual(self.dev.read_record(), [NFC])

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


for _name in dir(m2.Pi4AgentLifecycleM2Tests):
    if _name.startswith("test_") and _name not in Pi4TorqueRemovalM3bTests.__dict__:
        setattr(Pi4TorqueRemovalM3bTests, _name, None)


if __name__ == "__main__":
    unittest.main()
