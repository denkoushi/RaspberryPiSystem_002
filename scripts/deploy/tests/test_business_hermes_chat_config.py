from __future__ import annotations

import hashlib
import json
import unittest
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
        self.assertEqual(hashlib.sha256(original.encode()).hexdigest(),
                         "cb006b87681c1f81917cdee01b2f58e308bfd7f06889780cef99904cbaa6b2aa")
        guide = yaml.safe_load(template.render(business_hermes_model="test", guide_profile=True))
        chat = yaml.safe_load(env.get_template(TEMPLATE.name).render(
            business_hermes_chat_model="test-chat", business_hermes_guide_profile=True))
        self.assertTrue(chat["gateway"]["multiplex_profiles"])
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
        for switch, provider, chat, enabled, shared in [
            (False, "dgx", True, True, False), (True, "dgx", True, True, True),
            (False, "dgx", True, True, False), (True, "openai", True, True, False),
            (True, "dgx", False, True, False), (True, "dgx", True, False, False),
        ]:
            ctx = dict(business_hermes_guide_in_chat=switch, business_hermes_provider=provider,
                       business_hermes_enabled=enabled, business_hermes_chat_enabled=chat)
            for key in ("business_hermes_guide_profile", "business_hermes_guide_in_chat_effective"):
                ctx[key] = env.compile_expression(host[key][2:-2])(**ctx)
            self.assertIs(ctx["business_hermes_guide_in_chat_effective"], shared)
            self.assertEqual(env.from_string(defaults["release_pi5_business_hermes_enabled"]).render(ctx),
                             str(enabled and not shared))
            self.assertEqual(env.from_string(host["api_business_hermes_base_url"]).render(ctx),
                             "http://business-hermes-chat:8642/p/guide" if shared else
                             "http://business-hermes:8642" if enabled else "")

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
        for task in (prepare[-1], start[-1]):
            self.assertEqual(task["ansible.builtin.include_tasks"], "business-hermes-guide-check.yml")
        self.assertIn("business_hermes_guide_in_chat_effective", str(prepare[-1]["when"]))
        self.assertIn("business_hermes_guide_profile", start[-1]["when"])
        outer = yaml.safe_load((tasks / "main.yml").read_text())[0]["block"]
        retire = next(i for i, task in enumerate(outer) if "Retire the separate guide" in task["name"])
        self.assertEqual(outer[retire-1]["block"][-1]["ansible.builtin.import_tasks"], "commit.yml")
        self.assertIn("business_hermes_guide_in_chat_effective", str(outer[retire]["when"]))
        self.assertNotIn("--volumes", str(outer[retire]))


if __name__ == "__main__":
    unittest.main()
