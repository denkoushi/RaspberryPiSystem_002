from __future__ import annotations

import unittest
import json
import os
import shutil
import signal
import subprocess
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[3]


class RegistrationSecurityContractTests(unittest.TestCase):
    def test_registration_requires_explicit_authentication(self) -> None:
        script = (ROOT / "scripts/register-clients.sh").read_text(encoding="utf-8")
        self.assertIn('ADMIN_ACCESS_TOKEN="${ADMIN_ACCESS_TOKEN:-}"', script)
        self.assertIn('Set ADMIN_ACCESS_TOKEN or both ADMIN_USERNAME and ADMIN_PASSWORD.', script)
        self.assertNotIn('ADMIN_PASSWORD="${ADMIN_PASSWORD:-admin1234}"', script)
        self.assertNotIn('ADMIN_USERNAME="${ADMIN_USERNAME:-admin}"', script)

    def test_tls_verification_and_inventory_resolution_fail_closed(self) -> None:
        script = (ROOT / "scripts/register-clients.sh").read_text(encoding="utf-8")
        self.assertIn('CURL_INSECURE="${CURL_INSECURE:-0}"', script)
        self.assertIn('ansible-inventory -i "${path}" --list', script)
        self.assertIn('Could not resolve inventory.yml with ansible-inventory.', script)
        self.assertNotIn('Registering example entries.', script)


class RegistrationScriptTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        (self.root / "scripts").mkdir()
        self.ansible_dir = self.root / "infrastructure/ansible"
        self.ansible_dir.mkdir(parents=True)
        (self.ansible_dir / "inventory.yml").write_text("# Stub inventory only\n")
        self.script = self.root / "scripts/register-clients.sh"
        shutil.copyfile(ROOT / "scripts/register-clients.sh", self.script)
        lib = self.root / "scripts/server/lib/active-api-slot.sh"
        lib.parent.mkdir(parents=True)
        shutil.copyfile(ROOT / "scripts/server/lib/active-api-slot.sh", lib)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.key = "fixture-secret-do-not-print-12345"
        self.location = 'Assembly "02"'
        self.env = {
            **os.environ,
            "PATH": str(self.bin) + os.pathsep + os.environ["PATH"],
            "DRY_RUN": "1",
            "REGISTER_CLIENT_HOST": "pi4-new",
            "ADMIN_ACCESS_TOKEN": "fixture-admin",
            "API_BASE_URL": "http://api.test/api",
            "FIXTURE_ROOT": str(self.root),
            "FIXTURE_KEY": self.key,
            "FIXTURE_LOCATION": self.location,
            "RESOLUTION_MODE": "success",
            "API_MODE": "success",
        }
        # The stubs answer for the default Pi5 network only; never inherit the caller's choice.
        self.env.pop("PI5_DOCKER_NETWORK", None)
        stub = '''#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
root = Path(os.environ["FIXTURE_ROOT"])
tool = Path(sys.argv[0]).name
args = sys.argv[1:]
if tool in ("ansible", "ansible-inventory"):
    assert Path.cwd() == root / "infrastructure/ansible"
    assert os.environ["ANSIBLE_LOG_PATH"] == "/dev/null"
    assert os.environ["ANSIBLE_DEBUG"] == "0"
    assert args[args.index("-i") + 1] == str(root / "infrastructure/ansible/inventory.yml")
if tool == "ansible-inventory":
    assert "--list" in args
    print((root / "inventory.json").read_text())
elif tool == "ansible":
    assert args[2] == "pi4-new"
    assert args[args.index("-c") + 1] == "local"
    assert args[args.index("-m") + 1] == "ansible.builtin.debug"
    assert "-o" in args
    assert os.environ["ANSIBLE_CALLBACKS_ENABLED"] == "ansible.builtin.oneline"
    assert os.environ["ANSIBLE_LOAD_CALLBACK_PLUGINS"] == "0"
    variable = args[args.index("-a") + 1].removeprefix("var=")
    with (root / "resolved.jsonl").open("a") as f:
        f.write(json.dumps(variable) + "\\n")
    mode = os.environ["RESOLUTION_MODE"]
    if mode == "fail" or (mode == "location_fail" and variable == "status_agent_location"):
        print(os.environ["FIXTURE_KEY"])
        print(os.environ["FIXTURE_KEY"], file=sys.stderr)
        sys.exit(1)
    value = os.environ["FIXTURE_KEY"] if variable == "status_agent_client_key" else os.environ["FIXTURE_LOCATION"]
    if mode == "unresolved":
        value = "{{ vault_unresolved }}"
    if mode == "undefined":
        value = "VARIABLE IS NOT DEFINED!"
    print("pi4-new | SUCCESS => " + json.dumps({variable: value, "changed": False}))
elif tool == "docker":
    if args[0] == "ps":
        with (root / "docker-ps.txt").open("a") as f:
            f.write(" ".join(args) + "\\n")
        for i in range(int(os.environ.get("DOCKER_PS_COUNT", "1"))):
            print(f"container-{i + 1}")
    elif args[0] == "inspect":
        # Only the Pi5 network has the reachable address; another network sorts first.
        print("10.9.8.7" if '"docker_default"' in args[2] else "172.20.0.5")
elif tool == "jq":
    joined = " ".join(args)
    for secret in (os.environ["FIXTURE_KEY"], "fixture-pass", "123456"):
        assert secret not in joined, "secret passed to jq as an argument"
    real = next(Path(d) / "jq" for d in os.environ["REAL_PATH"].split(os.pathsep) if (Path(d) / "jq").is_file())
    os.execv(str(real), [str(real), *args])
elif tool == "curl":
    assert os.environ["DRY_RUN"] == "0", "DRY_RUN must not contact an API"
    joined = " ".join(args)
    for secret in (os.environ["FIXTURE_KEY"], "fixture-pass", "123456", "fixture-admin", "fixture-login-token"):
        assert secret not in joined, "secret passed to curl as an argument"
    url = next(a for a in args if a.startswith("http"))
    if url.startswith("http://10.9.8.7"):
        assert args[args.index("--noproxy") + 1] == "*", "direct container access must bypass proxies"
    assert args[args.index("--data-binary") + 1] == "@-"
    payload = json.loads(sys.stdin.read())
    if not url.endswith("/auth/login"):
        config = Path(args[args.index("-K") + 1]).read_text()
        assert config.startswith('header = "Authorization: Bearer '), "missing bearer header"
    with (root / "urls.txt").open("a") as f:
        f.write(url + "\\n")
    if url.endswith("/auth/login"):
        (root / "login.json").write_text(json.dumps(payload))
        print(json.dumps({"accessToken": "fixture-login-token"}))
        sys.exit(0)
    (root / "payload.json").write_text(json.dumps(payload))
    if os.environ["API_MODE"] == "error":
        print(json.dumps({"message": os.environ["FIXTURE_KEY"], "errorCode": "VALIDATION_ERROR"}))
    else:
        print(json.dumps({"client": {"id": "fixture-id", "apiKey": payload["apiKey"]}}))
else:
    sys.exit(99)
'''
        self.env["REAL_PATH"] = os.environ["PATH"]
        for tool in ("ansible-inventory", "ansible", "curl", "docker", "jq"):
            path = self.bin / tool
            path.write_text(stub)
            path.chmod(0o755)

    def run_registration(self, key: object, location: str = "", **env: str) -> subprocess.CompletedProcess:
        hosts = {"pi4-new": {
            "status_agent_client_id": "pi4-new-kiosk1",
            "status_agent_client_key": key,
            "status_agent_location": location,
        }, "unselected": {
            "status_agent_client_id": "other",
            "status_agent_client_key": "{{ vault_other_key }}",
        }}
        (self.root / "inventory.json").write_text(json.dumps({"_meta": {"hostvars": hosts}}))
        result = subprocess.run(
            ["bash", "-x", str(self.script)], cwd=self.root,
            env={**self.env, **env}, capture_output=True, text=True, check=False,
        )
        output = result.stdout + result.stderr
        self.assertNotIn(self.key, output)
        self.assertNotIn(self.key[:8], output)
        self.assertNotIn("vault_", output)
        self.assertNotIn("fixture-admin", output)
        self.assertNotIn("unselected", output)
        return result

    def test_templates_resolve_in_dry_run_without_disclosing_key(self) -> None:
        result = self.run_registration("{{ vault_pi4_key }}", "{{ vault_pi4_location }}")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("clientId=pi4-new-kiosk1, key: resolved (redacted)", result.stdout)
        self.assertNotIn("WARN", result.stderr)
        self.assertEqual((self.root / "resolved.jsonl").read_text().splitlines(), [
            '"status_agent_client_key"', '"status_agent_location"',
        ])
        self.assertFalse((self.root / "payload.json").exists())

    def test_plain_key_does_not_require_ansible_templating(self) -> None:
        result = self.run_registration(self.key, "Assembly")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("key: resolved (redacted)", result.stdout)
        self.assertFalse((self.root / "resolved.jsonl").exists())

    def test_resolved_values_are_sent_to_api_with_json_escaping(self) -> None:
        result = self.run_registration("{{ vault_pi4_key }}", "{{ vault_pi4_location }}", DRY_RUN="0")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("[SUCCESS]", result.stdout)
        self.assertEqual(json.loads((self.root / "payload.json").read_text()), {
            "name": "pi4-new", "apiKey": self.key, "location": self.location,
            "statusClientId": "pi4-new-kiosk1",
        })

    def test_inline_vault_value_is_resolved(self) -> None:
        result = self.run_registration({"__ansible_vault": "$ANSIBLE_VAULT;fixture"})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("key: resolved (redacted)", result.stdout)

    def test_resolution_errors_skip_host_without_printing_diagnostics(self) -> None:
        for mode in ("fail", "undefined", "unresolved", "location_fail"):
            with self.subTest(mode=mode):
                result = self.run_registration("{{ vault_pi4_key }}", "{{ vault_pi4_location }}", RESOLUTION_MODE=mode)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("[WARN] Skip client pi4-new:", result.stderr)
                self.assertNotIn("key: resolved", result.stdout)
                self.assertFalse((self.root / "payload.json").exists())

    def test_invalid_plain_key_is_redacted_and_skipped(self) -> None:
        result = self.run_registration("bad")
        self.assertIn("unresolved/invalid status_agent_client_key", result.stderr)
        self.assertNotIn("(bad)", result.stderr)
        self.assertNotIn("key: resolved", result.stdout)

    def test_api_error_cannot_echo_key(self) -> None:
        result = self.run_registration(self.key, DRY_RUN="0", API_MODE="error")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Failed to register client pi4-new", result.stderr)

    def write_resolver(self, slot: str | None = "api-green") -> None:
        """slot が None のときは失敗(exit 1)する resolver を書く。"""
        body = ("#!/usr/bin/env python3\nimport sys\nsys.exit(1)\n" if slot is None
                else f"#!/usr/bin/env python3\nprint('{slot}')\n")
        resolver = self.root / "scripts/server/resolve-active-backup-api.py"
        resolver.parent.mkdir(parents=True, exist_ok=True)
        resolver.write_text(body)

    def write_inventory(self) -> None:
        hosts = {"pi4-new": {"status_agent_client_id": "pi4-new-kiosk1",
                             "status_agent_client_key": self.key, "status_agent_location": "Assembly"}}
        (self.root / "inventory.json").write_text(json.dumps({"_meta": {"hostvars": hosts}}))

    def live_env(self, **extra: str) -> dict[str, str]:
        env = {k: v for k, v in self.env.items()
               if k not in ("ADMIN_ACCESS_TOKEN", "ADMIN_TOTP_CODE", "SERVER_IP", "API_BASE_URL")}
        env.update({"DRY_RUN": "0", "PROJECT_DIR": str(self.root), "ADMIN_USERNAME": "admin",
                    "ADMIN_PASSWORD": "fixture-pass"})
        env.update(extra)
        return env

    def run_live(self, **extra: str) -> subprocess.CompletedProcess:
        self.write_inventory()
        return subprocess.run(["bash", str(self.script)], cwd=self.root, env=self.live_env(**extra),
                              capture_output=True, text=True, check=False, stdin=subprocess.DEVNULL,
                              start_new_session=True)

    def test_api_url_comes_from_active_slot_container_ip(self) -> None:
        self.write_resolver()
        result = self.run_live()
        self.assertEqual(result.returncode, 0, result.stderr)
        urls = (self.root / "urls.txt").read_text().splitlines()
        self.assertTrue(urls and all(u.startswith("http://10.9.8.7:8080/api/") for u in urls), urls)
        self.assertIn("label=com.docker.compose.service=api-green", (self.root / "docker-ps.txt").read_text())

    def test_ambiguous_slot_container_fails_without_contacting_api(self) -> None:
        self.write_resolver()
        for count in ("0", "2"):
            with self.subTest(count=count):
                result = self.run_live(DOCKER_PS_COUNT=count)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Expected exactly one running api-green container", result.stderr)
                self.assertFalse((self.root / "urls.txt").exists())

    def test_totp_code_is_sent_in_login_payload(self) -> None:
        self.write_resolver("api-blue")
        result = self.run_live(ADMIN_TOTP_CODE="123456")
        self.assertEqual(result.returncode, 0, result.stderr)
        login = json.loads((self.root / "login.json").read_text())
        self.assertEqual(login, {"username": "admin", "password": "fixture-pass", "totpCode": "123456"})
        self.assertNotIn("123456", result.stdout + result.stderr)

    def test_unresolved_active_slot_fails_without_contacting_api(self) -> None:
        self.write_resolver(None)
        result = self.run_live()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("active API slot", result.stderr)
        self.assertFalse((self.root / "urls.txt").exists())

    def test_interactive_prompts_read_username_password_and_code_from_terminal(self) -> None:
        import pty
        import select
        import termios
        import time
        self.write_resolver()
        self.write_inventory()
        env = self.live_env()
        del env["ADMIN_USERNAME"], env["ADMIN_PASSWORD"]
        pid, fd = pty.fork()
        if pid == 0:
            os.chdir(self.root)
            os.execve("/bin/bash", ["bash", str(self.script)], env)
        answers = [("ユーザー名".encode(), b"admin\n"), ("パスワード".encode(), b"fixture-pass\n"),
                   ("ワンタイムコード".encode(), b"123456\n")]
        output = b""
        try:
            while True:
                ready, _, _ = select.select([fd], [], [], 20)
                self.assertTrue(ready, output.decode(errors="replace"))
                try:
                    chunk = os.read(fd, 1024)
                except OSError:
                    break
                if not chunk:
                    break
                output += chunk
                if answers and answers[0][0] in output:
                    prompt, answer = answers.pop(0)
                    if prompt != "ユーザー名".encode():
                        # Answer only after read -s has turned echo off, as a person would.
                        for _ in range(200):
                            if not termios.tcgetattr(fd)[3] & termios.ECHO:
                                break
                            time.sleep(0.01)
                    os.write(fd, answer)
        finally:
            done, status = 0, 0
            for _ in range(300):
                done, status = os.waitpid(pid, os.WNOHANG)
                if done:
                    break
                time.sleep(0.01)
            if not done:
                os.kill(pid, signal.SIGKILL)
                _, status = os.waitpid(pid, 0)
            os.close(fd)
        self.assertEqual(os.waitstatus_to_exitcode(status), 0, output.decode(errors="replace"))
        self.assertEqual(answers, [])
        login = json.loads((self.root / "login.json").read_text())
        self.assertEqual(login, {"username": "admin", "password": "fixture-pass", "totpCode": "123456"})
        self.assertNotIn(b"fixture-pass", output)
        self.assertNotIn(b"123456", output)


if __name__ == "__main__":
    unittest.main()
