from __future__ import annotations

import os
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "infrastructure/ansible/roles/signage/templates/signage-cec-reclaim.sh.j2"


def run(hhmm: str) -> str:
    env = {**os.environ, "SIGNAGE_CEC_NOW_HHMM": hhmm}
    result = subprocess.run(
        ["bash", str(SCRIPT)], env=env, capture_output=True, text=True, timeout=30
    )
    assert result.returncode == 0, result.stderr
    return result.stdout


class SignageCecReclaimWindowTest(unittest.TestCase):
    def test_skip_window_boundaries(self):
        self.assertIn("skip: morning meeting window", run("0800"))
        self.assertIn("skip: morning meeting window", run("0730"))
        self.assertNotIn("morning meeting window", run("0729"))
        self.assertNotIn("morning meeting window", run("0930"))


if __name__ == "__main__":
    unittest.main()
