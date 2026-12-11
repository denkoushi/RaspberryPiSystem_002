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
        self.assertNotIn("ExecCondition=", text)
        self.assertEqual(text.count("ExecStart="), 1)
        self.assertLess(text.index("outage_poweroff_guard_path"), text.index("systemctl poweroff"))

    def run_exec_start(self, guard_body: str) -> list[str]:
        import shlex
        text = SERVICE.read_text()
        line = next(l for l in text.splitlines() if l.startswith("ExecStart="))
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            guard = tmp_path / "guard"
            guard.write_text("#!/bin/sh\n" + guard_body + "\n")
            guard.chmod(0o755)
            log = tmp_path / "calls"
            fake = tmp_path / "systemctl"
            fake.write_text(f"#!/bin/sh\necho \"$*\" >> {log}\n")
            fake.chmod(0o755)
            rendered = (line.removeprefix("ExecStart=")
                        .replace("{{ outage_poweroff_guard_path }}", str(guard))
                        .replace("{{ outage_poweroff_epochs.start }}", "1000")
                        .replace("{{ outage_poweroff_epochs.end }}", "2000")
                        .replace("{{ outage_id }}", "20261205")
                        .replace("/usr/bin/systemctl", str(fake)))
            result = subprocess.run(shlex.split(rendered), capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            return log.read_text().splitlines() if log.exists() else []

    def test_exec_start_does_not_power_off_when_guard_denies(self):
        for body in ("exit 1", "exit 2", "exit 127"):
            with self.subTest(body=body):
                self.assertEqual(self.run_exec_start(body), [])

    def test_exec_start_disables_timer_then_powers_off_when_guard_allows(self):
        self.assertEqual(self.run_exec_start("exit 0"),
                         ["disable --now outage-poweroff-20261205.timer", "poweroff"])

    def test_timer_is_not_persistent(self):
        self.assertIn("Persistent=false", TIMER.read_text())


if __name__ == "__main__":
    unittest.main()
