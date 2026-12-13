#!/usr/bin/env python3
"""Generate packages/shared-types/src/client-agents/catalog.generated.ts from the client-agent catalog."""
from __future__ import annotations

import argparse
import difflib
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.deploy.terminal_profile_registry import load_client_agent_catalog  # noqa: E402

OUTPUT_PATH = ROOT / "packages/shared-types/src/client-agents/catalog.generated.ts"


def _quote(text: str) -> str:
    escaped = text.replace("\\", "\\\\").replace("'", "\\'")
    return f"'{escaped}'"


def render() -> str:
    agents = load_client_agent_catalog()
    shorts = [agent.short_name for agent in agents]

    def mapping(key: str) -> str:
        pairs = ", ".join(f"{name}: {_quote(dict(agent.display_names)[key])}" for name, agent in zip(shorts, agents))
        return "{ " + pairs + " }"

    lines = [
        "// このファイルは scripts/deploy/generate_client_agent_catalog_ts.py が",
        "// scripts/deploy/client-agent-catalog.json から作る。手で直さない。",
        f"export const TERMINAL_AGENTS = [{', '.join(_quote(name) for name in shorts)}] as const;",
        "export type TerminalAgent = (typeof TERMINAL_AGENTS)[number];",
        f"export const TERMINAL_AGENT_ADMIN_LABELS: Readonly<Record<TerminalAgent, string>> = {mapping('adminChip')};",
        f"export const TERMINAL_AGENT_NOTICE_NAMES: Readonly<Record<TerminalAgent, string>> = {mapping('notice')};",
        "export const TERMINAL_AGENT_DISCONNECT_SIGNALS: Readonly<Record<TerminalAgent, string>> = { "
        + ", ".join(f"{name}: {_quote(agent.disconnect_signal)}" for name, agent in zip(shorts, agents))
        + " };",
        "export const TERMINAL_AGENTS_ALERTING_ON_DISCONNECT: readonly TerminalAgent[] = ["
        + ", ".join(_quote(name) for name, agent in zip(shorts, agents) if agent.disconnect_alert)
        + "];",
        "",
    ]
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="fail when the committed file differs")
    args = parser.parse_args(argv)
    expected = render()
    if args.check:
        current = OUTPUT_PATH.read_text(encoding="utf-8") if OUTPUT_PATH.exists() else ""
        if current != expected:
            diff = difflib.unified_diff(
                current.splitlines(), expected.splitlines(), "committed", "expected", lineterm="", n=0
            )
            print(f"{OUTPUT_PATH.relative_to(ROOT)} is out of date; run {Path(__file__).name}", file=sys.stderr)
            print("\n".join(diff), file=sys.stderr)
            return 1
        return 0
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(expected, encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
