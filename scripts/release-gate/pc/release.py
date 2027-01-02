#!/usr/bin/env python3
"""Run by agent: release.py run|verify <sha>, or wait <sha> --run-id <id>.

run: holds PC merges, then the operation gate, verify, start and wait.
0 deployed, 1 new failures in the gate, failed or unfinished, 2 refused or the gate could not run.

verify: 0 passed, 1 failed, 2 refused, 3 busy, 255 unreachable. wait: 0 deployed, 1 failed or not within the limit.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import time
from collections.abc import Sequence
from datetime import datetime, timedelta, timezone
from pathlib import Path

# ファイルの場所を指定して読み込む試験でも、隣の部品を import できるようにする。
sys.path.append(str(Path(__file__).resolve().parent))

import merge_hold
from merge_pr import CLOCK_SLACK, ROOT, STATUS_PATH, read_before_clear

SSH = ("/usr/bin/ssh", "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10",
       "-o", "ServerAliveInterval=30")
ALIASES = {"verify": "pi5-verify", "start": "pi5-release"}
GATE = (sys.executable, "-m", "scripts.operation_sequences.cli", "gate", "--minutes", "8")
# 始まっていないと分かる理由。ほかの返事(届かない、内部の失敗など)では印を残す。
NOT_STARTED = frozenset((
    "bad_config", "busy", "checkout_failed", "checks_not_passed", "checks_unreadable", "command_not_allowed",
    "current_unknown", "dirty_checkout", "fetch_failed", "invalid_request", "not_forward", "not_main_tip",
    "not_verified", "release_running", "release_unknown", "request_timeout", "request_too_large", "start_failed",
    "stopped", "unsupported_version", "verification_expired"))


def sha_argument(value: str) -> str:
    if not re.fullmatch("[0-9a-f]{40}", value):
        raise argparse.ArgumentTypeError("40 hex digits required")
    return value


def fresh_status(path: Path) -> tuple[dict[str, object], datetime]:
    """The Pi5 status and its readAt from a successful read within 5 minutes; raises if there is none."""
    document = json.loads(path.read_text())
    read_at = merge_hold.parse_time(document["readAt"])
    age = datetime.now(timezone.utc) - read_at
    if document["ok"] is not True or not -CLOCK_SLACK <= age < timedelta(seconds=300):
        raise ValueError("status is stale or unread")
    return document["status"], read_at


def current_image(path: Path) -> tuple[str | None, datetime | None]:
    """The image SHA production runs now and when that was read; (None, None) if unknown or deploying."""
    try:
        status, read_at = fresh_status(path)
        if status["deploying"] is False:
            return sha_argument(status["imageSha"]), read_at
    except (OSError, ValueError, KeyError, TypeError, argparse.ArgumentTypeError):
        pass
    return None, None


def unchanged(status: Path, base: str, hold: Path) -> bool:
    """True if base still runs and the Mac neither holds nor ended a hold after the status was read."""
    mac = merge_hold.read(hold)
    image, read_at = current_image(status)
    return image == base and not (mac and (mac["held"] or read_before_clear(mac, read_at)))


def gate(status: Path, sha: str, base: str | None) -> int:
    """0 only if sha has no failure that the running version lacks. There is no way to skip this."""
    if base is None:
        print(f"stopped before deploying: running version unknown, stale or being deployed ({status})", file=sys.stderr)
        return 2
    code = subprocess.run([*GATE, "--ref", sha, "--base", base], cwd=ROOT).returncode
    if code == 0:
        return 0
    reason = "new failures" if code == 1 else "could not run"
    print(f"stopped before deploying: operation gate {reason} (exit {code})", file=sys.stderr)
    return 1 if code == 1 else 2


def finished(path: Path, run_id: str) -> tuple[str, object] | None:
    """("succeeded"|"failed", running image SHA) once the started run is over, else None."""
    try:
        status = fresh_status(path)[0]
        last = status["lastRetainedRun"]
        if last["runId"] != run_id or status["deploying"] is not False:
            return None
        if last["state"] == "failed":
            return "failed", status["imageSha"]
        if last["state"] == "succeeded" and status["health"] == "ok":
            return "succeeded", status["imageSha"]
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return None


def wait(path: Path, sha: str, run_id: str, timeout: float, interval: float) -> int | None:
    """0 deployed, 1 failed, None if still unfinished at the limit."""
    deadline = time.monotonic() + timeout
    while not (result := finished(path, run_id)):
        if time.monotonic() >= deadline:
            print("not finished within the limit", file=sys.stderr)
            return None
        time.sleep(interval)
    state, image = result
    # 文書だけの変更などでは前の版の成果物を使うので、画像の版は依頼の SHA と違うことがある。
    print(f"{state}: run {run_id}, requested {sha}, running image {image}")
    return 0 if state == "succeeded" else 1


def ask(ssh: Sequence[str], action: str, sha: str, **output: object) -> subprocess.CompletedProcess[bytes]:
    request = json.dumps({"schemaVersion": 1, "sha": sha}) + "\n"
    return subprocess.run([*ssh, ALIASES[action]], input=request.encode(), **output)


def release(ssh: Sequence[str], status: Path, sha: str, timeout: float, interval: float, hold: Path) -> int:
    # 確かめている間に main が進むと Pi5 が断るので、その間の PC からのマージを止める。
    own = merge_hold.run_path(hold)
    with merge_hold.locked(hold):
        for path in (hold, own):
            state = merge_hold.read(path)
            if state and state["held"]:
                print(merge_hold.describe(state, datetime.now(timezone.utc)), file=sys.stderr)
                return 2
        merge_hold.write(own, True, datetime.now(timezone.utc))
    keep = False
    try:
        base = current_image(status)[0]
        code = gate(status, sha, base)
        if code != 0:
            return code
        code = ask(ssh, "verify", sha).returncode
        if code != 0:
            return code
        # gate と検証場の間に Mac が反映を始めたら、比べた相手が本番ではなくなる。
        if not unchanged(status, base, hold):
            print("stopped before deploying: production changed or is held since the gate", file=sys.stderr)
            return 2
        keep = True  # ここから先は、始まったかどうか分からない間は印を残す。
        started = ask(ssh, "start", sha, stdout=subprocess.PIPE)
        print(started.stdout.decode("utf-8", "replace").strip())
        try:
            reply = json.loads(started.stdout)
        except ValueError:
            reply = {}
        if started.returncode != 0 or "runId" not in reply:
            keep = reply.get("error") not in NOT_STARTED
            return 2
        result = wait(status, sha, reply["runId"], timeout, interval)
        keep = result is None
        return 1 if result is None else result
    finally:
        if keep:
            print("merge hold is kept; check Pi5, then: merge_hold.py clear --run", file=sys.stderr)
        else:
            with merge_hold.locked(hold):
                merge_hold.write(own, False, datetime.now(timezone.utc))


def main(argv: list[str], ssh: Sequence[str] = SSH, status: Path = STATUS_PATH, interval: float = 30,
         hold: Path | None = None) -> int:
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("action", choices=("run", "verify", "wait"))
    parser.add_argument("sha", type=sha_argument)
    parser.add_argument("--run-id", help="wait only: the runId that run printed")
    parser.add_argument("--timeout", type=float, default=3600, help="run and wait, seconds")
    args = parser.parse_args(argv)
    if args.action == "run":
        return release(ssh, status, args.sha, args.timeout, interval, hold or merge_hold.default_path())
    if args.action == "wait":
        if not args.run_id:
            parser.error("wait needs --run-id")
        return 0 if wait(status, args.sha, args.run_id, args.timeout, interval) == 0 else 1
    return ask(ssh, args.action, args.sha).returncode


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
