"""run は 1 機能の 1 回ぶん(再生と、自動の 1 かたまり)だけ流して終わる。status は今の様子を出す。
check は指定の版を時間を決めて点検し、合格=0 / 不合格=1 / 流せなかった=2 で終わる。
gate は反映の直前の点検。今の本番の版でも落ちる物を除き、新しい不合格=1 / 流せなかった=2 で終わる。"""

from __future__ import annotations

import argparse
import contextlib
import copy
import fcntl
import json
import os
import random
import re
import shutil
import signal
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Sequence

from . import ledger

JST = timezone(timedelta(hours=9))
# 機能ごとの名前、試験(apps/api からの道)、試験が読む環境変数の接頭辞。機能を足す時はここに足す。
AREAS = {
    "planning-board": ("製番ボード", "src/routes/kiosk/production-schedule/__tests__/"
                       "planning-board-operation-sequences.integration.test.ts", "PLANNING_BOARD_SEQUENCE_"),
    "inspection-drawing": ("検査図面", "src/routes/__tests__/"
                           "inspection-drawing-operation-sequences.integration.test.ts", "INSPECTION_DRAWING_SEQUENCE_"),
    "self-inspection": ("自主検査", "src/routes/__tests__/"
                        "self-inspection-operation-sequences.integration.test.ts", "SELF_INSPECTION_SEQUENCE_"),
    "measurement-sheet": ("検査図面の測定の票", "src/routes/__tests__/"
                          "measurement-sheet-operation-sequences.integration.test.ts", "MEASUREMENT_SHEET_SEQUENCE_"),
    "tool-loan": ("工具の持出・返却", "src/routes/__tests__/"
                  "tool-loan-operation-sequences.integration.test.ts", "TOOL_LOAN_SEQUENCE_"),
    "measuring-instrument": ("計測機器の持出・点検記録", "src/routes/__tests__/"
                             "measuring-instrument-operation-sequences.integration.test.ts",
                             "MEASURING_INSTRUMENT_SEQUENCE_"),
    "rigging": ("吊具の持出・集計", "src/routes/__tests__/"
                "rigging-operation-sequences.integration.test.ts", "RIGGING_SEQUENCE_"),
    "mobile-placement": ("配膳", "src/routes/__tests__/"
                         "mobile-placement-operation-sequences.integration.test.ts", "MOBILE_PLACEMENT_SEQUENCE_"),
    "stocktake": ("棚卸", "src/routes/__tests__/"
                  "stocktake-operation-sequences.integration.test.ts", "STOCKTAKE_SEQUENCE_"),
    "item-inventory": ("在庫", "src/routes/__tests__/"
                       "item-inventory-operation-sequences.integration.test.ts", "ITEM_INVENTORY_SEQUENCE_"),
    "jig-placement": ("パレット配置", "src/routes/__tests__/"
                      "jig-placement-operation-sequences.integration.test.ts", "JIG_PLACEMENT_SEQUENCE_"),
    "pallet-tracking": ("パレット追跡", "src/routes/__tests__/"
                        "pallet-tracking-operation-sequences.integration.test.ts", "PALLET_TRACKING_SEQUENCE_"),
    "assembly": ("組立", "src/routes/__tests__/"
                 "assembly-operation-sequences.integration.test.ts", "ASSEMBLY_SEQUENCE_"),
    "manual-order": ("順位ボード・手動順番", "src/routes/__tests__/"
                     "manual-order-operation-sequences.integration.test.ts", "MANUAL_ORDER_SEQUENCE_"),
    "part-measurement": ("部品測定", "src/routes/__tests__/"
                         "part-measurement-operation-sequences.integration.test.ts", "PART_MEASUREMENT_SEQUENCE_"),
    "torque-wrench": ("トルクレンチ", "src/routes/__tests__/"
                      "torque-wrench-operation-sequences.integration.test.ts", "TORQUE_WRENCH_SEQUENCE_"),
    "procedure-board": ("手順づくり", "src/routes/__tests__/"
                        "procedure-board-operation-sequences.integration.test.ts", "PROCEDURE_BOARD_SEQUENCE_"),
    "tag-desk": ("タグ管理", "src/routes/__tests__/"
        "tag-desk-operation-sequences.integration.test.ts", "TAG_DESK_SEQUENCE_"),
    "machines": ("加工機", "src/routes/__tests__/"
        "machines-operation-sequences.integration.test.ts", "MACHINES_SEQUENCE_"),
    "machine-signal": ("設備稼働", "src/routes/__tests__/"
        "machine-signal-operation-sequences.integration.test.ts", "MACHINE_SIGNAL_SEQUENCE_"),
    "production-schedule": ("生産スケジュール", "src/routes/__tests__/"
        "production-schedule-operation-sequences.integration.test.ts", "PRODUCTION_SCHEDULE_SEQUENCE_"),
    "due-management": ("納期管理", "src/routes/__tests__/"
        "due-management-operation-sequences.integration.test.ts", "DUE_MANAGEMENT_SEQUENCE_"),
    "load-balancing": ("負荷調整", "src/routes/__tests__/"
        "load-balancing-operation-sequences.integration.test.ts", "LOAD_BALANCING_SEQUENCE_"),
    "progress-overview": ("進捗一覧", "src/routes/__tests__/"
        "progress-overview-operation-sequences.integration.test.ts", "PROGRESS_OVERVIEW_SEQUENCE_"),
    "haizen-record": ("配膳の場所", "src/routes/__tests__/"
        "haizen-record-operation-sequences.integration.test.ts", "HAIZEN_RECORD_SEQUENCE_"),
    "kiosk-document": ("要領書", "src/routes/__tests__/"
        "kiosk-document-operation-sequences.integration.test.ts", "KIOSK_DOCUMENT_SEQUENCE_"),
    "signage": ("サイネージ・データボード", "src/routes/__tests__/"
        "signage-operation-sequences.integration.test.ts", "SIGNAGE_SEQUENCE_"),
    "client-portal": ("ポータル・端末管理", "src/routes/__tests__/"
        "client-portal-operation-sequences.integration.test.ts", "CLIENT_PORTAL_SEQUENCE_"),
    "call": ("通話", "src/routes/__tests__/"
        "call-operation-sequences.integration.test.ts", "CALL_SEQUENCE_"),
    "purchase-order-lookup": ("購買照会", "src/routes/__tests__/"
        "purchase-order-lookup-operation-sequences.integration.test.ts", "PURCHASE_LOOKUP_SEQUENCE_"),
    "import-settings": ("CSV取り込み・Gmail設定", "src/routes/__tests__/"
        "import-settings-operation-sequences.integration.test.ts", "IMPORT_SETTINGS_SEQUENCE_"),
    "backup": ("バックアップ", "src/routes/__tests__/"
        "backup-operation-sequences.integration.test.ts", "BACKUP_SEQUENCE_"),
    "auth": ("ログイン・セキュリティ", "src/routes/__tests__/"
        "auth-operation-sequences.integration.test.ts", "AUTH_SEQUENCE_"),
    "ai-camera": ("AI・監視カメラ", "src/routes/__tests__/"
        "ai-camera-operation-sequences.integration.test.ts", "AI_CAMERA_SEQUENCE_"),
    "system-common": ("システム共通", "src/routes/__tests__/"
        "system-common-operation-sequences.integration.test.ts", "SYSTEM_COMMON_SEQUENCE_"),
}
DEFAULT_AREA = "planning-board"
# 包み 1 本の時間の上限(秒)を短くする機能。検査図面は 150 秒流すと、検査の列のメモリの上限で止められる。
TIME_LIMIT_MAX = {"inspection-drawing": 60, "kiosk-document": 20}
SOURCE = Path("~/repo/RaspberryPiSystem_002")
WRAPPERS = 8
LOG_LIMIT = 200
CLONE_TIMEOUT = 1800
LOG_NAME = re.compile(r"^opseq-\d{8}-\d{6}-\d{6}-(random|replay)-[0-9a-f]{7}\.log$")
# pc-kensa は、リポジトリに名前が出る環境変数が付いていると断るので、これだけを渡す。
ENV_KEEP = ("HOME", "PATH", "SHELL", "TMPDIR", "USER", "LOGNAME", "TERM", "TZ", "LANG")


class NotRun(Exception):
    """流せなかった。合格にも不具合にも数えない。"""


def git(repo: Path, *args: str, timeout: int = 600) -> str:
    try:
        done = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:  # 例外の文面には URL が入ることがあるので、そのまま記録しない
        raise NotRun(f"git {args[0]} が時間切れ({timeout // 60}分)") from None
    if done.returncode:
        raise NotRun(f"git {args[0]} が失敗: {done.stderr.strip()[-200:]}")
    return done.stdout


def write_atomic(path: Path, text: str) -> None:
    temp = path.with_name(path.name + ".tmp")
    temp.write_text(text, encoding="utf-8")
    os.replace(temp, path)


def read_records(state: Path) -> list[dict]:
    path = state / "runs.jsonl"
    if not path.exists():
        return []
    records = []
    for line in path.read_text(encoding="utf-8").splitlines():
        try:
            records.append(json.loads(line))
        except ValueError:  # 電源断で書きかけになった行
            continue
    return records


def append_record(state: Path, **values) -> None:
    record = {"time": datetime.now(JST).isoformat(timespec="seconds"), **values}
    with (state / "runs.jsonl").open("a", encoding="utf-8") as stream:
        stream.write(json.dumps(record, ensure_ascii=False) + "\n")


def read_issues(state: Path) -> list[dict]:
    path = state / "issues.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else []


def clone_repo(source: Path, repo: Path) -> None:
    """手元の作業フォルダは部分 clone のことがあるので、origin の URL だけを借りて直接 clone する。"""
    url = git(source, "remote", "get-url", "origin").strip()
    temp = repo.with_name(repo.name + ".tmp")
    if temp.exists():  # 前の回が途中で止まった残り
        shutil.rmtree(temp)
    git(source, "clone", "--quiet", "--no-checkout", url, str(temp.resolve()), timeout=CLONE_TIMEOUT)
    git(temp, "checkout", "--quiet", "--detach")
    temp.rename(repo)


def prepare_repo(state: Path, source: Path) -> Path:
    repo = state / "repo"
    if not repo.exists():
        clone_repo(source, repo)
    for owner in (state, state / "check"):  # 前の回が途中で止められた時の、自分が書いた包み
        remove_wrappers(owner)
    if git(repo, "status", "--porcelain").strip():
        raise NotRun(f"流す専用の clone が汚れている({repo})")
    git(repo, "fetch", "--quiet", "origin")
    return repo


def supports(text: str, area: str) -> bool:
    return f"{AREAS[area][2]}REPLAY" in text and "OPSEQ_RESULT" in text


def supports_sha(repo: Path, sha: str, area: str) -> bool:
    done = subprocess.run(["git", "-C", str(repo), "show", f"{sha}:apps/api/{AREAS[area][1]}"],
                          capture_output=True, text=True)
    return not done.returncode and supports(done.stdout, area)


def remove_wrappers(state: Path) -> None:
    manifest = state / "wrappers.json"
    if not manifest.exists():
        return
    for name in json.loads(manifest.read_text(encoding="utf-8")):
        Path(name).unlink(missing_ok=True)
    manifest.unlink()


def write_wrappers(state: Path, repo: Path, variables: list[dict[str, str]], area: str) -> list[str]:
    test = Path(AREAS[area][1])
    folder = repo / "apps/api" / test.parent
    names = [f"zz-opseq-{i}.integration.test.ts" for i in range(len(variables))]
    write_atomic(state / "wrappers.json", json.dumps([str(folder / name) for name in names]))
    for name, values in zip(names, variables):
        lines = ["// scripts/operation_sequences が書いて、流した後に消すファイル。"]
        lines += [f"process.env.{AREAS[area][2]}{key} = {json.dumps(value)};" for key, value in values.items()]
        lines.append(f"await import('./{test.stem}.js');")
        (folder / name).write_text("\n".join(lines) + "\n", encoding="utf-8")
    return [f"{test.parent}/{name}" for name in names]


def run_vitest(state: Path, repo: Path, variables: list[dict], kind: str, sha: str, options):
    """包みをまとめて 1 回流す。戻り値は (結果の行, 流せなかった理由, ログ, かかった秒)。"""
    env = {key: os.environ[key] for key in ENV_KEEP if key in os.environ}
    env["HEAVY_RUN_TEST_DB"] = "1"
    (state / "logs").mkdir(exist_ok=True)
    log = state / "logs" / f"opseq-{datetime.now(JST):%Y%m%d-%H%M%S-%f}-{kind}-{sha[:7]}.log"
    started, reason, timeout = time.monotonic(), None, options.chunk_timeout
    try:
        paths = write_wrappers(state, repo, variables, options.area)
        command = ["pnpm", "exec", "vitest", "run", *paths, "--fileParallelism=true", f"--maxWorkers={WRAPPERS}"]
        with log.open("wb") as stream:
            process = subprocess.Popen(command, cwd=repo / "apps/api", env=env, stdout=stream,
                                       stderr=subprocess.STDOUT, start_new_session=True)
            try:
                code = process.wait(timeout=timeout)
            except BaseException as error:  # 時間切れと中断。自分が起こした組だけを止める
                os.killpg(process.pid, signal.SIGTERM)
                try:
                    process.wait(timeout=30)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.wait()
                if not isinstance(error, subprocess.TimeoutExpired):
                    raise
                code, reason = None, f"時間切れ({timeout // 60}分)"
    finally:
        remove_wrappers(state)
    rows = [] if code == 97 else ledger.parse_results(log.read_text(encoding="utf-8", errors="replace"))
    rows = [row for row in rows if row["type"] == kind]
    if code == 97:
        reason = "検査の列で流せない(終了コード97)"
    return rows, reason, log, code, round(time.monotonic() - started)


def keep_log(log: Path, needed: bool) -> None:
    if not needed:
        log.unlink(missing_ok=True)
    mine = sorted(path for path in log.parent.iterdir() if LOG_NAME.match(path.name))
    for old in mine[:-LOG_LIMIT]:
        old.unlink()


def broken_log(code: int | None, reason: str | None, failed: list, log: Path) -> str | None:
    """行の失敗でも流せなかった理由でも説明できない終了(行を出さない試験や afterAll の失敗)。"""
    return log.name if code and not reason and not failed else None


def test_error(rows: list[dict]) -> str | None:
    """試験の決まり以外で落ちた行は、台帳に載せず流せなかった理由にする。"""
    return next((f"{ledger.OUTSIDE_RULES_ERROR}: {row['error'][:200]}" for row in rows if row.get("error")), None)


def replay(state: Path, repo: Path, sha: str, issues: list[dict], options) -> bool:
    groups = [issues[i::WRAPPERS] for i in range(min(WRAPPERS, len(issues)))]
    variables = [
        {"REPLAY": json.dumps([{"id": item["id"], "steps": item["steps"]} for item in group], ensure_ascii=False)}
        for group in groups
    ]
    ids = [item["id"] for item in issues]
    rows, reason, log, code, seconds = run_vitest(state, repo, variables, "replay", sha, options)
    now = datetime.now(JST).isoformat(timespec="seconds")
    # 全体が流せなかったかは、行の出方で見る。1 件ごとのエラーは記録に残して先へ進む。
    stopped = bool(reason) or bool(set(ids) - {row["id"] for row in rows})
    reason = reason or test_error(rows)
    rows = [row for row in rows if not row.get("error")]
    for row in rows:
        ledger.record_replay(issues, row, sha, now)
    missing = len(set(ids) - {row["id"] for row in rows})
    reason = reason or (f"再生の結果が {missing}/{len(ids)}件 出ない" if missing else None)
    failed = [row["id"] for row in rows if not row["ok"]]
    rules = {row["id"]: row.get("rule") for row in rows if not row["ok"]}
    broken = broken_log(code, reason, failed, log)
    write_atomic(state / "issues.json", json.dumps(issues, ensure_ascii=False, indent=1))
    append_record(state, sha=sha, kind="replay", runs=len(rows), ids=ids, failed=failed, rules=rules,
                  passed=[row["id"] for row in rows if row["ok"]], ok=not (failed or reason or broken), broken=broken,
                  missing=missing, reason=reason, seconds=seconds)
    keep_log(log, bool(failed or reason or code))
    return not stopped


def collect_failure(found: list[dict], failure: dict, _seed: int, _sha: str, _now: str) -> None:
    """gate 用。台帳のようにまとめず、決まりと手順が同じ物だけを1件にする。"""
    item = {"rule": failure["rule"], "steps": failure["steps"]}
    if item not in found:
        found.append(item)


def chunk(state: Path, repo: Path, sha: str, issues: list[dict], records: list[dict], options,
          record_failure=ledger.record_failure) -> None:
    used = {seed for record in records for seed in record.get("seeds", [])}
    seeds: list[int] = []
    while len(seeds) < WRAPPERS:
        seed = random.SystemRandom().randrange(1, 2**31)
        if seed not in used and seed not in seeds:
            seeds.append(seed)
    limit = min(options.time_limit, TIME_LIMIT_MAX.get(options.area, options.time_limit))
    variables = [{"SEED": str(seed), "RUNS": "1000000", "TIME_LIMIT_MS": str(limit * 1000)} for seed in seeds]
    rows, reason, log, code, seconds = run_vitest(state, repo, variables, "random", sha, options)
    rows = [row for row in rows if row["seed"] in seeds]
    now = datetime.now(JST).isoformat(timespec="seconds")
    failures = [row for row in rows if row["failure"]]
    for row in failures:
        record_failure(issues, row["failure"], row["seed"], sha, now)
    missing = WRAPPERS - len({row["seed"] for row in rows})
    reason = reason or test_error(rows) or (f"結果の行が {missing}/{WRAPPERS}本 出ない" if missing else None)
    commands: dict[str, int] = {}
    for row in rows:
        for name, count in row["commands"].items():
            commands[name] = commands.get(name, 0) + count
    broken = broken_log(code, reason, failures, log)
    write_atomic(state / "issues.json", json.dumps(issues, ensure_ascii=False, indent=1))
    append_record(state, sha=sha, kind="random", seeds=seeds, runs=sum(row["runs"] for row in rows),
                  saves=sum(row["saves"] for row in rows), commands=commands, ok=not (failures or reason or broken), broken=broken,
                  failures=len(failures), missing=missing, reason=reason, seconds=seconds)
    keep_log(log, bool(failures or reason or code))


def area_state(state: Path, area: str) -> Path:
    return state if area == DEFAULT_AREA else state / area  # 機能ごとに台帳を分ける


def run(state: Path, options) -> None:
    label, sha = AREAS[options.area][0], ""
    try:
        repo = prepare_repo(state, (options.source or SOURCE).expanduser())
        sha = git(repo, "rev-parse", "--verify", f"{options.ref}^{{commit}}").strip()
        if not supports_sha(repo, sha, options.area):
            write_atomic(state / "latest.txt",
                         f"{datetime.now(JST):%m/%d %H:%M} {label}: main にまだ試験が無い({sha[:7]})。\n")
            return
        git(repo, "checkout", "--quiet", "--detach", sha)
        issues = read_issues(state)
        flowed = True
        if ledger.needs_replay(read_records(state), issues, sha):
            flowed = replay(state, repo, sha, issues, options)
        records = read_records(state)
        if flowed and ledger.needs_chunk(records, sha, options.target, datetime.now(JST)):
            chunk(state, repo, sha, issues, records, options)
    except (NotRun, OSError, subprocess.TimeoutExpired) as error:
        append_record(state, sha=sha, kind="none", runs=0, ok=False, reason=str(error), seconds=0)
    line = ledger.summary_line(read_records(state), read_issues(state), sha or "不明", options.target,
                               datetime.now(JST), label)
    write_atomic(state / "latest.txt", line + "\n")


def run_next(state: Path, options) -> None:
    """--area の無い run。記録の無い機能、次に最後の記録が古い機能の順に当たり、1 機能だけ流して終わる。
    流す物が無い機能(記録が増えない)と、他で流している機能は、次の機能へ回す。"""
    def last(area: str) -> str:
        records = read_records(area_state(state, area))
        return records[-1]["time"] if records else ""

    for area in sorted(AREAS, key=last):  # 同じ時刻なら AREAS の順
        own = area_state(state, area)
        own.mkdir(parents=True, exist_ok=True)
        with (own / "lock").open("w") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                continue
            before = len(read_records(own))
            one = copy.copy(options)
            one.area = area
            run(own, one)
            if len(read_records(own)) > before:
                return


def random_until(own: Path, repo: Path, sha: str, issues: list[dict], history: list[dict], options, deadline,
                 record_failure=ledger.record_failure) -> None:
    """deadline までランダムに流す。流し直しで時間を使い切っていても、1 かたまりは流す。"""
    options = copy.copy(options)
    limit = options.time_limit
    while True:
        options.time_limit = int(max(20, min(limit, deadline - time.monotonic() - 40)))
        chunk(own, repo, sha, issues, history + read_records(own), options, record_failure)
        # 結果が出ない回を繰り返しても意味が無いので止める。
        if read_records(own)[-1]["reason"] or deadline - time.monotonic() < 60:
            break


def test_files(repo: Path, sha: str, area: str) -> list[str]:
    """その版の試験と、試験が読み込む試験用の補助ファイル(__tests__/ と src/test/ の下)。"""
    found = [f"apps/api/{AREAS[area][1]}"]
    for path in found:  # 見つけた物を後ろに足しながら、順にたどる
        for spec in re.findall(r"(?:\bfrom|\bimport\()\s*'(\.{1,2}/[^']+)\.js'", git(repo, "show", f"{sha}:{path}")):
            child = os.path.normpath(os.path.join(os.path.dirname(path), spec)) + ".ts"
            if child not in found and ("/__tests__/" in child or "/src/test/" in child):
                found.append(child)
    return found


def restore_carried(gate_state: Path, repo: Path) -> None:
    """持ち込んだ試験ファイルを、clone の版の中身に戻す(無かった物は消す)。"""
    manifest = gate_state / "carried.json"
    if not manifest.exists():
        return
    paths = json.loads(manifest.read_text(encoding="utf-8"))
    tracked = git(repo, "ls-files", "--", *paths).splitlines()
    for path in set(paths) - set(tracked):
        (repo / path).unlink(missing_ok=True)
    if tracked:
        git(repo, "checkout", "--quiet", "--", *tracked)
    manifest.unlink()


@contextlib.contextmanager
def carried(gate_state: Path, repo: Path, sha: str, paths: list[str]):
    """今の clone に、sha の版の試験ファイルを一時的に置く。"""
    write_atomic(gate_state / "carried.json", json.dumps(paths))
    try:
        for path in paths:
            (repo / path).parent.mkdir(parents=True, exist_ok=True)
            (repo / path).write_text(git(repo, "show", f"{sha}:{path}"), encoding="utf-8")
        yield
    finally:
        restore_carried(gate_state, repo)


def gate_area(gate_state: Path, own: Path, long_term: Path, repo: Path, sha: str, base: str, options, deadline):
    """1 機能ぶん。戻り値は (不合格か, 流せなかった理由, 出力の行)。長期の台帳と記録は読むだけ。"""
    own.mkdir(parents=True)
    git(repo, "checkout", "--quiet", "--detach", sha)
    known = read_issues(long_term)
    suspects = []
    if known:
        replay(own, repo, sha, copy.deepcopy(known), options)
        record = read_records(own)[-1]
        suspects = [{"rule": record["rules"].get(issue["id"]) or issue["rule"], "steps": issue["steps"],
                     "name": issue["id"]} for issue in known if issue["id"] in record["failed"]]
    found: list[dict] = []  # 長期の台帳と混ぜず、今回落ちた手順をそのまま持つ
    random_until(own, repo, sha, found, read_records(long_term), options, deadline,
                 collect_failure)
    suspects += [{"rule": issue["rule"], "steps": issue["steps"], "name": "今回"} for issue in found]
    records = read_records(own)
    broken = [record["broken"] for record in records if record.get("broken")]
    reasons = [record["reason"] for record in records if record.get("reason")]

    new, old, unknown = [], [], []
    if suspects:
        issues = [{"id": f"G-{n}", "state": "open", "lastSha": sha, "steps": item["steps"], "rule": item["rule"]}
                  for n, item in enumerate(suspects, 1)]
        before = own / "base"
        before.mkdir()
        files = test_files(repo, sha, options.area)
        git(repo, "checkout", "--quiet", "--detach", base)
        with carried(gate_state, repo, sha, files):
            replay(before, repo, base, copy.deepcopy(issues), options)
        record = read_records(before)[-1]
        for item, issue in zip(suspects, issues):
            title = re.search(r"\[([^\]]+)\]", item["rule"])
            text = f"{item['name']}「{title[1] if title else item['rule']}」"
            steps = f"手順={json.dumps(item['steps'], ensure_ascii=False)}"
            if issue["id"] in record["passed"]:
                new.append(f"  新しい不合格: {text} 本番の版では通る。{steps}")
            elif issue["id"] not in record["failed"]:
                unknown.append(f"  比べられない: {text} 本番の版で流せない。{steps}")
            elif record["rules"][issue["id"]] == item["rule"]:
                old.append(text)
            else:
                new.append(f"  新しい不合格: {text} 本番の版では別の決まりで落ちる。{steps}")
        if unknown:
            why = record["reason"] or "結果が出ない"
            reasons.append(f"本番の版で比べられない物が {len(unknown)}件({why}。ログ: {before / 'logs'})")

    runs = sum(record["runs"] for record in records if record["kind"] == "random")
    again = sum(record["runs"] for record in records if record["kind"] == "replay")
    bad = bool(new or broken)
    verdict = "不合格" if bad else f"流せなかった({reasons[0]})" if reasons else "合格"
    line = f"{AREAS[options.area][0]}: {verdict}。{runs:,}通り、台帳の流し直し {again}件、新しい不合格 {len(new)}件"
    if old:
        line += f"、前からの不具合 {len(old)}件({'、'.join(old)})"
    if broken:
        line += f"、行に出ない試験の失敗 {len(broken)}回(ログ: {own / 'logs' / broken[0]})"
    return bad, reasons[0] if reasons else None, [line, *new, *unknown]


def gate(state: Path, options) -> int:
    """反映する版を点検し、今の本番の版には無い不合格があれば 1。流す clone と記録は state/gate の中。"""
    gate_state = state / "gate"
    started = time.monotonic()
    areas = [options.area] if options.area else list(AREAS)
    bad, reasons, checked = False, [], 0
    try:
        repo = gate_state / "repo"
        if repo.exists():  # 前の回が強制的に止められた残り
            restore_carried(gate_state, repo)
        for pattern in ("2*/*/wrappers.json", "2*/*/base/wrappers.json"):
            for manifest in gate_state.glob(pattern):
                remove_wrappers(manifest.parent)
        repo = prepare_repo(gate_state, SOURCE.expanduser())
        sha = git(repo, "rev-parse", "--verify", f"{options.ref}^{{commit}}").strip()
        base = git(repo, "rev-parse", "--verify", f"{options.base}^{{commit}}").strip()
        folder = gate_state / f"{datetime.now(JST):%Y%m%d-%H%M%S-%f}"
        print(f"反映の直前の点検: 反映する版 {sha[:7]}、本番の版 {base[:7]}、記録 {folder}", flush=True)
        present = [area for area in areas if supports_sha(repo, sha, area)]
        for area in areas:
            if area not in present:
                print(f"{AREAS[area][0]}: 飛ばした。反映する版に試験が無い", flush=True)
        for index, area in enumerate(present):
            one = copy.copy(options)
            one.area = area
            now = time.monotonic()
            deadline = now + (options.minutes * 60 - (now - started)) / (len(present) - index)
            long_term = area_state(state, area)
            try:
                failed, reason, lines = gate_area(gate_state, folder / area, long_term, repo, sha, base, one, deadline)
            except (NotRun, OSError, subprocess.TimeoutExpired) as error:
                failed, reason, lines = False, str(error), [f"{AREAS[area][0]}: 流せなかった({error})"]
            bad, checked = bad or failed, checked + 1
            reasons += [reason] if reason else []
            print("\n".join(lines), flush=True)
        if not checked:
            reasons.append("反映する版に、点検できる試験が無い")
    except (NotRun, OSError, subprocess.TimeoutExpired) as error:
        reasons.append(str(error))
    verdict, code = (("不合格(反映を止める)", 1) if bad else
                     (f"流せなかった(反映を止める。{reasons[0]})", 2) if reasons else ("合格", 0))
    print(f"判定: {verdict}。{round((time.monotonic() - started) / 60, 1)}分")
    return code


def check(state: Path, options) -> int:
    """指定の版を options.minutes 分ほど点検する。長期の台帳と記録は読むだけで、書くのは check/ の中。"""
    own = state / "check"
    own.mkdir(exist_ok=True)
    started, before, sha, note = time.monotonic(), len(read_records(own)), "", ""
    label = f"{AREAS[options.area][0]} 版の点検"
    issues = read_issues(state)
    seen = {issue["id"]: issue["lastSeen"] for issue in issues}
    try:
        if options.ref:
            repo = prepare_repo(state, SOURCE.expanduser())
            sha = git(repo, "rev-parse", "--verify", f"{options.ref}^{{commit}}").strip()
            if not supports_sha(repo, sha, options.area):
                raise NotRun(f"この版に試験が無い({sha[:7]})")
            git(repo, "checkout", "--quiet", "--detach", sha)
        else:
            repo = Path(git(options.source.expanduser(), "rev-parse", "--show-toplevel").strip())
            sha = git(repo, "rev-parse", "HEAD").strip()
            remove_wrappers(own)
            test = repo / "apps/api" / AREAS[options.area][1]
            if not test.exists() or not supports(test.read_text(encoding="utf-8"), options.area):
                raise NotRun(f"このフォルダに試験が無い({repo})")
            note = "+未コミットの変更" if git(repo, "status", "--porcelain").strip() else ""
        if issues:
            replay(own, repo, sha, issues, options)
        random_until(own, repo, sha, issues, read_records(state), options, started + options.minutes * 60)
    except (NotRun, OSError, subprocess.TimeoutExpired) as error:
        append_record(own, sha=sha, kind="none", runs=0, ok=False, reason=str(error), seconds=0)
    records = read_records(own)[before:]
    broken = [record["broken"] for record in records if record.get("broken")]
    failed = broken or any(record.get("failed") or record.get("failures") for record in records)
    reasons = [record["reason"] for record in records if record.get("reason")]
    verdict, code = ("不合格", 1) if failed else (f"流せなかった({reasons[0]})", 2) if reasons else ("合格", 0)
    runs = sum(record["runs"] for record in records if record["kind"] == "random")
    again = sum(record["runs"] for record in records if record["kind"] == "replay")
    print(f"{label}: {verdict}。版 {sha[:7] or '不明'}{note} で {runs:,}通り、台帳の流し直し {again}件。")
    if broken:
        print(f"行に出ない試験の失敗が {len(broken)}回。ログ: {own / 'logs' / broken[0]}")
    for issue in issues:
        if issue["lastSeen"] != seen.get(issue["id"]):
            known = "台帳にある物" if issue["id"] in seen else "今回の新しい物"
            print(f"{ledger.describe_issue(issue)}({known}) 手順={json.dumps(issue['steps'], ensure_ascii=False)}")
    return code


def status(state: Path, label: str = "", with_issues: bool = True) -> None:
    latest = state / "latest.txt"
    empty = f"{label}: まだ一度も流していない。" if label else "まだ一度も流していない。"
    # 流せなかった理由には改行が入るので、1 機能 1 行にして出す。
    print(" ".join(latest.read_text(encoding="utf-8").split()) if latest.exists() else empty)
    if not with_issues:
        return
    for issue in read_issues(state):
        if issue["state"] == "open":
            steps = json.dumps(issue["steps"], ensure_ascii=False)
            print(f"{ledger.describe_issue(issue)} 種={issue['seed']} 手順={steps}")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="operation-sequences", description=__doc__)
    parser.add_argument("command", choices=["run", "status", "check", "gate", "features"])
    parser.add_argument("--state-dir", type=Path, default=Path("~/.local/state/operation-sequences"))
    parser.add_argument("--area", choices=sorted(AREAS), help="点検する機能(省略時: run は順番に 1 機能、check は製番ボード、status と gate は全部)")
    parser.add_argument("--source", type=Path, help="run: origin の URL を読む元。check: この作業フォルダの今の中身を点検する")
    parser.add_argument("--ref", help="run: 流し続ける版(既定 origin/main)。check: この版を点検する。gate: 反映する版")
    parser.add_argument("--base", help="gate: 今の本番の版")
    parser.add_argument("--minutes", type=int, help="check と gate にかける時間(分)")
    parser.add_argument("--target", type=int, default=4000, help="SHA ごとの目標の通り数")
    parser.add_argument("--time-limit", type=int, default=150, help="包み 1 本の時間の上限(秒)")
    parser.add_argument("--chunk-timeout", type=int, default=900, help="1 かたまりの時間切れ(秒)")
    parser.add_argument("--markdown", type=Path, help="features: 同じ内容を md でも書き出す")
    return parser


def _stop(signum, _frame):
    raise SystemExit(128 + signum)


def handle_stop_signals() -> None:
    for signum in (signal.SIGTERM, signal.SIGHUP):  # systemctl stop や端末の切断でも包みを消して終わる
        if not (signum == signal.SIGHUP and signal.getsignal(signum) == signal.SIG_IGN):  # nohup
            signal.signal(signum, _stop)


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    options = parser.parse_args(argv)
    if options.command == "check" and (bool(options.source) == bool(options.ref) or not options.minutes):
        parser.error("check には --source か --ref の一方と、--minutes が要る")
    if options.command == "gate" and (options.source or not (options.ref and options.base and options.minutes)):
        parser.error("gate には --ref と --base と --minutes が要る(--source は使えない)")
    if options.command == "features":
        from . import features  # run の写し(~/tools)では使わないので、ここで読む

        return features.report(AREAS, options.markdown)
    state = options.state_dir.expanduser().resolve()
    if options.command == "gate":  # 長期の台帳は読むだけなので、run の回は待たず、gate 同士だけ順番にする
        (state / "gate").mkdir(parents=True, exist_ok=True)
        with (state / "gate" / "lock").open("w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            handle_stop_signals()
            return gate(state, options)
    if options.command == "status" and not options.area:
        for area, (label, *_) in AREAS.items():
            status(area_state(state, area), label, with_issues=False)
        return 0
    if options.command == "run":
        options.ref = options.ref or "origin/main"
        if not options.area:
            handle_stop_signals()
            run_next(state, options)
            return 0
    options.area = options.area or DEFAULT_AREA
    state = area_state(state, options.area)
    if options.command == "status":
        status(state)
        return 0
    state.mkdir(parents=True, exist_ok=True)
    with (state / "lock").open("w") as lock:
        try:  # check は人が待っているので、run の回が終わるのを待つ
            fcntl.flock(lock, fcntl.LOCK_EX | (0 if options.command == "check" else fcntl.LOCK_NB))
        except BlockingIOError:
            return 0
        handle_stop_signals()
        if options.command == "check":
            return check(state, options)
        run(state, options)
    return 0


if __name__ == "__main__":
    sys.exit(main())
