#!/usr/bin/env python3
"""Start a Pi5 release for a verified SHA. Forced command of the user that holds the release key.

stdin: {"schemaVersion":1,"sha":<40 hex>}. Exit: 0 started, 2 refused or failed.
"""
from __future__ import annotations

import json
import os
import pwd
import re
import stat
import subprocess
import sys
from collections.abc import Mapping, Sequence
from datetime import datetime, timezone
from pathlib import Path

CONFIG = Path("/etc/pi5-release/config.json")
RESULTS = Path("/var/lib/pi5-verify/results")
SSH_COMMAND = ("/usr/bin/ssh", "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "pi5-release-start")
MAX_AGE = 6 * 3600
TIMEOUT = 900


class Refused(Exception):
    pass


def read_json(path: Path, owner: int, error: str) -> dict[str, object]:
    """Read a small regular file of owner that nobody else can write."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != owner or info.st_mode & 0o022:
                raise Refused(error)
            value = json.loads(stream.read(4096).decode("utf-8"))
    except (OSError, ValueError, RecursionError):
        raise Refused(error) from None
    if not isinstance(value, dict):
        raise Refused(error)
    return value


def request_sha(raw: bytes) -> str:
    try:
        value = json.loads(raw.decode("utf-8"))
    except (ValueError, RecursionError):
        raise Refused("invalid_request") from None
    if (len(raw) > 1024 or not isinstance(value, dict) or set(value) != {"schemaVersion", "sha"}
            or type(value["schemaVersion"]) is not int or value["schemaVersion"] != 1
            or not isinstance(value["sha"], str) or not re.fullmatch("[0-9a-f]{40}", value["sha"])):
        raise Refused("invalid_request")
    return value["sha"]


def check_result(sha: str, results: Path, owner: int, now: datetime) -> None:
    result = read_json(results / f"{sha}.json", owner, "not_verified")
    if result.get("schemaVersion") != 1 or result.get("sha") != sha or result.get("passed") is not True:
        raise Refused("not_verified")
    try:
        finished = datetime.strptime(str(result.get("finishedAt")), "%Y-%m-%dT%H:%M:%SZ")
    except ValueError:
        raise Refused("not_verified") from None
    if not -60 <= (now - finished.replace(tzinfo=timezone.utc)).total_seconds() <= MAX_AGE:
        raise Refused("verification_expired")


def start(sha: str, command: Sequence[str], timeout: float) -> dict[str, object]:
    request = json.dumps({"schemaVersion": 1, "command": "start", "sha": sha}) + "\n"
    try:
        done = subprocess.run(command, input=request.encode(), stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise Refused("start_unknown") from None  # 始まったかもしれない。状態を見て確かめる
    except OSError:
        raise Refused("unreachable") from None
    if done.returncode == 255:
        raise Refused("unreachable")
    try:
        value = json.loads(done.stdout[:4096].decode("utf-8"))
    except (ValueError, RecursionError):
        raise Refused("invalid_response") from None
    if isinstance(value, dict) and value.get("schemaVersion") == 1:
        if (done.returncode == 0 and set(value) == {"schemaVersion", "started", "runId"} and value["started"] is True
                and isinstance(value["runId"], str)
                and re.fullmatch("[0-9]{8}-[0-9]{6}-[0-9a-f]{6}", value["runId"])):
            return value
        if (set(value) == {"schemaVersion", "error"} and isinstance(value["error"], str)
                and re.fullmatch("[a-z_]{1,64}", value["error"])):
            raise Refused(value["error"])
    raise Refused("invalid_response")


def main(argv: list[str], environ: Mapping[str, str], raw: bytes, config: Path = CONFIG,
         results: Path = RESULTS, command: Sequence[str] = SSH_COMMAND,
         timeout: float = TIMEOUT, config_owner: int = 0) -> int:
    try:
        if argv or "SSH_ORIGINAL_COMMAND" in environ:
            raise Refused("command_not_allowed")
        sha = request_sha(raw)
        user = read_json(config, config_owner, "bad_config").get("verificationUser")
        try:
            owner = pwd.getpwnam(str(user)).pw_uid
        except KeyError:
            raise Refused("bad_config") from None
        check_result(sha, results, owner, datetime.now(timezone.utc))
        reply, code = start(sha, command, timeout), 0
    except Refused as error:
        reply, code = {"schemaVersion": 1, "error": str(error)}, 2
    print(json.dumps(reply, separators=(",", ":")))
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:], os.environ, sys.stdin.buffer.read(1025)))
