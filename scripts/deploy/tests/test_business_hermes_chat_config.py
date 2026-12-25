from __future__ import annotations

import hashlib
import json
import os
import subprocess
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import yaml
from jinja2 import Environment, FileSystemLoader, StrictUndefined


ROOT = Path(__file__).resolve().parents[3]
TEMPLATE = ROOT / "infrastructure/ansible/templates/business-hermes-chat-config.yaml.j2"


class BusinessHermesChatConfigTests(unittest.TestCase):
    def test_business_profile_selects_business_mcp_server_for_api_tools(self) -> None:
        environment = Environment(loader=FileSystemLoader(TEMPLATE.parent), undefined=StrictUndefined)
        environment.filters["to_json"] = json.dumps
        rendered = environment.from_string(TEMPLATE.read_text(encoding="utf-8")).render(
            business_hermes_chat_model="business-test-model",
        )
        config = yaml.safe_load(rendered)

        self.assertNotIn("multiplex_profiles", config["gateway"])
        self.assertIn("business_api", config["mcp_servers"])
        self.assertEqual(config["platform_toolsets"]["api_server"], ["business_api"])
        self.assertNotIn("business_api", config["agent"]["disabled_toolsets"])
        self.assertEqual(
            config["mcp_servers"]["business_api"]["headers"]["Authorization"],
            "Bearer ${env:BUSINESS_HERMES_MCP_API_KEY}",
        )

    def test_guide_uses_original_model_and_tools_without_another_listener(self):
        env = Environment(loader=FileSystemLoader(TEMPLATE.parent), undefined=StrictUndefined,
                          trim_blocks=True, keep_trailing_newline=True)
        env.filters["to_json"] = json.dumps
        template = env.get_template("business-hermes-config.yaml.j2")
        original = template.render(business_hermes_model="test")
        # The independent guide must stay byte-identical so the preparation release does not recreate it.
        self.assertEqual(hashlib.sha256(original.encode()).hexdigest(),
                         "cb006b87681c1f81917cdee01b2f58e308bfd7f06889780cef99904cbaa6b2aa")
        guide = yaml.safe_load(template.render(business_hermes_model="test", guide_profile=True))
        chat = yaml.safe_load(env.get_template(TEMPLATE.name).render(
            business_hermes_chat_model="test-chat", business_hermes_guide_profile=True))
        self.assertTrue(chat["gateway"]["multiplex_profiles"])
        self.assertEqual(chat["gateway"]["api_server"]["max_concurrent_runs"], 4)
        self.assertEqual(len(set(chat["plugins"]["disabled"])), 21)
        expected = yaml.safe_load(original)
        del expected["gateway"]
        expected["terminal"]["cwd"] = "/opt/data/profiles/guide/home"
        expected["plugins"] = chat["plugins"]
        self.assertEqual(guide, expected)
        self.assertEqual(env.get_template("business-hermes-guide-empty.j2").render(), "")

    def test_guide_cutover_and_return_to_independent_runtime(self):
        ansible = TEMPLATE.parent.parent
        host = yaml.safe_load((ansible / "inventory.yml").read_text())["all"]["children"]["server"]["hosts"]["raspberrypi5"]
        role = ansible / "roles/release_pi5"
        defaults = yaml.safe_load((role / "defaults/main.yml").read_text())
        env = Environment(undefined=StrictUndefined)
        env.filters["bool"] = bool
        self.assertIs(host["business_hermes_guide_in_chat"], False)
        bind = next(task for task in yaml.safe_load((role / "tasks/business-hermes-chat-prepare.yml").read_text())
                    if task["name"] == "Bind consultation credentials only to the candidate API environment")
        delivered = {item["key"]: item["value"] for item in bind["loop"]}
        for switch, provider, chat, enabled, shared in [
            (False, "dgx", True, True, False), (True, "dgx", True, True, True),
            (False, "dgx", True, True, False), (True, "openai", True, True, False),
            (True, "dgx", False, True, False), (True, "dgx", True, False, False),
        ]:
            ctx = dict(business_hermes_guide_in_chat=switch, business_hermes_provider=provider,
                       business_hermes_enabled=enabled, business_hermes_chat_enabled=chat,
                       business_hermes_guide_shared_base_url=env.from_string(
                           host["business_hermes_guide_shared_base_url"]).render(
                           api_business_hermes_chat_base_url="http://business-hermes-chat:8642"),
                       business_hermes_api_key="key", business_hermes_model="model")
            for key in ("business_hermes_guide_profile", "business_hermes_guide_in_chat_effective"):
                ctx[key] = env.compile_expression(host[key][2:-2])(**ctx)
            self.assertIs(ctx["business_hermes_guide_in_chat_effective"], shared)
            self.assertEqual(env.from_string(defaults["release_pi5_business_hermes_enabled"]).render(ctx),
                             str(enabled and not shared))
            self.assertEqual(env.from_string(host["api_business_hermes_base_url"]).render(ctx),
                             "http://business-hermes-chat:8642/p/guide" if shared else
                             "http://business-hermes:8642" if enabled else "")
            # The API refuses to start unless URL, key and model are all set or all empty.
            for key, value in (("API_KEY", "key"), ("MODEL", "model")):
                name = "api_business_hermes_" + key.lower()
                ctx[name] = env.from_string(host[name]).render(ctx)
                self.assertEqual(env.from_string(delivered["BUSINESS_HERMES_" + key]).render(ctx),
                                 value if enabled else "")

    def test_shared_guide_release_starts_from_the_managed_environment(self):
        path = TEMPLATE.parent.parent / "roles/release_pi5/tasks/business-hermes-chat-prepare.yml"
        copy = next(task for task in yaml.safe_load(path.read_text())
                    if task["name"] == "Copy the current candidate environment for consultation settings")
        env = Environment(undefined=StrictUndefined)
        env.filters["bool"] = bool
        for shared, expected in ((True, "managed"), (False, "candidate")):
            self.assertEqual(env.from_string(copy["ansible.builtin.copy"]["src"]).render(
                business_hermes_guide_in_chat_effective=shared, release_pi5_env_file="managed",
                release_pi5_candidate_env_file="candidate"), expected)

    def test_live_guide_checks_and_retirement_boundary(self):
        tasks = TEMPLATE.parent.parent / "roles/release_pi5/tasks"
        prepare = yaml.safe_load((tasks / "prepare.yml").read_text())
        start = yaml.safe_load((tasks / "business-hermes-chat-start.yml").read_text())
        before, after = (next(task for task in tasks_ if
                              task.get("ansible.builtin.include_tasks") == "business-hermes-guide-check.yml")
                         for tasks_ in (prepare, start))
        self.assertIn("business_hermes_guide_in_chat_effective", str(before["when"]))
        self.assertIn("business_hermes_guide_profile", after["when"])
        self.assertIn("release_pi5_active_api_id", before["vars"]["release_pi5_guide_check_api_id"])
        self.assertIs(before["vars"]["release_pi5_guide_check_before_cutover"], True)
        self.assertEqual(after["vars"], {"release_pi5_guide_check_api_id": "{{ release_pi5_api_id }}"})
        outer = yaml.safe_load((tasks / "main.yml").read_text())[0]["block"]
        retire = next(i for i, task in enumerate(outer) if "Retire the separate guide" in task["name"])
        commit = next(i for i, task in enumerate(outer) if
                      task.get("block", [{}])[-1].get("ansible.builtin.import_tasks") == "commit.yml")
        self.assertGreater(retire, commit)
        self.assertIn("business_hermes_guide_in_chat_effective", str(outer[retire]["when"]))
        self.assertNotIn("--volumes", str(outer[retire]))

    def test_guide_check_allows_recovery_and_key_rotation_but_guards_the_first_cutover(self):
        path = TEMPLATE.parent.parent / "roles/release_pi5/tasks/business-hermes-guide-check.yml"
        script = yaml.safe_load(path.read_text())[0]["ansible.builtin.command"]["argv"][5]
        gateway = {}

        class Gateway(BaseHTTPRequestHandler):
            def do_GET(self):
                key = gateway["guide"] if self.path.startswith("/p/guide/") else gateway["chat"]
                self.reply(200 if self.headers.get("Authorization") == "Bearer " + key else 401, {})

            def do_POST(self):
                self.rfile.read(int(self.headers["Content-Length"]))
                self.reply(200, {"choices": [{"message": {"content": gateway["answer"]}}]})

            def reply(self, status, body):
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *_args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Gateway)
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        live = f"http://127.0.0.1:{server.server_port}/p/guide"
        stopped = "http://127.0.0.1:1/p/guide"

        def check(guide, key, before, shared):
            env = {"PATH": os.environ["PATH"], "BUSINESS_HERMES_API_KEY": key, "BUSINESS_HERMES_CHAT_API_KEY": "chat",
                   "BUSINESS_HERMES_MODEL": "m", "BUSINESS_HERMES_BASE_URL": guide if shared else "http://old:8642"}
            return subprocess.run(["node", "-e", script, guide, "true" if before else "false"],
                                  env=env, capture_output=True, timeout=30).returncode == 0

        gateway.update(guide="old", chat="chat", answer='{"ok":true}')
        # First cutover: the running gateway must be up and able to answer.
        self.assertTrue(check(live, "old", before=True, shared=False))
        self.assertFalse(check(stopped, "old", before=True, shared=False))
        gateway["answer"] = "provider error"
        self.assertFalse(check(live, "old", before=True, shared=False))
        # Already shared and stopped: the release reaches the restart, whose own check then decides.
        self.assertTrue(check(stopped, "old", before=True, shared=True))
        self.assertFalse(check(stopped, "old", before=False, shared=True))
        self.assertTrue(check(live, "old", before=False, shared=True))
        # Key rotation: passes before the restart, and afterwards only with the new key in the gateway.
        self.assertTrue(check(live, "old", before=True, shared=True))
        self.assertFalse(check(live, "new", before=False, shared=True))
        gateway["guide"] = "new"
        self.assertTrue(check(live, "new", before=False, shared=True))
        # The consultation key must never open the guide.
        gateway["guide"] = "chat"
        self.assertFalse(check(live, "chat", before=False, shared=True))


if __name__ == "__main__":
    unittest.main()
