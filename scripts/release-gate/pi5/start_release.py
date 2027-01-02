#!/usr/bin/env python3
"""Root helper on Pi5: starts the normal release of the current main tip, or refuses.

The sudoers entry allows exactly this program without arguments. The only input is
``{"sha": ...}`` on stdin, and it can only choose to release the main tip or nothing.
"""
from __future__ import annotations

import fcntl
import importlib.util
import json
import os
import re
import stat
import subprocess
import sys
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path


def sibling(name: str):
    # python -I はプログラムのフォルダを import の対象にしないので、隣の物は場所を指定して読む。
    spec = importlib.util.spec_from_file_location("release_gate_" + name, Path(__file__).with_name(name + ".py"))
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


entry = sibling("release_gate_entry")
image = sibling("read_image_sha")

API = "https://api.github.com/repos/denkoushi/RaspberryPiSystem_002/commits"
# main への push で付く必須の検査。PR だけの2つは、main では無いか skipped になる。
REQUIRED_CHECKS = ("ci-required", "codeql", "gitleaks")
PR_ONLY_CHECKS = ("torque-release-required", "deploy-impact")
PASSING = ("success", "skipped", "neutral")
USER = re.compile(r"[a-z_][a-z0-9_-]{0,30}")
# 先頭を英数字にして、別の指定(-e など)やファイル読み込み(@file)にできないようにする。
LIMIT = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.:,&!*-]{0,200}")
INVENTORY = "infrastructure/ansible/inventory.yml"


def fetch_json(url: str) -> object:
    request = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json",
                                                   "User-Agent": "release-gate"})
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.loads(response.read())


@dataclass(frozen=True)
class Host:
    config: Path = Path("/etc/release-gate/release.json")
    stop: Path = Path("/etc/release-gate/stop")
    guard: Path = Path("/run/release-gate-start.lock")
    log: Path = Path("/var/log/release-gate/start.log")
    retention: Path = image.RETENTION
    owner: int = 0
    sources: entry.Sources = entry.Sources()
    run: Callable[..., subprocess.CompletedProcess[bytes]] = subprocess.run
    fetch: Callable[[str], object] = fetch_json


def require_not_stopped(host: Host) -> None:
    try:
        os.lstat(host.stop)
    except FileNotFoundError:
        return
    except OSError:
        pass
    raise entry.Refused("stopped")


def read_config(host: Host) -> tuple[str, str, str]:
    try:
        info = os.lstat(host.config)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != host.owner or info.st_mode & 0o022:
            raise ValueError("unsafe config")
        value = json.loads(entry.read_file(host.config), object_pairs_hook=entry.unique_object)
        if set(value) != {"limit", "checkout", "user"}:
            raise ValueError("bad keys")
        limit, checkout, user = value["limit"], value["checkout"], value["user"]
        if not (LIMIT.fullmatch(limit) and USER.fullmatch(user) and user != "root"
                and os.path.isabs(checkout) and os.path.isdir(checkout)):
            raise ValueError("bad value")
        return limit, checkout, user
    except (OSError, ValueError, TypeError, RecursionError):
        raise entry.Refused("bad_config") from None


def require_idle(host: Host) -> None:
    units = entry.release_units(host.sources)
    locked = entry.lock_held(host.sources)
    if locked or any(map(entry.is_running, units or [])):
        raise entry.Refused("release_running")
    if units is None or locked is None:
        raise entry.Refused("release_unknown")


def pages(host: Host, path: str, key: str | None = None) -> list[dict]:
    items: list[dict] = []
    for page in range(1, 101):
        reply = host.fetch(f"{API}/{path}?per_page=100&page={page}")
        batch = reply if key is None else reply[key]
        if not isinstance(batch, list):
            raise ValueError("not a list")
        items += batch
        if len(batch) < 100:
            if key is not None and len(items) != reply["total_count"]:
                raise ValueError("incomplete list")
            return items
    raise ValueError("too many pages")


def latest(items: list[dict], key: Callable[[dict], object]) -> list[dict]:
    result: dict[object, dict] = {}
    for item in sorted(items, key=lambda item: item["id"]):
        result[key(item)] = item
    return list(result.values())


def require_checks(host: Host, sha: str) -> None:
    try:
        runs = latest(pages(host, f"{sha}/check-runs", "check_runs"), lambda item: (item["app"]["slug"], item["name"]))
        statuses = latest(pages(host, f"{sha}/statuses"), lambda item: item["context"])
        results = [(item["name"], item["conclusion"] if item["status"] == "completed" else item["status"])
                   for item in runs]
        results += [(item["context"], item["state"]) for item in statuses]
    except Exception:
        raise entry.Refused("checks_unreadable") from None
    for name in REQUIRED_CHECKS:
        found = [result for check, result in results if check == name]
        if not found or any(result != "success" for result in found):
            raise entry.Refused("checks_not_passed")
    if any(check in PR_ONLY_CHECKS and result not in PASSING for check, result in results):
        raise entry.Refused("checks_not_passed")


def as_user(host: Host, user: str, checkout: str, command: list[str], timeout: int,
            **output: object) -> subprocess.CompletedProcess[bytes]:
    environment = {"HOME": f"/home/{user}", "USER": user, "LOGNAME": user, "LANG": "C.UTF-8",
                   "PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"}
    return host.run(["/usr/sbin/runuser", "-u", user, "--", *command], cwd=checkout, env=environment,
                    stdin=subprocess.DEVNULL, timeout=timeout, **output)


def git(host: Host, user: str, checkout: str, *args: str) -> subprocess.CompletedProcess[bytes]:
    return as_user(host, user, checkout, ["/usr/bin/git", *args], 120, capture_output=True)


def launch(host: Host, user: str, checkout: str, limit: str) -> str:
    command = ["/bin/bash", "scripts/update-all-clients.sh", "main", INVENTORY, "--limit", limit, "--detach"]
    host.log.parent.mkdir(mode=0o700, exist_ok=True)
    fd = os.open(host.log, os.O_RDWR | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "a+b") as log:
        start = os.fstat(fd).st_size
        try:
            result = as_user(host, user, checkout, command, 600, stdout=log, stderr=log)
        except subprocess.TimeoutExpired:
            raise entry.Refused("start_unknown") from None
        log.seek(start)
        output = log.read(entry.MAX_FILE)
    run_id = None
    for line in output.splitlines():
        try:
            value = json.loads(line)
            if value["detached"] is True and re.fullmatch(entry.RUN_ID_PATTERN, value["runId"]):
                run_id = value["runId"]
        except (ValueError, KeyError, TypeError, RecursionError):
            continue
    # 実行番号が出た後の失敗は、単位が始まっている可能性がある。
    if result.returncode != 0:
        raise entry.Refused("start_unknown" if run_id else "start_failed")
    if run_id is None:
        raise entry.Refused("start_unknown")
    return run_id


def start(host: Host, sha: str) -> str:
    require_not_stopped(host)
    limit, checkout, user = read_config(host)
    with os.fdopen(os.open(host.guard, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600), "rb") as guard:
        try:
            fcntl.flock(guard, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise entry.Refused("busy") from None
        require_idle(host)
        if git(host, user, checkout, "fetch", "--no-tags", "origin",
               "+refs/heads/main:refs/remotes/origin/main").returncode != 0:
            raise entry.Refused("fetch_failed")
        tip = git(host, user, checkout, "rev-parse", "--verify", "refs/remotes/origin/main")
        if tip.returncode != 0:
            raise entry.Refused("fetch_failed")
        if tip.stdout.strip() != sha.encode():
            raise entry.Refused("not_main_tip")
        require_checks(host, sha)
        current = image.image_sha(host.retention)
        if current is None:
            raise entry.Refused("current_unknown")
        if current == sha or git(host, user, checkout, "merge-base", "--is-ancestor", current, sha).returncode != 0:
            raise entry.Refused("not_forward")
        status = git(host, user, checkout, "status", "--porcelain")
        if status.returncode != 0 or status.stdout:
            raise entry.Refused("dirty_checkout")
        if git(host, user, checkout, "checkout", "--detach", sha).returncode != 0:
            raise entry.Refused("checkout_failed")
        # 検査の問い合わせの間に停止の印が置かれることがある。
        require_not_stopped(host)
        return launch(host, user, checkout, limit)


def main(argv: list[str], host: Host = Host(), input_fd: int = 0, input_timeout: float = 10) -> int:
    code = 0
    try:
        if argv:
            raise entry.Refused("invalid_request")
        try:
            request = json.loads(entry.read_request(input_fd, input_timeout), object_pairs_hook=entry.unique_object)
            if set(request) != {"sha"} or not re.fullmatch(entry.SHA_PATTERN, request["sha"]):
                raise ValueError("bad request")
        except (entry.Refused, ValueError, TypeError, RecursionError):
            raise entry.Refused("invalid_request") from None
        reply = {"schemaVersion": 1, "started": True, "runId": start(host, request["sha"])}
    except entry.Refused as error:
        code, reply = 2, {"schemaVersion": 1, "error": str(error)}
    except BaseException:
        code, reply = 2, {"schemaVersion": 1, "error": "internal_error"}
    print(json.dumps(reply, separators=(",", ":")), flush=True)
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
