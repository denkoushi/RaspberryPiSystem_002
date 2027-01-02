#!/usr/bin/env python3
"""Verify the tip of main on the PC verification site. Forced command of the verification user.

stdin: {"schemaVersion":1,"sha":<40 hex>}. Exit: 0 passed, 1 failed, 2 refused, 3 busy.
"""
from __future__ import annotations

import fcntl
import io
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import threading
from collections.abc import Mapping
from datetime import datetime, timezone
from pathlib import Path

REMOTE_URL = "https://github.com/denkoushi/RaspberryPiSystem_002"
RESULTS = Path("/var/lib/pi5-verify/results")
SITE = "19"  # この門だけが使う検証場の番号
SCENARIOS = ("three-screens", "offline-recovery", "two-terminals")
MAIN_REF = "refs/release-gate/main"


class GateError(Exception):
    pass


def say(text: str) -> None:
    """Progress. A caller that went away must not stop the gate before it cleans up."""
    try:
        sys.stdout.write(text.rstrip("\n") + "\n")
        sys.stdout.flush()
    except (OSError, ValueError):
        pass


def parse_request(raw: bytes) -> str:
    try:
        value = json.loads(raw.decode("utf-8"))
    except (ValueError, RecursionError):
        raise GateError("invalid_request") from None
    if (len(raw) > 1024 or not isinstance(value, dict) or set(value) != {"schemaVersion", "sha"}
            or type(value["schemaVersion"]) is not int or value["schemaVersion"] != 1
            or not isinstance(value["sha"], str) or not re.fullmatch("[0-9a-f]{40}", value["sha"])):
        raise GateError("invalid_request")
    return value["sha"]


def command(argv: list[str], timeout: float) -> None:
    """Run one step, relaying its output. Kill its whole process group on timeout."""
    say("$ " + " ".join(argv))
    process = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                               stderr=subprocess.STDOUT, start_new_session=True)

    def kill() -> None:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass

    timer = threading.Timer(timeout, kill)
    timer.start()
    try:
        assert process.stdout
        for line in process.stdout:
            say(line.decode("utf-8", "replace"))
        code = process.wait()
    finally:
        timer.cancel()
        if process.poll() is None:
            kill()
    if code != 0:
        raise GateError(f"step_failed({code})")


def output(argv: list[str]) -> bytes:
    return subprocess.run(argv, check=True, stdin=subprocess.DEVNULL, capture_output=True, timeout=900).stdout


def real_directory(path: Path) -> Path:
    path.mkdir(exist_ok=True)
    if path.is_symlink() or not path.is_dir():
        raise GateError("unsafe_path")
    return path


def install_scripts(git: list[str], sha: str, base: Path) -> Path:
    """Replace the dedicated site's bin directory with scripts/verification-site of sha."""
    site = real_directory(real_directory(base / "sites") / SITE)
    target = site / "bin"
    if target.is_symlink():
        raise GateError("unsafe_path")
    staging = Path(tempfile.mkdtemp(prefix="gate.", dir=site))
    try:
        with tarfile.open(fileobj=io.BytesIO(output([*git, "archive", sha, "scripts/verification-site"]))) as archive:
            archive.extractall(staging, filter="data")
        if target.exists():
            shutil.rmtree(target)
        os.rename(staging / "scripts/verification-site", target)
    finally:
        shutil.rmtree(staging, ignore_errors=True)
    return target


def site_state(base: Path, sha: str) -> str:
    fd = os.open(base / "sites" / SITE / "state.json", os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as stream:
        state = json.load(stream)
    if state["sha"] != sha or not state["startedAt"]:
        raise GateError("site_changed")
    return state["startedAt"]


def verify(sha: str, base: Path, remote_url: str, scenarios: dict[str, bool]) -> None:
    repo = base / "repo.git"
    git = ["git", "-C", str(repo)]
    command([*git, "fetch", "--no-tags", remote_url, f"+refs/heads/main:{MAIN_REF}"], 900)
    if output([*git, "rev-parse", "--verify", MAIN_REF]).decode().strip() != sha:
        raise GateError("not_main_tip")
    command([*git, "update-ref", f"refs/kenshoba/{sha}", sha], 60)
    remote = ["bash", str(install_scripts(git, sha, base) / "remote.sh"), "--site", SITE]
    try:
        command([*remote, "up", sha, f"release-gate {sha[:7]}"], 3 * 3600)
        started = site_state(base, sha)
        for name in SCENARIOS:
            try:
                command([*remote, "run", f"scenarios/{name}.mjs"], 1800)
                scenarios[name] = True
            except GateError as error:
                say(f"{name}: {error}")
        command([*remote, "status"], 600)
        if site_state(base, sha) != started:
            raise GateError("site_changed")
    finally:
        command([*remote, "down"], 900)


def publish(results: Path, sha: str, passed: bool, scenarios: Mapping[str, bool]) -> dict[str, object]:
    document = {"schemaVersion": 1, "sha": sha, "passed": passed, "scenarios": dict(scenarios),
                "finishedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
    fd, temporary = tempfile.mkstemp(prefix=".result.", dir=results)
    try:
        with os.fdopen(fd, "w") as stream:
            os.fchmod(fd, 0o644)
            stream.write(json.dumps(document) + "\n")
            stream.flush()
            os.fsync(fd)
        os.replace(temporary, results / f"{sha}.json")
    finally:
        Path(temporary).unlink(missing_ok=True)
    return document


def main(argv: list[str], environ: Mapping[str, str], raw: bytes, base: Path,
         results: Path = RESULTS, remote_url: str = REMOTE_URL) -> int:
    try:
        if argv or "SSH_ORIGINAL_COMMAND" in environ:
            raise GateError("command_not_allowed")
        sha = parse_request(raw)
    except GateError as error:
        say(json.dumps({"schemaVersion": 1, "error": str(error)}))
        return 2
    lock = os.open(results.parent / "lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            say(json.dumps({"schemaVersion": 1, "error": "busy"}))
            return 3
        scenarios = dict.fromkeys(SCENARIOS, False)
        publish(results, sha, False, scenarios)  # 途中で死んでも前の合格を残さない
        passed = False
        try:
            verify(sha, base, remote_url, scenarios)
            passed = all(scenarios.values())
        except Exception as error:
            say(f"[gate] {type(error).__name__}: {error}")
        say(json.dumps(publish(results, sha, passed, scenarios)))
        return 0 if passed else 1
    finally:
        os.close(lock)


if __name__ == "__main__":
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    os.environ.setdefault("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}")
    sys.exit(main(sys.argv[1:], os.environ, sys.stdin.buffer.read(1025), Path.home() / "kenshoba"))
