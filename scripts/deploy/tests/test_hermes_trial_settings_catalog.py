"""Regression contracts for the Pi5 Hermes trial operator settings."""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import yaml
from jinja2 import Environment, StrictUndefined

if __package__:
    from .test_ansible_standard_release import ANSIBLE, STANDARD_RELEASE
else:
    from test_ansible_standard_release import ANSIBLE, STANDARD_RELEASE


ROLE = ANSIBLE / "roles/release_pi5"
SELECTION = (("pi5", ("raspberrypi5",)),)
RUN_ID = "20260808-010203-abcdef"
IDS_PATH = "/app/storage/hermes-search/runtime/retrieval-enrichment-ids.txt"
BOOL = ("true", "false")
DENSE = ("off", "dgx")
CLASSIFICATION = "HERMES_SEARCH_RECORD_CLASSIFICATION_ENABLED"
SOURCES = "HERMES_RETRIEVAL_SOURCES"
IDS = "HERMES_RETRIEVAL_ENRICHMENT_IDS"

# Accepted example, rejected example, trial and maintenance write condition,
# trial OFF value, candidate check, maintenance before/final/API checks.
EXPECTED = {
    CLASSIFICATION: ("true", "yes", BOOL, "false", "fixed_false", "explicit"),
    "HERMES_RETRIEVAL_V2_ENABLED": ("false", "yes", BOOL, "false", "optional_value", True),
    SOURCES: ("nonconformity,knowledge_procedure", "unknown", "nonempty", None, "sources", False),
    "HERMES_RETRIEVAL_ENRICHMENT_ENABLED": ("true", "yes", BOOL, "false", "optional_value", True),
    "HERMES_RETRIEVAL_ENRICHMENT_MAX_RECORDS": ("50", "0", "nonempty", None, None, False),
    "HERMES_RETRIEVAL_ENRICHMENT_CONCURRENCY": ("2", "3", "nonempty", None, None, False),
    "HERMES_RETRIEVAL_ENRICHMENT_WINDOW": ("07-19", "24-19", "nonempty", None, None, False),
    IDS: (IDS_PATH, "relative.txt", "nonempty", None, None, False),
    "HERMES_RETRIEVAL_CAUSE_ENABLED": ("true", "yes", BOOL, "false", "optional_value", True),
    "HERMES_RETRIEVAL_CAUSE_MAX_TEXTS": ("10", "1000000", "nonempty", None, None, False),
    "HERMES_FLYWHEEL_ENABLED": ("true", "yes", "nonempty", "false", "optional_value", False),
    "HERMES_FLYWHEEL_MAX_QUESTIONS": ("5", "-1", "nonempty", None, None, False),
    "HERMES_RETRIEVAL_DENSE_PROVIDER": ("dgx", "local", DENSE, "off", "optional_value", True),
    "HERMES_RETRIEVAL_DENSE_INDEX_ENABLED": ("true", "yes", BOOL, "false", "optional_value", True),
}

ARTIFACT_ROOT = "/app/storage/hermes-search/" + "a" * 64
FIXED_ON = {
    "HERMES_SEARCH_TRIAL_ENABLED": "true",
    "HERMES_SEARCH_TRIAL_JEV_ENABLED": "true",
    "HERMES_SEARCH_RECORD_SOURCE": ARTIFACT_ROOT + "/snapshot.json",
    "HERMES_SEARCH_RECORD_CLASSIFICATION_STORE": "/app/storage/hermes-search/runtime/jev-record-classifications.json",
    "HERMES_JEV_PROVIDER": "typesafe-direct",
    "TYPESAFE_API_KEY": "fixture-typesafe-key",
    "HERMES_INFERENCE_ORIGIN": "http://fixture.invalid",
    "HERMES_INFERENCE_TOKEN": "fixture-inference-token",
    "HERMES_INFERENCE_EGRESS": "http://business-hermes-chat-egress:3128",
    "HERMES_SEARCH_ARTIFACT_ROOT": ARTIFACT_ROOT,
    "HERMES_TRIAL_SNAPSHOT_PATH": ARTIFACT_ROOT + "/snapshot.json",
    "HERMES_ORGANIZED_MANIFEST": ARTIFACT_ROOT + "/reviewed.json",
}
FIXED_OFF = {"HERMES_SEARCH_TRIAL_ENABLED": "false", "HERMES_SEARCH_TRIAL_JEV_ENABLED": "false"}
REMOVED_OFF = ("HERMES_SEARCH_RECORD_SOURCE", "HERMES_SEARCH_RECORD_CLASSIFICATION_STORE",
               "HERMES_JEV_PROVIDER", "TYPESAFE_API_KEY")
LEGACY = {"HERMES_SEARCH_TRIAL_RECORD_PILOT_FIXTURE": "old", "HERMES_SEARCH_TRIAL_RECORD_PILOT_STORE": "old"}


def tasks(filename):
    return yaml.safe_load((ROLE / "tasks" / f"{filename}.yml").read_text(encoding="utf-8"))


def named(task_list, name):
    return next(task for task in task_list if task["name"] == name)


def env_text(values):
    return "".join(f"{key}={value}\n" for key, value in values.items())


class HermesTrialSettingsCatalogTest(unittest.TestCase):
    def test_python_operator_values_in_trial_and_maintenance(self):
        trial = STANDARD_RELEASE["hermes_trial_configuration"]
        maintenance = STANDARD_RELEASE["hermes_trial_maintenance_configuration"]
        args = argparse.Namespace(full_fleet=False, hermes_search_trial_maintenance="on")
        remote_root = STANDARD_RELEASE["REMOTE_ROOT"]
        with tempfile.TemporaryDirectory() as directory:
            sealed = Path(directory) / "sealed"
            sealed.mkdir()
            files = {}
            for name in ("qmd-index.sqlite", "snapshot.json", "reviewed.json"):
                (sealed / name).write_bytes(b"fixture")
                files[name] = hashlib.sha256(b"fixture").hexdigest()
            (sealed / "artifact.json").write_text(json.dumps({"schema": "hermes-device-index/v1", "files": files}))
            ids = Path(directory) / "Ids.txt"
            ids.write_text("12345678-1234-1234-1234-123456789abc\n")

            for mode in ("true", "false", "maintenance"):
                if mode == "maintenance":
                    base = {}
                    expected_base = {"HERMES_SEARCH_TRIAL_MAINTENANCE": "on"}
                else:
                    base = {"HERMES_SEARCH_TRIAL_ENABLED": mode}
                    expected_base = base.copy()
                    if mode == "true":
                        base["HERMES_SEARCH_TRIAL_ARTIFACT"] = str(sealed)
                        expected_base["HERMES_SEARCH_TRIAL_ARTIFACT"] = str(
                            remote_root / "storage/hermes-search-staging" / RUN_ID
                        )

                def get_environment():
                    if mode == "maintenance":
                        return maintenance(args, SELECTION)
                    source, environment = trial(args, SELECTION, remote_root, RUN_ID)
                    self.assertEqual(source, sealed.resolve() if mode == "true" else None)
                    return environment

                for key, (valid, invalid, *_) in EXPECTED.items():
                    for value in (None, "", valid, invalid):
                        with self.subTest(mode=mode, key=key, value=value), mock.patch.dict(
                            os.environ, base, clear=True
                        ):
                            if value is not None:
                                os.environ[key] = str(ids) if key == IDS and value == valid else value
                            if value == invalid:
                                with self.assertRaisesRegex(STANDARD_RELEASE["UsageError"], key):
                                    get_environment()
                            else:
                                expected = expected_base | ({key: valid} if value == valid else {})
                                self.assertEqual(get_environment(), expected)

    def test_systemd_accepts_operator_keys_and_rejects_unknown_keys(self):
        args = argparse.Namespace(branch="main", inventory=STANDARD_RELEASE["DEFAULT_INVENTORY"],
                                  full_fleet=False, limit="raspberrypi5", detach=True, torque_cutover=False)
        argv = STANDARD_RELEASE["systemd_argv"]
        parameters = (args, "a" * 40, RUN_ID, args.inventory, ("pi5",), "pi")
        environment = {key: row[0] for key, row in EXPECTED.items()}
        command = argv(*parameters, hermes_environment=environment)
        self.assertEqual(
            [arg for arg in command if arg.startswith("--setenv=HERMES_")],
            [f"--setenv={key}={value}" for key, value in environment.items()],
        )
        with self.assertRaisesRegex(STANDARD_RELEASE["UsageError"], "unsupported Hermes release environment"):
            argv(*parameters, hermes_environment={"HERMES_UNKNOWN_ENABLED": "true"})

    def test_unforwarded_flags_are_rejected_in_catalog_order(self):
        reject = STANDARD_RELEASE["reject_unforwarded_hermes_flags"]
        args = argparse.Namespace(hermes_search_trial_maintenance=None)
        for key in EXPECTED:
            with self.subTest(key=key), mock.patch.dict(os.environ, {key: "test"}, clear=True):
                with self.assertRaisesRegex(STANDARD_RELEASE["UsageError"], f"^{key} would not be forwarded"):
                    reject(args)
                reject(argparse.Namespace(hermes_search_trial_maintenance="on"))
                os.environ["HERMES_SEARCH_TRIAL_ENABLED"] = "false"
                reject(args)
        with mock.patch.dict(os.environ, {key: "test" for key in reversed(EXPECTED)}, clear=True):
            with self.assertRaisesRegex(STANDARD_RELEASE["UsageError"], "^" + ", ".join(EXPECTED)):
                reject(args)
        with mock.patch.dict(os.environ, {"HERMES_UNKNOWN_ENABLED": "true"}, clear=True):
            reject(args)

    def test_ansible_operator_contract(self):
        catalog = json.loads((ROLE / "files/hermes-trial-settings.json").read_text(encoding="utf-8"))
        self.assertEqual(catalog["schema"], "pi5-hermes-trial-settings/v1")
        self.assertEqual(set(catalog["fixed_trial_settings"]), set(FIXED_ON))
        settings = {setting["key"]: setting for setting in catalog["operator_settings"]}
        self.assertEqual(list(settings), list(EXPECTED))
        special = set(STANDARD_RELEASE["HERMES_TRIAL_SPECIAL_SETTINGS"]) | {"HERMES_RETRIEVAL_ENRICHMENT_IDS"}
        self.assertEqual({key for key, setting in settings.items() if setting["values"] is None}, special)

        trial = tasks("hermes-search-trial")
        mutate = tasks("hermes-search-trial-maintenance-mutate")
        prepare = tasks("prepare")
        before = named(tasks("hermes-search-trial-maintenance"),
                       "Resolve explicit or preserved Hermes maintenance gates")
        trial_write = named(trial, "Apply Hermes trial operator settings when explicitly configured")
        maintenance_write = named(mutate, "Apply explicitly configured Hermes operator settings for maintenance")
        off_write = named(trial, "Restore Hermes operator settings when the search trial is disabled")
        candidate = named(prepare, "Require the candidate API to receive the finalized Hermes search environment")
        optional_candidate = named(prepare, "Require the candidate API to receive valid optional Hermes search settings")

        jinja = Environment(undefined=StrictUndefined)
        jinja.filters["from_json"] = json.loads
        jinja.tests["match"] = lambda value, pattern: re.match(pattern, value) is not None
        context = {"release_pi5_hermes_trial_catalog": catalog}

        def keys_in(expression):
            project = jinja.compile_expression(expression.strip()[2:-2].strip())
            return {item["key"] for item in project(**context)}

        trial_keys = keys_in(trial_write["loop"])
        maintenance_keys = keys_in(maintenance_write["loop"])
        off_keys = keys_in(off_write["loop"])
        candidate_keys = keys_in(optional_candidate["loop"])
        gate_keys = keys_in(before["vars"]["release_pi5_trial_maintenance_gates"])
        self.assertEqual(trial_keys, set(EXPECTED) - {CLASSIFICATION})
        self.assertEqual(maintenance_keys, trial_keys)
        self.assertEqual(off_keys, {key for key, row in EXPECTED.items() if row[3] is not None})
        self.assertEqual(off_write["ansible.builtin.lineinfile"]["line"], "{{ item.key }}={{ item.off }}")
        self.assertEqual(candidate_keys, {key for key, row in EXPECTED.items() if row[4] == "optional_value"})
        self.assertEqual(gate_keys, {key for key, row in EXPECTED.items() if row[5] is True})
        self.assertEqual(trial_write["when"][0], "hermes_search_trial_enabled | bool")
        self.assertEqual(off_write["when"], "not (hermes_search_trial_enabled | bool)")

        trial_classification = named(trial, "Apply record classification gate when explicitly configured")
        maintenance_classification = named(mutate, "Apply the explicitly requested record classification gate for maintenance")
        self.assertEqual(trial_classification["when"], [
            "hermes_search_trial_enabled | bool", "hermes_search_record_classification_enabled in ['true', 'false']",
        ])
        self.assertEqual(maintenance_classification["when"], "release_pi5_trial_classification_requested in ['true', 'false']")
        self.assertIn(f"'{CLASSIFICATION}=false' in (release_pi5_candidate_search_env.stdout | from_json)",
                      candidate["ansible.builtin.assert"]["that"])
        explicit_preflight = named(tasks("hermes-search-trial-maintenance"),
                                   "Require a definite classification gate before enabling search")
        self.assertIn(f"'{CLASSIFICATION}=false'", explicit_preflight["ansible.builtin.assert"]["that"][1])
        for name in ("Verify the final classification gate before API recreation",
                     "Require the recreated API to inherit the verified classification gate"):
            task = named(mutate, name)
            self.assertIn(f"== ['{CLASSIFICATION}=' ~", task["ansible.builtin.assert"]["that"][-1])
            self.assertEqual(task["when"],
                             "release_pi5_trial_maintenance == 'on' or release_pi5_trial_classification_requested != ''")
        sources_checks = [expr for expr in candidate["ansible.builtin.assert"]["that"] if f"^{SOURCES}=" in expr]
        self.assertEqual(len(sources_checks), 2)
        self.assertIn("in [0, 1]", sources_checks[0])
        self.assertIn(f"^{SOURCES}=[a-z_,]+$", sources_checks[1])
        self.assertEqual(optional_candidate["when"], candidate["when"])
        self.assertTrue(optional_candidate["no_log"])

        for key, (_, _, write, off, candidate_check, maintenance) in EXPECTED.items():
            with self.subTest(key=key):
                item = settings[key]
                self.assertEqual(item["off"], off)
                if key == CLASSIFICATION:
                    self.assertEqual(item["handled"], "explicit")
                self.assertEqual(item["candidate_check"], "optional_value" if candidate_check == "optional_value" else None)
                self.assertEqual(item["maintenance_gate"], maintenance is True)
                if key not in trial_keys:
                    continue
                for task in (trial_write, maintenance_write):
                    when = task["when"][-1] if isinstance(task["when"], list) else task["when"]
                    check = jinja.compile_expression(when)
                    for value in ("", *BOOL, *DENSE, "invalid"):
                        self.assertEqual(check(item=item, release_pi5_trial_setting_value=value),
                                         bool(value) if write == "nonempty" else value in write)

        require = named(before["block"], "Require a valid requested or preserved maintenance gate")
        record = named(before["block"], "Record each effective maintenance gate for startup verification")
        for task in (require, record):
            self.assertEqual(task["loop"], "{{ release_pi5_trial_maintenance_gates }}")
        self.assertTrue(record["no_log"])
        requested_check, before_check = map(jinja.compile_expression, require["ansible.builtin.assert"]["that"])
        candidate_check = jinja.compile_expression(optional_candidate["ansible.builtin.assert"]["that"][0])
        for key in gate_keys | candidate_keys:
            item = settings[key]
            valid, other = (f"{key}={value}" for value in item["values"])
            malformed = f"{key}=invalid"
            with self.subTest(key=key):
                if key in gate_keys:
                    for value in ("", *item["values"], "invalid"):
                        self.assertEqual(requested_check(item=item, release_pi5_trial_gate_requested=value),
                                         value != "invalid")
                for lines, before_ok, candidate_ok in (
                    ([], True, True), ([valid], True, True), ([malformed], False, False),
                    ([valid, other], False, False), ([valid, malformed], False, True),
                ):
                    if key in gate_keys:
                        self.assertEqual(before_check(item=item, release_pi5_trial_gate_before=lines), before_ok)
                    if key in candidate_keys:
                        self.assertEqual(candidate_check(
                            item=item, release_pi5_candidate_search_env={"stdout": json.dumps(lines)}
                        ), candidate_ok)
        for name, source in (
            ("Verify the final Hermes maintenance gates before API recreation", "env_file"),
            ("Require the recreated API to inherit the verified Hermes maintenance gates", "api"),
        ):
            task = named(mutate, name)
            self.assertEqual(task["loop"], "{{ release_pi5_trial_gate_effective | dict2items }}")
            jinja.filters["b64decode"] = lambda value: base64.b64decode(value).decode()
            check = jinja.compile_expression(task["ansible.builtin.assert"]["that"][0])
            for key in gate_keys:
                value, other = settings[key]["values"]
                matching = f"{key}={value}"
                for lines, expected in (([], False), ([matching], True), ([matching, matching], False),
                                        ([f"{key}={other}"], False)):
                    variables = ({"release_pi5_trial_maintenance_env_final": {
                        "content": base64.b64encode("\n".join(lines).encode()).decode()
                    }} if source == "env_file" else {
                        "release_pi5_trial_maintenance_api_env": {"stdout": json.dumps(lines)}
                    })
                    self.assertEqual(check(item={"key": key, "value": value}, **variables), expected)

    def run_local_tasks(self, task_list, initial, operator_env, expected, variables):
        executable = shutil.which("ansible-playbook")
        if executable is None:
            self.skipTest("ansible-playbook is unavailable")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            env_file = root / "compose.env"
            env_file.write_text(env_text(initial), encoding="utf-8")
            config = root / "ansible.cfg"
            config.write_text("[defaults]\nretry_files_enabled = False\n", encoding="utf-8")
            playbook = root / "check.yml"
            playbook.write_text(yaml.safe_dump([{
                "hosts": "localhost", "connection": "local", "gather_facts": False,
                "vars": {
                    **yaml.safe_load((ROLE / "defaults/main.yml").read_text(encoding="utf-8")),
                    "role_path": str(ROLE),
                    "release_pi5_chat_env_file": str(env_file),
                    "release_pi5_compose_env_source": str(env_file),
                    "release_pi5_trial_maintenance_env_file": str(env_file),
                    "release_pi5_route": "fresh",
                    "business_hermes_chat_enabled": True,
                    "hermes_search_trial_container_artifact": ARTIFACT_ROOT,
                    "hermes_search_typesafe_api_key": FIXED_ON["TYPESAFE_API_KEY"],
                    "business_hermes_chat_dgx_token": FIXED_ON["HERMES_INFERENCE_TOKEN"],
                    "business_hermes_chat_dgx_base_url": FIXED_ON["HERMES_INFERENCE_ORIGIN"],
                    **variables,
                },
                "tasks": task_list,
            }], sort_keys=False), encoding="utf-8")
            environment = {key: value for key, value in os.environ.items() if not key.startswith("HERMES_")}
            environment.update(operator_env, ANSIBLE_CONFIG=str(config), ANSIBLE_NOCOLOR="1",
                               ANSIBLE_LOCAL_TEMP=str(root / "local"), ANSIBLE_REMOTE_TEMP=str(root / "remote"))
            result = subprocess.run([executable, "-i", "localhost,", str(playbook)],
                                    env=environment, capture_output=True, text=True, timeout=60)
            self.assertEqual(result.returncode, 0, result.stdout[-4000:] + result.stderr[-1000:])
            self.assertCountEqual(env_file.read_text(encoding="utf-8").splitlines(), env_text(expected).splitlines())

    def test_local_trial_writes_all_some_or_off(self):
        prepare = named(tasks("prepare"), "Prepare the explicitly enabled SSD search trial")
        selected = [task for task in tasks("hermes-search-trial") if "ansible.builtin.lineinfile" in task]
        initial = {"UNCHANGED": "preserved"} | LEGACY
        all_values = {key: row[0] for key, row in EXPECTED.items()}
        partial = {"HERMES_RETRIEVAL_V2_ENABLED": "TRUE", "HERMES_RETRIEVAL_DENSE_PROVIDER": "DGX",
                   SOURCES: "Mixed_CASE", IDS: "/fixture/Ids.txt", "HERMES_FLYWHEEL_ENABLED": "LEGACY"}
        partial_written = partial | {"HERMES_RETRIEVAL_V2_ENABLED": "true", "HERMES_RETRIEVAL_DENSE_PROVIDER": "dgx",
                                     "HERMES_FLYWHEEL_ENABLED": "legacy"}
        off_values = {key: row[3] for key, row in EXPECTED.items() if row[3] is not None}
        for name, enabled, seed, requested, expected in (
            ("all", "true", initial, all_values, {"UNCHANGED": "preserved"} | FIXED_ON | all_values),
            ("partial", "true", initial | {CLASSIFICATION: "false"}, partial,
             {"UNCHANGED": "preserved", CLASSIFICATION: "false"} | FIXED_ON | partial_written),
            ("off", "false", initial | FIXED_ON | all_values, all_values,
             initial | FIXED_ON | all_values | FIXED_OFF | off_values),
        ):
            with self.subTest(scenario=name):
                self.run_local_tasks(selected, seed, requested | {"HERMES_SEARCH_TRIAL_ENABLED": enabled},
                                     expected, prepare["vars"])

    def test_local_maintenance_writes_explicit_and_preserves_omitted_settings(self):
        preflight = tasks("hermes-search-trial-maintenance")
        start = preflight.index(named(preflight, "Read the current trial environment before any maintenance mutation"))
        end = preflight.index(named(preflight, "Locate the single existing sealed Hermes search artifact on the Pi5 SSD"))
        mutate = tasks("hermes-search-trial-maintenance-mutate")
        start_write = mutate.index(named(mutate, "Apply the requested trial flags and fixed ON settings"))
        end_write = mutate.index(named(mutate, "Bind the active API recreation to the dedicated trial environment"))
        selected = preflight[start:end] + mutate[start_write:end_write]
        initial = {"UNCHANGED": "preserved", CLASSIFICATION: "false",
                   "HERMES_RETRIEVAL_CAUSE_ENABLED": "true", "HERMES_RETRIEVAL_DENSE_PROVIDER": "dgx"} | LEGACY
        requested = {"HERMES_RETRIEVAL_V2_ENABLED": "true", "HERMES_RETRIEVAL_ENRICHMENT_ENABLED": "false",
                     "HERMES_RETRIEVAL_DENSE_INDEX_ENABLED": "false", "HERMES_FLYWHEEL_ENABLED": "LEGACY",
                     SOURCES: "Mixed_CASE", IDS: "/fixture/Ids.txt"}
        requested = {key: row[0] for key, row in EXPECTED.items() if row[5] is True and key not in initial} | requested
        for mode, fixed in (("on", FIXED_ON), ("off", FIXED_OFF)):
            with self.subTest(mode=mode):
                expected = initial | FIXED_ON | fixed | requested
                if mode == "off":
                    expected = {key: value for key, value in expected.items() if key not in (*REMOVED_OFF, *LEGACY)}
                self.run_local_tasks(selected, initial | FIXED_ON, requested, expected, {
                    "release_pi5_trial_maintenance": mode,
                    "release_pi5_trial_maintenance_manifest": {"files": {"qmd-index.sqlite": "a" * 64}},
                })

    def test_local_omitted_toggle_preserves_only_approved_keys(self):
        production = tasks("business-hermes-chat-prepare")
        selected = [named(production, name) for name in (
            "Select the approved search trial settings to preserve",
            "Preserve approved search trial settings when the toggle is omitted",
        )]
        preserved = {key: "old=value" for key in (*FIXED_ON, *EXPECTED)}
        initial = {CLASSIFICATION: "replacement", "UNCHANGED": "preserved"}
        backup = preserved | {"HERMES_RETRIEVAL_V2_ENABLED_EXTRA": "ignored", "UNCHANGED": "ignored"} | LEGACY
        self.run_local_tasks(selected, initial, {}, initial | preserved, {
            "release_pi5_chat_env_search_trial_backup": {"content": base64.b64encode(env_text(backup).encode()).decode()},
        })


if __name__ == "__main__":
    unittest.main()
