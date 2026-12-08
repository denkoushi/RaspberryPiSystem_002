from __future__ import annotations

from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET


ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "infrastructure/ansible/roles/release_kiosk/files/kiosk-labwc-config.py"
HELPER = runpy.run_path(str(SCRIPT))
UPDATE = HELPER["update_config"]
FIXTURES = Path(__file__).parent / "fixtures"
NS = {"rc": "http://openbox.org/3.4/rc"}


class KioskLabwcConfigTests(unittest.TestCase):
    def test_long_config_preserves_existing_text_and_inserts_inside_window_rules(self):
        original = (FIXTURES / "kiosk-labwc-long.xml").read_text()
        result = UPDATE(original)
        titlebar = (
            '<!-- BEGIN ANSIBLE MANAGED: kiosk-titlebar -->\n'
            '    <windowRule identifier="*__kiosk" serverDecoration="no" />\n'
            '    <windowRule identifier="Chromium" serverDecoration="no" />\n'
            '    <!-- END ANSIBLE MANAGED: kiosk-titlebar -->'
        )
        expected = original.replace("<windowRules>", "<windowRules>\n    " + titlebar).replace(
            "<keyboard>", "<keyboard>\n    " + HELPER["CLOSE_BROWSER_BLOCK"]
        )
        self.assertEqual(result, expected)
        root = ET.fromstring(result)
        rules = root.findall("rc:windowRules/rc:windowRule", NS)
        self.assertEqual([rule.get("identifier") for rule in rules], ["*__kiosk", "Chromium", "Kodi"])
        self.assertEqual(rules[0].get("serverDecoration"), "no")
        self.assertEqual(UPDATE(result), result)

    def test_wayland_rule_cli_is_idempotent_and_reversible(self):
        for fixture in ("kiosk-labwc-long.xml", "kiosk-labwc-fjv60-80.xml"):
            with self.subTest(fixture=fixture), tempfile.TemporaryDirectory() as directory:
                path = Path(directory) / "rc.xml"
                original = (FIXTURES / fixture).read_text()
                path.write_text(original)
                for options, expected in ((["--wayland"], "changed"), (["--wayland"], "unchanged"), ([], "changed")):
                    result = subprocess.run(
                        [sys.executable, str(SCRIPT), str(path), *options], capture_output=True, text=True, check=True,
                    )
                    self.assertEqual(result.stdout.strip(), expected)
                    rules = ET.fromstring(path.read_text()).findall("rc:windowRules/rc:windowRule", NS)
                    self.assertEqual(
                        [rule.attrib for rule in rules if rule.get("identifier") == "*__kiosk*"],
                        [{"identifier": "*__kiosk*", "serverDecoration": "no"}] if options else [],
                    )
                self.assertEqual(path.read_text(), UPDATE(original))

    def test_wayland_panel_bindings_preserve_existing_mouse_config(self):
        original = '<labwc_config><mouse><default /></mouse></labwc_config>'
        result = UPDATE(original, wayland=True)
        root = ET.fromstring(result)
        self.assertEqual(len(root.findall('mouse/default')), 1)
        client = root.find("mouse/context[@name='Client']")
        self.assertEqual(len(client.findall("mousebind[@action='Release']/action/query[@identifier='*__kiosk*']")), 5)
        self.assertIn('pkill -USR2 -fx', client.find('mousebind/action/then/action/command').text)
        self.assertEqual(UPDATE(result, wayland=True), result)
        self.assertEqual(UPDATE(result), UPDATE(original))

    def test_rule_from_the_first_release_is_rewritten_in_place(self):
        # The first release wrote only identifier="Chromium", which labwc up to 0.9
        # never matched because it compares the WM_CLASS instance ("<host>__kiosk").
        original = (FIXTURES / "kiosk-labwc-long.xml").read_text()
        old_rule = '<windowRule identifier="Chromium" serverDecoration="no" />'
        old_release = UPDATE(original).replace("\n    ".join(HELPER["KIOSK_WINDOW_RULES"]), old_rule)
        self.assertEqual(old_release.count("<windowRule "), 2)
        result = UPDATE(old_release)
        self.assertEqual(result, UPDATE(original))
        self.assertEqual(result.count("BEGIN ANSIBLE MANAGED: kiosk-titlebar"), 1)
        self.assertEqual(UPDATE(result), result)

    def test_single_line_root_with_trailing_shortcut_is_repaired(self):
        original = (FIXTURES / "kiosk-labwc-fjv60-80.xml").read_text()
        result = UPDATE(original)
        root = ET.fromstring(result)
        keys = [bind.get("key") for bind in root.findall("rc:keyboard/rc:keybind", NS)]
        self.assertEqual(keys, ["C-A-r", "W-S-p"])
        self.assertIsNotNone(root.find("rc:windowRules/rc:windowRule", NS))
        self.assertIn("<theme><name>PiXflat</name></theme>", result)
        self.assertEqual(result.count("BEGIN ANSIBLE MANAGED: show-kiosk-panel"), 1)
        self.assertEqual(UPDATE(result), result)

    def test_trailing_shortcut_uses_existing_keyboard(self):
        original = (FIXTURES / "kiosk-labwc-fjv60-80.xml").read_text().replace(
            "</theme>", '</theme><keyboard><keybind key="A-F4" /></keyboard>'
        )
        root = ET.fromstring(UPDATE(original))
        self.assertEqual(len(root.findall("rc:keyboard", NS)), 1)
        self.assertEqual(len(root.findall("rc:keyboard/rc:keybind", NS)), 3)

    def test_close_browser_key_is_added_once_and_rewritten_in_place(self):
        original = (FIXTURES / "kiosk-labwc-long.xml").read_text()
        result = UPDATE(original)
        root = ET.fromstring(result)
        binds = [bind for bind in root.findall("rc:keyboard/rc:keybind", NS) if bind.get("key") == "C-A-r"]
        self.assertEqual(len(binds), 1)
        action = binds[0].find("rc:action", NS)
        self.assertEqual(action.get("name"), "Execute")
        self.assertEqual(action.find("rc:command", NS).text, HELPER["CLOSE_BROWSER_COMMAND"])
        self.assertEqual(UPDATE(result), result)
        stale = result.replace(HELPER["CLOSE_BROWSER_COMMAND"], "true")
        self.assertEqual(UPDATE(stale), result)

    def test_close_browser_key_without_keyboard_section(self):
        for original in (
            "<labwc_config><theme /></labwc_config>",
            "<labwc_config><keyboard /></labwc_config>",
        ):
            result = UPDATE(original)
            root = ET.fromstring(result)
            self.assertEqual(len(root.findall("keyboard")), 1)
            self.assertEqual(root.find("keyboard/keybind").get("key"), "C-A-r")
            self.assertEqual(UPDATE(result), result)

    def test_labwc_root_and_comment_tags(self):
        original = (
            '<labwc_config><!-- <windowRules></windowRules></labwc_config> -->'
            '<theme><name>PiXflat</name></theme></labwc_config>'
        )
        result = UPDATE(original)
        root = ET.fromstring(result)
        self.assertIsNotNone(root.find("windowRules/windowRule"))
        self.assertIn("<!-- <windowRules></windowRules></labwc_config> -->", result)

    def test_nested_window_rules_are_not_used(self):
        result = UPDATE("<labwc_config><other><windowRules /></other></labwc_config>")
        root = ET.fromstring(result)
        self.assertIsNotNone(root.find("windowRules/windowRule"))
        self.assertIsNone(root.find("other/windowRules/windowRule"))

    def test_self_closing_sections(self):
        original = (FIXTURES / "kiosk-labwc-fjv60-80.xml").read_text().replace(
            "</theme>", "</theme><keyboard/><windowRules/>"
        )
        root = ET.fromstring(UPDATE(original))
        self.assertIsNotNone(root.find("rc:keyboard/rc:keybind", NS))
        self.assertIsNotNone(root.find("rc:windowRules/rc:windowRule", NS))

    def test_invalid_result_leaves_file_unchanged(self):
        for original in (
            "<openbox_config><theme></openbox_config>",
            (FIXTURES / "kiosk-labwc-fjv60-80.xml").read_text() + "unexpected trailing text",
            '<openbox_config><theme name="unterminated></theme></openbox_config>',
        ):
            with self.subTest(original=original), tempfile.TemporaryDirectory() as directory:
                path = Path(directory) / "rc.xml"
                path.write_text(original)
                result = subprocess.run([sys.executable, str(SCRIPT), str(path)], capture_output=True, text=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(path.read_text(), original)

    def test_cli_reports_changes_and_preserves_mode(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "rc.xml"
            path.write_text((FIXTURES / "kiosk-labwc-long.xml").read_text())
            path.chmod(0o640)
            for expected in ("changed\n", "unchanged\n"):
                result = subprocess.run([sys.executable, str(SCRIPT), str(path)], capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stdout, expected)
                self.assertEqual(path.stat().st_mode & 0o777, 0o640)


if __name__ == "__main__":
    unittest.main()
