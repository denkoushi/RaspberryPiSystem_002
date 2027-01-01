"""全機能の一覧(features.json)と実際の画面・API・試験を突き合わせ、機能ごとの点検の状態を出す。"""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
LEDGER = Path(__file__).with_name("features.json")
STATES = ("総当たり点検あり", "台本のみ", "点検なし")
KINDS = (("routes", "画面の経路"), ("apis", "API の登録関数"), ("e2e", "e2e の spec"), ("scenarios", "検証場の台本"))
READ_ROUTES = "const [m, app] = process.argv.slice(1); const { readRoutes } = await import(m); console.log(JSON.stringify(readRoutes(app)));"


def load() -> dict:
    return json.loads(LEDGER.read_text(encoding="utf-8"))


def actual(repo: Path = REPO) -> dict[str, set[str]]:
    # 経路の読み取りは検証場の走査を使う。読めない形は向こうが失敗する
    module = (repo / "scripts/verification-site/coverage.mjs").as_uri()
    result = subprocess.run(
        ["node", "--input-type=module", "-e", READ_ROUTES, module, str(repo / "apps/web/src/App.tsx")],
        capture_output=True, text=True,
    )
    if result.returncode:
        raise RuntimeError(f"画面の経路を読めない:\n{result.stderr}")
    apis: set[str] = set()
    for name in ("index.ts", "kiosk.ts"):
        source = (repo / "apps/api/src/routes" / name).read_text(encoding="utf-8")
        apis |= set(re.findall(r"\bregister\w*Routes?\b", source)) - {"registerRoutes"}
    e2e, scenarios = repo / "e2e", repo / "scripts/verification-site/scenarios"
    return {
        "routes": {route["path"] for route in json.loads(result.stdout) if route["kind"] == "screen"},  # 転送や開発用は数えない
        "apis": apis,
        "e2e": {path.relative_to(e2e).as_posix() for path in e2e.rglob("*.spec.ts")},
        "scenarios": {path.name for path in scenarios.glob("*.mjs")},
    }


def problems(data: dict, found: dict[str, set[str]], areas) -> list[str]:
    lines = []
    for key, label in KINDS:
        listed = {item for feature in data["features"] for item in feature[key]} | set(data["excluded"].get(key, {}))
        lines += [f"未割り当ての{label}: {item}" for item in sorted(found[key] - listed)]
        lines += [f"実在しない{label}: {item}" for item in sorted(listed - found[key])]
    lines += [f"実在しない area: {f['area']}" for f in data["features"] if f["area"] and f["area"] not in areas]
    lines += [f"どの機能にも無い area: {area}" for area in sorted(set(areas) - {f["area"] for f in data["features"]})]
    return lines


def state_of(feature: dict) -> str:
    if feature["area"]:
        return STATES[0]
    return STATES[1] if feature["e2e"] or feature["scenarios"] else STATES[2]


def render(data: dict, markdown: bool = False) -> str:
    groups = {state: [f for f in data["features"] if state_of(f) == state] for state in STATES}
    head, bullet = ("## ", "- ") if markdown else ("■ ", "  ")
    lines = ["# 全機能の点検状況", "", "`python3 -m scripts.operation_sequences.cli features --markdown docs/guides/feature-check-status.md` で作る。手で直さない。", ""] if markdown else []
    lines.append(f"機能 {len(data['features'])} 件: " + "、".join(f"{state} {len(groups[state])}" for state in STATES))
    for state, features in groups.items():
        lines += ["", f"{head}{state}({len(features)})"] + ([""] if markdown else [])
        for feature in features:
            detail = f"e2e {len(feature['e2e'])} 本、台本 {len(feature['scenarios'])} 本" if state != STATES[2] else f"画面 {len(feature['routes'])}"
            lines.append(f"{bullet}{feature['name']}({detail})")
    return "\n".join(lines) + "\n"


def report(areas, markdown: Path | None = None) -> int:
    try:
        data = load()
        found = actual()
    except (OSError, RuntimeError, ValueError) as error:
        print(error)
        return 1
    print(render(data), end="")
    lines = problems(data, found, areas)
    if lines:
        print("\n" + "\n".join(lines))
        return 1
    if markdown:
        markdown.write_text(render(data, markdown=True), encoding="utf-8")
    return 0
