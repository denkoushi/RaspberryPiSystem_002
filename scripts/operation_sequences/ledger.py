"""台帳と 1 行の要約の決まり。入出力はしない。"""

from __future__ import annotations

import json
import re
from datetime import datetime, timedelta

RESULT_PREFIX = "OPSEQ_RESULT "
OUTSIDE_RULES_ERROR = "決まり以外のエラー"


def parse_results(output: str) -> list[dict]:
    rows = []
    for line in output.splitlines():
        _, found, body = line.partition(RESULT_PREFIX)
        if not found:
            continue
        try:
            row = json.loads(body)
        except ValueError:
            continue
        if isinstance(row, dict) and row.get("type") in ("random", "replay"):
            rows.append(row)
    return rows


def _kinds(steps: list) -> list[str]:
    return sorted({step[0] for step in steps})


def _number(issue: dict) -> int:
    return int(issue["id"].split("-")[1])


def _reopen(issue: dict) -> None:
    if issue["state"] == "resolved":
        issue.update(state="open", resolvedSha=None, resolvedAt=None, reopened=issue["reopened"] + 1)


def record_failure(issues: list[dict], failure: dict, seed: int, sha: str, now: str) -> dict:
    """自動で作る試験の失敗を台帳へ入れる。issues を書き換える。"""
    rule, steps = failure["rule"], failure["steps"]
    kinds = _kinds(steps)
    same = [
        issue for issue in issues
        if issue["rule"] == rule and (set(issue["kinds"]) <= set(kinds) or set(kinds) <= set(issue["kinds"]))
    ]
    if not same:
        issue = {
            "id": f"OPS-{max(map(_number, issues), default=0) + 1}", "rule": rule, "kinds": kinds, "steps": steps,
            "seed": seed, "message": failure.get("message", ""), "firstSha": sha, "firstSeen": now,
            "lastSha": sha, "lastSeen": now, "count": 1, "state": "open", "resolvedSha": None,
            "resolvedAt": None, "reopened": 0, "flaky": 0,
        }
        issues.append(issue)
        return issue
    issue = min(same, key=_number)
    issue.update(count=issue["count"] + 1, lastSha=sha, lastSeen=now)
    # 解決済みの物の手順は今の版で通るので、また落ちたら長くても新しい手順に替える。
    if issue["state"] == "resolved" or len(steps) < len(issue["steps"]):
        issue.update(steps=steps, seed=seed, message=failure.get("message", ""), kinds=kinds)
    _reopen(issue)
    return issue


def record_replay(issues: list[dict], row: dict, sha: str, now: str) -> None:
    """再生の結果 1 件。流せなかった物は行が無いので、状態は変わらない。"""
    issue = next((item for item in issues if item["id"] == row.get("id")), None)
    if issue is None:
        return
    if not row.get("ok"):
        issue.update(lastSha=sha, lastSeen=now)
        _reopen(issue)
    elif issue["state"] == "open":
        if issue["lastSha"] == sha:
            issue["flaky"] = issue.get("flaky", 0) + 1
        else:
            issue.update(state="resolved", resolvedSha=sha, resolvedAt=now)


def passes(records: list[dict], sha: str) -> int:
    return sum(r.get("runs", 0) for r in records if r["kind"] == "random" and r["sha"] == sha)


def needs_replay(records: list[dict], issues: list[dict], sha: str) -> bool:
    """この SHA で、再生が全件そろって流れたことも、自動の分が数えられたことも無い。"""
    done = any(
        r["sha"] == sha and ((r["kind"] == "replay" and not r["missing"]) or (r["kind"] == "random" and r["runs"]))
        for r in records
    )
    return bool(issues) and not done


def needs_chunk(records: list[dict], sha: str, target: int, now: datetime) -> bool:
    if passes(records, sha) < target:
        return True
    last = max(datetime.fromisoformat(r["time"]) for r in records if r["kind"] == "random" and r["sha"] == sha)
    return now - last >= timedelta(hours=1)


def _path(steps: list) -> str:
    names = [step[0] for step in steps]
    return "→".join(names[:3]) + ("→…" if len(names) > 3 else "")


def describe_issue(issue: dict) -> str:
    title = re.search(r"\[([^\]]+)\]", issue["rule"])
    return f"{issue['id']}「{title[1] if title else issue['rule']}」最短{len(issue['steps'])}手({_path(issue['steps'])})"


def summary_line(records: list[dict], issues: list[dict], sha: str, target: int, now: datetime,
                 label: str = "製番ボード") -> str:
    opened = [issue for issue in issues if issue["state"] == "open"]
    resolved = {issue["id"] for issue in issues if issue["state"] == "resolved"}
    done = passes(records, sha)
    state = ["不具合あり"] if opened else []
    broken = [r["broken"] for r in records if r["sha"] == sha and r.get("broken")]
    if broken:  # 後の回が通っても、同じ版の間は合格と読ませない
        state.append(f"不合格(試験が落ちた。logs/{broken[-1]})")
    if any(r["sha"] == sha and (r.get("reason") or "").startswith(OUTSIDE_RULES_ERROR) for r in records):
        state.append(f"{OUTSIDE_RULES_ERROR}あり")
    if records and records[-1].get("reason"):
        state.append(f"流せなかった({records[-1]['reason']})")
    if done < target:
        state.append(f"点検中 {done:,}/{target:,}通り")
    day = sum(r.get("runs", 0) for r in records
              if r["kind"] == "random" and now - datetime.fromisoformat(r["time"]) <= timedelta(hours=24))
    text = (f"{now.month}/{now.day} {now:%H:%M} {label}: {'。'.join(state) or '合格'}。"
            f"今の main({sha[:7]})で {done:,}通り、直近24時間 {day:,}通り。未解決 {len(opened)}件")
    if opened:
        text += ": " + "、".join(describe_issue(issue) for issue in opened[:3])
        text += f"、ほか{len(opened) - 3}件" if len(opened) > 3 else ""
    if resolved:
        checked = {i for r in records if r["kind"] == "replay" and r["sha"] == sha for i in r.get("passed", [])}
        again = len(resolved & checked)
        text += f"、解決済みの確かめ直し {again}件とも合格" if again == len(resolved) else f"、解決済み {len(resolved)}件"
    return text + "。"
