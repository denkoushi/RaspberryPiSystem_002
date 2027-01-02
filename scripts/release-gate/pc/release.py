#!/usr/bin/env python3
"""Run by agent: release.py verify|start|wait <sha>.

verify: 0 passed, 1 failed, 2 refused, 3 busy, 255 unreachable.
start: 0 started, 2 refused, 255 unreachable. wait: 0 deployed, 1 not within the limit.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import time
from collections.abc import Sequence
from datetime import datetime, timezone
from pathlib import Path

SSH = ("/usr/bin/ssh", "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10",
       "-o", "ServerAliveInterval=30")
ALIASES = {"verify": "pi5-verify", "start": "pi5-release"}
STATUS = Path("/var/lib/pi5-watch/status.json")


def sha_argument(value: str) -> str:
    if not re.fullmatch("[0-9a-f]{40}", value):
        raise argparse.ArgumentTypeError("40 hex digits required")
    return value


def deployed(path: Path, sha: str) -> bool:
    try:
        document = json.loads(path.read_text())
        read_at = datetime.strptime(document["readAt"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
        status = document["status"]
        return (document["ok"] is True and (datetime.now(timezone.utc) - read_at).total_seconds() < 300
                and status["imageSha"] == sha and status["deploying"] is False and status["health"] == "ok")
    except (OSError, ValueError, KeyError, TypeError):
        return False


def main(argv: list[str], ssh: Sequence[str] = SSH, status: Path = STATUS, interval: float = 30) -> int:
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("action", choices=("verify", "start", "wait"))
    parser.add_argument("sha", type=sha_argument)
    parser.add_argument("--timeout", type=float, default=3600, help="wait only, seconds")
    args = parser.parse_args(argv)
    if args.action == "wait":
        deadline = time.monotonic() + args.timeout
        while not deployed(status, args.sha):
            if time.monotonic() >= deadline:
                print("not deployed within the limit", file=sys.stderr)
                return 1
            time.sleep(interval)
        print("deployed")
        return 0
    request = json.dumps({"schemaVersion": 1, "sha": args.sha}) + "\n"
    return subprocess.run([*ssh, ALIASES[args.action]], input=request.encode()).returncode


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
