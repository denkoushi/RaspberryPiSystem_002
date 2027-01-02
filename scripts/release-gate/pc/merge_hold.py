#!/usr/bin/env python3
"""Hold PC merges while a release is prepared. The Mac calls set/clear over SSH.

release.py run keeps its own hold (``--run``), so neither side removes the other's.

``clear`` keeps the file and records when the hold ended, so that merge_pr.py can
reject a Pi5 status read before that. A hold is never removed automatically.
"""
from __future__ import annotations

import argparse
import contextlib
import fcntl
import json
import os
import pwd
import sys
import tempfile
from collections.abc import Iterator
from datetime import datetime, timedelta, timezone
from pathlib import Path

# ファイルの場所を指定して読み込む試験でも、隣の部品を import できるようにする。
sys.path.append(str(Path(__file__).resolve().parent))

from read_pi5_status import TIMESTAMP_FORMAT

STALE_AFTER = timedelta(hours=2)


def default_path() -> Path:
    # HOME で別の場所に差し替えられないように、利用者の登録から求める。
    return Path(pwd.getpwuid(os.getuid()).pw_dir) / ".local/state/pi5-merge-hold.json"


def run_path(path: Path) -> Path:
    """The hold of release.py run, beside the Mac's hold. Guarded by the same lock."""
    return path.with_name(f"{path.stem}-run{path.suffix}")


@contextlib.contextmanager
def locked(path: Path) -> Iterator[None]:
    """Exclusive lock shared by set/clear and the merge command."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(f"{path}.lock", "a") as stream:
        fcntl.flock(stream, fcntl.LOCK_EX)
        yield


def parse_time(value: object) -> datetime:
    if not isinstance(value, str):
        raise ValueError("not a timestamp")
    return datetime.strptime(value, TIMESTAMP_FORMAT).replace(tzinfo=timezone.utc)


def read(path: Path) -> dict[str, object] | None:
    """Return None if no hold was ever set. A broken file counts as held."""
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
        if value["schemaVersion"] != 1 or type(value["held"]) is not bool:
            raise ValueError("unknown shape")
        set_at = parse_time(value["setAt"]) if value["held"] else None
        cleared_at = None if value["clearedAt"] is None else parse_time(value["clearedAt"])
        if not value["held"] and cleared_at is None:
            raise ValueError("cleared without time")
    except FileNotFoundError:
        return None
    except (OSError, ValueError, KeyError, TypeError, RecursionError):
        return {"held": True, "broken": True, "setAt": None, "clearedAt": None}
    return {"held": value["held"], "broken": False, "setAt": set_at, "clearedAt": cleared_at}


def describe(state: dict[str, object], now: datetime) -> str:
    if state["broken"]:
        return "反映の準備中の印のファイルが壊れている(印ありと扱う)"
    set_at = state["setAt"]
    stale = "。2時間を超えている" if now - set_at > STALE_AFTER else ""
    return f"反映の準備中の印がある(付けた時刻 {set_at.strftime(TIMESTAMP_FORMAT)}){stale}"


def write(path: Path, held: bool, now: datetime) -> None:
    previous = read(path)
    stamp = now.strftime(TIMESTAMP_FORMAT)
    cleared_at = previous["clearedAt"] if previous else None
    document = {"schemaVersion": 1, "held": held, "setAt": None,
                "clearedAt": cleared_at.strftime(TIMESTAMP_FORMAT) if cleared_at else None}
    if held:
        # 付け直しでは最初の時刻を残す(2時間の知らせが延びないように)。
        since = previous["setAt"] if previous and previous["held"] else None
        document["setAt"] = since.strftime(TIMESTAMP_FORMAT) if since else stamp
    else:
        document["clearedAt"] = stamp
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(fd, "w") as stream:
            stream.write(json.dumps(document) + "\n")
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


def main(argv: list[str], path: Path | None = None) -> int:
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("command", choices=("set", "clear", "show"))
    parser.add_argument("--run", action="store_true", help="the hold left by release.py run")
    args = parser.parse_args(argv)
    path = path or default_path()
    target = run_path(path) if args.run else path
    if args.command != "show":
        with locked(path):  # 進行中のマージがあれば終わるまで待つ。
            write(target, args.command == "set", datetime.now(timezone.utc))
    now = datetime.now(timezone.utc)
    state = read(target)
    print(describe(state, now) if state and state["held"] else "印はない")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
