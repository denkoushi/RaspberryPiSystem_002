import base64
import importlib.util
import io
import json
import subprocess
import sys
import threading
import unittest
import urllib.error
import urllib.request
import zlib
from dataclasses import replace
from http.server import ThreadingHTTPServer
from pathlib import Path
import tempfile


MODULE_PATH = Path(__file__).resolve().parents[1] / "control-server.py"


def append_command(calls: list, cmd: str, extra_env=None) -> None:
    calls.append(cmd)


def load_module():
    spec = importlib.util.spec_from_file_location("dgx_control_server", MODULE_PATH)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


class ProfilelessStartTests(unittest.TestCase):
    def setUp(self):
        self.module = load_module()
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.storage = root / "glm"
        self.storage.mkdir()
        self.manifest = root / "registry/glm/manifest.json"
        self.manifest.parent.mkdir(parents=True)
        self.manifest.write_text(json.dumps({
            "modelProfileId": "business_glm53_flash_fp4_tp2", "displayNameJa": "GLM",
            "backend": "blue", "servedAlias": "system-prod-primary",
            "currentStorageLocation": str(self.storage), "enabled": True,
            "businessOrchestrationEligible": True,
            "launcherHints": {"blueModelDir": str(self.storage)},
            "runtimeProfile": {"engine": "vllm", "vllm": {"tensorParallelSize": 2}},
        }))
        self.state = root / "active-model-profile.json"
        self.config = replace(
            self.module.load_config_from_env(), token="runtime-token", active_backend="green",
            green_start_cmd="green-start", green_stop_cmd="green-stop",
            blue_start_cmd="blue-start", blue_stop_cmd="blue-stop",
            model_registry_root=str(root / "registry"), active_model_state_path=str(self.state),
            resource_state_path=str(root / "resource.json"),
        )
        self.profile = self.module.validate_startable_profile(
            self.config.model_registry_root, "business_glm53_flash_fp4_tp2",
        )
        self.module.write_active_model_state(str(self.state), self.profile)

    def test_plain_start_uses_active_glm_profile_env(self):
        calls = []
        handler = self.module.make_handler(
            self.config, command_runner=lambda cmd, extra_env=None: calls.append((cmd, extra_env)),
        )
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            request = urllib.request.Request(
                f"http://127.0.0.1:{httpd.server_port}/start", data=b"", method="POST",
                headers={"X-Runtime-Control-Token": "runtime-token"},
            )
            with urllib.request.urlopen(request, timeout=5) as response:
                payload = json.loads(response.read())
        finally:
            httpd.shutdown()
            httpd.server_close()
            thread.join(timeout=5)
        self.assertEqual(payload["modelProfile"]["activeProfileId"], self.profile.id)
        self.assertEqual([cmd for cmd, env in calls], ["green-stop", "blue-start"])
        self.assertEqual(calls[-1][1]["BLUE_MODEL_PROFILE_ID"], self.profile.id)
        self.assertEqual(calls[-1][1]["BLUE_MODEL_DIR"], str(self.storage))
        self.assertEqual(calls[-1][1]["VLLM_TENSOR_PARALLEL_SIZE"], "2")
        self.assertEqual(calls[-1][1]["BLUE_SERVER_COMMAND"], "")

    def test_valid_active_profile_for_other_reasons_and_business_restore(self):
        for reason in (None, "runtime-restart", "business-restore"):
            with self.subTest(reason=reason):
                self.assertEqual(self.module.resolve_start_profile(self.config, None, reason), self.profile)

    def test_explicit_private_deepseek_start_is_not_restored_by_profileless_start(self):
        self.check_private_start_is_not_restored("private_deepseek_v41_flash_tp2", "dsv41_tensorfold_2x")

    def test_explicit_private_glm53_start_is_not_restored_by_profileless_start(self):
        self.check_private_start_is_not_restored("private_glm53_flash_ablit_tp2", "glm53_tensorfold_2x")

    def check_private_start_is_not_restored(self, profile_id, adapter):
        fixture = MODULE_PATH.parent / "tests/fixtures" / profile_id / "manifest.json"
        private = json.loads(fixture.read_text())
        # Registry fixtures may be disabled until provisioned; enable only this temporary copy.
        private["enabled"] = True
        private["currentStorageLocation"] = str(self.storage)
        self.manifest.write_text(json.dumps(private))
        config = replace(self.config, active_backend="blue")
        calls = []
        handler = self.module.make_handler(
            config, command_runner=lambda cmd, extra_env=None: calls.append((cmd, extra_env)),
        )
        def post(body):
            data = json.dumps(body).encode()
            request = (
                b"POST /start HTTP/1.0\r\nX-Runtime-Control-Token: runtime-token\r\n"
                b"Content-Type: application/json\r\nContent-Length: "
                + str(len(data)).encode() + b"\r\n\r\n" + data
            )
            response = io.BytesIO()

            # Exercise the real HTTP parser and handler without opening a port.
            class Connection:
                def makefile(self, *args):
                    return io.BytesIO(request)

                def sendall(self, data):
                    response.write(data)

            handler(Connection(), ("127.0.0.1", 0), object())
            headers, payload = response.getvalue().split(b"\r\n\r\n", 1)
            return int(headers.split()[1]), json.loads(payload)

        status, payload = post({"modelProfileId": private["modelProfileId"]})
        self.assertEqual(status, 200)
        self.assertEqual(payload["modelProfile"]["activeProfileId"], private["modelProfileId"])
        self.assertEqual(calls[-1][0], "blue-start")
        self.assertEqual(calls[-1][1]["BLUE_SERVER_ADAPTER"], adapter)
        self.assertEqual(calls[-1][1]["BLUE_MODEL_PROFILE_ID"], private["modelProfileId"])
        self.assertEqual(self.module.read_active_model_state(str(self.state)).model_profile_id,
                         private["modelProfileId"])
        calls.clear()
        status, payload = post({})
        self.assertEqual(status, 200)
        self.assertNotIn("modelProfile", payload)
        self.assertEqual(calls[-1], ("blue-start", None))
        calls.clear()
        status, payload = post({"reason": "business-restore"})
        self.assertEqual(status, 503)
        self.assertEqual(payload["code"], "BUSINESS_RESTORE_UNAVAILABLE")
        self.assertEqual(calls, [])

    def test_invalid_active_profile_falls_back_but_business_restore_fails_closed(self):
        state = self.state.read_bytes()
        manifest = self.manifest.read_bytes()
        for case in ("missing-state", "corrupt-state", "incomplete-state", "backend-mismatch",
                     "missing-profile", "corrupt-profile", "disabled", "private", "missing-storage"):
            with self.subTest(case=case):
                self.state.write_bytes(state)
                self.manifest.write_bytes(manifest)
                if case == "missing-state":
                    self.state.unlink()
                elif case == "corrupt-state":
                    self.state.write_text("{")
                elif case == "incomplete-state":
                    self.state.write_text("{}")
                elif case == "backend-mismatch":
                    self.state.write_text(json.dumps({**json.loads(state), "backend": "green"}))
                elif case == "missing-profile":
                    self.manifest.unlink()
                elif case == "corrupt-profile":
                    self.manifest.write_text("{")
                else:
                    changes = {
                        "disabled": {"enabled": False},
                        "private": {"businessOrchestrationEligible": False},
                        "missing-storage": {"currentStorageLocation": str(self.storage / "missing")},
                    }
                    self.manifest.write_text(json.dumps({**json.loads(manifest), **changes[case]}))
                for reason in (None, "runtime-restart"):
                    self.assertIsNone(self.module.resolve_start_profile(self.config, None, reason))
                with self.assertRaises(self.module.BusinessRestoreUnavailableError):
                    self.module.resolve_start_profile(self.config, None, "business-restore")


class ControlServerTests(unittest.TestCase):
    def test_resolve_command_prefers_backend_specific_command(self):
        module = load_module()
        config = module.ControlConfig(
            token="token",
            active_backend="blue",
            start_cmd="legacy-start",
            stop_cmd="legacy-stop",
            green_start_cmd="green-start",
            green_stop_cmd="green-stop",
            blue_start_cmd="blue-start",
            blue_stop_cmd="blue-stop",
            blue_stop_mode="on_demand",
            host="127.0.0.1",
            port=39090,
        )

        self.assertEqual(module.resolve_command(config, "start"), "blue-start")
        self.assertEqual(module.resolve_command(config, "stop"), "blue-stop")

    def test_http_handler_runs_blue_commands(self):
        module = load_module()
        config = module.ControlConfig(
            token="runtime-token",
            active_backend="blue",
            start_cmd="legacy-start",
            stop_cmd="legacy-stop",
            green_start_cmd="green-start",
            green_stop_cmd="green-stop",
            blue_start_cmd="blue-start",
            blue_stop_cmd="blue-stop",
            blue_stop_mode="on_demand",
            host="127.0.0.1",
            port=39090,
        )
        calls: list[str] = []
        handler = module.make_handler(config, command_runner=lambda cmd, extra_env=None: append_command(calls, cmd, extra_env))
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        base_url = f"http://127.0.0.1:{httpd.server_port}"
        try:
            start_req = urllib.request.Request(
                f"{base_url}/start",
                data=b"",
                method="POST",
                headers={"X-Runtime-Control-Token": "runtime-token"},
            )
            with urllib.request.urlopen(start_req, timeout=5) as response:
                payload = json.loads(response.read().decode("utf-8"))
            self.assertEqual(payload["backend"], "blue")

            stop_req = urllib.request.Request(
                f"{base_url}/stop",
                data=b"",
                method="POST",
                headers={"X-Runtime-Control-Token": "runtime-token"},
            )
            with urllib.request.urlopen(stop_req, timeout=5):
                pass
        finally:
            httpd.shutdown()
            httpd.server_close()
            thread.join(timeout=5)

        self.assertEqual(calls, ["green-stop", "blue-start", "blue-stop"])

    def test_resolve_command_blue_stop_noop_when_keep_warm_mode(self):
        module = load_module()
        config = module.ControlConfig(
            token="token",
            active_backend="blue",
            start_cmd="legacy-start",
            stop_cmd="legacy-stop",
            green_start_cmd="green-start",
            green_stop_cmd="green-stop",
            blue_start_cmd="blue-start",
            blue_stop_cmd="blue-stop",
            blue_stop_mode="keep_warm",
            host="127.0.0.1",
            port=39090,
        )

        self.assertEqual(module.resolve_command(config, "start"), "blue-start")
        self.assertEqual(module.resolve_command(config, "stop"), ":")
        self.assertEqual(module.resolve_command(config, "stop-force"), "blue-stop")

    def test_resolve_command_blue_stop_noop_when_always_on_mode(self):
        module = load_module()
        config = module.ControlConfig(
            token="token",
            active_backend="blue",
            start_cmd="legacy-start",
            stop_cmd="legacy-stop",
            green_start_cmd="green-start",
            green_stop_cmd="green-stop",
            blue_start_cmd="blue-start",
            blue_stop_cmd="blue-stop",
            blue_stop_mode="always_on",
            host="127.0.0.1",
            port=39090,
        )

        self.assertEqual(module.resolve_command(config, "stop"), ":")
        self.assertEqual(module.resolve_command(config, "stop-force"), "blue-stop")

    def test_http_handler_keep_warm_still_hard_stops_green_before_start(self):
        module = load_module()
        config = module.ControlConfig(
            token="runtime-token",
            active_backend="blue",
            start_cmd="legacy-start",
            stop_cmd="legacy-stop",
            green_start_cmd="green-start",
            green_stop_cmd="green-stop",
            blue_start_cmd="blue-start",
            blue_stop_cmd="blue-stop",
            blue_stop_mode="keep_warm",
            host="127.0.0.1",
            port=39090,
        )
        calls: list[str] = []
        handler = module.make_handler(config, command_runner=lambda cmd, extra_env=None: append_command(calls, cmd, extra_env))
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        base_url = f"http://127.0.0.1:{httpd.server_port}"
        try:
            start_req = urllib.request.Request(
                f"{base_url}/start",
                data=b"",
                method="POST",
                headers={"X-Runtime-Control-Token": "runtime-token"},
            )
            with urllib.request.urlopen(start_req, timeout=5):
                pass
            stop_req = urllib.request.Request(
                f"{base_url}/stop",
                data=b"",
                method="POST",
                headers={"X-Runtime-Control-Token": "runtime-token"},
            )
            with urllib.request.urlopen(stop_req, timeout=5):
                pass
        finally:
            httpd.shutdown()
            httpd.server_close()
            thread.join(timeout=5)

        self.assertEqual(calls, ["green-stop", "blue-start", ":"])

    def test_http_handler_stop_force_bypasses_keep_warm(self):
        module = load_module()
        with tempfile.TemporaryDirectory() as tmp:
            missing_state = str(Path(tmp) / "no-active-model-state.json")
            config = module.ControlConfig(
                token="runtime-token",
                active_backend="blue",
                start_cmd="legacy-start",
                stop_cmd="legacy-stop",
                green_start_cmd="green-start",
                green_stop_cmd="green-stop",
                blue_start_cmd="blue-start",
                blue_stop_cmd="blue-stop",
                blue_stop_mode="keep_warm",
                host="127.0.0.1",
                port=39090,
                active_model_state_path=missing_state,
            )
            self._assert_stop_force_bypasses_keep_warm(module, config)

    def _assert_stop_force_bypasses_keep_warm(self, module, config) -> None:
        calls: list[str] = []
        handler = module.make_handler(config, command_runner=lambda cmd, extra_env=None: append_command(calls, cmd, extra_env))
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        base_url = f"http://127.0.0.1:{httpd.server_port}"
        try:
            stop_req = urllib.request.Request(
                f"{base_url}/stop-force",
                data=b"",
                method="POST",
                headers={"X-Runtime-Control-Token": "runtime-token"},
            )
            with urllib.request.urlopen(stop_req, timeout=5) as response:
                payload = json.loads(response.read().decode("utf-8"))
        finally:
            httpd.shutdown()
            httpd.server_close()
            thread.join(timeout=5)

        self.assertEqual(payload["action"], "stop-force")
        self.assertEqual(payload["backend"], "blue")
        self.assertEqual(payload.get("backendSource"), "env_fallback")
        self.assertEqual(calls, ["blue-stop"])

    def test_http_handler_start_with_model_profile_selects_backend_and_writes_state(self):
        module = load_module()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "registry"
            storage = Path(tmp) / "hf" / "qwen"
            storage.mkdir(parents=True)
            manifest_dir = root / "business_qwen36_27b_nvfp4"
            manifest_dir.mkdir(parents=True)
            (manifest_dir / "manifest.json").write_text(
                json.dumps(
                    {
                        "modelProfileId": "business_qwen36_27b_nvfp4",
                        "displayNameJa": "Qwen3.6 27B NVFP4",
                        "backend": "blue",
                        "servedAlias": "system-prod-primary",
                        "currentStorageLocation": str(storage),
                        "enabled": True,
                    }
                ),
                encoding="utf-8",
            )
            state_path = Path(tmp) / "state" / "active-model-profile.json"
            resource_state_path = Path(tmp) / "state" / "dgx-resource-state.json"
            config = module.ControlConfig(
                token="runtime-token",
                active_backend="green",
                start_cmd="legacy-start",
                stop_cmd="legacy-stop",
                green_start_cmd="green-start",
                green_stop_cmd="green-stop",
                blue_start_cmd="blue-start",
                blue_stop_cmd="blue-stop",
                blue_stop_mode="on_demand",
                host="127.0.0.1",
                port=39090,
                model_registry_root=str(root),
                active_model_state_path=str(state_path),
                resource_state_path=str(resource_state_path),
            )
            calls: list[str] = []
            handler = module.make_handler(config, command_runner=lambda cmd, extra_env=None: append_command(calls, cmd, extra_env))
            httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
            thread = threading.Thread(target=httpd.serve_forever, daemon=True)
            thread.start()
            base_url = f"http://127.0.0.1:{httpd.server_port}"
            try:
                start_req = urllib.request.Request(
                    f"{base_url}/start",
                    data=json.dumps({"modelProfileId": "business_qwen36_27b_nvfp4"}).encode(),
                    method="POST",
                    headers={"X-Runtime-Control-Token": "runtime-token", "Content-Type": "application/json"},
                )
                with urllib.request.urlopen(start_req, timeout=5) as response:
                    payload = json.loads(response.read().decode("utf-8"))
            finally:
                httpd.shutdown()
                httpd.server_close()
                thread.join(timeout=5)

            self.assertEqual(payload["backend"], "blue")
            self.assertEqual(payload["modelProfile"]["activeProfileId"], "business_qwen36_27b_nvfp4")
            self.assertEqual(payload["resourceState"]["owner"], "business")
            self.assertEqual(payload["resourceState"]["status"], "preparing")
            self.assertEqual(payload["resourceState"]["modelProfileId"], "business_qwen36_27b_nvfp4")
            self.assertEqual(calls, ["green-stop", "blue-start"])
            saved = json.loads(state_path.read_text(encoding="utf-8"))
            self.assertEqual(saved["backend"], "blue")
            resource_saved = json.loads(resource_state_path.read_text(encoding="utf-8"))
            self.assertEqual(resource_saved["owner"], "business")

    def test_business_restore_validates_active_business_profile_before_stopping(self):
        module = load_module()
        cases = (
            {
                "name": "business",
                "profile": {
                    "modelProfileId": "business_qwen38_flash_next_nvfp4",
                    "displayNameJa": "Business",
                    "backend": "blue",
                    "currentStorageLocation": "storage",
                    "businessOrchestrationEligible": True,
                    "enabled": True,
                },
                "state": {"modelProfileId": "business_qwen38_flash_next_nvfp4", "backend": "blue"},
                "expected_status": 200,
                "expected_calls": ["green-stop", "blue-start"],
            },
            {
                "name": "private",
                "profile": {
                    "modelProfileId": "private_profile",
                    "displayNameJa": "Private",
                    "backend": "green",
                    "currentStorageLocation": "storage",
                    "businessOrchestrationEligible": False,
                    "enabled": True,
                },
                "state": {"modelProfileId": "private_profile", "backend": "green"},
                "expected_status": 503,
                "expected_calls": [],
            },
            {
                "name": "backend-mismatch",
                "profile": {
                    "modelProfileId": "business_profile",
                    "displayNameJa": "Business",
                    "backend": "blue",
                    "currentStorageLocation": "storage",
                    "businessOrchestrationEligible": True,
                    "enabled": True,
                },
                "state": {"modelProfileId": "business_profile", "backend": "green"},
                "expected_status": 503,
                "expected_calls": [],
            },
            {
                "name": "disabled",
                "profile": {
                    "modelProfileId": "disabled_profile",
                    "displayNameJa": "Disabled",
                    "backend": "blue",
                    "currentStorageLocation": "storage",
                    "businessOrchestrationEligible": True,
                    "enabled": False,
                },
                "state": {"modelProfileId": "disabled_profile", "backend": "blue"},
                "expected_status": 503,
                "expected_calls": [],
            },
            {
                "name": "missing-state",
                "profile": None,
                "state": None,
                "expected_status": 503,
                "expected_calls": [],
            },
            {
                "name": "corrupt-state",
                "profile": None,
                "state": "{not-json",
                "expected_status": 503,
                "expected_calls": [],
            },
        )
        for case in cases:
            with self.subTest(case=case["name"]), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp) / "registry"
                storage = Path(tmp) / "storage"
                storage.mkdir(parents=True)
                profile = case["profile"]
                if profile is not None:
                    profile = dict(profile)
                    profile["currentStorageLocation"] = str(storage)
                    manifest_dir = root / profile["modelProfileId"]
                    manifest_dir.mkdir(parents=True)
                    (manifest_dir / "manifest.json").write_text(json.dumps(profile), encoding="utf-8")
                else:
                    root.mkdir(parents=True)
                state_path = Path(tmp) / "state" / "active-model-profile.json"
                state_path.parent.mkdir(parents=True)
                if case["state"] is not None:
                    state = case["state"]
                    state_path.write_text(
                        state if isinstance(state, str) else json.dumps(
                            {
                                "activeProfileId": state["modelProfileId"],
                                "modelProfileId": state["modelProfileId"],
                                "displayNameJa": "State",
                                "backend": state["backend"],
                                "servedAlias": "system-prod-primary",
                                "stateUpdatedAt": "2026-09-06T00:00:00Z",
                            }
                        ),
                        encoding="utf-8",
                    )
                config = module.ControlConfig(
                    token="runtime-token",
                    active_backend="green",
                    start_cmd="legacy-start",
                    stop_cmd="legacy-stop",
                    green_start_cmd="green-start",
                    green_stop_cmd="green-stop",
                    blue_start_cmd="blue-start",
                    blue_stop_cmd="blue-stop",
                    blue_stop_mode="on_demand",
                    host="127.0.0.1",
                    port=39090,
                    model_registry_root=str(root),
                    active_model_state_path=str(state_path),
                    resource_state_path=str(Path(tmp) / "state" / "resource.json"),
                )
                calls: list[str] = []
                handler = module.make_handler(config, command_runner=lambda cmd, extra_env=None: append_command(calls, cmd, extra_env))
                httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
                thread = threading.Thread(target=httpd.serve_forever, daemon=True)
                thread.start()
                request = urllib.request.Request(
                    f"http://127.0.0.1:{httpd.server_port}/start",
                    data=json.dumps({"reason": "business-restore"}).encode(),
                    method="POST",
                    headers={"X-Runtime-Control-Token": "runtime-token", "Content-Type": "application/json"},
                )
                try:
                    if case["expected_status"] == 200:
                        with urllib.request.urlopen(request, timeout=5) as response:
                            payload = json.loads(response.read().decode("utf-8"))
                        self.assertEqual(payload["modelProfile"]["activeProfileId"], profile["modelProfileId"])
                        self.assertEqual(payload["resourceState"]["owner"], "business")
                    else:
                        with self.assertRaises(urllib.error.HTTPError) as raised:
                            urllib.request.urlopen(request, timeout=5)
                        self.assertEqual(case["expected_status"], raised.exception.code)
                        self.assertEqual(
                            "BUSINESS_RESTORE_UNAVAILABLE",
                            json.loads(raised.exception.read().decode("utf-8"))["code"],
                        )
                finally:
                    httpd.shutdown()
                    httpd.server_close()
                    thread.join(timeout=5)
                self.assertEqual(calls, case["expected_calls"])

    def test_http_handler_private_model_profile_writes_private_owner(self):
        module = load_module()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "registry"
            storage = Path(tmp) / "gguf"
            storage.mkdir(parents=True)
            manifest_dir = root / "qwen36_35b_uncensored"
            manifest_dir.mkdir(parents=True)
            (manifest_dir / "manifest.json").write_text(
                json.dumps(
                    {
                        "modelProfileId": "qwen36_35b_uncensored",
                        "displayNameJa": "Uncensored",
                        "backend": "green",
                        "servedAlias": "system-prod-primary",
                        "currentStorageLocation": str(storage),
                        "businessOrchestrationEligible": False,
                        "enabled": True,
                    }
                ),
                encoding="utf-8",
            )
            state_path = Path(tmp) / "state" / "active-model-profile.json"
            resource_state_path = Path(tmp) / "state" / "dgx-resource-state.json"
            config = module.ControlConfig(
                token="runtime-token",
                active_backend="blue",
                start_cmd="legacy-start",
                stop_cmd="legacy-stop",
                green_start_cmd="green-start",
                green_stop_cmd="green-stop",
                blue_start_cmd="blue-start",
                blue_stop_cmd="blue-stop",
                blue_stop_mode="on_demand",
                host="127.0.0.1",
                port=39090,
                model_registry_root=str(root),
                active_model_state_path=str(state_path),
                resource_state_path=str(resource_state_path),
            )
            calls: list[str] = []
            handler = module.make_handler(config, command_runner=lambda cmd, extra_env=None: append_command(calls, cmd, extra_env))
            httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
            thread = threading.Thread(target=httpd.serve_forever, daemon=True)
            thread.start()
            base_url = f"http://127.0.0.1:{httpd.server_port}"
            try:
                start_req = urllib.request.Request(
                    f"{base_url}/start",
                    data=json.dumps(
                        {
                            "modelProfileId": "qwen36_35b_uncensored",
                            "reason": "business-restore",
                        }
                    ).encode(),
                    method="POST",
                    headers={"X-Runtime-Control-Token": "runtime-token", "Content-Type": "application/json"},
                )
                with urllib.request.urlopen(start_req, timeout=5) as response:
                    payload = json.loads(response.read().decode("utf-8"))
            finally:
                httpd.shutdown()
                httpd.server_close()
                thread.join(timeout=5)

            self.assertEqual(payload["backend"], "green")
            self.assertEqual(payload["resourceState"]["owner"], "private")
            self.assertEqual(payload["resourceState"]["modelProfileId"], "qwen36_35b_uncensored")
            self.assertEqual(calls, ["blue-stop", "green-start"])

    def test_http_handler_green_active_hard_stops_blue_before_start(self):
        module = load_module()
        config = module.ControlConfig(
            token="runtime-token",
            active_backend="green",
            start_cmd="legacy-start",
            stop_cmd="legacy-stop",
            green_start_cmd="green-start",
            green_stop_cmd="green-stop",
            blue_start_cmd="blue-start",
            blue_stop_cmd="blue-stop",
            blue_stop_mode="on_demand",
            host="127.0.0.1",
            port=39090,
        )
        calls: list[str] = []
        handler = module.make_handler(config, command_runner=lambda cmd, extra_env=None: append_command(calls, cmd, extra_env))
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        base_url = f"http://127.0.0.1:{httpd.server_port}"
        try:
            start_req = urllib.request.Request(
                f"{base_url}/start",
                data=b"",
                method="POST",
                headers={"X-Runtime-Control-Token": "runtime-token"},
            )
            with urllib.request.urlopen(start_req, timeout=5):
                pass
        finally:
            httpd.shutdown()
            httpd.server_close()
            thread.join(timeout=5)

        self.assertEqual(calls, ["blue-stop", "green-start"])

    def test_stop_force_uses_active_model_state_backend_over_env(self):
        module = load_module()
        with tempfile.TemporaryDirectory() as tmp:
            state_path = Path(tmp) / "state" / "active-model-profile.json"
            state_path.parent.mkdir(parents=True)
            state_path.write_text(
                json.dumps(
                    {
                        "activeProfileId": "business_qwen35_35b_gguf",
                        "modelProfileId": "business_qwen35_35b_gguf",
                        "displayNameJa": "35B",
                        "backend": "green",
                        "servedAlias": "system-prod-primary",
                        "stateUpdatedAt": "2026-05-29T00:00:00Z",
                    }
                ),
                encoding="utf-8",
            )
            config = module.ControlConfig(
                token="runtime-token",
                active_backend="blue",
                start_cmd="legacy-start",
                stop_cmd="legacy-stop",
                green_start_cmd="green-start",
                green_stop_cmd="green-stop",
                blue_start_cmd="blue-start",
                blue_stop_cmd="blue-stop",
                blue_stop_mode="keep_warm",
                host="127.0.0.1",
                port=39090,
                active_model_state_path=str(state_path),
            )
            calls: list[str] = []
            handler = module.make_handler(config, command_runner=lambda cmd, extra_env=None: append_command(calls, cmd, extra_env))
            httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
            thread = threading.Thread(target=httpd.serve_forever, daemon=True)
            thread.start()
            base_url = f"http://127.0.0.1:{httpd.server_port}"
            try:
                stop_req = urllib.request.Request(
                    f"{base_url}/stop-force",
                    data=b"",
                    method="POST",
                    headers={"X-Runtime-Control-Token": "runtime-token"},
                )
                with urllib.request.urlopen(stop_req, timeout=5) as response:
                    payload = json.loads(response.read().decode("utf-8"))
            finally:
                httpd.shutdown()
                httpd.server_close()
                thread.join(timeout=5)

            self.assertEqual(payload["backend"], "green")
            self.assertEqual(payload["backendSource"], "model_profile_state")
            self.assertEqual(calls, ["green-stop"])

    def test_stop_uses_active_model_state_backend_over_env(self):
        module = load_module()
        with tempfile.TemporaryDirectory() as tmp:
            state_path = Path(tmp) / "state" / "active-model-profile.json"
            state_path.parent.mkdir(parents=True)
            state_path.write_text(
                json.dumps(
                    {
                        "activeProfileId": "business_qwen35_35b_gguf",
                        "modelProfileId": "business_qwen35_35b_gguf",
                        "displayNameJa": "35B",
                        "backend": "green",
                        "servedAlias": "system-prod-primary",
                        "stateUpdatedAt": "2026-05-29T00:00:00Z",
                    }
                ),
                encoding="utf-8",
            )
            config = module.ControlConfig(
                token="runtime-token",
                active_backend="blue",
                start_cmd="legacy-start",
                stop_cmd="legacy-stop",
                green_start_cmd="green-start",
                green_stop_cmd="green-stop",
                blue_start_cmd="blue-start",
                blue_stop_cmd="blue-stop",
                blue_stop_mode="keep_warm",
                host="127.0.0.1",
                port=39090,
                active_model_state_path=str(state_path),
            )
            calls: list[str] = []
            handler = module.make_handler(config, command_runner=lambda cmd, _env=None: calls.append(cmd))
            httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
            thread = threading.Thread(target=httpd.serve_forever, daemon=True)
            thread.start()
            base_url = f"http://127.0.0.1:{httpd.server_port}"
            try:
                stop_req = urllib.request.Request(
                    f"{base_url}/stop",
                    data=b"",
                    method="POST",
                    headers={"X-Runtime-Control-Token": "runtime-token"},
                )
                with urllib.request.urlopen(stop_req, timeout=5) as response:
                    payload = json.loads(response.read().decode("utf-8"))
            finally:
                httpd.shutdown()
                httpd.server_close()
                thread.join(timeout=5)

            self.assertEqual(payload["backend"], "green")
            self.assertEqual(payload["backendSource"], "model_profile_state")
            self.assertEqual(calls, ["green-stop"])

    def test_single_active_guard_disabled_skips_hard_stop_on_start(self):
        import os

        self.addCleanup(lambda: os.environ.pop("DGX_LLM_SINGLE_ACTIVE_GUARD", None))
        os.environ["DGX_LLM_SINGLE_ACTIVE_GUARD"] = "false"
        module = load_module()
        config = module.ControlConfig(
            token="runtime-token",
            active_backend="blue",
            start_cmd="legacy-start",
            stop_cmd="legacy-stop",
            green_start_cmd="green-start",
            green_stop_cmd="green-stop",
            blue_start_cmd="blue-start",
            blue_stop_cmd="blue-stop",
            blue_stop_mode="on_demand",
            host="127.0.0.1",
            port=39090,
        )
        calls: list[str] = []
        handler = module.make_handler(config, command_runner=lambda cmd, extra_env=None: append_command(calls, cmd, extra_env))
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        base_url = f"http://127.0.0.1:{httpd.server_port}"
        try:
            start_req = urllib.request.Request(
                f"{base_url}/start",
                data=b"",
                method="POST",
                headers={"X-Runtime-Control-Token": "runtime-token"},
            )
            with urllib.request.urlopen(start_req, timeout=5):
                pass
        finally:
            httpd.shutdown()
            httpd.server_close()
            thread.join(timeout=5)

        self.assertEqual(calls, ["blue-start"])


if __name__ == "__main__":
    unittest.main()


class BusinessSwitchContractTests(unittest.TestCase):
    def setUp(self):
        from unittest.mock import patch
        ProfilelessStartTests.setUp(self)
        self.flag = patch.dict('os.environ', {'BUSINESS_DEEPSEEK_SWITCH_ENABLED': 'true',
                                            'DGX_PRIVATE_SHARED_DEEPSEEK_ENABLED': 'false'})
        self.flag.start()
        self.addCleanup(self.flag.stop)
        self.calls = []
        self.deep = 'business_deepseek_v41_flash_tp2'
        manifest = json.loads((MODULE_PATH.parent / 'model-registry.examples' / self.deep / 'manifest.json').read_text())
        manifest['enabled'] = True
        target = self.manifest.parent.parent / 'deepseek/manifest.json'
        target.parent.mkdir()
        target.write_text(json.dumps(manifest))
        self.prepared = patch('business_tensorfold.check_prepared')
        self.prepared_mock = self.prepared.start()
        self.addCleanup(self.prepared.stop)
        self.monitor = patch.object(self.module, 'monitor_business_ready')
        self.monitor_mock = self.monitor.start()
        self.addCleanup(self.monitor.stop)
        self.threads = patch.object(self.module.threading, 'Thread')
        self.thread_mock = self.threads.start()
        self.thread_mock.return_value.is_alive.return_value = True
        self.addCleanup(self.threads.stop)
        self.handler = self.module.make_handler(self.config, lambda cmd, extra_env=None: self.calls.append((cmd, extra_env)))

    def request(self, path='/start', method='POST', **body):
        data = json.dumps(body).encode()
        request = (f'{method} {path} HTTP/1.0\r\nX-Runtime-Control-Token: runtime-token\r\nContent-Length: {len(data)}\r\n\r\n'.encode() + data)
        output = io.BytesIO()
        class Connection:
            def makefile(self, *args): return io.BytesIO(request)
            def sendall(self, data): output.write(data)
        self.handler(Connection(), ('127.0.0.1', 0), object())
        header, payload = output.getvalue().split(b'\r\n\r\n', 1)
        return int(header.split()[1]), json.loads(payload)

    def state_value(self):
        return json.loads(self.state.read_text())

    def install_1214_manifest(self):
        profile = self.module.DS41F_1214_PROFILE
        manifest = json.loads((MODULE_PATH.parent / 'model-registry.examples' / profile / 'manifest.json').read_text())
        target = self.manifest.parent.parent / profile / 'manifest.json'
        target.parent.mkdir()
        target.write_text(json.dumps({**manifest, 'enabled': True}))
        return profile

    def test_1214_failed_switch_retries_stop_force_with_old_generation(self):
        from unittest.mock import patch
        profile = self.install_1214_manifest()
        with patch.dict('os.environ', {'BUSINESS_DS41F_1214_SWITCH_ENABLED': '1'}), \
                patch('business_ds41f_1214.check_prepared', return_value={}):
            self.assertEqual(self.request(modelProfileId=profile, reason='business-model-selection')[0], 200)
        generation = self.state_value()['businessGeneration']
        stops = []

        def run(command, extra_env=None):
            if command == 'blue-stop':
                stops.append((self.state_value()['businessGeneration'], extra_env))
                if len(stops) == 1:
                    raise RuntimeError('business_runtime_stop_unverified')
                if extra_env != {'DGX_BUSINESS_GENERATION': generation}:
                    raise RuntimeError('business_runtime_generation_mismatch')

        self.handler = self.module.make_handler(self.config, run)
        self.assertEqual(self.request(modelProfileId=self.deep, reason='business-model-selection')[0], 503)
        self.assertEqual(self.state_value()['businessGeneration'], generation)
        self.assertEqual(self.request('/stop-force')[0], 200)
        self.assertEqual(stops, [(generation, {'DGX_BUSINESS_GENERATION': generation})] * 2)
        self.assertEqual(self.state_value()['businessTransition'], 'idle')

    def test_1214_preflight_precedes_stop_and_ready_requires_both_probes(self):
        from unittest.mock import patch
        import business_ds41f_1214 as ds
        profile = self.install_1214_manifest()
        before = self.state_value()
        select = dict(modelProfileId=profile, reason='business-model-selection')
        with patch.dict('os.environ', {'BUSINESS_DS41F_1214_SWITCH_ENABLED': '1'}), \
                patch.object(ds, 'check_prepared', side_effect=[RuntimeError(ds.UNPREPARED), {}]):
            self.assertEqual(self.request(**select)[0], 503)
            self.assertEqual(self.state_value(), before)
            self.assertFalse(self.calls)
            self.assertEqual(self.request(**select)[0], 200)
            config, identity, launched = self.thread_mock.call_args.kwargs['args']
            self.assertEqual(self.calls[-1][1]['DGX_BUSINESS_GENERATION'], identity[2])
            self.assertEqual(self.calls[-1][1]['BLUE_SERVER_ADAPTER'], ds.ADAPTER)
            self.assertEqual(self.state_value()['runtimeReadyCapabilities'], [])
            requests = []
            def reply(request, **kwargs):
                requests.append(request)
                # /stop-force must be able to take the state lock while a probe runs.
                with self.module.business_state_lock(config.active_model_state_path, blocking=False):
                    pass
                response = io.BytesIO(json.dumps({'data': [{'id': ds.SERVED}]} if request.data is None else
                    {'choices': [{'message': {'reasoning_content' if len(requests) == 2 else 'reasoning': 'OK'}}]}).encode())
                response.status = 200
                return response
            ready = dict(steady=True, prepared=True, failureReason=None, apiListenerClosed=False, launcherStopped=True,
                         ranks=[dict(running=True)] * 2, generation=identity[2])
            pending = dict(ready, launcherStopped=False, apiListenerClosed=True,
                           ranks=[dict(running=True, gpuReleased=False), dict(running=False, gpuReleased=True)])
            with patch.object(ds, 'runtime_status', return_value=pending):
                status = self.request('/system/resource-state', method='GET')[1]['businessRuntime']
                self.assertIsNone(status['failureReason'])
                self.assertTrue(all(r['running'] and not r['gpuReleased'] for r in status['ranks']))
            with patch.object(ds, 'runtime_status', return_value=ready) as inspect, \
                    patch.object(self.module.urllib.request, 'urlopen', side_effect=reply), \
                    patch.object(self.module.time, 'monotonic', side_effect=[0, 3899, 3901]), \
                    patch.object(self.module.time, 'sleep', side_effect=AssertionError('probe retried')):
                self.monitor.temp_original(config, identity, launched)
                self.assertEqual(inspect.call_count, 2)
                self.assertEqual(self.state_value()['businessTransition'], 'ready')
                self.assertEqual(self.state_value()['runtimeReadyCapabilities'], ['text', 'vision'])
                self.assertEqual(requests[0].full_url, 'http://127.0.0.1:8000/v1/models')
                text, vision = (json.loads(req.data) for req in requests[1:])
                self.assertEqual(text['model'], ds.SERVED)
                self.assertEqual(vision['messages'][0]['content'][1]['type'], 'image_url')
                url = vision['messages'][0]['content'][1]['image_url']['url']
                png = base64.b64decode(url.split(',', 1)[1], validate=True)
                self.assertEqual(png[:8], b'\x89PNG\r\n\x1a\n')
                self.assertEqual(png[16:26], bytes.fromhex('00000040 00000040 01 00'))
                offset = png.index(b'IDAT')
                length = int.from_bytes(png[offset-4:offset], 'big')
                # One filter byte and eight bytes of 1-bit black pixels per row.
                self.assertEqual(zlib.decompress(png[offset+4:offset+4+length]), bytes(64 * 9))
            with patch.dict('os.environ', {'BUSINESS_DS41F_1214_SWITCH_ENABLED': 'false'}), \
                    patch.object(ds, 'runtime_status', return_value=ready):
                status = self.request('/system/resource-state', method='GET')[1]['businessRuntime']
                self.assertEqual((status['modelProfileId'], status['selectionRevision']), identity[:2])
                self.assertEqual(self.request('/stop-force')[0], 200)
                self.assertIn(('blue-stop', {'DGX_BUSINESS_GENERATION': identity[2]}), self.calls)

    def ready_1214_state(self):
        profile = self.install_1214_manifest()
        return dict(self.state_value(), modelProfileId=profile, activeProfileId=profile,
                    selectedBusinessProfileId=profile, businessTransition='ready',
                    businessGeneration='current', selectionRevision=4)

    def test_ready_1214_start_skips_kit_checks_for_selection_and_restore(self):
        from unittest.mock import patch
        state = self.ready_1214_state()
        self.state.write_text(json.dumps(state))
        with patch.dict('os.environ', BUSINESS_DS41F_1214_SWITCH_ENABLED='1'), \
                patch.object(self.module, 'business_active_running', return_value=True), \
                patch('business_ds41f_1214.check_prepared') as check:
            for reason in ('business-model-selection', 'keep-warm', 'business-restore'):
                self.assertEqual(self.request(modelProfileId=state['modelProfileId'], reason=reason,
                                 selectionRevision=state['selectionRevision'])[0], 200)
            check.assert_not_called()
            self.assertEqual(self.state_value(), state)
            self.assertFalse(self.calls)

    def test_1214_sharing_only_inspects_active_ready_generation_and_withdraws_before_stop(self):
        from unittest.mock import patch
        import business_ds41f_1214 as ds
        ready = self.ready_1214_state()
        def observe(generation, *, selection_revision, ready):
            result = dict(generation=generation, launcherStopped=True, failureReason=None)
            if selection_revision is not None:
                self.assertEqual((selection_revision, generation), (4, 'current'))
                result['privateSharingEvidence'] = ds.sharing_evidence(generation)
            return result
        def evidence():
            status, body = self.request('/system/resource-state', method='GET')
            self.assertEqual(status, 200)
            return body['businessRuntime'].get('privateSharingEvidence')
        with patch.dict('os.environ', BUSINESS_DS41F_1214_SWITCH_ENABLED='1',
                        DGX_PRIVATE_SHARED_DS41F_1214_ENABLED='1',
                        DGX_PRIVATE_SHARED_DS41F_1214_WEIGHTS_REVISION='weights',
                        DGX_PRIVATE_SHARED_DS41F_1214_RUNTIME_IDENTITY='kit'), patch.object(
                            ds, 'runtime_status', side_effect=observe):
            for changes in (dict(businessTransition='loading'), dict(businessTransition='failed'),
                            dict(businessFailureReason='failure'), dict(modelProfileId=self.deep)):
                self.state.write_text(json.dumps({**ready, **changes}))
                self.assertIsNone(evidence())
            self.state.write_text(json.dumps(ready))
            with patch.dict('os.environ', DGX_PRIVATE_SHARED_DS41F_1214_ENABLED='false'):
                self.assertIsNone(evidence())
            with patch.object(self.module, 'business_draining', return_value=True):
                self.assertIsNone(evidence())
            self.assertEqual(evidence(), ds.sharing_evidence('current'))
            stopped = []
            self.handler = self.module.make_handler(self.config, lambda cmd, env=None:
                stopped.append((cmd, self.state_value()['businessTransition'])))
            self.assertEqual(self.request('/stop-force')[0], 200)
            self.assertEqual(stopped[0], ('blue-stop', 'idle'))
            self.assertEqual(self.state_value()['runtimeReadyCapabilities'], [])
            self.assertNotIn('businessFailureReason', self.state_value())
            self.assertIsNone(evidence())

    def test_1214_sharing_withdraws_before_stop_with_only_active_profile_id(self):
        from unittest.mock import patch
        ready = self.ready_1214_state()
        ready.pop('modelProfileId', None)
        self.state.write_text(json.dumps(ready))
        stopped = []
        self.handler = self.module.make_handler(self.config, lambda cmd, env=None:
            stopped.append((cmd, env, self.state_value()['businessTransition'])))
        with patch.dict('os.environ', BUSINESS_DS41F_1214_SWITCH_ENABLED='1', DGX_PRIVATE_SHARED_DS41F_1214_ENABLED='1'):
            self.assertEqual(self.request('/stop-force')[0], 200)
        self.assertEqual(stopped[0], ('blue-stop', {'DGX_BUSINESS_GENERATION': 'current'}, 'idle'))

    def test_1214_sharing_withdraw_write_failure_still_stops_both_backends_and_fails(self):
        from unittest.mock import patch
        self.state.write_text(json.dumps(self.ready_1214_state()))
        stopped = []
        self.handler = self.module.make_handler(self.config, lambda cmd, env=None: stopped.append(cmd))
        with patch.dict('os.environ', BUSINESS_DS41F_1214_SWITCH_ENABLED='1', DGX_PRIVATE_SHARED_DS41F_1214_ENABLED='1'), \
                patch.object(self.module, 'replace_active_payload', side_effect=[OSError('disk'), None, None]):
            status, body = self.request('/stop-force')
        self.assertEqual((status, body['code']), (503, 'business_runtime_stop_unverified'))
        self.assertEqual(stopped, ['blue-stop', 'green-stop'])

    def test_1214_restart_cancels_only_the_interrupted_generation_and_stop_clears_failure(self):
        from unittest.mock import patch
        state = self.ready_1214_state()
        state.update(businessTransition='loading', runtimeReadyCapabilities=['text', 'vision'])
        self.state.write_text(json.dumps(state))
        with patch('business_ds41f_1214.worker_marker_path', return_value=self.state), \
                patch('business_ds41f_1214.stop') as stop:
            self.module.recover_business_loading(self.config, state)
            stop.assert_called_once_with(state['businessGeneration'])
        self.assertEqual(self.state_value()['businessFailureReason'], 'business_control_restarted')
        self.assertEqual(self.request('/stop-force')[0], 200)
        self.assertNotIn('businessFailureReason', self.state_value())
        self.assertEqual(self.state_value()['runtimeReadyCapabilities'], [])

    def test_1214_monitor_stops_after_two_terminal_observations(self):
        from unittest.mock import patch
        import business_ds41f_1214 as ds
        from model_profiles import load_model_profile_manifest
        profile = load_model_profile_manifest(
            MODULE_PATH.parent / 'model-registry.examples' / ds.DS41F_1214_PROFILE / 'manifest.json')
        identity = (profile.id, 1, 'abc')
        for reason in ('business_rank_exited', 'business_runtime_generation_mismatch'):
            state = self.state_value()
            state.update(modelProfileId=profile.id, selectedBusinessProfileId=profile.id,
                         selectionRevision=1, businessGeneration='abc', businessTransition='loading')
            self.module.replace_active_payload(self.config.active_model_state_path, state)
            with patch.object(ds, 'runtime_status', side_effect=RuntimeError(reason)) as inspect, \
                    patch.object(self.module.time, 'monotonic', side_effect=[0, 1, 6, 2101]), \
                    patch.object(self.module.time, 'sleep') as sleep, patch('business_qwen38.capture_rank_exit') as capture:
                self.monitor.temp_original(self.config, identity, profile)
                self.assertEqual(self.state_value()['businessFailureReason'], reason)
                self.assertEqual(inspect.call_count, 2)
                sleep.assert_called_once_with(5)
                capture.assert_not_called()

    def test_migrate_only_valid_business_state_and_preserve_off_serialization(self):
        from unittest.mock import patch
        value = self.state_value()
        self.assertEqual((value['selectedBusinessProfileId'], value['selectionRevision'], value['businessTransition']),
                         (self.profile.id, 0, 'idle'))
        for body in ({}, {'modelProfileId': 'private_test'}, {'selectedBusinessProfileId': self.deep, 'selectionRevision': True}, []):
            self.state.write_text(json.dumps(body))
            with self.assertRaises(self.module.BusinessRestoreUnavailableError):
                self.module.business_selection_state(str(self.state), self.config.model_registry_root)
            self.assertTrue(self.module.make_handler(self.config))  # Emergency stop stays available.
        self.state.write_text('{broken')
        with self.assertRaises(self.module.BusinessRestoreUnavailableError):
            self.module.business_selection_state(str(self.state), self.config.model_registry_root)
        self.assertTrue(self.module.make_handler(self.config))
        with patch.dict('os.environ', {'BUSINESS_DEEPSEEK_SWITCH_ENABLED': 'false'}):
            self.module.write_active_model_state(str(self.state), self.profile)
            self.assertNotIn('selectionRevision', self.state_value())
            self.assertNotIn('businessTransition', self.state_value())

    def test_explicit_selection_is_atomic_loading_and_stale_restore_is_conflict(self):
        status, _ = self.request(modelProfileId=self.deep, reason='business-model-selection')
        self.assertEqual(status, 200)
        value = self.state_value()
        self.assertEqual(value['selectedBusinessProfileId'], self.deep)
        self.assertEqual(value['selectionRevision'], 1)
        self.assertEqual(value['businessTransition'], 'loading')
        self.assertTrue(value['businessGeneration'])
        self.assertEqual(self.calls[-1][1]['DGX_BUSINESS_GENERATION'], value['businessGeneration'])
        self.assertEqual(self.calls[-1][1]['BLUE_ABLITERATED'], '0')
        count = len(self.calls)
        for request in ({'modelProfileId': self.profile.id, 'reason': 'keep-warm', 'selectionRevision': 0},
                        {'modelProfileId': self.deep, 'reason': 'business-restore', 'selectionRevision': 0},
                        {'modelProfileId': self.deep, 'reason': 'keep-warm'},
                        {'modelProfileId': self.deep, 'reason': 'business-restore', 'selectionRevision': True}):
            self.assertEqual(self.request(**request)[0], 409)
        self.assertEqual(len(self.calls), count)
        self.assertEqual(self.request(modelProfileId=self.deep, reason='business-model-selection')[0], 200)
        self.assertEqual(self.state_value(), value)  # duplicate click does not replace the generation
        self.assertEqual(len(self.calls), count)

    def test_unprepared_selection_does_not_stop_or_change_selection(self):
        self.prepared_mock.side_effect = RuntimeError('business_deepseek_unprepared')
        before = self.state_value()
        status, payload = self.request(modelProfileId=self.deep, reason='business-model-selection')
        self.assertEqual(status, 503)
        self.assertIn('business_deepseek_unprepared', payload['message'])
        self.assertEqual(self.calls, [])
        self.assertEqual(self.state_value(), before)

    def test_kit_layout_mismatch_refuses_before_stopping(self):
        self.prepared_mock.side_effect = RuntimeError('business_kit_layout_mismatch')
        before = self.state.read_bytes()
        status, payload = self.request(modelProfileId=self.deep, reason='business-model-selection')
        self.assertEqual(status, 503)
        self.assertIn('business_kit_layout_mismatch', payload['message'])
        self.assertEqual(self.calls, [])
        self.assertEqual(self.state.read_bytes(), before)

    def test_restarted_control_fails_orphaned_loading_then_restarts_same_profile(self):
        self.request(modelProfileId=self.deep, reason='business-model-selection')
        previous = self.state_value()
        self.module._business_monitors.clear()  # Process-local threads are lost on restart.
        self.handler = self.module.make_handler(self.config, lambda cmd, extra_env=None: self.calls.append((cmd, extra_env)))
        current = self.state_value()
        self.assertEqual(current['businessTransition'], 'failed')
        self.assertEqual(current['businessFailureReason'], 'business_control_restarted')
        self.assertEqual(current['businessGeneration'], previous['businessGeneration'])
        result = {'generation': previous['businessGeneration'], 'prepared': True, 'ranks': []}
        from unittest.mock import patch
        with patch('business_tensorfold.runtime_status', return_value=result):
            self.assertEqual(self.module.business_runtime_status(self.config)['failureReason'], 'business_control_restarted')
        count = len(self.calls)
        self.assertEqual(self.request(reason='business-restore')[0], 200)
        self.assertGreater(len(self.calls), count)
        self.assertNotEqual(self.state_value()['businessGeneration'], previous['businessGeneration'])
        self.assertNotIn('businessFailureReason', self.state_value())

    def test_monitor_accepts_deepseek_probe_answered_only_in_reasoning(self):
        from unittest.mock import patch
        real_monitor = self.monitor.temp_original
        self.request(modelProfileId=self.deep, reason='business-model-selection')
        config, identity, profile = self.thread_mock.call_args.kwargs['args']
        replies = [{'data': [{'id': 'system-prod-primary'}]},
                   {'choices': [{'message': {'role': 'assistant', 'content': '', 'reasoning_content': 'OK'}}]}]
        class Reply:
            def __init__(self, value): self.value = value
            def __enter__(self): return io.BytesIO(json.dumps(self.value).encode())
            def __exit__(self, *args): return False
        ready = {'prepared': True, 'failureReason': None, 'ranks': [{'running': True}, {'running': True}]}
        with patch.dict('os.environ', {'BUSINESS_DEEPSEEK_UPSTREAM_API_KEY': 'test-key'}), \
             patch.object(self.module.urllib.request, 'urlopen', side_effect=lambda *a, **k: Reply(replies.pop(0))), \
             patch('business_tensorfold.runtime_status', return_value=ready), \
             patch.object(self.module.time, 'sleep', side_effect=AssertionError('probe retried')):
            real_monitor(config, identity, profile)
        self.assertEqual(self.state_value()['businessTransition'], 'ready')
        resource = json.loads(Path(config.resource_state_path).read_text())
        self.assertEqual(resource['status'], 'ready')
        self.assertEqual(resource['modelProfileId'], profile.id)

    def test_monitor_accepts_glm_probe_answered_only_in_reasoning(self):
        from unittest.mock import patch
        real_monitor = self.monitor.temp_original
        self.request(modelProfileId=self.deep, reason='business-model-selection')
        self.request(modelProfileId='business_glm53_flash_fp4_tp2', reason='business-model-selection')
        config, identity, profile = self.thread_mock.call_args.kwargs['args']
        self.assertEqual(profile.id, 'business_glm53_flash_fp4_tp2')
        replies = [{'data': [{'id': 'system-prod-primary'}]},
                   {'choices': [{'message': {'role': 'assistant', 'content': None, 'reasoning': 'The user'}}]}]
        class Reply:
            def __init__(self, value): self.value = value
            def __enter__(self): return io.BytesIO(json.dumps(self.value).encode())
            def __exit__(self, *args): return False
        with patch.object(self.module.urllib.request, 'urlopen', side_effect=lambda *a, **k: Reply(replies.pop(0))), \
             patch.object(self.module.time, 'sleep', side_effect=AssertionError('probe retried')):
            real_monitor(config, identity, profile)
        self.assertEqual(self.state_value()['businessTransition'], 'ready')
        resource = json.loads(Path(config.resource_state_path).read_text())
        self.assertEqual(resource['status'], 'ready')
        self.assertEqual(resource['modelProfileId'], profile.id)

    def test_start_defensively_fails_loading_when_monitor_died(self):
        self.request(modelProfileId=self.deep, reason='business-model-selection')
        previous = self.state_value()
        self.thread_mock.return_value.is_alive.return_value = False
        self.prepared_mock.side_effect = RuntimeError('business_deepseek_unprepared')
        self.assertEqual(self.request(reason='business-restore')[0], 503)
        self.assertEqual(self.state_value()['businessFailureReason'], 'business_control_restarted')
        self.prepared_mock.side_effect = None
        self.assertEqual(self.request(reason='business-restore')[0], 200)
        self.assertNotEqual(self.state_value()['businessGeneration'], previous['businessGeneration'])

    def test_initial_glm_resource_state_has_valid_identity_and_observed_ranks(self):
        from unittest.mock import patch
        before = self.state.read_bytes()
        for running in (False, True):
            rank_output = 'true\nfalse\n' if running else 'false\ntrue\n'
            outputs = [subprocess.CompletedProcess([], 0, stdout=rank_output),
                       subprocess.CompletedProcess([], 0, stdout=rank_output),
                       subprocess.CompletedProcess([], 0, stdout='listener' if running else '')]
            with self.subTest(running=running), patch('resource_state.subprocess.run', side_effect=outputs):
                status, payload = self.request('/system/resource-state', method='GET')
            self.assertEqual(status, 200)
            value = payload['businessRuntime']
            self.assertTrue(value['generation'])
            self.assertEqual(value['selectionRevision'], 0)
            self.assertEqual(value['modelProfileId'], self.profile.id)
            self.assertTrue(value['prepared'])
            self.assertIsNone(value['failureReason'])
            self.assertEqual(value['apiListenerClosed'], not running)
            self.assertEqual(value['ranks'], [dict(rank=r, generation=value['generation'],
                running=running, gpuReleased=not running) for r in (0, 1)])
        self.assertEqual(self.state.read_bytes(), before)

    def test_private_start_stop_preserves_selection_and_restore_uses_selected(self):
        self.request(modelProfileId=self.deep, reason='business-model-selection')
        value = self.state_value()
        private = json.loads((MODULE_PATH.parent / 'tests/fixtures/private_deepseek_v41_flash_tp2/manifest.json').read_text())
        private['enabled'] = True
        private['currentStorageLocation'] = str(self.storage)
        target = self.manifest.parent.parent / 'private/manifest.json'
        target.parent.mkdir()
        target.write_text(json.dumps(private))
        self.assertEqual(self.request(modelProfileId=private['modelProfileId'])[0], 200)
        self.assertFalse(self.state_value()['businessOrchestrationEligible'])
        self.assertEqual(self.request('/stop-force')[0], 200)
        self.assertEqual(self.state_value()['selectedBusinessProfileId'], self.deep)
        self.assertEqual(self.state_value()['selectionRevision'], value['selectionRevision'])
        self.assertEqual(self.request(reason='business-restore')[0], 200)
        self.assertEqual(self.state_value()['modelProfileId'], self.deep)
        self.assertNotEqual(self.state_value()['businessGeneration'], value['businessGeneration'])

    def test_failed_start_keeps_new_selection_and_generation(self):
        def fail(cmd, extra_env=None):
            if extra_env:
                raise RuntimeError('failure with secret output')
        self.handler = self.module.make_handler(self.config, fail)
        status, payload = self.request(modelProfileId=self.deep, reason='business-model-selection')
        self.assertEqual(status, 503)
        self.assertEqual(payload['code'], 'business_runtime_start_failed')
        value = self.state_value()
        self.assertEqual(value['selectedBusinessProfileId'], self.deep)
        self.assertEqual(value['businessTransition'], 'failed')
        self.assertNotIn('secret', json.dumps(payload))

    def test_same_selected_profile_start_after_stop_has_new_generation(self):
        self.request(reason='business-restore')
        previous = self.state_value()
        self.request('/stop-force')
        self.request(reason='business-restore')
        self.assertEqual(self.state_value()['selectionRevision'], previous['selectionRevision'])
        self.assertNotEqual(self.state_value()['businessGeneration'], previous['businessGeneration'])

    def test_status_matches_cp_fields_and_revision(self):
        from unittest.mock import patch
        self.request(modelProfileId=self.deep, reason='business-model-selection')
        generation = self.state_value()['businessGeneration']
        result = {'generation': generation, 'prepared': True,
                  'ranks': [{'rank': r, 'generation': generation, 'running': True, 'gpuReleased': False} for r in (0, 1)],
                  'launcherStopped': False, 'watchdogStopped': False, 'apiListenerClosed': False, 'failureReason': None}
        with patch('business_tensorfold.runtime_status', return_value=result):
            status = self.module.business_runtime_status(self.config)
        self.assertEqual(set(status), {'modelProfileId', 'selectionRevision', 'generation', 'prepared', 'ranks',
                                      'launcherStopped', 'watchdogStopped', 'apiListenerClosed', 'failureReason'})
        self.assertEqual(status['modelProfileId'], self.deep)
        self.assertEqual(status['selectionRevision'], 1)
        self.assertEqual({r['rank'] for r in status['ranks']}, {0, 1})

    def test_sharing_inspection_requires_opt_in_ready_deepseek_selection(self):
        from unittest.mock import patch
        self.request(modelProfileId=self.deep, reason='business-model-selection')
        value = self.state_value()
        for enabled, transition, failure, expected in (
                ('false', 'ready', None, False), ('true', 'ready', None, True),
                ('true', 'loading', None, False), ('true', 'failed', None, False),
                ('true', 'ready', 'business_runtime_start_failed', False)):
            with self.subTest(enabled=enabled, transition=transition, failure=failure):
                self.state.write_text(json.dumps({**value, 'businessTransition': transition,
                                                 'businessFailureReason': failure}))
                with patch.dict('os.environ', {'DGX_PRIVATE_SHARED_DEEPSEEK_ENABLED': enabled}), \
                        patch('business_tensorfold.runtime_status', return_value={'generation': value['businessGeneration']}) as inspect:
                    result = self.module.business_runtime_status(self.config)
                inspect.assert_called_once_with(value['businessGeneration'], sharing=expected)
                self.assertEqual(result['selectionRevision'], value['selectionRevision'])

    def test_sharing_inspection_refuses_selection_change_during_observation(self):
        from unittest.mock import patch
        self.request(modelProfileId=self.deep, reason='business-model-selection')
        value = self.state_value()
        self.state.write_text(json.dumps({**value, 'businessTransition': 'ready'}))
        def inspect(*args, **kwargs):
            self.state.write_text(json.dumps({**value, 'businessTransition': 'loading',
                                             'businessGeneration': 'new-generation'}))
            return {'generation': value['businessGeneration']}
        with patch.dict('os.environ', {'DGX_PRIVATE_SHARED_DEEPSEEK_ENABLED': 'true'}), \
                patch('business_tensorfold.runtime_status', side_effect=inspect):
            with self.assertRaises(self.module.SelectionConflict):
                self.module.business_runtime_status(self.config)

    def test_inference_lock_holds_lifecycle_until_request_drains(self):
        from active_model_state import business_state_lock
        with business_state_lock(str(self.state), exclusive=False):
            with self.assertRaises(BlockingIOError):
                with business_state_lock(str(self.state), blocking=False):
                    self.fail('lifecycle acquired while inference was in flight')

    def test_failed_stop_keeps_selection_and_blocks_inference(self):
        self.request(modelProfileId=self.deep, reason='business-model-selection')
        previous = self.state_value()
        def fail(*args):
            raise RuntimeError('rank 1 still running')
        self.handler = self.module.make_handler(self.config, fail)
        self.assertEqual(self.request('/stop-force')[0], 503)
        current = self.state_value()
        self.assertEqual(current['selectedBusinessProfileId'], previous['selectedBusinessProfileId'])
        self.assertEqual(current['selectionRevision'], previous['selectionRevision'])
        self.assertEqual(current['businessTransition'], 'failed')
        self.assertEqual(current['businessFailureReason'], 'business_runtime_stop_unverified')


    def test_readiness_failure_logs_last_error_once_and_updates_resource(self):
        from unittest.mock import patch
        self.request(modelProfileId=self.deep, reason='business-model-selection')
        config, identity, profile = self.thread_mock.call_args.kwargs['args']
        errors = [subprocess.CalledProcessError(1, 'secret command', stderr='first error'),
                  subprocess.CalledProcessError(1, 'secret command', output='probe stdout', stderr='last error')]
        output = io.StringIO()
        with patch.dict('os.environ', {'BUSINESS_DEEPSEEK_UPSTREAM_API_KEY': 'test-key'}), \
             patch.object(self.module.time, 'monotonic', side_effect=[0, 1, 2, 1201]), \
             patch.object(self.module.time, 'sleep'), \
             patch.object(self.module.urllib.request, 'urlopen', side_effect=errors), \
             patch('sys.stderr', output):
            self.monitor.temp_original(config, identity, profile)
        record = json.loads(output.getvalue())
        self.assertEqual(record['action'], 'readiness')
        self.assertEqual(record['generation'], identity[2])
        self.assertEqual(record['stderr'], 'last error')
        self.assertEqual(record['stdout'], 'probe stdout')
        self.assertNotIn('first error', output.getvalue())
        self.assertEqual(self.state_value()['businessTransition'], 'failed')
        self.assertEqual(json.loads(Path(config.resource_state_path).read_text())['status'], 'failed')

    def test_stale_readiness_does_not_overwrite_resource_state(self):
        from unittest.mock import patch
        self.request(modelProfileId=self.deep, reason='business-model-selection')
        config, identity, profile = self.thread_mock.call_args.kwargs['args']
        value = self.state_value()
        self.state.write_text(json.dumps({**value, 'businessGeneration': 'new-generation'}))
        before = Path(config.resource_state_path).read_text()
        with patch.dict('os.environ', {'BUSINESS_DEEPSEEK_UPSTREAM_API_KEY': 'test-key'}), \
             patch.object(self.module.urllib.request, 'urlopen') as probe:
            self.monitor.temp_original(config, identity, profile)
        probe.assert_not_called()
        self.assertEqual(Path(config.resource_state_path).read_text(), before)

    def test_business_command_failures_log_bounded_redacted_output(self):
        from unittest.mock import patch
        self.request(modelProfileId=self.deep, reason='business-model-selection')
        def fail(*args):
            raise subprocess.CalledProcessError(1, 'never log command',
                output='runtime-token stdout-tail', stderr='x' * 5000 + '\nAPI_KEY=hidden Bearer unknown-token stderr-tail')
        self.handler = self.module.make_handler(self.config, fail)
        for path, code in (('/start', 'business_runtime_start_failed'),
                           ('/stop', 'business_runtime_stop_unverified'),
                           ('/stop-force', 'business_runtime_stop_unverified')):
            value = self.state_value()
            self.state.write_text(json.dumps({**value, 'businessTransition': 'failed'}))
            output = io.StringIO()
            with patch('sys.stderr', output):
                status, payload = self.request(path)
            self.assertEqual((status, payload['code']), (503, code))
            line = next(line for line in output.getvalue().splitlines() if line.startswith('{'))
            self.assertLessEqual(len(line), 2000)
            record = json.loads(line)
            self.assertEqual(record['action'], path[1:])
            self.assertEqual(record['profileId'], self.deep)
            self.assertEqual(record['generation'], self.state_value()['businessGeneration'])
            self.assertEqual(record['exceptionType'], 'CalledProcessError')
            self.assertIn('stderr-tail', record['stderr'])
            self.assertIn('stdout-tail', record['stdout'])
            for secret in ('runtime-token', 'hidden', 'unknown-token', 'never log command'):
                self.assertNotIn(secret, line)


class BusinessQwenSwitchTests(unittest.TestCase):
    request = BusinessSwitchContractTests.request
    state_value = BusinessSwitchContractTests.state_value

    def setUp(self):
        from unittest.mock import patch
        BusinessSwitchContractTests.setUp(self)
        self.qwen_flag = patch.dict('os.environ', {'BUSINESS_QWEN38_SWITCH_ENABLED': 'true'})
        self.qwen_flag.start()
        self.addCleanup(self.qwen_flag.stop)
        self.qwen = 'business_qwen38_flash_next_orcarouter_fp8_tp2'
        manifest = json.loads((MODULE_PATH.parent / 'tests/fixtures/private_qwen38_flash_next_orcarouter_fp8_tp2/manifest.json').read_text())
        manifest.update(modelProfileId=self.qwen, enabled=True, businessOrchestrationEligible=True,
                        servedAlias='system-prod-primary')
        manifest['runtimeProfile']['openaiModelId'] = 'system-prod-primary'
        manifest['runtimeProfile'].pop('guaranteeLevel')
        target = self.manifest.parent.parent / self.qwen / 'manifest.json'
        target.parent.mkdir()
        target.write_text(json.dumps(manifest))
        self.qwen_prepared = patch('business_qwen38.check_prepared')
        self.qwen_prepared_mock = self.qwen_prepared.start()
        self.addCleanup(self.qwen_prepared.stop)
        self.record = patch('business_qwen38.record_generation')
        self.record_mock = self.record.start()
        self.addCleanup(self.record.stop)
        capture = patch('business_qwen38.capture_rank_exit')
        self.capture_mock = capture.start()
        self.addCleanup(capture.stop)
        attach = patch('business_qwen38.start_rank_startup_logs')
        self.attach_mock = attach.start()
        self.attach_mock.return_value.return_value = {}
        self.addCleanup(attach.stop)

    def test_unprepared_qwen_refuses_before_any_stop_or_selection_change(self):
        before = self.state_value()
        self.qwen_prepared_mock.side_effect = RuntimeError('business_qwen38_unprepared')
        status, payload = self.request(modelProfileId=self.qwen, reason='business-model-selection')
        self.assertEqual(status, 503)
        self.assertIn('business_qwen38_unprepared', payload['message'])
        self.assertEqual(self.calls, [])
        self.assertEqual(self.state_value(), before)

    def test_three_model_selection_and_stale_revision_refusal(self):
        for profile in (self.deep, self.qwen, self.profile.id):
            self.assertEqual(self.request(modelProfileId=profile, reason='business-model-selection')[0], 200)
            self.assertEqual(self.state_value()['selectedBusinessProfileId'], profile)
        self.assertEqual(self.state_value()['selectionRevision'], 3)
        self.assertEqual(self.request(modelProfileId=self.qwen, selectionRevision=2, reason='business-restore')[0], 409)
        self.record_mock.assert_called_once()

    def test_resource_state_uses_qwen_rank_evidence_with_revision(self):
        from unittest.mock import patch
        self.request(modelProfileId=self.qwen, reason='business-model-selection')
        generation = self.state_value()['businessGeneration']
        result = {'generation': generation, 'prepared': True,
                  'ranks': [{'rank': r, 'generation': generation, 'running': True, 'gpuReleased': False} for r in (0, 1)],
                  'launcherStopped': True, 'watchdogStopped': True, 'apiListenerClosed': False,
                  'failureReason': None}
        with patch('business_qwen38.runtime_status', return_value=result) as inspect, \
                patch('resource_state.glm_business_runtime') as glm:
            code, payload = self.request('/system/resource-state', method='GET')
        self.assertEqual(code, 200)
        self.assertEqual(payload['businessRuntime']['modelProfileId'], self.qwen)
        self.assertEqual(payload['businessRuntime']['selectionRevision'], 1)
        self.assertEqual(len(payload['businessRuntime']['ranks']), 2)
        self.assertNotIn('privateSharingEvidence', payload['businessRuntime'])
        inspect.assert_called_once()
        glm.assert_not_called()

    def test_qwen_probe_uses_fixed_localhost_and_thinking_disabled(self):
        from unittest.mock import patch
        self.request(modelProfileId=self.qwen, reason='business-model-selection')
        config, identity, profile = self.thread_mock.call_args.kwargs['args']
        for answer in ('content', 'reasoning_content', 'reasoning'):
            value = self.state_value()
            self.state.write_text(json.dumps({**value, 'businessTransition': 'loading'}))
            requests = []
            class Reply:
                def __init__(self, value): self.value = value
                def __enter__(self): return io.BytesIO(json.dumps(self.value).encode())
                def __exit__(self, *args): return False
            def reply(request, **kwargs):
                requests.append(request)
                return Reply({'data': [{'id': 'system-prod-primary'}]} if request.data is None else
                             {'choices': [{'message': {answer: 'OK'}}]})
            ready = {'prepared': True, 'failureReason': None, 'ranks': [{'running': True}, {'running': True}]}
            with self.subTest(answer=answer), \
                    patch.object(self.module.urllib.request, 'urlopen', side_effect=reply), \
                    patch('business_qwen38.runtime_status', return_value=ready), \
                    patch.object(self.module.time, 'sleep', side_effect=AssertionError('probe retried')):
                self.monitor.temp_original(config, identity, profile)
            self.assertEqual(self.state_value()['businessTransition'], 'ready')
            self.assertEqual(requests[0].full_url, 'http://127.0.0.1:38083/v1/models')
            body = json.loads(requests[1].data)
            self.assertEqual(body['chat_template_kwargs'], {'enable_thinking': False})
            self.assertNotIn('reasoning_effort', body)

    def test_qwen_monitor_discards_startup_tail_before_publishing_ready(self):
        from unittest.mock import patch
        self.assertEqual(self.request(modelProfileId=self.qwen, reason='business-model-selection')[0], 200)
        config, identity, profile = self.thread_mock.call_args.kwargs['args']
        self.capture_mock.reset_mock()
        stopped_during = []
        self.attach_mock.return_value.side_effect = lambda: stopped_during.append(self.state_value()['businessTransition'])
        ready = {'prepared': True, 'failureReason': None, 'ranks': [{'running': True}, {'running': True}]}
        replies = [io.BytesIO(b'{"data":[{"id":"system-prod-primary"}]}'),
                   io.BytesIO(b'{"choices":[{"message":{"content":"OK"}}]}')]
        with patch('business_qwen38.runtime_status', return_value=ready), \
                patch.object(self.module.urllib.request, 'urlopen', side_effect=replies):
            self.monitor.temp_original(config, identity, profile)
        self.attach_mock.assert_called_once_with(profile, identity, config.active_model_state_path, 1200)
        self.attach_mock.return_value.assert_called_once_with()
        self.assertEqual(stopped_during, ['loading'])
        self.assertEqual(self.state_value()['businessTransition'], 'ready')
        self.capture_mock.assert_not_called()
        self.assertFalse(Path(str(self.state) + '.qwen38-rank-exit.json').exists())

    def test_qwen_monitor_discards_startup_tail_if_superseded(self):
        from unittest.mock import patch
        self.assertEqual(self.request(modelProfileId=self.qwen, reason='business-model-selection')[0], 200)
        config, identity, profile = self.thread_mock.call_args.kwargs['args']
        self.capture_mock.reset_mock()

        def supersede(_):
            state = self.state_value()
            self.state.write_text(json.dumps({**state, 'businessGeneration': 'other-generation'}))

        with patch('business_qwen38.runtime_status', side_effect=subprocess.CalledProcessError(255, 'ssh')) as inspect, \
                patch.object(self.module.time, 'sleep', side_effect=supersede):
            self.monitor.temp_original(config, identity, profile)
        inspect.assert_called_once()
        self.attach_mock.return_value.assert_called_once_with(keep_tail=False)
        self.assertEqual(self.state_value()['businessGeneration'], 'other-generation')
        self.capture_mock.assert_not_called()

    def test_qwen_monitor_fails_after_two_rank_exit_observations(self):
        from unittest.mock import patch
        self.assertEqual(self.request(modelProfileId=self.qwen, reason='business-model-selection')[0], 200)
        config, identity, profile = self.thread_mock.call_args.kwargs['args']
        self.capture_mock.reset_mock()
        tails = {'worker-id': ('engine traceback', 137)}
        self.attach_mock.return_value.return_value = tails
        exited = {'prepared': True, 'failureReason': 'business_rank_state_inconsistent',
                  'ranks': [{'running': True}, {'running': False}]}
        with patch('business_qwen38.runtime_status', return_value=exited) as inspect, \
                patch.object(self.module.time, 'monotonic', side_effect=[0, 0, 5]), \
                patch.object(self.module.time, 'sleep') as sleep, \
                patch.object(self.module.urllib.request, 'urlopen') as probe, \
                patch.object(self.module, 'log_business_failure') as log:
            self.monitor.temp_original(config, identity, profile)
        self.assertEqual(inspect.call_count, 2)
        sleep.assert_called_once_with(5)
        probe.assert_not_called()
        self.attach_mock.return_value.assert_called_once_with(keep_tail=True)
        self.capture_mock.assert_called_once_with(profile, config.active_model_state_path, log_tails=tails)
        self.assertEqual(self.state_value()['businessTransition'], 'failed')
        self.assertEqual(self.state_value()['businessFailureReason'], 'business_rank_exited')
        resource = json.loads(Path(config.resource_state_path).read_text())
        self.assertEqual((resource['status'], resource['reason']), ('failed', 'business_rank_exited'))
        self.assertEqual(str(log.call_args.args[3]), 'business_rank_exited')

    def test_qwen_monitor_recovers_after_isolated_exit_observations(self):
        from unittest.mock import patch
        self.assertEqual(self.request(modelProfileId=self.qwen, reason='business-model-selection')[0], 200)
        config, identity, profile = self.thread_mock.call_args.kwargs['args']
        self.capture_mock.reset_mock()
        ready = {'prepared': True, 'failureReason': None, 'ranks': [{'running': True}, {'running': True}]}
        exited = {**ready, 'failureReason': 'business_rank_state_inconsistent',
                  'ranks': [{'running': True}, {'running': False}]}
        replies = [io.BytesIO(b'{"data":[{"id":"system-prod-primary"}]}'),
                   io.BytesIO(b'{"choices":[{"message":{"content":"OK"}}]}')]
        with patch('business_qwen38.runtime_status', side_effect=[
                exited, subprocess.CalledProcessError(255, 'ssh'), exited, ready, ready]) as inspect, \
                patch.object(self.module.time, 'monotonic', side_effect=[0, 0, 5, 10, 15]), \
                patch.object(self.module.time, 'sleep') as sleep, \
                patch.object(self.module.urllib.request, 'urlopen', side_effect=replies):
            self.monitor.temp_original(config, identity, profile)
        self.assertEqual(inspect.call_count, 5)
        self.assertEqual([call.args for call in sleep.call_args_list], [(5,), (5,), (5,)])
        self.assertEqual(self.state_value()['businessTransition'], 'ready')
        self.assertNotIn('businessFailureReason', self.state_value())
        self.capture_mock.assert_not_called()

    def test_qwen_start_failure_captures_before_blue_cleanup_and_status_is_readable(self):
        from unittest.mock import patch
        initial = self.state_value()
        absent = {'id': None, 'profile': None, 'running': False, 'closed': True, 'startedAt': None}
        running = {'id': 'worker-id', 'profile': self.qwen, 'running': True, 'closed': True, 'startedAt': 'start'}
        for failed_step in ('adapter', 'record_generation'):
            with self.subTest(failed_step=failed_step):
                self.state.write_text(json.dumps(initial))
                events = []
                nodes = [absent, absent]
                self.capture_mock.side_effect = lambda *args: events.append('capture')
                self.record_mock.side_effect = None if failed_step == 'adapter' else RuntimeError('record failed')

                def run(command, extra_env=None):
                    events.append(command)
                    if command == 'blue-start':
                        nodes[1] = running
                        if failed_step == 'adapter':
                            raise subprocess.CalledProcessError(1, command)
                    elif command == 'blue-stop':
                        nodes[:] = [absent, absent]

                self.handler = self.module.make_handler(self.config, run)
                with patch('business_qwen38._observations', return_value=nodes):
                    status, payload = self.request(modelProfileId=self.qwen, reason='business-model-selection')
                    self.assertEqual((status, payload['code']), (503, 'business_runtime_start_failed'))
                    status, payload = self.request('/system/resource-state', method='GET')
                self.assertEqual(events, ['capture', 'blue-stop', 'green-stop', 'blue-start', 'capture', 'blue-stop'])
                self.assertEqual(self.state_value()['businessTransition'], 'failed')
                self.assertEqual(status, 200)
                runtime = payload['businessRuntime']
                self.assertTrue(runtime['apiListenerClosed'])
                self.assertTrue(all(not rank['running'] for rank in runtime['ranks']))
                self.assertEqual(runtime['failureReason'], 'business_runtime_start_failed')

    def test_qwen_stop_records_before_commands(self):
        from unittest.mock import patch
        self.assertEqual(self.request(modelProfileId=self.qwen, reason='business-model-selection')[0], 200)
        config = replace(self.config, blue_stop_mode='on_demand')
        self.handler = self.module.make_handler(config, lambda cmd, env=None: self.calls.append((cmd, env)))
        self.capture_mock.side_effect = lambda *args: self.calls.append(('capture', None))
        for path, flags, commands in (
                ('/stop-force', {}, ['blue-stop', 'green-stop']),
                ('/stop', {}, ['blue-stop']),
                ('/stop-force', {'BUSINESS_DEEPSEEK_SWITCH_ENABLED': 'false'}, ['blue-stop'])):
            with self.subTest(path=path, flags=flags), patch.dict('os.environ', flags):
                self.calls.clear()
                self.assertEqual(self.request(path)[0], 200)
                self.assertEqual([cmd for cmd, _ in self.calls], ['capture', *commands])

    def test_switch_from_qwen_records_before_blue_stop(self):
        self.assertEqual(self.request(modelProfileId=self.qwen, reason='business-model-selection')[0], 200)
        self.calls.clear()
        self.capture_mock.side_effect = lambda *args: self.calls.append(('capture', None))
        self.assertEqual(self.request(modelProfileId=self.profile.id, reason='business-model-selection')[0], 200)
        self.assertEqual([cmd for cmd, _ in self.calls], ['capture', 'blue-stop', 'green-stop', 'blue-start'])

    def test_qwen_sharing_inspection_only_requested_when_enabled_and_ready(self):
        from unittest.mock import patch
        self.request(modelProfileId=self.qwen, reason='business-model-selection')
        state = self.state_value()
        for flag, transition, expected in [('false', 'ready', False), ('true', 'ready', True),
                                            ('true', 'loading', False), ('true', 'failed', False)]:
            self.state.write_text(json.dumps({**state, 'businessTransition': transition}))
            with patch.dict('os.environ', {'DGX_PRIVATE_SHARED_QWEN38_ENABLED': flag}), \
                    patch('business_qwen38.runtime_status', return_value={}) as inspect:
                self.module.business_runtime_status(self.config)
            self.assertEqual(inspect.call_args.kwargs['sharing'], expected)

    def test_stale_qwen_generation_cannot_become_ready(self):
        from unittest.mock import patch
        self.request(modelProfileId=self.qwen, reason='business-model-selection')
        config, identity, profile = self.thread_mock.call_args.kwargs['args']
        self.state.write_text(json.dumps({**self.state_value(), 'businessGeneration': 'new-generation'}))
        with patch.object(self.module.urllib.request, 'urlopen') as probe:
            self.monitor.temp_original(config, identity, profile)
        probe.assert_not_called()
        self.assertEqual(self.state_value()['businessTransition'], 'loading')

    def test_persisted_qwen_flags_off_refuses_profileless_start_without_fallback(self):
        from unittest.mock import patch
        self.assertEqual(self.request(modelProfileId=self.qwen, reason='business-model-selection')[0], 200)
        self.calls.clear()
        self.assertEqual(self.module.resolve_start_profile(self.config, None, None).id, self.qwen)
        for deepseek, qwen in (('false', 'false'), ('false', 'true'), ('true', 'false')):
            with self.subTest(deepseek=deepseek, qwen=qwen), patch.dict('os.environ', {
                    'BUSINESS_DEEPSEEK_SWITCH_ENABLED': deepseek,
                    'BUSINESS_QWEN38_SWITCH_ENABLED': qwen}):
                with self.assertRaises(self.module.BusinessRestoreUnavailableError):
                    self.module.resolve_start_profile(self.config, None, None)
                self.assertEqual(self.request()[0], 400 if deepseek == 'true' else 503)
                self.assertEqual(self.calls, [])
