from __future__ import annotations

import os
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "infrastructure/ansible/roles/signage/templates/signage-cec-reclaim.sh.j2"


FAKE_CEC_CTL = """#!/usr/bin/env bash
echo "$*" >> "$FAKE_CEC_LOG"
case "$*" in
  *--give-device-power-status*) echo "    pwr-state: $FAKE_TV_POWER (0x00)";;
  *--playback*|*--active-source*) ;;
  *) echo "\tLogical Address Mask       : $FAKE_MASK"; echo "\tPhysical Address           : 1.0.0.0";;
esac
"""


def run(hhmm: str, extra_env: dict[str, str] | None = None) -> str:
    env = {**os.environ, "SIGNAGE_CEC_NOW_HHMM": hhmm, **(extra_env or {})}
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



class SignageCecReclaimSendTest(unittest.TestCase):
    def run_with_fake(self, power: str, mask: str) -> tuple[str, str]:
        with tempfile.TemporaryDirectory() as tmp:
            fake = Path(tmp) / "cec-ctl"
            fake.write_text(FAKE_CEC_CTL)
            fake.chmod(0o755)
            dev = Path(tmp) / "cec0"
            dev.touch()
            log = Path(tmp) / "calls.log"
            log.touch()
            out = run(
                "1200",
                {
                    "PATH": f"{tmp}:{os.environ['PATH']}",
                    "SIGNAGE_CEC_DEV": str(dev),
                    "FAKE_CEC_LOG": str(log),
                    "FAKE_TV_POWER": power,
                    "FAKE_MASK": mask,
                },
            )
            return out, log.read_text()

    def test_sends_active_source_when_tv_on(self):
        out, calls = self.run_with_fake("on", "0x0010")
        self.assertIn("sent active-source 1.0.0.0", out)
        self.assertIn("--active-source phys-addr=1.0.0.0", calls)
        self.assertNotIn("--playback", calls)
        self.assertNotIn("--image-view-on", calls)

    def test_registers_only_when_unconfigured(self):
        out, calls = self.run_with_fake("on", "0x0000")
        self.assertIn("--playback", calls)

    def test_does_not_wake_tv_in_standby(self):
        out, calls = self.run_with_fake("standby", "0x0010")
        self.assertIn("skip: tv is not on", out)
        self.assertNotIn("--active-source", calls)


if __name__ == "__main__":
    unittest.main()
