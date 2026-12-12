#!/usr/bin/env python3
"""M0 prototype: Pi4 agent lifecycle (classify / install / install-rollback / remove) in bash with a fake docker.

`--matrix` prints scenario x scheme x interruption-boundary -> SAFE / UNSAFE. Set CHOSEN_SCHEME to pin a scheme.
"""
from __future__ import annotations

import functools
import json
import os
import shlex
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import NamedTuple

import yaml
from jinja2 import Environment, StrictUndefined

ROOT = Path(__file__).resolve().parents[3]
ROLE = ROOT / "infrastructure/ansible/roles/release_kiosk"
FIX = Path(__file__).resolve().parent / "fixtures/pi4_agent_lifecycle"
CHOSEN_SCHEME: str | None = "A2"  # chosen 2026-12-12 from --matrix: the only scheme SAFE in every row
SCHEMES = ("A1", "A2", "A3", "B")
NFC, BAR, TOR = KNOWN = ("nfc-agent", "barcode-agent", "torque-agent")
PROJECT = "docker"


def jinja() -> Environment:
    env = Environment(undefined=StrictUndefined)
    env.filters["quote"] = shlex.quote
    env.filters["bool"] = lambda v: v if isinstance(v, bool) else str(v).lower() in ("1", "true", "yes")
    return env


def role_task(file: str, name: str) -> dict:
    return next(t for t in yaml.safe_load((ROLE / "tasks" / file).read_text()) if t["name"] == name)


def expression(text: str) -> str:
    return str(text).strip().removeprefix("{{").removesuffix("}}").strip()


def evaluate(text: str, **context):
    return jinja().compile_expression(expression(text))(**context)


def probed_agents(services: list[str]) -> list[str]:
    """Which agent health probes health_checks.yml runs when release_kiosk_services is `services`."""
    probes = {NFC: "Verify the Pi4 NFC agent", BAR: "Verify the Pi4 barcode agent", TOR: "Verify the Pi4 torque agent"}
    result = []
    for agent, name in probes.items():
        when = role_task("health_checks.yml", name)["when"]
        conditions = when if isinstance(when, list) else [when]
        if all(evaluate(c, release_kiosk_services=services, release_torque_cutover=False) for c in conditions):
            result.append(agent)
    return result


class Outcome(NamedTuple):
    kind: str  # ok | stopped | interrupted | error | rolled_back
    detail: object = None


class Device:
    """One fake Pi4: fake docker state, project dir, record file."""

    def __init__(self, root: Path, scheme: str) -> None:
        self.scheme = scheme
        self.state, self.project, self.record = root / "state", root / "project", root / "record.txt"
        (self.state / "containers").mkdir(parents=True)
        self.project.mkdir()

    def seed(self, containers: dict | None = None, env=(), record=None) -> "Device":
        i = 0
        for svc, n in (containers or {}).items():
            for _ in range(n):
                self.add_container(svc, f"{svc}-seed{i}")
                i += 1
        for svc in env:
            (self.project / "clients" / svc).mkdir(parents=True, exist_ok=True)
            (self.project / "clients" / svc / ".env").write_text(f"AGENT={svc}\n")
        if record is not None:
            self.record.write_text("".join(f"{s}\n" for s in record))
        return self

    def add_container(self, svc: str, name: str, oneoff: str = "False") -> None:
        (self.state / "containers" / name).write_text(f"{svc} {oneoff}\n")

    def count(self, svc: str) -> int:
        return sum(1 for f in (self.state / "containers").iterdir() if f.read_text().split() == [svc, "False"])

    def has_env(self, svc: str) -> bool:
        return (self.project / "clients" / svc / ".env").exists()

    def snapshot(self) -> tuple:
        names = sorted(f.name for f in (self.state / "containers").iterdir())
        envs = sorted(str(p.relative_to(self.project)) for p in self.project.rglob("*") if p.is_file())
        return names, envs, self.record.read_bytes() if self.record.exists() else None

    def sh(self, script: str, *args: str, fail_at: int = 0, **extra: str) -> subprocess.CompletedProcess:
        env = dict(os.environ, PATH=f"{FIX}{os.pathsep}{os.environ['PATH']}", STATE=str(self.state),
                   PROJECT_DIR=str(self.project), RECORD_PATH=str(self.record), COMPOSE_PROJECT=PROJECT,
                   SCHEME=self.scheme, KNOWN=" ".join(KNOWN), FAIL_AT=str(fail_at), **extra)
        return subprocess.run(["bash", str(FIX / script), *args], env=env, capture_output=True, text=True)

    def classify(self, enabled, requested=None, cutover: bool = False) -> dict:
        r = self.sh("classify.sh", ENABLED=" ".join(enabled), CUTOVER="1" if cutover else "0",
                    REQUESTED=" ".join(enabled if requested is None else requested))
        assert r.returncode == 0, r.stderr
        return json.loads(r.stdout)

    def boundaries(self) -> list[str]:
        log = self.state / "boundary_log"
        return log.read_text().splitlines() if log.exists() else []

    def calls(self) -> list[str]:
        log = self.state / "calls"
        return log.read_text().splitlines() if log.exists() else []


def run_flow(dev: Device, enabled, requested=None, cutover=False, health_fail=False, fail_at=0) -> Outcome:
    """The release order: classify, remove, install, health, rollback on failure (what the Ansible tasks would do)."""
    plan = dev.classify(enabled, requested, cutover)
    if plan["stop_reason"]:
        return Outcome("stopped", plan["stop_reason"])

    def failed(r: subprocess.CompletedProcess) -> Outcome | None:
        if r.returncode == 75:
            return Outcome("interrupted", r.stderr.strip())
        return Outcome("error", r.stderr.strip()) if r.returncode else None

    for agent in plan["remove"]:
        if bad := failed(dev.sh("remove.sh", agent, fail_at=fail_at)):
            return bad
    fresh, leftover = [], []
    for agent in plan["install"]:
        r = dev.sh("install.sh", agent, fail_at=fail_at)
        if bad := failed(r):
            return bad
        (fresh if r.stdout.startswith("fresh") else leftover).append(agent)
    if not health_fail:
        return Outcome("ok", probed_agents(plan["continue"] + plan["install"]))
    r = dev.sh("install-rollback.sh", fail_at=fail_at, FRESH=" ".join(fresh), LEFTOVER=" ".join(leftover),
               CONTINUE=" ".join(plan["continue"]))
    return failed(r) or Outcome("rolled_back", probed_agents(plan["continue"] + leftover))


# ---- scenarios: seed, first run, second run (the re-run), all interrupted at every boundary of the first run ----
INSTALLED = dict(containers={NFC: 1, BAR: 1}, env=[NFC, BAR], record=[NFC, BAR])
NFC_ONLY = dict(containers={NFC: 1}, env=[NFC], record=[NFC])
BOTH, ONLY_NFC = [NFC, BAR], [NFC]
SCENARIOS = {
    "1 first-reflection": dict(seed=dict(containers={NFC: 1, BAR: 1}, env=[NFC, BAR], record=None), run1=dict(enabled=BOTH)),
    "2 rollback-after-add": dict(seed=NFC_ONLY, run1=dict(enabled=BOTH, health_fail=True), run2=dict(enabled=BOTH)),
    "3 remove-interrupted": dict(seed=INSTALLED, run1=dict(enabled=ONLY_NFC)),
    "4 record-write-fails": dict(seed=NFC_ONLY, run1=dict(enabled=BOTH)),
    "5 record-lost-leftover": dict(seed=dict(containers={NFC: 1, BAR: 1}, env=[NFC, BAR], record=None), run1=dict(enabled=ONLY_NFC)),
    "6 cutover": dict(seed=INSTALLED, run1=dict(enabled=ONLY_NFC, cutover=True), run2=dict(enabled=ONLY_NFC)),
    "7 allow-agent-skip": dict(seed=INSTALLED, run1=dict(enabled=BOTH, requested=ONLY_NFC)),
    "8 remove-then-reenable": dict(seed=INSTALLED, run1=dict(enabled=ONLY_NFC), run2=dict(enabled=BOTH)),
}


def end_state_problems(dev: Device, outcome: Outcome, enabled) -> list[str]:
    problems = [f"re-run {outcome.kind}: {outcome.detail}"] if outcome.kind != "ok" else []
    for svc in KNOWN:
        if svc in enabled and dev.count(svc) != 1:
            problems.append(f"{svc} has {dev.count(svc)} containers")
        if svc not in enabled and svc != NFC and (dev.count(svc) or dev.has_env(svc)):
            problems.append(f"disabled {svc} left (containers={dev.count(svc)}, env={dev.has_env(svc)})")
    return problems


def boundary_names(name: str, scheme: str) -> list[str]:
    with tempfile.TemporaryDirectory() as d:
        spec = SCENARIOS[name]
        dev = Device(Path(d), scheme).seed(**spec["seed"])
        run_flow(dev, **spec["run1"])
        return dev.boundaries()


def run_scenario(name: str, scheme: str, fail_at: int) -> list[str]:
    spec = SCENARIOS[name]
    with tempfile.TemporaryDirectory() as d:
        dev = Device(Path(d), scheme).seed(**spec["seed"])
        run_flow(dev, **spec["run1"], fail_at=fail_at)
        run2 = spec.get("run2", {k: v for k, v in spec["run1"].items() if k in ("enabled", "requested")})
        return end_state_problems(dev, run_flow(dev, **run2), run2["enabled"])


@functools.lru_cache(maxsize=None)
def matrix(schemes: tuple = SCHEMES) -> tuple:
    rows = []
    for name in SCENARIOS:
        for scheme in schemes:
            names = boundary_names(name, scheme)
            for n in range(len(names) + 1):
                problems = run_scenario(name, scheme, n)
                label = "(uninterrupted)" if n == 0 else f"before {names[n - 1]}"
                rows.append((name, scheme, n, label, "SAFE" if not problems else "UNSAFE: " + "; ".join(problems)))
    return tuple(rows)


def print_matrix() -> None:
    for name, scheme, n, label, verdict in matrix():
        print(f"{name:24} {scheme:3} #{n:<2} {label:34} {verdict}")


class CurrentCaptureBehaviour(unittest.TestCase):
    def run_capture(self, containers: int, docker_fails: bool = False) -> int:
        task = role_task("prepare.yml", "Capture current Pi4 agent images as temporary rollback tags")
        script = jinja().from_string(task["ansible.builtin.shell"]).render(
            item=NFC, release_kiosk_compose_project=PROJECT,
            release_kiosk_agent_container_ps_filters=f"--filter label=com.docker.compose.project={PROJECT} --filter label=com.docker.compose.oneoff=False",
            release_kiosk_rollback_images={NFC: "raspi-standard-rollback:run-nfc-agent"})
        with tempfile.TemporaryDirectory() as d:
            dev = Device(Path(d), "A2")
            for i in range(containers):
                dev.add_container(NFC, f"c{i}")
            if docker_fails:
                (dev.state / "fail_ps").touch()
            env = dict(os.environ, PATH=f"{FIX}{os.pathsep}{os.environ['PATH']}", STATE=str(dev.state), COMPOSE_PROJECT=PROJECT)
            return subprocess.run(["bash", "-c", script], env=env, capture_output=True, text=True).returncode

    def captured_and_assert(self, rc: int) -> tuple[list, bool]:
        record = role_task("prepare.yml", "Record Pi4 rollback tags created by this run")
        captured = evaluate(record["ansible.builtin.set_fact"]["release_kiosk_captured_services"],
                            release_kiosk_rollback_capture={"results": [{"rc": rc, "item": NFC}]})
        check = role_task("prepare.yml", "Require every enabled Pi4 agent image capture to succeed")
        ok = all(evaluate(c, release_kiosk_captured_services=captured, release_kiosk_restorable_services=[NFC])
                 for c in check["ansible.builtin.assert"]["that"])
        return captured, ok

    def test_zero_two_and_docker_error_are_indistinguishable_failures(self) -> None:
        rc = self.run_capture(1)
        self.assertEqual(rc, 0)
        self.assertEqual(self.captured_and_assert(rc), ([NFC], True))
        for label, rc in (("0 containers", self.run_capture(0)), ("2 containers", self.run_capture(2)),
                          ("docker error", self.run_capture(1, docker_fails=True))):
            with self.subTest(label):
                self.assertNotEqual(rc, 0)
                self.assertEqual(self.captured_and_assert(rc), ([], False))  # same assert failure for all three


class ClassificationRules(unittest.TestCase):
    def dev(self, scheme: str = "A2", **seed) -> Device:
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        return Device(Path(d.name), scheme).seed(**seed)

    def test_marked_enabled_requested_with_one_container_continues(self) -> None:
        for scheme in SCHEMES:
            plan = self.dev(scheme, **INSTALLED).classify(BOTH)
            self.assertEqual((plan["continue"], plan["install"], plan["remove"], plan["stop_reason"]), (BOTH, [], [], None), scheme)

    def test_continue_stops_unless_exactly_one_container(self) -> None:
        for scheme in SCHEMES:
            for count, reason in ((0, "continue_zero_containers"), (2, "multiple_containers")):
                dev = self.dev(scheme, **{**INSTALLED, "containers": {NFC: 1, BAR: count}})
                self.assertEqual(dev.classify(BOTH)["stop_reason"], f"{reason}:{BAR}", (scheme, count))

    def test_unmarked_enabled_installs_and_leftover_gets_a_tag(self) -> None:
        for scheme in SCHEMES:
            for count, tagged in ((0, False), (1, True)):
                dev = self.dev(scheme, containers={NFC: 1, BAR: count}, env=[NFC], record=[NFC])
                self.assertEqual(dev.classify(BOTH)["install"], [BAR])
                self.assertEqual(run_flow(dev, BOTH).kind, "ok")
                self.assertEqual((dev.count(BAR), any(c.startswith("image tag ") for c in dev.calls())), (1, tagged), (scheme, count))
            two = self.dev(scheme, containers={NFC: 1, BAR: 2}, env=[NFC], record=[NFC])
            self.assertEqual(two.classify(BOTH)["stop_reason"], f"multiple_containers:{BAR}")

    def test_torque_install_stops_but_marked_torque_continues(self) -> None:
        dev = self.dev(containers={NFC: 1}, env=[NFC], record=[NFC])
        self.assertEqual(dev.classify([NFC, TOR])["stop_reason"], f"torque_install_unsupported:{TOR}")
        marked = self.dev(containers={NFC: 1, TOR: 1}, env=[NFC, TOR], record=[NFC, TOR])
        self.assertEqual(marked.classify([NFC, TOR])["continue"], [NFC, TOR])

    def test_skipped_agent_is_untouched_and_marker_kept(self) -> None:
        for scheme in SCHEMES:
            dev = self.dev(scheme, **INSTALLED)
            before = dev.snapshot()
            self.assertEqual(dev.classify(BOTH, requested=ONLY_NFC)["untouched"], [BAR])
            self.assertEqual(run_flow(dev, BOTH, requested=ONLY_NFC).kind, "ok")
            self.assertEqual(dev.snapshot(), before, scheme)
            fresh = self.dev(scheme, **NFC_ONLY)
            before = fresh.snapshot()
            run_flow(fresh, BOTH, requested=ONLY_NFC)
            self.assertEqual(fresh.snapshot(), before, scheme)  # not even the clients/ directory is created

    def test_disabled_agent_is_removed_by_mark_or_leftover_depending_on_scheme(self) -> None:
        cases = {  # seed -> agents A1, A2, A3, B would remove
            "mark+container+env": (INSTALLED, ([BAR],) * 4),
            "container only": (dict(containers={NFC: 1, BAR: 1}, env=[NFC], record=[NFC]), ([], [BAR], [BAR], [BAR])),
            "env only": (dict(containers={NFC: 1}, env=[NFC, BAR], record=[NFC]), ([], [BAR], [BAR], [BAR])),
            "record only": (dict(containers={NFC: 1}, env=[NFC], record=[NFC, BAR]), ([BAR], [BAR], [BAR], [])),
        }
        for label, (seed, expected) in cases.items():
            for scheme, want in zip(SCHEMES, expected):
                self.assertEqual(self.dev(scheme, **seed).classify(ONLY_NFC)["remove"], want, (label, scheme))

    def test_nfc_is_never_removed(self) -> None:
        for scheme in SCHEMES:
            dev = self.dev(scheme, **INSTALLED)
            plan = dev.classify([BAR])
            self.assertEqual((plan["remove"], plan["untouched"]), ([], [NFC]))
            run_flow(dev, [BAR])
            self.assertEqual((dev.count(NFC), dev.has_env(NFC)), (1, True))

    def test_docker_error_stops_with_its_own_reason(self) -> None:
        for scheme in SCHEMES:
            dev = self.dev(scheme, **INSTALLED)
            (dev.state / "fail_ps").touch()
            plan = dev.classify(BOTH)
            self.assertEqual(plan, {"continue": [], "install": [], "untouched": [], "remove": [], "stop_reason": "docker_error"})

    def test_cutover_never_removes_or_writes_the_record(self) -> None:
        for scheme in SCHEMES:
            dev = self.dev(scheme, **INSTALLED)
            before = dev.snapshot()
            plan = dev.classify(ONLY_NFC, cutover=True)
            self.assertEqual((plan["remove"], plan["untouched"], plan["stop_reason"]), ([], [BAR], None))
            self.assertEqual(run_flow(dev, ONLY_NFC, cutover=True).kind, "ok")
            self.assertEqual(dev.snapshot(), before, scheme)
            self.assertFalse(any(" rm " in f" {c} " for c in dev.calls()))

    def test_cutover_with_an_install_stops_before_any_change(self) -> None:
        for scheme in SCHEMES:
            dev = self.dev(scheme, **NFC_ONLY)
            before = dev.snapshot()
            self.assertEqual(run_flow(dev, BOTH, cutover=True), Outcome("stopped", f"install_in_cutover:{BAR}"))
            self.assertEqual(dev.snapshot(), before)

    def test_rollback_removes_the_added_agent_and_probes_only_the_continue_set(self) -> None:
        self.assertEqual(probed_agents(BOTH), BOTH)
        for scheme in SCHEMES:
            dev = self.dev(scheme, **NFC_ONLY)
            self.assertEqual(run_flow(dev, BOTH, health_fail=True), Outcome("rolled_back", [NFC]))
            self.assertEqual((dev.count(BAR), dev.has_env(BAR), dev.count(NFC)), (0, False, 1), scheme)
            self.assertFalse(dev.record.exists() and BAR in dev.record.read_text())


class ChosenSchemeIsSafeEverywhere(unittest.TestCase):
    def test_every_row_of_the_chosen_scheme_is_safe(self) -> None:
        if CHOSEN_SCHEME is None:
            self.skipTest("CHOSEN_SCHEME not picked yet (see --matrix)")
        unsafe = [row for row in matrix((CHOSEN_SCHEME,)) if row[4] != "SAFE"]
        self.assertEqual(unsafe, [])


if __name__ == "__main__":
    if "--matrix" in sys.argv:
        print_matrix()
    else:
        unittest.main()
