#!/usr/bin/env python3
"""Root helper on Pi5: prints only the released commit SHA from the root-only retention record.

The sudoers entry allows exactly this program; it takes no arguments and no input.
"""
from __future__ import annotations

import json
import os
import re
import stat
import sys
from pathlib import Path

# この記録は反映が成功した時だけ更新される。
RETENTION = Path("/var/lib/raspi-release/image-retention.json")
MAX_FILE = 1024 * 1024


def image_sha(path: Path) -> str | None:
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as stream:
            if not stat.S_ISREG(os.fstat(fd).st_mode):
                return None
            data = stream.read(MAX_FILE + 1)
        if len(data) > MAX_FILE:
            return None
        current = json.loads(data)["current"]
        api, web = current["api"]["releaseSha"], current["web"]["releaseSha"]
        return api if api == web and re.fullmatch(r"[0-9a-f]{40}", api) else None
    except (OSError, ValueError, KeyError, TypeError, RecursionError):
        return None


def main(argv: list[str], path: Path = RETENTION) -> int:
    sha = None if argv else image_sha(path)
    if sha is None:
        return 1  # 理由は出さない。呼ぶ側は null として扱う。
    print(sha)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
