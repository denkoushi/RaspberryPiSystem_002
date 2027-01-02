#!/usr/bin/env python3
"""Run by agent: ask DeepSeek one question through Pi5. The answer goes to stdout.

0 complete, 3 cut off (keeps what arrived), 2 failed.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from collections.abc import Sequence
from pathlib import Path

SSH = ("/usr/bin/ssh", "-T", "-o", "BatchMode=yes", "pi5-ask")
TIMEOUT = 360
MAX_REQUEST = 400_000
REASONS = {
    "command_not_allowed": "入口が依頼を断りました(Pi5 の設定を確かめる)",
    "busy": "ほかの質問が実行中です。終わってからやり直してください",
    "not_configured": "Pi5 の接続先か鍵の設定が使えません",
    "request_timeout": "依頼が時間内に届きませんでした",
    "request_too_large": "依頼が大きすぎます",
    "invalid_request": "依頼の形が正しくありません",
    "unsupported_version": "依頼の版が合いません(Pi5 のプログラムを確かめる)",
    "unavailable": "DeepSeek に接続できないか、今は使えません",
    "rejected": "DeepSeek に断られました(入力が長すぎる可能性)",
    "internal_error": "Pi5 の中で失敗しました",
    "wrong_model": "いま DGX で動いているのは DeepSeek ではありません。送っていません",
    "empty": "答えが空でした(--max-tokens を増やすか --thinking を外してやり直す)",
    "unsafe_reply": "返事に秘密の値が含まれていたので捨てました",
}


def say(message: str) -> None:
    print(message, file=sys.stderr)


def build_request(args: argparse.Namespace) -> dict[str, object]:
    parts = []
    names = args.files or ([] if args.question else ["-"])
    for name in names:
        if name == "-":
            parts.append(sys.stdin.read())
        else:
            parts.append(f"===== {name} =====\n" + Path(name).read_text(encoding="utf-8"))
    # 質問は最後に置く。同じ資料へ続けて質問すると、DeepSeek が先頭の読み込みを使い回せる。
    if args.question:
        parts.append(f"===== 質問 =====\n{args.question}" if parts else args.question)
    request: dict[str, object] = {"schemaVersion": 1, "prompt": "\n".join(parts), "thinking": args.thinking}
    if args.system:
        request["system"] = Path(args.system).read_text(encoding="utf-8")
    if args.max_tokens is not None:
        request["maxTokens"] = args.max_tokens
    return request


def main(argv: list[str], ssh: Sequence[str] = SSH, timeout: float = TIMEOUT) -> int:
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("--system", metavar="ファイル")
    parser.add_argument("--max-tokens", type=int, metavar="N", help="1〜16384")
    parser.add_argument("--thinking", action="store_true")
    parser.add_argument("--question", help="ファイルより後に置く質問文")
    parser.add_argument("files", nargs="*", help="本文を送るファイル。- は標準入力(質問もファイルも無い時は - なしで読む)")
    args = parser.parse_args(argv)
    try:
        request = build_request(args)
        data = json.dumps(request, ensure_ascii=False).encode()
    except (OSError, UnicodeError):
        say("入力を読めません(UTF-8 のテキストだけ送れます)")
        return 2
    if not request["prompt"]:
        say("質問が空です")
        return 2
    if len(data) > MAX_REQUEST:
        say(f"依頼が大きすぎます({len(data)} バイト、上限 {MAX_REQUEST})。送っていません")
        return 2
    say("DeepSeek に質問しています(最大5分)")
    try:
        result = subprocess.run(list(ssh), input=data, stdout=subprocess.PIPE, timeout=timeout)
    except subprocess.TimeoutExpired:
        say("時間内に返事がありません")
        return 2
    except OSError:
        say("ssh を実行できません")
        return 2
    try:
        reply = json.loads(result.stdout)
        error, content = reply.get("error"), reply.get("content", "")
        if error in (None, "incomplete"):
            sys.stdout.write(content.encode("utf-8", "replace").decode("utf-8"))
            if content and not content.endswith("\n"):
                sys.stdout.write("\n")
            sys.stdout.flush()
        if error == "incomplete":
            say("途中で切れました。上は受け取れた所までです")
            return 3
        if error is not None:
            say(f"失敗: {REASONS.get(error, '知らない理由')}")
            return 2
        if "content" not in reply:
            raise ValueError("no content")
        if reply.get("finishReason") == "length":
            say("出力の上限で切れました(--max-tokens で増やせます)")
            return 3
        say(f"完了({reply.get('seconds')}秒)")
        return 0
    except (ValueError, AttributeError, TypeError):
        say(f"返事を読めません(ssh の終了コード {result.returncode})")
        return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
