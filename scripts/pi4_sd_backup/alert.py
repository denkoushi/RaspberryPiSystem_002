"""Queue a floating-chat alert for the failed backup run that triggered OnFailure=."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from typing import Mapping

ALERT_TYPE = "storage-backup-pi4-sd-failed"


def failure_message(journal: str) -> str:
    """Build the alert text from the failed run's journal (one JSON event per line)."""
    finished = None
    for line in journal.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if isinstance(event, dict) and event.get("event") == "backup_finished":
            finished = event
    if finished is None:
        return "端末のSDカードのバックアップが途中で止まりました"
    problems = []
    if finished.get("failed_hosts"):
        problems.append("取れなかった端末: " + "、".join(finished["failed_hosts"]))
    if finished.get("offsite_ok") is False:
        problems.append("Google Driveへの写しに失敗")
    if finished.get("retention_ok") is False:
        problems.append("古いバックアップの整理に失敗")
    if not problems:
        return "端末のSDカードのバックアップが失敗しました"
    return "端末のSDカードのバックアップが失敗しました(" + "。".join(problems) + ")"


def main(env: Mapping[str, str] = os.environ, run=subprocess.run) -> int:
    journal = ""
    invocation = env.get("MONITOR_INVOCATION_ID", "")
    if invocation:
        try:
            journal = run(
                ["journalctl", f"_SYSTEMD_INVOCATION_ID={invocation}", "--output=cat", "--no-pager"],
                capture_output=True, text=True, timeout=20,
            ).stdout
        except (OSError, subprocess.SubprocessError) as exc:
            # The alert itself must still go out without the details.
            print(f"journal unavailable: {exc}", file=sys.stderr)
    script = env["PI4_SD_BACKUP_ALERT_SCRIPT"]
    details = f"service=raspi-pi4-sd-backup;result={env.get('MONITOR_SERVICE_RESULT', 'unknown')}"
    return run(["/bin/bash", script, ALERT_TYPE, failure_message(journal), details]).returncode


if __name__ == "__main__":
    sys.exit(main())
