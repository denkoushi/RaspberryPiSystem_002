#!/usr/bin/env python3
"""Compute the circled-number proposals of one drawing, then exit.

JSON Lines on stdin/stdout:
  in   {"imageBase64": "...", "dimensionMap": {"image": {...}, "dimensions": [...]}}
  out  {"type": "ask", "system": "...", "text": "...", "images": ["<base64 jpeg>", ...]}   (0 or more times)
  in   {"content": "<reply of the LLM>"}                                                   (one per ask)
  out  {"type": "result", "proposals": [...], "evidence": {...}}  or  {"type": "error", "error": "..."}

The caller makes the LLM calls; this process never opens a network connection.
"""
import base64
import json
import os
from pathlib import Path
import sys
import tempfile
import traceback

HERE = Path(__file__).resolve().parent / 'baseline_placement'


def yield_memory_first():
    """If the machine runs out of memory, the kernel must stop this process, not the API that started it."""
    try:
        Path('/proc/self/oom_score_adj').write_text('1000')
    except OSError:
        pass


def main():
    # Libraries and child processes write to fd 1. Keep the real stdout for the protocol only.
    channel = os.fdopen(os.dup(1), 'w', encoding='utf-8')
    os.dup2(2, 1)
    yield_memory_first()

    def send(value):
        channel.write(json.dumps(value, ensure_ascii=False, allow_nan=False) + '\n')
        channel.flush()

    def receive():
        line = sys.stdin.readline()
        if not line:
            raise EOFError('stdin closed')
        return json.loads(line)

    try:
        request = receive()
        sys.path[:0] = [str(HERE), str(HERE / 'outline')]
        from harness import message
        from harness5 import RULES, decode_reply
        from pipeline import run

        def ask(state, paths):
            content = message(state, paths)['content']
            if isinstance(content, str):
                content = [{'type': 'text', 'text': content}]
            send({'type': 'ask', 'system': RULES, 'text': content[0]['text'],
                  'images': [part['image_url']['url'].partition(',')[2] for part in content[1:]]})
            return decode_reply(receive()['content'] or '')

        with tempfile.TemporaryDirectory(prefix='baseline-placement-') as folder:
            image = Path(folder) / 'drawing'
            image.write_bytes(base64.b64decode(request.pop('imageBase64'), validate=True))
            result = run(image, request['dimensionMap'], ask, folder)
        send({'type': 'result', **result})
    except Exception as exc:  # The caller records the reason; the traceback goes to its log.
        traceback.print_exc()
        send({'type': 'error', 'error': f'{type(exc).__name__}: {exc}'[:500]})
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
