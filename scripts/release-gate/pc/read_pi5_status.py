#!/usr/bin/env python3
"""Fetch Pi5 status over the read-only SSH key and publish it as a local JSON file.

Readers must judge freshness by ``readAt`` (this PC's clock) and ``ok``.
``observedAt`` comes from Pi5's clock and must not be used for freshness.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import select
import subprocess
import sys
import tempfile
import time
from collections.abc import Sequence
from datetime import datetime, timezone
from pathlib import Path

# 1ファイルずつ設置するので Pi5 の入口と共有しない。そろっていることは試験で確かめる。
SHA_PATTERN = r"[0-9a-f]{40}"
RUN_ID_PATTERN = r"[0-9]{8}-[0-9]{6}-[0-9a-f]{6}"
TIMESTAMP_FORMAT = "%Y-%m-%dT%H:%M:%SZ"
RUN_STATES = ("running", "succeeded", "failed", "unknown")
HEALTH_VALUES = ("ok", "ng")
ERROR_CODES = ("command_not_allowed", "invalid_request", "unsupported_version",
               "request_too_large", "request_timeout", "internal_error")
STATUS_KEYS = {"schemaVersion", "observedAt", "deploying", "imageSha", "lastRetainedRun", "health"}
SSH_COMMAND = ("/usr/bin/ssh", "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "pi5-release-gate")
REQUEST = b'{"schemaVersion":1,"command":"status"}\n'
MAX_OUTPUT = 16 * 1024
READ_TIMEOUT = 30


class ReadFailed(Exception):
    pass


def unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("duplicate key")
    return result


def matches(pattern: str, value: object) -> bool:
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


def valid_status(value: dict[str, object]) -> bool:
    if set(value) != STATUS_KEYS or type(value["schemaVersion"]) is not int or value["schemaVersion"] != 1:
        return False
    run = value["lastRetainedRun"]
    if run is not None and not (isinstance(run, dict) and set(run) == {"runId", "state"}
                                and matches(RUN_ID_PATTERN, run["runId"]) and run["state"] in RUN_STATES):
        return False
    try:
        datetime.strptime(str(value["observedAt"]), TIMESTAMP_FORMAT)
    except ValueError:
        return False
    return ((value["deploying"] is None or type(value["deploying"]) is bool)
            and (value["imageSha"] is None or matches(SHA_PATTERN, value["imageSha"]))
            and value["health"] in HEALTH_VALUES)


def parse_reply(returncode: int, output: bytes) -> dict[str, object]:
    if returncode == 255:  # ssh 自身の失敗
        raise ReadFailed("unreachable")
    try:
        value = json.loads(output.decode("utf-8"), object_pairs_hook=unique_object)
    except (ValueError, RecursionError):
        raise ReadFailed("invalid_response") from None
    if isinstance(value, dict):
        if returncode == 0 and valid_status(value):
            return value
        if returncode == 2 and set(value) == {"schemaVersion", "error"} and value["error"] in ERROR_CODES:
            raise ReadFailed("refused")
    raise ReadFailed("invalid_response")


def fetch(command: Sequence[str], timeout: float) -> dict[str, object]:
    deadline = time.monotonic() + timeout
    try:
        process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    except OSError:
        raise ReadFailed("unreachable") from None
    with process:
        try:
            assert process.stdin and process.stdout
            try:
                process.stdin.write(REQUEST)
                process.stdin.close()
            except BrokenPipeError:
                pass  # 先に終わった相手の理由は終了コードで分かる。
            output = b""
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0 or not select.select([process.stdout], [], [], remaining)[0]:
                    raise ReadFailed("timeout")
                chunk = os.read(process.stdout.fileno(), 4096)
                if not chunk:
                    break
                output += chunk
                if len(output) > MAX_OUTPUT:
                    raise ReadFailed("invalid_response")
            try:
                returncode = process.wait(max(0, deadline - time.monotonic()))
            except subprocess.TimeoutExpired:
                raise ReadFailed("timeout") from None
        finally:
            if process.poll() is None:
                process.kill()
    return parse_reply(returncode, output)


def publish(path: Path, document: dict[str, object]) -> None:
    fd, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(fd, "w") as stream:
            os.fchmod(fd, 0o644)
            stream.write(json.dumps(document, separators=(",", ":")) + "\n")
            stream.flush()
            os.fsync(fd)
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)
    directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def main(argv: list[str], command: Sequence[str] = SSH_COMMAND, timeout: float = READ_TIMEOUT) -> int:
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("--output", required=True, type=Path)
    output = parser.parse_args(argv).output
    if not output.is_absolute():
        parser.error("--output must be an absolute path")
    try:
        result: dict[str, object] = {"ok": True, "status": fetch(command, timeout)}
    except ReadFailed as error:
        result = {"ok": False, "error": str(error)}
    except Exception:
        result = {"ok": False, "error": "invalid_response"}
    read_at = datetime.now(timezone.utc).strftime(TIMESTAMP_FORMAT)
    try:
        publish(output, {"schemaVersion": 1, "readAt": read_at, **result})
    except OSError:
        return 1
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
