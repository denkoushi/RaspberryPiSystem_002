from __future__ import annotations

import os
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
GUARD = ROOT / "infrastructure/ansible/files/outage-poweroff/outage-poweroff-guard.sh"
SERVICE = ROOT / "infrastructure/ansible/templates/outage-poweroff.service.j2"
TIMER = ROOT / "infrastructure/ansible/templates/outage-poweroff.timer.j2"
START, END = 1000, 2000


class GuardBehaviour(unittest.TestCase):
    def run_guard(self, now="1500", timedatectl="echo yes", args=(str(START), str(END))):
        with tempfile.TemporaryDirectory() as tmp:
            bin_dir = Path(tmp)
            tools = {"date": f"echo {now}"}
            if timedatectl is not None:
                tools["timedatectl"] = timedatectl
            for name, body in tools.items():
                path = bin_dir / name
                path.write_text(f"#!/bin/sh\n{body}\n")
                path.chmod(0o755)
            env = {"PATH": f"{bin_dir}:/usr/bin:/bin"}
            if timedatectl is None:
                # Keep a real timedatectl (if any) out of reach.
                env["PATH"] = f"{bin_dir}:" + os.pathsep.join(
                    p for p in ("/usr/bin", "/bin") if not (Path(p) / "timedatectl").exists()
                )
            return subprocess.run(
                ["/bin/sh", str(GUARD), *args], env=env, capture_output=True, text=True, check=False
            )

    def test_allows_inside_window_when_synced(self):
        self.assertEqual(self.run_guard().returncode, 0)

    def test_allows_exactly_at_start(self):
        self.assertEqual(self.run_guard(now=str(START)).returncode, 0)

    def test_denies_exactly_at_end(self):
        self.assertNotEqual(self.run_guard(now=str(END)).returncode, 0)

    def test_denies_before_window(self):
        self.assertNotEqual(self.run_guard(now="999").returncode, 0)

    def test_denies_when_not_synced(self):
        self.assertNotEqual(self.run_guard(timedatectl="echo no").returncode, 0)

    def test_denies_when_timedatectl_missing(self):
        # The sandbox PATH only works if no real timedatectl exists on this host.
        result = self.run_guard(timedatectl=None)
        self.assertNotEqual(result.returncode, 0)

    def test_denies_when_timedatectl_fails(self):
        self.assertNotEqual(self.run_guard(timedatectl="exit 1").returncode, 0)

    def test_denies_on_empty_output(self):
        self.assertNotEqual(self.run_guard(timedatectl="true").returncode, 0)

    def test_denies_bad_arguments(self):
        for args in (("abc", "2000"), ("1000", "x"), ("2000", "1000"), ("1000", "1000"), ("1000",), ()):
            with self.subTest(args=args):
                self.assertNotEqual(self.run_guard(args=args).returncode, 0)


class TemplateContracts(unittest.TestCase):
    def test_service_checks_guard_before_poweroff(self):
        text = SERVICE.read_text()
        self.assertIn("ExecCondition=", text)
        self.assertLess(text.index("ExecCondition="), text.index("systemctl poweroff"))

    def test_timer_is_not_persistent(self):
        self.assertIn("Persistent=false", TIMER.read_text())


if __name__ == "__main__":
    unittest.main()
