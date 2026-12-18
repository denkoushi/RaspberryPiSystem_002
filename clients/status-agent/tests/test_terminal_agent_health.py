from __future__ import annotations

import datetime as dt
import json
import sys
import tempfile
import unittest
from pathlib import Path


STATUS_AGENT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(STATUS_AGENT_DIR))

import terminal_agent_health as health  # noqa: E402


NOW = dt.datetime(2026, 7, 29, 0, 0, tzinfo=dt.timezone.utc)
AFTER_GRACE = NOW + dt.timedelta(seconds=health.STARTUP_GRACE_SECONDS)
ENDPOINTS = {
    "hand": "http://127.0.0.1:7074/api/agent/status",
    "nfc": "http://127.0.0.1:7071/api/agent/status",
    "barcode": "http://127.0.0.1:7072/api/agent/status",
    "torque": "http://127.0.0.1:7073/health",
}
SIGNALS = {
    "hand": ["endpoint"],
    "nfc": ["endpoint", "queue"],
    "barcode": ["endpoint", "multiple"],
    "torque": ["endpoint"],
}


def agents_json(*agents: str) -> str:
    return json.dumps(
        [
            {
                "agent": agent,
                "service": f"{agent}-agent",
                "endpoint": ENDPOINTS[agent],
                "signals": SIGNALS[agent],
            }
            for agent in agents
        ]
    )


class TerminalAgentHealthTest(unittest.TestCase):
    def config(self, directory: str) -> dict[str, str]:
        return {
            "TERMINAL_AGENTS_JSON": agents_json("nfc"),
            "TERMINAL_AGENT_HEALTH_STATE_FILE": str(Path(directory) / "health.json"),
        }

    @staticmethod
    def nfc_payload(reader: bool = True, queue_size: int = 0):
        def probe(_endpoint: str, _timeout: float):
            return {
                "readerConnected": reader,
                "queueSize": queue_size,
                "lastEvent": {"uid": "must-never-leave-agent"},
                "token": "must-never-leave-agent",
            }

        return probe

    def test_second_failure_emits_once_and_successful_delivery_suppresses_duplicates(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            config = self.config(directory)
            first = health.collect_logs(config, probe=self.nfc_payload(True, 3), now=NOW)
            second = health.collect_logs(config, probe=self.nfc_payload(True, 3), now=NOW)
            self.assertEqual(first, [])
            self.assertEqual(len(second), 1)
            self.assertEqual(second[0]["level"], "WARN")
            context = second[0]["context"]
            self.assertEqual(context["consecutiveFailures"], 2)

            health.mark_logs_delivered(config, second)
            third = health.collect_logs(config, probe=self.nfc_payload(True, 3), now=NOW)
            self.assertEqual(third, [])

    def test_failed_post_retries_same_episode_without_leaking_raw_agent_data(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            config = self.config(directory)
            health.collect_logs(config, probe=self.nfc_payload(True, 3), now=NOW)
            second = health.collect_logs(config, probe=self.nfc_payload(True, 3), now=NOW)
            third = health.collect_logs(config, probe=self.nfc_payload(True, 3), now=NOW)
            self.assertEqual(
                second[0]["context"]["episodeId"],
                third[0]["context"]["episodeId"],
            )
            serialized = str(third)
            self.assertNotIn("uid", serialized.lower())
            self.assertNotIn("token", serialized.lower())
            self.assertNotIn("7071", serialized)

    def test_queue_is_warn_and_recovery_allows_new_episode(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            config = self.config(directory)
            health.collect_logs(config, probe=self.nfc_payload(True, 3), now=NOW)
            unhealthy = health.collect_logs(config, probe=self.nfc_payload(True, 3), now=NOW)
            self.assertEqual(len(unhealthy), 1)
            self.assertEqual(unhealthy[0]["level"], "WARN")
            self.assertEqual(unhealthy[0]["context"]["queueSize"], 3)
            old_episode = unhealthy[0]["context"]["episodeId"]
            health.mark_logs_delivered(config, unhealthy)

            recovered = health.collect_logs(config, probe=self.nfc_payload(True, 0), now=NOW)
            self.assertEqual(recovered[0]["level"], "INFO")
            health.mark_logs_delivered(config, recovered)

            health.collect_logs(config, probe=self.nfc_payload(True, 1), now=NOW)
            recurrence = health.collect_logs(config, probe=self.nfc_payload(True, 1), now=NOW)
            self.assertNotEqual(recurrence[0]["context"]["episodeId"], old_episode)

    def test_barcode_multiple_is_warn_and_recovers(self) -> None:
        def payload(**extra):
            return lambda *_a: {"readerConnected": True, **extra}

        with tempfile.TemporaryDirectory() as directory:
            config = {**self.config(directory), "TERMINAL_AGENTS_JSON": agents_json("barcode")}
            for ok in ({}, {"candidateCount": None}, {"candidateCount": 1}):
                self.assertEqual(health.collect_logs(config, probe=payload(**ok), now=NOW), [])
            health.collect_logs(config, probe=payload(candidateCount=2), now=NOW)
            unhealthy = health.collect_logs(config, probe=payload(candidateCount=2), now=NOW)
            self.assertEqual(len(unhealthy), 1)
            self.assertEqual(unhealthy[0]["level"], "WARN")
            self.assertEqual(unhealthy[0]["context"]["signal"], "multiple")
            health.mark_logs_delivered(config, unhealthy)
            recovered = health.collect_logs(config, probe=payload(candidateCount=1), now=NOW)
            self.assertEqual(recovered[0]["level"], "INFO")

    def test_disabled_collector_does_not_touch_state(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "health.json"
            logs = health.collect_logs(
                {
                    "TERMINAL_AGENTS_JSON": "[]",
                    "TERMINAL_AGENT_HEALTH_STATE_FILE": str(path),
                }
            )
            self.assertEqual(logs, [])
            self.assertFalse(path.exists())

    def test_peripheral_reports_for_each_agent(self) -> None:
        later = (NOW + dt.timedelta(minutes=5)).isoformat()
        earlier = (NOW - dt.timedelta(minutes=5)).isoformat()
        cases = [
            ("hand", {"cameraOpen": False}, True, True),
            ("hand", {"cameraOpen": False, "lastError": "offline"}, False, True),
            ("hand", {"cameraOpen": True}, True, True),
            ("barcode", {"readerConnected": False}, False, True),
            ("barcode", {"readerConnected": True}, True, True),
            ("barcode", {"readerConnected": False, "candidateCount": 2}, True, True),
            ("barcode", {"readerConnected": False, "candidateCount": None}, False, True),
            ("barcode", {"readerConnected": False, "candidateCount": True}, False, True),
            ("torque", {"ready": True, "leaseOwned": True}, True, True),
            ("torque", {"ready": False, "leaseOwned": True, "connectAfter": later}, False, False),
            ("torque", {"ready": False, "leaseOwned": True, "connectAfter": earlier}, False, True),
            ("torque", {"ready": False, "leaseOwned": False}, False, False),
        ]
        for agent, payload, connected, expected in cases:
            _obs, report = health.probe_agent(agent, ENDPOINTS[agent], probe=lambda *_a, p=payload: p, now=NOW)
            self.assertEqual(
                report, {"agent": agent, "connected": connected, "expected": expected}
            )
            self.assertEqual(len(_obs), 2 if agent == "barcode" else 1)

    def test_collect_returns_logs_and_reports_and_drops_stale_keys(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            config = self.config(directory)
            config["TERMINAL_AGENTS_JSON"] = agents_json("nfc", "barcode")
            health.save_state(
                health.state_path(config),
                {"schemaVersion": 1, "signals": {"nfc:reader": {"consecutiveFailures": 5}}},
            )
            logs, peripherals = health.collect(
                config, probe=self.nfc_payload(False, 0), now=NOW
            )
            self.assertEqual(logs, [])
            self.assertEqual(
                peripherals,
                [
                    {"agent": "nfc", "connected": False, "expected": True},
                    {"agent": "barcode", "connected": False, "expected": True},
                ],
            )
            self.assertNotIn("nfc:reader", health.load_state(health.state_path(config))["signals"])

    def test_no_enabled_agent_returns_empty(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            config = self.config(directory)
            config["TERMINAL_AGENTS_JSON"] = "[]"
            self.assertEqual(health.collect(config, probe=self.nfc_payload(), now=NOW), ([], []))

    def test_endpoint_failure_is_error_without_raw_endpoint_in_log(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            config = self.config(directory)

            def unavailable(_endpoint: str, _timeout: float):
                raise TimeoutError("http://127.0.0.1:7071 leaked")

            # Seen first now; failures count once its startup grace is over.
            self.assertEqual(health.collect_logs(config, probe=unavailable, now=NOW), [])
            self.assertEqual(health.collect_logs(config, probe=unavailable, now=AFTER_GRACE), [])
            logs, peripherals = health.collect(config, probe=unavailable, now=AFTER_GRACE)
            self.assertEqual(
                peripherals, [{"agent": "nfc", "connected": None, "expected": True}]
            )

            self.assertEqual(logs[0]["level"], "ERROR")
            self.assertEqual(logs[0]["context"]["signal"], "endpoint")
            self.assertNotIn("7071", str(logs))

    def test_newly_enabled_agent_endpoint_failures_wait_for_startup_grace(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            config = self.config(directory)
            health.collect_logs(config, probe=self.nfc_payload(), now=NOW)
            config["TERMINAL_AGENTS_JSON"] = agents_json("nfc", "barcode")
            starting = NOW + dt.timedelta(seconds=60)

            def barcode_down(endpoint: str, timeout: float):
                if endpoint == ENDPOINTS["barcode"]:
                    raise ConnectionRefusedError("starting")
                return self.nfc_payload()(endpoint, timeout)

            # The release runs status-agent and restarts its timer back to back.
            self.assertEqual(health.collect_logs(config, probe=barcode_down, now=starting), [])
            self.assertEqual(health.collect_logs(config, probe=barcode_down, now=starting), [])
            within = starting + dt.timedelta(seconds=health.STARTUP_GRACE_SECONDS - 1)
            self.assertEqual(health.collect_logs(config, probe=barcode_down, now=within), [])

            after = starting + dt.timedelta(seconds=health.STARTUP_GRACE_SECONDS)
            self.assertEqual(health.collect_logs(config, probe=barcode_down, now=after), [])
            logs = health.collect_logs(config, probe=barcode_down, now=after)
            self.assertEqual(len(logs), 1)
            self.assertEqual(logs[0]["context"]["agent"], "barcode")
            self.assertEqual(logs[0]["context"]["signal"], "endpoint")

    def test_startup_grace_survives_delivery_and_restarts_after_reenable(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            config = self.config(directory)

            def unavailable(_endpoint: str, _timeout: float):
                raise TimeoutError("down")

            health.collect_logs(config, probe=self.nfc_payload(), now=NOW)
            health.collect_logs(config, probe=unavailable, now=AFTER_GRACE)
            logs = health.collect_logs(config, probe=unavailable, now=AFTER_GRACE)
            self.assertEqual(len(logs), 1)
            health.mark_logs_delivered(config, logs)
            state = json.loads((Path(directory) / "health.json").read_text())
            self.assertIn("nfc", state["agentsFirstSeenAt"])

            # Disabling forgets the agent; enabling it again starts a new grace.
            config["TERMINAL_AGENTS_JSON"] = agents_json("barcode")
            health.collect_logs(config, probe=self.nfc_payload(), now=AFTER_GRACE)
            config["TERMINAL_AGENTS_JSON"] = agents_json("nfc", "barcode")
            later = AFTER_GRACE + dt.timedelta(seconds=60)
            self.assertEqual(health.collect_logs(config, probe=unavailable, now=later), [])
            self.assertEqual(health.collect_logs(config, probe=unavailable, now=later), [])

    def test_disabling_every_agent_forgets_first_seen_for_a_new_grace(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            config = self.config(directory)

            def unavailable(_endpoint: str, _timeout: float):
                raise TimeoutError("down")

            health.collect_logs(config, probe=self.nfc_payload(), now=NOW)
            config["TERMINAL_AGENTS_JSON"] = "[]"
            health.collect_logs(config, probe=unavailable, now=AFTER_GRACE)
            state = json.loads((Path(directory) / "health.json").read_text())
            self.assertNotIn("agentsFirstSeenAt", state)

            config["TERMINAL_AGENTS_JSON"] = agents_json("nfc")
            later = AFTER_GRACE + dt.timedelta(seconds=60)
            self.assertEqual(health.collect_logs(config, probe=unavailable, now=later), [])
            self.assertEqual(health.collect_logs(config, probe=unavailable, now=later), [])

    def test_non_endpoint_signals_are_not_held_by_startup_grace(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            config = self.config(directory)
            health.collect_logs(config, probe=self.nfc_payload(True, 3), now=NOW)
            logs = health.collect_logs(config, probe=self.nfc_payload(True, 3), now=NOW)
            self.assertEqual(len(logs), 1)
            self.assertEqual(logs[0]["context"]["signal"], "queue")

    def test_lease_targeting_disabled_agent_raises(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            config = self.config(directory)
            config["TERMINAL_AGENT_MAINTENANCE_LEASES_JSON"] = (
                '{"barcode-agent":{"reasonCode":"temporary-development-detach",'
                '"expiresAt":"2026-08-02T08:00:00Z"}}'
            )
            with self.assertRaises(health.terminal_device_maintenance.MaintenanceLeaseError):
                health.collect(config, probe=self.nfc_payload(), now=NOW)

    def test_expired_lease_for_disabled_known_agent_is_ignored(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            config = self.config(directory)
            config["TERMINAL_AGENT_SERVICES_JSON"] = '["nfc-agent", "barcode-agent", "torque-agent"]'
            config["TERMINAL_AGENT_MAINTENANCE_LEASES_JSON"] = (
                '{"barcode-agent":{"reasonCode":"temporary-development-detach",'
                '"expiresAt":"2026-07-28T08:00:00Z"}}'
            )
            logs, peripherals = health.collect(config, probe=self.nfc_payload(), now=NOW)
            self.assertEqual([report["agent"] for report in peripherals], ["nfc"])
            config["TERMINAL_AGENT_MAINTENANCE_LEASES_JSON"] = (
                '{"barcode-agent":{"reasonCode":"temporary-development-detach",'
                '"expiresAt":"2026-08-02T08:00:00Z"}}'
            )
            with self.assertRaises(health.terminal_device_maintenance.MaintenanceLeaseError):
                health.collect(config, probe=self.nfc_payload(), now=NOW)

    def test_missing_agents_json_means_no_agents_and_bad_input_raises(self) -> None:
        self.assertEqual(health.enabled_agents({}), [])
        self.assertEqual(health.collect({}, probe=self.nfc_payload(), now=NOW), ([], []))
        unknown = json.dumps(
            [{"agent": "rfid", "service": "rfid-agent", "endpoint": ENDPOINTS["nfc"], "signals": ["endpoint"]}]
        )
        entry = {"agent": "nfc", "service": "nfc-agent", "endpoint": ENDPOINTS["nfc"], "signals": ["endpoint"]}
        bad = [
            json.dumps([entry, entry]),
            json.dumps([{**entry, "endpoint": "http://10.0.0.1:7071/api/agent/status"}]),
            json.dumps([{k: v for k, v in entry.items() if k != "signals"}]),
            json.dumps([{**entry, "signals": []}]),
        ]
        for raw in ("{not json", unknown, *bad):
            with self.subTest(raw=raw):
                with self.assertRaises(health.TerminalAgentsError):
                    health.enabled_agents({"TERMINAL_AGENTS_JSON": raw})


if __name__ == "__main__":
    unittest.main()
