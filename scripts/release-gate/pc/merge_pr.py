#!/usr/bin/env python3
"""Check a pull request against the PC merge conditions, and merge it only if all pass.

Anything that cannot be read or understood is a reason to refuse.
"""
from __future__ import annotations

import argparse
import contextlib
import json
import re
import subprocess
import sys
from collections.abc import Callable, Sequence
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
# 文書の判定は CI の分類と同じものを使う。
sys.path.append(str(ROOT / "scripts/ci"))

import merge_hold
from classify_changes import is_document_path
from read_pi5_status import READ_TIMEOUT, SHA_PATTERN, matches, unique_object, valid_status

REPOSITORY = "denkoushi/RaspberryPiSystem_002"
STATUS_PATH = Path("/var/lib/pi5-watch/status.json")
MAX_AGE = timedelta(seconds=120)
CLOCK_SLACK = timedelta(seconds=5)
# readAt は取得の後に付くので、取得の最長時間を足して、印を外す前に読み始めた状態を除く。
HOLD_SETTLE = timedelta(seconds=READ_TIMEOUT)
REQUIRED_CHECKS = ("ci-required", "torque-release-required", "codeql", "deploy-impact", "gitleaks")
PASSING = ("success", "skipped", "neutral")
REVIEW = "claude-review"
REVIEW_PASSED = ("指摘なし", "重要な指摘なし")
PR_FIELDS = "state,isDraft,baseRefName,isCrossRepository,mergeStateStatus,headRefOid,changedFiles"

Runner = Callable[[Sequence[str]], str]


def run_command(argv: Sequence[str]) -> str:
    return subprocess.run(argv, cwd=ROOT, check=True, capture_output=True, text=True,
                          stdin=subprocess.DEVNULL, timeout=120).stdout


def pages(run: Runner, path: str, key: str | None = None) -> list[dict]:
    items: list[dict] = []
    for page in range(1, 101):
        reply = json.loads(run(["gh", "api", f"repos/{REPOSITORY}/{path}?per_page=100&page={page}"]))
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


def changed_paths(run: Runner, number: int, expected: int) -> list[str]:
    files = pages(run, f"pulls/{number}/files")
    if not files or len(files) != expected:
        raise ValueError("incomplete file list")
    # 名前の変更は古い名前も対象にする。
    return [name for item in files for name in (item["filename"], item.get("previous_filename")) if name is not None]


def check_results(run: Runner, sha: str, documents_only: bool) -> list[str]:
    runs = latest(pages(run, f"commits/{sha}/check-runs", "check_runs"),
                  lambda item: (item["app"]["slug"], item["name"]))
    statuses = latest(pages(run, f"commits/{sha}/statuses"), lambda item: item["context"])
    results = [(item["name"], item["conclusion"] if item["status"] == "completed" else item["status"])
               for item in runs]
    results += [(item["context"], item["state"]) for item in statuses]
    reasons = [f"検査が合格でない: {name} ({result})" for name, result in results if result not in PASSING]
    for required in REQUIRED_CHECKS:
        found = [result for name, result in results if name == required]
        if not found or any(result != "success" for result in found):
            reasons.append(f"必須の検査が success でない: {required}")
    review = next((item for item in statuses if item["context"] == REVIEW), None)
    if review is None:
        if not documents_only:
            reasons.append(f"{REVIEW} が無い")
    elif review["state"] != "success":
        reasons.append(f"{REVIEW} が success でない ({review['state']})")
    elif not documents_only:
        description = review["description"] or ""
        if not description.startswith(REVIEW_PASSED) or "省略" in description:
            reasons.append(f"{REVIEW} の説明が合格でない: {description}")
    return reasons


def read_before_clear(hold: dict[str, object], read_at: datetime) -> bool:
    """True if a status read at read_at cannot show what happened under a hold that has ended."""
    return read_at <= hold["clearedAt"] + HOLD_SETTLE


def pi5_reasons(status_path: Path, hold_path: Path, now: datetime) -> tuple[list[str], str | None]:
    """Conditions on the Pi5 status and the release hold; also returns the production SHA."""
    reasons: list[str] = []
    image_sha = read_at = None
    try:
        value = json.loads(status_path.read_text(encoding="utf-8"), object_pairs_hook=unique_object)
        if value["schemaVersion"] != 1 or value["ok"] is not True or not valid_status(value["status"]):
            raise ValueError("bad status")
        read_at = merge_hold.parse_time(value["readAt"])
        status = value["status"]
        if not -CLOCK_SLACK <= now - read_at <= MAX_AGE:
            reasons.append(f"Pi5 の状態が古いか未来の時刻 (readAt {value['readAt']})")
        if status["deploying"] is not False:
            reasons.append("Pi5 が反映中か、反映中かどうか分からない")
        if matches(SHA_PATTERN, status["imageSha"]):
            image_sha = status["imageSha"]
        else:
            reasons.append("本番の版が分からない (imageSha)")
    except (OSError, ValueError, KeyError, TypeError, RecursionError):
        reasons.append("Pi5 の状態が読めないか、ok でない")
    for path, label in ((hold_path, ""), (merge_hold.run_path(hold_path), "PC の反映: ")):
        hold = merge_hold.read(path)
        if hold and hold["held"]:
            reasons.append(label + merge_hold.describe(hold, now))
        elif hold and read_at and read_before_clear(hold, read_at):
            reasons.append(label + "Pi5 の状態が、反映の準備中の印を外した時刻より後でない")
    return reasons, image_sha


def pending_release(run: Runner, image_sha: str) -> list[str]:
    run(["git", "fetch", "origin", "main"])
    names = run(["git", "diff", "--name-only", "--no-renames", "-z", image_sha, "origin/main", "--"])
    waiting = [name for name in names.split("\0") if name and not is_document_path(name)]
    return [f"文書だけの PR だが、main に反映待ちの変更がある ({len(waiting)} 件。例 {waiting[0]})"] if waiting else []


def evaluate(number: int, run: Runner, status_path: Path, hold_path: Path,
             now: datetime) -> tuple[list[str], str | None]:
    reasons: list[str] = []
    sha = None
    documents_only = False
    unreadable = (OSError, ValueError, KeyError, TypeError, RecursionError, subprocess.SubprocessError)
    local, image_sha = pi5_reasons(status_path, hold_path, now)
    try:
        pr = json.loads(run(["gh", "pr", "view", str(number), "--repo", REPOSITORY, "--json", PR_FIELDS]))
        if pr["state"] != "OPEN":
            reasons.append(f"PR が open でない ({pr['state']})")
        if pr["isDraft"] is not False:
            reasons.append("PR が draft")
        if pr["baseRefName"] != "main":
            reasons.append(f"base が main でない ({pr['baseRefName']})")
        if pr["isCrossRepository"] is not False:
            reasons.append("fork の PR")
        if pr["mergeStateStatus"] != "CLEAN":
            reasons.append(f"mergeStateStatus が CLEAN でない ({pr['mergeStateStatus']})")
        if not matches(SHA_PATTERN, pr["headRefOid"]):
            raise ValueError("bad head")
        sha = pr["headRefOid"]
        expected = pr["changedFiles"]
    except unreadable:
        reasons.append("PR の情報が読めない")
    if sha is not None:
        try:
            paths = changed_paths(run, number, expected)
            documents_only = all(is_document_path(path) for path in paths)
            if any(path.startswith(".github/workflows/") for path in paths):
                reasons.append(".github/workflows/ を変えている")
        except unreadable:
            reasons.append("変えたファイルの一覧が読めないか、取り切れない")
        try:
            reasons += check_results(run, sha, documents_only)
        except unreadable:
            reasons.append("検査の結果が読めない")
    if documents_only and image_sha is not None:
        try:
            reasons += pending_release(run, image_sha)
        except unreadable:
            reasons.append("本番の版と main の差分が調べられない")
    return reasons + local, sha


def refuse(reasons: list[str]) -> int:
    for reason in reasons:
        print(" ".join(reason.split()), file=sys.stderr)
    return 1


def main(argv: list[str], run: Runner = run_command, status_path: Path = STATUS_PATH,
         hold_path: Path | None = None,
         clock: Callable[[], datetime] = lambda: datetime.now(timezone.utc)) -> int:
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("command", choices=("check", "merge"))
    parser.add_argument("number", type=int)
    args = parser.parse_args(argv)
    hold_path = hold_path or merge_hold.default_path()
    # ロックを持つ間、反映の準備中の印は付かない(Mac の set はマージの終了を待つ)。
    # ロックを待つ間に main が進むことがあるので、全部の確かめはロックを取ってから行う。
    lock = merge_hold.locked(hold_path) if args.command == "merge" else contextlib.nullcontext()
    with lock:
        reasons, sha = evaluate(args.number, run, status_path, hold_path, clock())
        if reasons or sha is None:
            return refuse(reasons)
        if args.command == "check":
            print(f"全部の条件を満たす (head {sha})")
            return 0
        # 確かめている間に反映が始まることがあるので、直前にもう一度見る。
        reasons = pi5_reasons(status_path, hold_path, clock())[0]
        if reasons:
            return refuse(reasons)
        try:
            run(["gh", "pr", "merge", str(args.number), "--repo", REPOSITORY,
                 "--squash", "--match-head-commit", sha])
        except (OSError, subprocess.SubprocessError) as error:
            detail = " ".join(str(getattr(error, "stderr", None) or error).split())
            print(f"マージの命令が失敗した。PR の状態を確かめる: {detail}", file=sys.stderr)
            return 1
    print(f"マージした (head {sha})")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
