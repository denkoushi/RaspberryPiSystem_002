#!/usr/bin/env python3
from __future__ import annotations

import importlib.util
import json
import os
import stat
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import Mock, patch


ROOT = Path(__file__).resolve().parents[3]
PROBE = ROOT / "scripts/deploy/terminal-agent-health-probe.py"
PROBE_SPEC = importlib.util.spec_from_file_location("terminal_agent_health_probe", PROBE)
assert PROBE_SPEC is not None and PROBE_SPEC.loader is not None
PROBE_MODULE = importlib.util.module_from_spec(PROBE_SPEC)
sys.modules[PROBE_SPEC.name] = PROBE_MODULE
PROBE_SPEC.loader.exec_module(PROBE_MODULE)


class AgentHandler(BaseHTTPRequestHandler):
    port = 0
    requests = 0
    reader_connected = True
    queue_size = 0

    def log_message(self, _format, *_args):
        return

    def do_GET(self):  # noqa: N802 - BaseHTTPRequestHandler API
        type(self).requests += 1
        if self.path != "/api/agent/status":
            self.send_response(404)
            self.end_headers()
            return
        body = json.dumps(
            {
                "cameraOpen": False,
                "readerConnected": type(self).reader_connected,
                "message": "ready",
                "restPort": type(self).port,
                "queueSize": type(self).queue_size,
            }
        ).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class TerminalAgentHealthProbeTest(unittest.TestCase):
    def setUp(self):
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), AgentHandler)
        AgentHandler.port = self.server.server_port
        AgentHandler.requests = 0
        AgentHandler.reader_connected = True
        AgentHandler.queue_size = 0
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.temporary = tempfile.TemporaryDirectory()
        self.base = Path(self.temporary.name)
        self.bin = self.base / "bin"
        self.bin.mkdir()
        self.repository = self.base / "repository"
        self.repository.mkdir()
        self.compose = self.repository / "compose.yml"
        self.compose.write_text("services: {}\n", encoding="utf-8")

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)
        self.temporary.cleanup()

    def _docker(self, body: str) -> None:
        path = self.bin / "docker"
        path.write_text("#!/usr/bin/env bash\nset -euo pipefail\n" + body, encoding="utf-8")
        path.chmod(0o755)

    def _run(self, agent="barcode-agent") -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [
                str(PROBE),
                "--agent",
                agent,
                "--port",
                str(self.server.server_port),
                "--repository",
                str(self.repository),
                "--compose-file",
                str(self.compose),
                "--ansible-marker",
            ],
            check=False,
            text=True,
            capture_output=True,
            env={"PATH": f"{self.bin}:{os.environ.get('PATH', '')}"},
        )

    def _run_with_restored_port(self) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [
                str(PROBE),
                "--agent",
                "barcode-agent",
                "--repository",
                str(self.repository),
                "--compose-file",
                str(self.compose),
                "--ansible-marker",
            ],
            check=False,
            text=True,
            capture_output=True,
            env={"PATH": f"{self.bin}:{os.environ.get('PATH', '')}"},
        )

    def test_running_container_and_live_status_contract_emit_exact_marker(self):
        self._docker("printf '%064d\\n' 0 | tr 0 a\n")

        result = self._run()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            result.stdout.strip(),
            f"TERMINAL_AGENT_HEALTH_OK:barcode-agent:{self.server.server_port}",
        )
        self.assertEqual(AgentHandler.requests, 2)

    def test_hand_agent_requires_7074_and_accepts_an_idle_camera(self):
        args = PROBE_MODULE._parser().parse_args([
            "--agent", "hand-agent", "--port", "7074", "--repository", str(self.repository),
            "--compose-file", str(self.compose),
        ])
        PROBE_MODULE._validate_arguments(args)
        args.port = 7075
        with self.assertRaisesRegex(PROBE_MODULE.ProbeError, "violates"):
            PROBE_MODULE._validate_arguments(args)
        PROBE_MODULE._endpoint("hand-agent", self.server.server_port)
        self.assertEqual(AgentHandler.requests, 1)

    def test_container_death_before_final_observation_fails_before_endpoint(self):
        self._docker("exit 0\n")

        result = self._run()

        self.assertEqual(result.returncode, 1)
        self.assertIn("not uniquely running", result.stderr)
        self.assertEqual(AgentHandler.requests, 0)

    def test_barcode_reader_must_be_connected(self):
        AgentHandler.reader_connected = False
        with self.assertRaisesRegex(PROBE_MODULE.ProbeError, "not connected"):
            PROBE_MODULE._endpoint("barcode-agent", self.server.server_port)

    def test_maintenance_still_requires_barcode_endpoint_but_allows_disconnect(self):
        AgentHandler.reader_connected = False
        PROBE_MODULE._endpoint(
            "barcode-agent",
            self.server.server_port,
            allow_device_disconnected=True,
        )

    def test_nfc_queue_must_be_empty(self):
        AgentHandler.queue_size = 1
        with self.assertRaisesRegex(PROBE_MODULE.ProbeError, "queue must be empty"):
            PROBE_MODULE._endpoint("nfc-agent", self.server.server_port)

    def test_rollback_probe_discovers_port_from_restored_container_environment(self):
        self._docker(
            "if [[ \"$1\" == compose ]]; then\n"
            "  printf '%064d\\n' 0 | tr 0 a\n"
            "else\n"
            "  printf '%s\\n' "
            f"'[\"REST_PORT={self.server.server_port}\",\"SECRET=not-emitted\"]'\n"
            "fi\n"
        )

        result = self._run_with_restored_port()

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            result.stdout.strip(),
            f"TERMINAL_AGENT_HEALTH_OK:barcode-agent:{self.server.server_port}",
        )
        self.assertNotIn("not-emitted", result.stdout + result.stderr)

    def test_restored_container_port_rejects_duplicate_port_keys(self):
        with patch.object(
            PROBE_MODULE,
            "_run",
            return_value='["REST_PORT=7072","REST_PORT=7073"]',
        ):
            with self.assertRaisesRegex(PROBE_MODULE.ProbeError, "ambiguous"):
                PROBE_MODULE._container_port("a" * 64, "barcode-agent")

    def test_stability_probe_recovers_from_a_transient_and_requires_two_successes(self):
        args = Mock()
        attempts = [PROBE_MODULE.ProbeError("temporary"), 7072, 7072]

        def probe_once(_args):
            result = attempts.pop(0)
            if isinstance(result, Exception):
                raise result
            return result

        with patch.object(PROBE_MODULE, "_probe_once", side_effect=probe_once):
            port = PROBE_MODULE._stable_probe(
                args,
                sleep=lambda _seconds: None,
                required_successes=2,
                max_attempts=5,
                interval_seconds=0,
            )

        self.assertEqual(port, 7072)
        self.assertEqual(attempts, [])

    def test_stability_probe_rejects_non_consecutive_successes(self):
        args = Mock()
        attempts = [7072, PROBE_MODULE.ProbeError("temporary"), 7072]

        def probe_once(_args):
            result = attempts.pop(0)
            if isinstance(result, Exception):
                raise result
            return result

        with patch.object(PROBE_MODULE, "_probe_once", side_effect=probe_once):
            with self.assertRaisesRegex(PROBE_MODULE.ProbeError, "did not stabilize"):
                PROBE_MODULE._stable_probe(
                    args,
                    sleep=lambda _seconds: None,
                    required_successes=2,
                    max_attempts=3,
                    interval_seconds=0,
                )


class PcscRuntimeContractTest(unittest.TestCase):
    def test_pcsc_runtime_uses_socket_activation_contract(self):
        commands: list[tuple[str, ...]] = []

        def run(command, *, cwd=None):
            del cwd
            commands.append(tuple(command))
            return "loaded\n" if "show" in command else ""

        socket_state = Mock(st_mode=stat.S_IFSOCK | 0o660)
        with patch.object(PROBE_MODULE, "_run", side_effect=run), patch.object(
            PROBE_MODULE.os, "stat", return_value=socket_state
        ):
            PROBE_MODULE._pcsc_runtime()

        self.assertIn(
            (
                "systemctl",
                "show",
                "--property=LoadState",
                "--value",
                "pcscd.socket",
            ),
            commands,
        )
        self.assertIn(
            ("systemctl", "is-enabled", "--quiet", "pcscd.socket"), commands
        )
        self.assertIn(
            ("systemctl", "is-active", "--quiet", "pcscd.socket"), commands
        )
        self.assertFalse(any("pcscd.service" in command for command in commands))

    def test_pcsc_runtime_rejects_a_non_socket_communication_path(self):
        def run(command, *, cwd=None):
            del cwd
            return "loaded\n" if "show" in command else ""

        regular_file = Mock(st_mode=stat.S_IFREG | 0o660)
        with patch.object(PROBE_MODULE, "_run", side_effect=run), patch.object(
            PROBE_MODULE.os, "stat", return_value=regular_file
        ):
            with self.assertRaisesRegex(PROBE_MODULE.ProbeError, "not a socket"):
                PROBE_MODULE._pcsc_runtime()


if __name__ == "__main__":
    unittest.main()
