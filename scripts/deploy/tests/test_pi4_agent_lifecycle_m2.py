"""Run the real release_kiosk agent lifecycle task files (M2) with real ansible-playbook.

Each step runs on localhost with a stateful fake docker (fixtures/pi4_agent_lifecycle/docker).
`flow` mirrors a release: classify, simulate the switch, then rollback (health fails) or finish.
"""
from __future__ import annotations

import json
import os
import shutil
import sqlite3
import subprocess
import tempfile
import unittest
from dataclasses import dataclass, field
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[3]
ROLE = ROOT / "infrastructure/ansible/roles/release_kiosk"
TASKS = ROLE / "tasks"
FIXTURES = Path(__file__).resolve().parent / "fixtures/pi4_agent_lifecycle"
NFC, BARCODE, TORQUE = KNOWN = ["nfc-agent", "barcode-agent", "torque-agent"]
SHA = "b" * 40
FACT_VARS = {
    "continue": "release_kiosk_continue_services",
    "install": "release_kiosk_install_services",
    "remove_candidates": "release_kiosk_remove_candidates",
    "restorable": "release_kiosk_restorable_services",
    "remove": "release_kiosk_remove_services",
    "installed_before": "release_kiosk_installed_before",
    "installed_after": "release_kiosk_installed_after",
    "record_write": "release_kiosk_installed_record_write",
    "agent_state": "release_kiosk_agent_state | default(none)",
}
HEALTH_TASKS = {
    NFC: "Verify the Pi4 NFC agent",
    BARCODE: "Verify the Pi4 barcode agent",
    TORQUE: "Verify the Pi4 torque agent",
}


def task_named(path: Path, name: str) -> dict:
    for task in yaml.safe_load(path.read_text(encoding="utf-8")):
        if task.get("name") == name:
            return task
    raise AssertionError(f"{name} not found in {path}")


def rollback_new_agent_block() -> dict:
    """The rollback block, with its shared removal file given by absolute path so it runs from a temporary tasks file."""
    block = task_named(TASKS / "rollback.yml", "Remove agents this release installed for the first time")
    block["block"][0]["ansible.builtin.import_tasks"] = str(TASKS / "agent_container_remove.yml")
    return block


def when_expression(task: dict) -> str:
    when = task["when"]
    return " and ".join(f"({item})" for item in ([when] if isinstance(when, str) else when))


@dataclass
class Run:
    rc: int
    text: str
    data: dict | None


@dataclass
class Flow:
    classify: Run
    facts: dict = field(default_factory=dict)
    stopped: str | None = None
    rollback: Run | None = None
    finish: Run | None = None


class Device:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.project = root / "project"
        self.state = root / "state"
        self.etc = root / "etc"
        self.record_path = self.etc / "installed-agents.json"
        (self.state / "containers").mkdir(parents=True)
        self.project.mkdir()
        self.etc.mkdir()
        self._count = 0
        self.outbox(0)

    def container(self, service: str, oneoff: bool = False) -> None:
        self._count += 1
        (self.state / "containers" / f"{service}-c{self._count}").write_text(f"{service} {oneoff}\n", encoding="utf-8")

    def env(self, service: str, mkdir: bool = True) -> None:
        directory = self.project / "clients" / service
        if mkdir:
            directory.mkdir(parents=True, exist_ok=True)
        (directory / ".env").write_text("X=1\n", encoding="utf-8")

    def has_env(self, service: str) -> bool:
        return (self.project / "clients" / service / ".env").is_file()

    def write_record(self, agents: list[str] | None = None, raw: str | None = None) -> None:
        self.record_path.write_text(raw if raw is not None else json.dumps({"agents": agents, "releaseSha": "c" * 40}), encoding="utf-8")

    def read_record(self) -> list[str] | None:
        if not self.record_path.exists():
            return None
        return json.loads(self.record_path.read_text(encoding="utf-8"))["agents"]

    def outbox(self, rows: int) -> None:
        """The torque data volume as the one-off read sees it: a real sqlite file with `rows` unsent events."""
        data = self.state / "torque_data"
        data.mkdir(exist_ok=True)
        database = data / "torque-events.sqlite3"
        database.unlink(missing_ok=True)
        with sqlite3.connect(database) as connection:
            connection.execute("CREATE TABLE torque_outbox (id INTEGER PRIMARY KEY, body TEXT)")
            connection.executemany("INSERT INTO torque_outbox (body) VALUES (?)", [("x",)] * rows)
        connection.close()

    def stop_container(self, name: str) -> None:
        with (self.state / "down").open("a", encoding="utf-8") as handle:
            handle.write(f"{name}\n")

    def adapter(self, mode: str | None) -> None:
        """mode: None (no adapter), or the --status answers in order, e.g. "off" or "off on"."""
        path = self.state / "adapter"
        if mode is None:
            path.unlink(missing_ok=True)
        else:
            path.write_text(mode, encoding="utf-8")

    def calls(self) -> str:
        path = self.state / "calls"
        return path.read_text(encoding="utf-8") if path.exists() else ""

    def normal(self, service: str) -> int:
        return sum(1 for f in (self.state / "containers").iterdir() if f.read_text().split() == [service, "False"])

    def snapshot(self) -> dict:
        containers = {f.name: f.read_text() for f in (self.state / "containers").iterdir()}
        envs = {s: self.has_env(s) for s in KNOWN}
        record = self.record_path.read_text() if self.record_path.exists() else None
        return {"containers": containers, "envs": envs, "record": record}


@unittest.skipUnless(shutil.which("ansible-playbook"), "ansible-core is required")
class Pi4AgentLifecycleM2Tests(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(tempfile.mkdtemp(prefix="pi4-lifecycle-m2-"))
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.addCleanup(lambda: os.chmod(self.root / "etc", 0o755) if (self.root / "etc").exists() else None)
        self.dev = Device(self.root)
        self.runs = 0

    # ---- ansible plumbing ----
    def ansible(self, tasks: Path | list[dict], variables: dict, dump: dict[str, str] | None = None, path_prefix: Path | None = None) -> Run:
        self.runs += 1
        work = self.root / f"run{self.runs}"
        work.mkdir()
        if isinstance(tasks, list):
            tasks_file = work / "tasks.yml"
            tasks_file.write_text(yaml.safe_dump(tasks), encoding="utf-8")
        else:
            tasks_file = tasks
        steps: list[dict] = [{"ansible.builtin.import_tasks": str(tasks_file)}]
        out = work / "dump.json"
        if dump:
            body = ", ".join(f"{key!r}: ({expr})" for key, expr in dump.items())
            steps.append({"name": "Dump", "ansible.builtin.copy": {"dest": str(out), "content": "{{ {" + body + "} | to_json }}"}})
        play = [{
            "hosts": "localhost", "connection": "local", "gather_facts": False,
            "vars_files": [str(ROLE / "defaults/main.yml"), str(ROLE / "vars/main.yml")],
            "tasks": steps,
        }]
        # maintenance_lease_check.yml finds the parser at {{ playbook_dir }}/../../../scripts/deploy/rolling_release.
        (work / "a/b/c").mkdir(parents=True)
        (work / "scripts").symlink_to(ROOT / "scripts")
        playbook = work / "a/b/c/play.yml"
        playbook.write_text(yaml.safe_dump(play), encoding="utf-8")
        env = {k: v for k, v in os.environ.items() if k != "ANSIBLE_CONFIG"}
        env.update(
            PATH=f"{path_prefix}:" * bool(path_prefix) + f"{FIXTURES}:{os.environ['PATH']}", STATE=str(self.dev.state), COMPOSE_PROJECT="docker",
            ANSIBLE_NOCOLOR="1", ANSIBLE_PYTHON_INTERPRETER="auto_silent", ANSIBLE_LOCALHOST_WARNING="False",
        )
        done = subprocess.run(
            ["ansible-playbook", "-i", "localhost,", str(playbook), "--extra-vars", json.dumps(variables)],
            cwd=work, env=env, capture_output=True, text=True, check=False,
        )
        data = json.loads(out.read_text(encoding="utf-8")) if out.exists() else None
        return Run(done.returncode, done.stdout + done.stderr, data)

    def base_vars(self, services: list[str], enabled: list[str], cutover: bool = False) -> dict:
        return {
            "release_kiosk_services": services,
            "release_kiosk_enabled_services": enabled,
            "release_kiosk_enabled_agent_services": enabled,
            "release_torque_cutover": cutover,
            "release_kiosk_first_install": False,
            "release_kiosk_project_dir": str(self.dev.project),
            "release_kiosk_installed_agents_record": str(self.dev.record_path),
            "release_kiosk_compose_project": "docker",
            "release_sha": SHA,
            "role_path": str(ROLE),
            "release_kiosk_torque_adapter_helper": str(FIXTURES / "torque-adapter"),
            "release_kiosk_torque_guard_intent": str(self.dev.root / "intent.json"),
            "release_kiosk_systemctl": str(FIXTURES / "systemctl"),
            "release_kiosk_torque_lease_ttl_seconds": 0,
            "release_kiosk_torque_guard_grace_seconds": 0,
        }

    def classify(self, services: list[str], enabled: list[str], cutover: bool = False) -> Run:
        run = self.ansible(TASKS / "agent_lifecycle_classify.yml", self.base_vars(services, enabled, cutover), dict(FACT_VARS))
        if run.data is not None:
            run.data = {key: run.data[key] for key in FACT_VARS}
        return run

    def flow(self, services: list[str], enabled: list[str], *, health_fail: bool = False, cutover: bool = False) -> Flow:
        dev = self.dev
        flow = Flow(self.classify(services, enabled, cutover))
        if flow.classify.rc != 0:
            flow.stopped = flow.classify.text
            return flow
        flow.facts = facts = flow.classify.data
        env_before = {agent: dev.has_env(agent) for agent in KNOWN}
        variables = self.base_vars(services, enabled, cutover)
        variables.update({FACT_VARS[key].split()[0]: value for key, value in facts.items()})
        if facts["install"]:  # the switch: the real directory task, then a new .env and one new container
            switch_task = task_named(TASKS / "switch.yml", "Create the project directories of agents installed by this release")
            # The task sets owner/group root, which an unprivileged test run cannot do; the rest runs as written.
            del switch_task["ansible.builtin.file"]["owner"], switch_task["ansible.builtin.file"]["group"]
            run = self.ansible([switch_task], variables)
            self.assertEqual(run.rc, 0, run.text)
        for agent in facts["install"]:
            if not dev.has_env(agent):
                dev.env(agent, mkdir=False)
            if dev.normal(agent) == 0:
                dev.container(agent)
        if health_fail:
            rollback_task = rollback_new_agent_block()
            prereq_task = task_named(TASKS / "prepare.yml", "Define files required by rollback runtime")
            loop_expression = rollback_task["block"][0]["vars"]["release_kiosk_container_remove_services"].strip()[2:-2]
            dump = {"prerequisites": "release_kiosk_rollback_prerequisites", "removed": loop_expression}
            dump.update({f"probe:{agent}": when_expression(task_named(TASKS / "health_checks.yml", name)) for agent, name in HEALTH_TASKS.items()})
            variables.update(release_kiosk_switch_attempted=True, release_kiosk_check_services=facts["restorable"])
            flow.rollback = self.ansible([prereq_task, rollback_task], variables, dump)
            if flow.rollback.rc == 0:
                for agent in flow.rollback.data["removed"]:  # rollback.yml:46-58, .env of a new agent is not a prerequisite
                    if not env_before[agent]:
                        (dev.project / "clients" / agent / ".env").unlink()
        else:
            flow.finish = self.ansible(TASKS / "agent_lifecycle_finish.yml", variables)
        return flow

    # ---- assertions ----
    def assert_stopped(self, flow: Flow, message: str) -> None:
        self.assertIsNotNone(flow.stopped, "the classify step should have stopped")
        self.assertIn(message, flow.stopped)

    def assert_ok(self, flow: Flow) -> None:
        self.assertIsNone(flow.stopped, flow.stopped)
        if flow.finish is not None:
            self.assertEqual(flow.finish.rc, 0, flow.finish.text)

    def assert_converged(self, enabled: list[str], skip: tuple[str, ...] = ()) -> None:
        for agent in KNOWN:
            if agent in skip:
                continue
            if agent in enabled:
                self.assertEqual(self.dev.normal(agent), 1, agent)
            elif agent != NFC:
                self.assertEqual(self.dev.normal(agent), 0, agent)
                self.assertFalse(self.dev.has_env(agent), agent)

    def assert_compose_files(self, restorable: list[str]) -> None:
        names = {"candidate": "Render the candidate Pi4 Compose file without build directives", "rollback": "Render the rollback Pi4 Compose file"}
        tasks = []
        for kind, name in names.items():
            task = task_named(TASKS / "prepare.yml", name)
            template = task["ansible.builtin.template"]
            template["src"] = str(ROLE / "templates/client-compose.yml.j2")
            template["dest"] = str(self.root / f"compose-{kind}.yml")
            del template["owner"], template["group"]  # root:root cannot be set by a test run
            tasks.append(task)
        images = {agent: f"example.invalid/{agent}@sha256:{'a' * 64}" for agent in KNOWN}
        variables = self.base_vars([NFC, BARCODE], [NFC, BARCODE])
        variables.update(
            client_agents_hardened=False, release_kiosk_candidate_images=images, release_kiosk_rollback_images=images,
            release_kiosk_restorable_services=restorable,
        )
        run = self.ansible(tasks, variables)
        self.assertEqual(run.rc, 0, run.text)
        candidate = (self.root / "compose-candidate.yml").read_text(encoding="utf-8")
        rollback = (self.root / "compose-rollback.yml").read_text(encoding="utf-8")
        self.assertEqual([a for a in KNOWN if f"\n  {a}:\n" in candidate], [NFC, BARCODE])
        self.assertEqual([a for a in KNOWN if f"\n  {a}:\n" in rollback], [NFC])

    def seed(self, running: list[str], record: list[str] | None = None, envs: list[str] | None = None) -> None:
        for agent in running:
            self.dev.container(agent)
        for agent in running if envs is None else envs:
            self.dev.env(agent)
        if record is not None:
            self.dev.write_record(record)

    # ---- cases ----
    def test_1_no_record_all_enabled_continues_and_writes_the_record(self) -> None:
        self.seed(KNOWN)
        flow = self.flow(KNOWN, KNOWN)
        self.assert_ok(flow)
        self.assertEqual(flow.facts["continue"], KNOWN)
        self.assertEqual(flow.facts["install"], [])
        self.assertEqual(flow.facts["remove"], [])
        self.assertEqual(self.dev.read_record(), KNOWN)
        self.assert_converged(KNOWN)

    def test_2_enabled_agent_without_container_stops_when_there_is_no_record(self) -> None:
        self.seed([NFC])
        self.assert_stopped(self.flow([NFC, BARCODE], [NFC, BARCODE]), "no installed-agent record yet")
        self.dev.write_record([NFC, BARCODE])
        self.assert_stopped(self.flow([NFC, BARCODE], [NFC, BARCODE]), "expected exactly 1")

    def test_3_enabling_barcode_installs_it_and_records_it(self) -> None:
        self.seed([NFC], record=[NFC])
        flow = self.flow([NFC, BARCODE], [NFC, BARCODE])
        self.assert_ok(flow)
        self.assertEqual((flow.facts["install"], flow.facts["restorable"]), ([BARCODE], [NFC]))
        self.assertEqual(self.dev.read_record(), [NFC, BARCODE])
        self.assertTrue((self.dev.project / "clients" / BARCODE).is_dir())
        self.assert_compose_files(flow.facts["restorable"])
        again = self.flow([NFC, BARCODE], [NFC, BARCODE])
        self.assert_ok(again)
        self.assertFalse(again.facts["record_write"])
        self.assert_converged([NFC, BARCODE])

    def test_4_health_failure_removes_the_new_agent_and_keeps_the_record(self) -> None:
        self.seed([NFC], record=[NFC])
        flow = self.flow([NFC, BARCODE], [NFC, BARCODE], health_fail=True)
        self.assertEqual(flow.rollback.rc, 0, flow.rollback.text)
        self.assertEqual(flow.rollback.data["removed"], [BARCODE])
        self.assertEqual(self.dev.normal(BARCODE), 0)
        self.assertFalse(self.dev.has_env(BARCODE))
        self.assertEqual((self.dev.normal(NFC), self.dev.has_env(NFC)), (1, True))
        prerequisites = flow.rollback.data["prerequisites"]
        self.assertIn(str(self.dev.project / "clients/nfc-agent/.env"), prerequisites)
        self.assertFalse([p for p in prerequisites if "barcode-agent" in p or "torque-agent" in p])
        probes = {key.split(":")[1]: value for key, value in flow.rollback.data.items() if key.startswith("probe:")}
        self.assertEqual(probes, {NFC: True, BARCODE: False, TORQUE: False})
        self.assertEqual(self.dev.read_record(), [NFC])
        retry = self.flow([NFC, BARCODE], [NFC, BARCODE])
        self.assert_ok(retry)
        self.assertEqual(retry.facts["install"], [BARCODE])
        self.assertEqual(self.dev.read_record(), [NFC, BARCODE])
        self.assert_converged([NFC, BARCODE])

    def test_5_disabling_barcode_removes_it_and_an_unwritable_record_keeps_it_until_the_next_run(self) -> None:
        self.seed([NFC, BARCODE], record=[NFC, BARCODE])
        os.chmod(self.dev.etc, 0o555)  # the record write fails
        broken = self.flow([NFC], [NFC])
        os.chmod(self.dev.etc, 0o755)
        self.assert_ok(broken)
        self.assertIn("agent-record-unwritten", broken.finish.text)
        self.assertEqual(self.dev.read_record(), [NFC, BARCODE])
        self.assertEqual((self.dev.normal(BARCODE), self.dev.has_env(BARCODE)), (1, True))
        retry = self.flow([NFC], [NFC])
        self.assert_ok(retry)
        self.assertNotIn("agent-record-unwritten", retry.finish.text)
        self.assertEqual(retry.facts["remove"], [BARCODE])
        self.assertEqual(self.dev.read_record(), [NFC])
        self.assert_converged([NFC])

    def test_5b_an_env_that_is_a_directory_fails_the_finish_and_is_left_alone(self) -> None:
        self.seed([NFC, BARCODE], record=[NFC, BARCODE], envs=[NFC])
        leftover = self.dev.project / "clients" / BARCODE / ".env"
        leftover.mkdir(parents=True)
        (leftover / "keep").write_text("x", encoding="utf-8")
        flow = self.flow([NFC], [NFC])
        self.assertNotEqual(flow.finish.rc, 0)
        self.assertTrue((leftover / "keep").is_file())

    def test_6_leftover_container_and_env_of_a_disabled_agent_are_removed(self) -> None:
        self.seed([NFC, BARCODE])
        flow = self.flow([NFC], [NFC])
        self.assert_ok(flow)
        self.assertEqual(flow.facts["remove"], [BARCODE])
        self.assert_converged([NFC])
        again = self.flow([NFC], [NFC])
        self.assert_ok(again)
        self.assertEqual((again.facts["remove"], again.facts["record_write"]), ([], False))
        self.assertEqual(self.dev.read_record(), [NFC])

    def test_7_torque_cutover_never_installs_or_removes(self) -> None:
        self.seed([NFC, TORQUE], record=[NFC, TORQUE])
        flow = self.flow([TORQUE], [NFC, TORQUE], cutover=True)
        self.assert_ok(flow)
        self.assertEqual((flow.facts["remove"], flow.facts["remove_candidates"], flow.facts["record_write"]), ([], [], False))
        self.assertEqual(self.dev.read_record(), [NFC, TORQUE])

    def test_7b_an_install_during_torque_cutover_stops(self) -> None:
        self.seed([NFC], record=[NFC])
        self.assert_stopped(self.flow([BARCODE], [NFC, BARCODE], cutover=True), "Cannot install barcode-agent")

    def test_7c_an_existing_torque_container_is_restorable_and_cutover_may_install_torque(self) -> None:
        self.seed([NFC, TORQUE], record=[NFC])
        run = self.classify([TORQUE], [NFC, TORQUE], cutover=True)
        self.assertEqual(run.rc, 0, run.text)
        self.assertEqual((run.data["install"], run.data["restorable"], run.data["remove"]), ([TORQUE], [TORQUE], []))

    def test_8_agent_skip_leaves_the_skipped_agent_and_the_record_alone(self) -> None:
        self.seed([NFC, BARCODE], record=[NFC, BARCODE])
        before = self.dev.snapshot()
        flow = self.flow([NFC], [NFC, BARCODE])
        self.assert_ok(flow)
        self.assertEqual((flow.facts["remove"], flow.facts["record_write"]), ([], False))
        self.assertEqual(self.dev.snapshot(), before)

    def test_9_leftover_container_of_an_interrupted_install_is_restorable(self) -> None:
        self.seed([NFC, BARCODE], record=[NFC])
        run = self.classify([NFC, BARCODE], [NFC, BARCODE])
        self.assertEqual(run.rc, 0, run.text)
        self.assertEqual(run.data["install"], [BARCODE])
        self.assertIn(BARCODE, run.data["restorable"])

    def test_9b_a_leftover_container_without_its_env_is_not_restorable(self) -> None:
        self.seed([NFC, BARCODE, TORQUE], record=[NFC], envs=[NFC, TORQUE])
        run = self.classify([NFC, BARCODE, TORQUE], [NFC, BARCODE, TORQUE])
        self.assertEqual(run.rc, 0, run.text)
        self.assertEqual(run.data["install"], [BARCODE, TORQUE])
        self.assertEqual(run.data["restorable"], [NFC, TORQUE])

    def test_10_disabled_torque_with_0_unsent_and_adapter_off_is_removed(self) -> None:
        self.seed([NFC, TORQUE], record=[NFC, TORQUE])
        self.dev.adapter("off")
        intent = self.root / "intent.json"
        intent.write_text("{}", encoding="utf-8")
        flow = self.flow([NFC], [NFC])
        self.assert_ok(flow)
        self.assertEqual(flow.facts["remove"], [TORQUE])
        self.assertEqual((self.dev.normal(TORQUE), self.dev.has_env(TORQUE)), (0, False))
        self.assertEqual(self.dev.read_record(), [NFC])
        self.assertFalse(intent.exists())
        self.assertIn("systemctl restart torque-bluetooth-guard.service", self.dev.calls())
        self.assertNotIn("agent-removal-deferred", flow.finish.text)

    def test_11_torque_install_is_allowed_by_the_standard_release_since_m3(self) -> None:
        self.seed([NFC], record=[NFC])
        flow = self.flow([NFC, TORQUE], [NFC, TORQUE])
        self.assert_ok(flow)
        self.assertEqual(flow.facts["install"], [TORQUE])
        self.assert_converged([NFC, TORQUE])
        self.assertEqual(self.dev.read_record(), [NFC, TORQUE])

    def test_11c_a_fresh_torque_install_during_torque_cutover_stops(self) -> None:
        self.seed([NFC], record=[NFC])
        self.assert_stopped(self.flow([TORQUE], [NFC, TORQUE], cutover=True), "Cannot install torque-agent")

    def test_11b_without_a_record_a_skipped_agent_is_recorded_only_with_a_container(self) -> None:
        self.seed([NFC])
        run = self.classify([NFC], [NFC, BARCODE])  # --allow-agent-skip: barcode is enabled but not in this release
        self.assertEqual(run.rc, 0, run.text)
        self.assertEqual(run.data["installed_after"], [NFC])
        self.dev.container(BARCODE)
        run = self.classify([NFC], [NFC, BARCODE])
        self.assertEqual(run.rc, 0, run.text)
        self.assertEqual(run.data["installed_after"], [NFC, BARCODE])

    def test_12_docker_ps_failure_stops(self) -> None:
        self.seed([NFC], record=[NFC])
        (self.dev.state / "fail_ps").write_text("", encoding="utf-8")
        self.assert_stopped(self.flow([NFC], [NFC]), "docker ps failed")

    def test_13_malformed_record_stops(self) -> None:
        self.seed([NFC])
        for raw in (
            "not json", json.dumps({"agents": ["mystery-agent"], "releaseSha": SHA}),
            json.dumps({"agents": [NFC]}), json.dumps({"agents": [NFC], "releaseSha": "abc"}),
        ):
            self.dev.write_record(raw=raw)
            self.assert_stopped(self.flow([NFC], [NFC]), "unreadable or malformed")

    def test_14_container_count_of_a_continued_agent(self) -> None:
        self.seed([NFC, NFC], record=[NFC], envs=[NFC])
        self.assert_stopped(self.flow([NFC], [NFC]), "expected exactly 1")
        for item in (self.dev.state / "containers").iterdir():
            item.unlink()
        self.seed([NFC], record=[NFC])
        self.dev.container(NFC, oneoff=True)
        self.assert_ok(self.flow([NFC], [NFC]))

    def test_15_unchanged_record_is_not_written(self) -> None:
        self.seed([NFC, BARCODE], record=[NFC, BARCODE])
        flow = self.flow([NFC, BARCODE], [NFC, BARCODE])
        self.assert_ok(flow)
        self.assertFalse(flow.facts["record_write"])
        self.assertEqual(self.dev.read_record(), [NFC, BARCODE])

    def test_17_a_failing_removal_of_a_new_agent_is_remembered_and_the_rollback_goes_on(self) -> None:
        self.seed([NFC, BARCODE], record=[NFC])
        wrapper = self.root / "wrapper"
        wrapper.mkdir()
        (wrapper / "docker").write_text(f'#!/usr/bin/env bash\n[[ "${{1:-}}" == rm ]] && exit 1\nexec {FIXTURES}/docker "$@"\n', encoding="utf-8")
        (wrapper / "docker").chmod(0o755)
        block = rollback_new_agent_block()
        variables = self.base_vars([NFC, BARCODE], [NFC, BARCODE])
        variables.update(
            release_kiosk_install_services=[BARCODE], release_kiosk_restorable_services=[NFC], release_kiosk_switch_attempted=True,
        )
        dummy = {"name": "A task after the block", "ansible.builtin.set_fact": {"after_block_ran": True}}
        run = self.ansible([block, dummy], variables, {"left": "release_kiosk_rollback_install_left | default(false)", "ran": "after_block_ran"}, path_prefix=wrapper)
        self.assertEqual(run.rc, 0, run.text)
        self.assertEqual(run.data, {"left": True, "ran": True})
        self.assertEqual(self.dev.normal(BARCODE), 1)

    def test_18_the_lease_check_runs_on_its_own_and_prepare_runs_it_before_any_pi4_change(self) -> None:
        run = self.ansible(
            TASKS / "maintenance_lease_check.yml",
            {"release_kiosk_enabled_agent_services": [NFC, BARCODE], "terminal_agent_maintenance_leases": {BARCODE: {"reasonCode": "temporary-development-detach"}}},
        )
        self.assertNotEqual(run.rc, 0)
        self.assertIn("terminal_agent_maintenance_leases is invalid", run.text)
        prepare = yaml.safe_load((TASKS / "prepare.yml").read_text(encoding="utf-8"))
        self.assertEqual(prepare[1]["ansible.builtin.import_tasks"], "maintenance_lease_check.yml")

    def test_16_first_install_installs_everything_selected(self) -> None:
        task = task_named(TASKS / "prepare.yml", "Install every selected agent on a first install")
        variables = self.base_vars([NFC, BARCODE], [NFC, BARCODE])
        variables["release_kiosk_first_install"] = True
        run = self.ansible([task], variables, {k: v for k, v in FACT_VARS.items() if k not in ("remove_candidates", "installed_before")})
        self.assertEqual(run.rc, 0, run.text)
        self.assertEqual(run.data["install"], [NFC, BARCODE])
        self.assertEqual((run.data["restorable"], run.data["record_write"]), ([], True))


if __name__ == "__main__":
    unittest.main()
