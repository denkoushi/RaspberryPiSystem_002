#!/usr/bin/env python3
"""SSH forced command on Pi5: answers ``status``; the release key may also send ``start``.

Which one a key may do is fixed by the arguments in authorized_keys, never by the client.
"""
from __future__ import annotations

import http.client
import json
import os
import re
import select
import ssl
import stat
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

SHA_PATTERN = r"[0-9a-f]{40}"
RUN_ID_PATTERN = r"[0-9]{8}-[0-9]{6}-[0-9a-f]{6}"
TIMESTAMP_FORMAT = "%Y-%m-%dT%H:%M:%SZ"
RUN_STATES = ("running", "succeeded", "failed", "unknown")
HEALTH_VALUES = ("ok", "ng")
ERROR_CODES = ("command_not_allowed", "invalid_request", "unsupported_version",
               "request_too_large", "request_timeout", "internal_error")
START_ERRORS = ("stopped", "bad_config", "invalid_request", "busy", "release_running", "release_unknown",
                "fetch_failed", "not_main_tip", "checks_unreadable", "checks_not_passed", "current_unknown",
                "not_forward", "dirty_checkout", "checkout_failed", "start_failed", "start_unknown",
                "internal_error")
START_COMMAND = ["/usr/bin/sudo", "-n", "/usr/bin/python3", "-I", "/usr/local/lib/release-gate/start_release.py"]
START_TIMEOUT = 840
UNIT_ID = re.compile(rf"raspi-standard-release-({RUN_ID_PATTERN})\.service")
FINISHED = (("active", "exited"), ("failed", "failed"), ("inactive", "dead"))
IMAGE_SHA_COMMAND = ["/usr/bin/sudo", "-n", "/usr/bin/python3", "-I",
                     "/usr/local/lib/release-gate/read_image_sha.py"]
MAX_REQUEST = 4096
MAX_FILE = 1024 * 1024


class Refused(Exception):
    pass


def local_connection() -> http.client.HTTPSConnection:
    # 自分自身への接続で経路に第三者が入らないため、自己署名の証明書は検証しない。
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    return http.client.HTTPSConnection("127.0.0.1", 443, timeout=5, context=context)


@dataclass(frozen=True)
class Sources:
    lock: Path = Path("/opt/RaspberryPiSystem_002/logs/deploy/fleet-release-state.lock")
    lock_table: Path = Path("/proc/locks")
    run: Callable[..., subprocess.CompletedProcess[bytes]] = subprocess.run
    connect: Callable[[], http.client.HTTPConnection] = local_connection
    health_timeout: float = 5


def read_file(path: Path) -> bytes:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError("not a regular file")
        data = stream.read(MAX_FILE + 1)
    if len(data) > MAX_FILE:
        raise ValueError("file too large")
    return data


def release_units(sources: Sources) -> list[dict[str, str]] | None:
    try:
        result = sources.run(
            ["/usr/bin/systemctl", "show", "--no-pager", "--property=Id,ActiveState,SubState,Result",
             "raspi-standard-release-*"],
            env={"LC_ALL": "C"}, stdin=subprocess.DEVNULL, capture_output=True, timeout=5)
        if result.returncode != 0:
            return None
        units = []
        for block in result.stdout.decode("ascii").split("\n\n"):
            if not block.strip():
                continue
            unit = dict(line.split("=", 1) for line in block.strip().split("\n"))
            match = UNIT_ID.fullmatch(unit["Id"])
            if not match or not all(unit[key] for key in ("ActiveState", "SubState", "Result")):
                return None
            units.append({**unit, "runId": match[1]})
        return units
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        return None


def lock_held(sources: Sources) -> bool | None:
    # flock を試すと、一瞬の取得でも同時に始まる反映が失敗する。カーネルの一覧を読むだけにする。
    try:
        info = os.lstat(sources.lock)
        if not stat.S_ISREG(info.st_mode):
            return None
        target = (os.major(info.st_dev), os.minor(info.st_dev), info.st_ino)
        for line in read_file(sources.lock_table).decode("ascii").splitlines():
            fields = [field for field in line.split() if field != "->"]
            if fields[1] == "FLOCK":
                major, minor, inode = fields[5].split(":")
                if (int(major, 16), int(minor, 16), int(inode)) == target:
                    return True
        return False
    except (OSError, ValueError, IndexError):
        return None


def is_running(unit: dict[str, str]) -> bool:
    return (unit["ActiveState"], unit["SubState"]) not in FINISHED


def last_retained_run(units: list[dict[str, str]] | None) -> dict[str, str] | None:
    # --detach なしで成功した反映の単位は残らないので、最後の反映とは限らない。
    if not units:
        return None
    unit = max(units, key=lambda item: item["runId"])
    if is_running(unit):
        state = "running"
    elif (unit["ActiveState"], unit["SubState"], unit["Result"]) == ("active", "exited", "success"):
        state = "succeeded"
    elif unit["ActiveState"] == "failed" or unit["Result"] != "success":
        state = "failed"
    else:
        state = "unknown"
    return {"runId": unit["runId"], "state": state}


def sha_or_none(value: object) -> str | None:
    return value if isinstance(value, str) and re.fullmatch(SHA_PATTERN, value) else None


def image_sha(sources: Sources) -> str | None:
    # 元の記録は root だけが読める。sudo で許すのは、版の SHA だけを返すこの1つのプログラム。
    try:
        result = sources.run(IMAGE_SHA_COMMAND, env={"LC_ALL": "C"}, stdin=subprocess.DEVNULL,
                             capture_output=True, timeout=5)
        return sha_or_none(result.stdout.decode("ascii").removesuffix("\n")) if result.returncode == 0 else None
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def health(sources: Sources) -> str:
    result: list[str] = []

    def probe() -> None:
        try:
            connection = sources.connect()
            try:
                connection.request("GET", "/api/system/health", headers={"Accept": "application/json"})
                response = connection.getresponse()
                body = response.read(MAX_FILE + 1)
                if response.status == 200 and len(body) <= MAX_FILE:
                    data = json.loads(body)
                    if data["status"] == "ok" and data["checks"]["database"]["status"] == "ok":
                        result.append("ok")
            finally:
                connection.close()
        except Exception:
            pass  # どんな失敗も ng。例外の文は外へ出さない。

    # ソケットの timeout は操作ごとなので、全体の時間はスレッドの待ちで切る。
    thread = threading.Thread(target=probe, daemon=True)
    thread.start()
    thread.join(sources.health_timeout)
    return "ok" if result else "ng"


def collect_status(sources: Sources) -> dict[str, object]:
    units = release_units(sources)
    active = None if units is None else any(map(is_running, units))
    locked = lock_held(sources)
    deploying = True if active or locked else (False if active is False and locked is False else None)
    return {"schemaVersion": 1, "observedAt": datetime.now(timezone.utc).strftime(TIMESTAMP_FORMAT),
            "deploying": deploying, "imageSha": image_sha(sources),
            "lastRetainedRun": last_retained_run(units), "health": health(sources)}


def read_request(fd: int, timeout: float) -> bytes:
    deadline = time.monotonic() + timeout
    data = b""
    while len(data) <= MAX_REQUEST:
        remaining = deadline - time.monotonic()
        if remaining <= 0 or not select.select([fd], [], [], remaining)[0]:
            raise Refused("request_timeout")
        chunk = os.read(fd, MAX_REQUEST + 1 - len(data))
        if not chunk:
            return data
        data += chunk
    raise Refused("request_too_large")


def unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("duplicate key")
    return result


def check_request(data: bytes, release: bool = False) -> str | None:
    """Return the SHA of an allowed ``start`` request, or None for ``status``."""
    try:
        request = json.loads(data.decode("utf-8"), object_pairs_hook=unique_object)
    except (ValueError, RecursionError):
        raise Refused("invalid_request") from None
    keys = {"schemaVersion", "command"}
    if release and isinstance(request, dict) and request.get("command") == "start":
        keys = keys | {"sha"}
    if not isinstance(request, dict) or set(request) != keys:
        raise Refused("invalid_request")
    if type(request["schemaVersion"]) is not int or request["schemaVersion"] != 1:
        raise Refused("unsupported_version")
    if "sha" in keys:
        if sha_or_none(request["sha"]) is None:
            raise Refused("invalid_request")
        return request["sha"]
    if request["command"] != "status":
        raise Refused("command_not_allowed")
    return None


def start_release(sources: Sources, sha: str) -> tuple[int, dict[str, object]]:
    # 返事が読めない時は、始まったかどうか分からない。決まった形のほかは client へ渡さない。
    try:
        result = sources.run(START_COMMAND, env={"LC_ALL": "C"}, input=json.dumps({"sha": sha}).encode(),
                             capture_output=True, timeout=START_TIMEOUT)
        reply = json.loads(result.stdout)
        if (result.returncode == 0 and set(reply) == {"schemaVersion", "started", "runId"}
                and reply["started"] is True and re.fullmatch(RUN_ID_PATTERN, reply["runId"])):
            return 0, {"schemaVersion": 1, "started": True, "runId": reply["runId"]}
        if set(reply) == {"schemaVersion", "error"} and reply["error"] in START_ERRORS:
            return 2, {"schemaVersion": 1, "error": reply["error"]}
    except (OSError, ValueError, TypeError, RecursionError, subprocess.SubprocessError):
        pass
    return 2, {"schemaVersion": 1, "error": "start_unknown"}


def main(argv: list[str], environ: Mapping[str, str], sources: Sources = Sources(),
         input_fd: int = 0, input_timeout: float = 10) -> int:
    code = 0
    try:
        # 引数とクライアントの命令文を断ることで、シェル・scp・sftp に使えないようにする。
        if argv not in ([], ["release"]) or environ.get("SSH_ORIGINAL_COMMAND"):
            raise Refused("command_not_allowed")
        sha = check_request(read_request(input_fd, input_timeout), argv == ["release"])
        if sha is None:
            reply = collect_status(sources)
        else:
            code, reply = start_release(sources, sha)
    except Refused as error:
        code, reply = 2, {"schemaVersion": 1, "error": str(error)}
    except BaseException:
        code, reply = 2, {"schemaVersion": 1, "error": "internal_error"}
    print(json.dumps(reply, separators=(",", ":")), flush=True)
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:], os.environ))
