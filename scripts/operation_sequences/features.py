"""全機能の一覧(features.json)と実際の画面・API・試験を突き合わせ、機能ごとの点検の状態を出す。"""

from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
LEDGER = Path(__file__).with_name("features.json")
STATES = ("総当たり点検あり", "台本のみ", "点検なし")
KINDS = (("routes", "画面の経路"), ("apis", "API の登録関数"), ("e2e", "e2e の spec"), ("scenarios", "検証場の台本"))
READ_ROUTES = "const [m, app] = process.argv.slice(1); const { readRoutes } = await import(m); console.log(JSON.stringify(readRoutes(app)));"


# gate が飛ばしてよい変更。ここにも機能の paths にも無い物は、全機能を流す。
SKIP = re.compile(r"^(docs|\.cursor|\.claude|\.agent|\.github|scripts|e2e)/|\.md$|(^|/)__tests__/"
                  r"|\.test\.tsx?$|\.spec\.ts$|^apps/web/src/test/")
# SKIP に当たるが、アプリが動く時に読む物(infrastructure/docker/Dockerfile.api が積む)。
RUNTIME = ("docs/kiosk-operation-guide/", "scripts/deploy/deploy-status-state.py", "scripts/hermes-search/",
           "scripts/part-measurement/", "scripts/server/add-cert-backup-target.mjs")
# 経路や画面を並べるだけの物。ここからの import は、共用とは数えない。
WIRING = ("apps/api/src/routes/index.ts", "apps/api/src/routes/kiosk.ts",
          "apps/api/src/routes/kiosk/production-schedule/index.ts", "apps/web/src/App.tsx",
          "apps/web/src/pages/dev/", "apps/web/src/pages/jigPlacementRoutes.tsx",
          "apps/web/src/pages/kiosk/tabletInspectionRouteElements.tsx")
IMPORT = re.compile(r"""(?:\bfrom\s*|\bimport\s*\(\s*(?:/\*[^*]*\*/\s*)?|\bimport\s+|new URL\(\s*)['"](\.{1,2}/[^'"?]+)""")
# 操作の組み合わせ試験が、画面の部品を文字列で組み立てて読み込む時の道。
WEB_LOAD = re.compile(r"(?:features|pages|lib|api)/[\w./-]+")


def within(path: str, listed) -> bool:
    """listed の、"/" で終わる物はフォルダ、他はファイル。"""
    return any(path == item or (item.endswith("/") and path.startswith(item)) for item in listed)


def resolve(repo: Path, source: str, spec: str) -> str | None:
    base = os.path.normpath(os.path.join(os.path.dirname(source), spec))
    stem = re.sub(r"\.(js|ts|tsx)$", "", base)
    for found in (base, f"{stem}.ts", f"{stem}.tsx", f"{base}.ts", f"{base}.tsx", f"{base}/index.ts", f"{base}/index.tsx"):
        if (repo / found).is_file():
            return found
    return None


def imports(repo: Path, source: str) -> set[str]:
    text = (repo / source).read_text(encoding="utf-8")
    return {found for spec in IMPORT.findall(text) if (found := resolve(repo, source, spec))}


def leaks(data: dict, areas: dict, repo: Path = REPO) -> dict[str, str]:
    """paths に載せたのに専用でないファイル -> 使っている側。areas は cli.AREAS。"""
    owners = {f["area"]: f["paths"] for f in data["features"] if f.get("paths")}
    found: dict[str, str] = {}
    for root in ("apps/api/src", "apps/web/src"):
        for path in (repo / root).rglob("*.ts*"):
            source = path.relative_to(repo).as_posix()
            if SKIP.search(source) or source.startswith("apps/api/src/test/") or "/__perf__/" in source or within(source, WIRING):
                continue
            for target in imports(repo, source):
                for listed in owners.values():
                    if within(target, listed) and not within(source, listed):
                        found[target] = source
    # 他の機能の試験が読み込む物も、専用ではない。
    for area, (_, name, _) in areas.items():
        test = repo / "apps/api" / name
        others = [path for owner, listed in owners.items() if owner != area for path in listed]
        for file in test.parent.glob(test.name.removesuffix(".integration.test.ts") + ".*"):
            source = file.relative_to(repo).as_posix()
            loaded = {target for target in imports(repo, source) if target not in WIRING}
            loaded |= {f"apps/web/src/{part}" for part in WEB_LOAD.findall(file.read_text(encoding="utf-8"))}
            for other in others:
                # 道の一部(フォルダ名や拡張子の無い名前)しか書かれていないこともあるので、前方一致で広く見る。
                if any(other.startswith(target) or (other.endswith("/") and target.startswith(other)) for target in loaded):
                    found[other] = source
    return found


def choose(changed: list[str], data: dict, areas: dict, repo: Path = REPO) -> tuple[set[str], list[str]]:
    """変わったファイルから (流す area, 機能を決められない物)。後ろが空でなければ全機能を流す。"""
    shared = leaks(data, areas, repo)
    chosen: set[str] = set()
    unknown = []
    for path in filter(None, changed):
        if SKIP.search(path) and not path.startswith(RUNTIME):
            continue
        owners = {f["area"] for f in data["features"] if f["area"] in areas and within(path, f.get("paths", ()))}
        if owners and not within(path, shared):
            chosen |= owners
        else:
            unknown.append(path)
    return chosen, unknown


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


def problems(data: dict, found: dict[str, set[str]], areas, repo: Path = REPO) -> list[str]:
    lines = []
    for key, label in KINDS:
        listed = {item for feature in data["features"] for item in feature[key]} | set(data["excluded"].get(key, {}))
        lines += [f"未割り当ての{label}: {item}" for item in sorted(found[key] - listed)]
        lines += [f"実在しない{label}: {item}" for item in sorted(listed - found[key])]
    lines += [f"実在しない area: {f['area']}" for f in data["features"] if f["area"] and f["area"] not in areas]
    lines += [f"どの機能にも無い area: {area}" for area in sorted(set(areas) - {f["area"] for f in data["features"]})]
    for path in (path for f in data["features"] for path in f.get("paths", ())):
        if not ((repo / path).is_dir() if path.endswith("/") else (repo / path).is_file()):
            lines.append(f"実在しない paths: {path}")
    lines += [f"専用でない paths: {path} (使う側: {user})" for path, user in sorted(leaks(data, areas, repo).items())]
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
