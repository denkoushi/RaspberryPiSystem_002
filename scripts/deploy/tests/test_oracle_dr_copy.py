from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[3] / "scripts/google_drive_dr/oracle-dr-copy.sh"
SRC = "google-drive:RaspberryPiSystem_002/business-pi5"
DEST = "oracle:raspi-dr-business-pi5"
ORACLE_ENV = {
    "ORACLE_DR_NAMESPACE": "test-namespace",
    "ORACLE_DR_COMPARTMENT": "test-compartment",
    "ORACLE_DR_REGION": "ap-tokyo-1",
}

FAKE_TOOL = r'''
import json
import os
import sys
from pathlib import Path

tool = Path(sys.argv[0]).name
args = sys.argv[1:]
command = args[2] if tool == "rclone" else tool
environment = {
    key: value for key, value in os.environ.items()
    if key == "RCLONE_CONFIG" or key.startswith("RCLONE_CONFIG_ORACLE_")
}
with open(os.environ["CALLS"], "a") as log:
    print(json.dumps([command, args, environment]), file=log)

if tool == "timeout":
    os.execvp(args[1], args[1:])
if tool == "test-systemctl":
    print(os.environ.get("BACKUP_STATE", "inactive"))
    sys.exit(1 if os.environ.get("FAIL_SYSTEMCTL") else 0)
if tool == "restic":
    sys.exit(1 if os.environ.get("FAIL_RESTIC") else 0)
if command == "lsf" and "--recursive" in args:
    side = "SOURCE" if args[-1].startswith("google-drive:") else "BUCKET"
    if os.environ.get("FAIL_LIST") == side:
        sys.exit(1)
    state = os.environ.get("BUCKET_STATE")
    if side == "BUCKET" and state:
        print(Path(state).read_text(), end="")
    else:
        print(os.environ.get(f"{side}_FILES", "60 data/a b\n40 data/c"))
elif command == "lsf":
    if not os.environ.get("NO_SOURCE_CONFIG"):
        print("config")
    print("snapshots/")
elif command == "check":
    sys.exit(1 if os.environ.get("FAIL_CHECK") else 0)
elif command == "copy":
    if state := os.environ.get("BUCKET_STATE"):
        old = Path(state).read_text().splitlines()
        new = [line for line in os.environ["SOURCE_FILES"].splitlines() if line not in old]
        Path(state).write_text("".join(f"{line}\n" for line in old + new))
    sys.exit(1 if os.environ.get("FAIL_COPY") else 0)
elif command == "delete":
    listed = args[args.index("--files-from-raw") + 1]
    print("DELETED", json.dumps(Path(listed).read_text().splitlines()))
    sys.exit(1 if os.environ.get("FAIL_DELETE") else 0)
else:
    sys.exit("unexpected fake rclone command")
'''


class OracleDrCopyTests(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        tmp_path = Path(directory.name)
        bin_dir = tmp_path / "bin"
        bin_dir.mkdir()
        fake = bin_dir / "fake-tool"
        fake.write_text(f"#!{sys.executable}\n{FAKE_TOOL}", encoding="utf-8")
        fake.chmod(0o755)
        for command in ("rclone", "restic", "timeout", "test-systemctl"):
            (bin_dir / command).symlink_to(fake)

        self.calls = tmp_path / "calls.jsonl"
        self.env = {
            "PATH": os.pathsep.join((str(bin_dir), str(Path(sys.executable).parent), os.defpath)),
            "CALLS": str(self.calls),
            "ORACLE_DR_SYSTEMCTL": str(bin_dir / "test-systemctl"),
            "ORACLE_DR_RCLONE": str(bin_dir / "rclone"),
            "ORACLE_DR_RCLONE_CONFIG": str(tmp_path / "rclone.conf"),
            "ORACLE_DR_RESTIC_PASSWORD_FILE": str(tmp_path / "restic-password"),
            "ORACLE_DR_ENV_FILE": str(tmp_path / "oracle.env"),
            "ORACLE_DR_OCI_CONFIG": str(tmp_path / "oci-config"),
            # Never let a test overwrite the real marker on the Pi5.
            "ORACLE_DR_STATUS_DIR": str(tmp_path / "alerts"),
        }
        self.marker = tmp_path / "alerts" / "backup-status-oracle-dr-copy.json"
        for key in ("ORACLE_DR_RCLONE_CONFIG", "ORACLE_DR_RESTIC_PASSWORD_FILE", "ORACLE_DR_OCI_CONFIG"):
            Path(self.env[key]).touch()
        self.write_oracle_env(ORACLE_ENV)

    def write_oracle_env(self, config: dict[str, str]) -> None:
        Path(self.env["ORACLE_DR_ENV_FILE"]).write_text(
            "".join(f"{key}={value}\n" for key, value in config.items()), encoding="utf-8"
        )

    def run_copy(self, **overrides: str):
        self.calls.unlink(missing_ok=True)
        result = subprocess.run(
            ["/bin/bash", str(SCRIPT)], env={**self.env, **overrides}, text=True, capture_output=True,
        )
        records = (
            [json.loads(line) for line in self.calls.read_text().splitlines()]
            if self.calls.exists() else []
        )
        return result, records

    def test_copies_and_verifies_the_repository(self) -> None:
        env = self.env
        result, records = self.run_copy(ORACLE_DR_MAX_BYTES="100")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(result.stdout.splitlines()[-1], "RESULT=OK")
        self.assertEqual([record[0] for record in records], [
            "test-systemctl", "lsf", "timeout", "restic", "lsf", "lsf", "copy", "check",
        ])

        conf = env["ORACLE_DR_RCLONE_CONFIG"]
        restic_args = [
            "-r", f"rclone:{SRC}", "--password-file", env["ORACLE_DR_RESTIC_PASSWORD_FILE"],
            "--no-cache", "--no-lock", "cat", "config",
        ]
        self.assertEqual(records[0][1], ["show", "-p", "ActiveState", "--value", "raspi-google-drive-dr.service"])
        self.assertEqual(records[1][1], ["--config", conf, "lsf", SRC])
        self.assertEqual(records[2][1], ["300", "restic", *restic_args])
        self.assertEqual(records[3][1:], [restic_args, {"RCLONE_CONFIG": conf}])
        for index, target in ((4, SRC), (5, DEST)):
            self.assertEqual(records[index][1], [
                "--config", conf, "lsf", "--recursive", "--files-only", "--format", "sp", "--separator", " ",
                "--exclude", "locks/**", "--fast-list", "--oos-no-check-bucket", target,
            ])
        self.assertEqual(records[6][1], [
            "--config", conf, "copy", SRC, DEST, "--exclude", "locks/**", "--immutable", "--size-only",
            "--fast-list", "--oos-no-check-bucket", "--transfers", "4", "--checkers", "4",
            "--retries", "3", "--stats-one-line", "-v",
        ])
        self.assertEqual(records[7][1], [
            "--config", conf, "check", SRC, DEST, "--one-way", "--size-only", "--exclude", "locks/**",
            "--fast-list", "--oos-no-check-bucket",
        ])
        for _, _, environment in records[4:]:
            self.assertEqual(environment, {
                "RCLONE_CONFIG_ORACLE_TYPE": "oracleobjectstorage",
                "RCLONE_CONFIG_ORACLE_PROVIDER": "user_principal_auth",
                "RCLONE_CONFIG_ORACLE_NAMESPACE": ORACLE_ENV["ORACLE_DR_NAMESPACE"],
                "RCLONE_CONFIG_ORACLE_COMPARTMENT": ORACLE_ENV["ORACLE_DR_COMPARTMENT"],
                "RCLONE_CONFIG_ORACLE_REGION": ORACLE_ENV["ORACLE_DR_REGION"],
                "RCLONE_CONFIG_ORACLE_CONFIG_FILE": env["ORACLE_DR_OCI_CONFIG"],
                "RCLONE_CONFIG_ORACLE_CONFIG_PROFILE": "DEFAULT",
            })

    def test_deletes_exactly_the_files_that_are_gone_from_the_source(self) -> None:
        # 2 of 5 files and 40 of 100 bytes are exactly at the 40% limit.
        bucket = "20 data/a\n20 data/b\n20 data/c\n20 data/old one\n20 index/old"
        result, records = self.run_copy(
            SOURCE_FILES="20 data/a\n20 data/b\n20 data/c\n5 data/new", BUCKET_FILES=bucket,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual([record[0] for record in records][-3:], ["copy", "check", "delete"])
        args = records[-1][1]
        listed = args[args.index("--files-from-raw") + 1]
        self.assertEqual(args, [
            "--config", self.env["ORACLE_DR_RCLONE_CONFIG"], "delete", DEST, "--files-from-raw", listed,
            "--max-delete", "2", "--oos-no-check-bucket", "--checkers", "4", "--retries", "3",
            "--stats-one-line", "-v",
        ])
        self.assertIn('DELETED ["data/old one", "index/old"]', result.stdout)
        self.assertIn("deleted 2 pruned files, 40 bytes", result.stdout)
        self.assertFalse(Path(listed).exists())

    def test_cleans_up_a_bucket_over_the_limit(self) -> None:
        result, records = self.run_copy(
            ORACLE_DR_MAX_BYTES="80", SOURCE_FILES="60 a\n10 b", BUCKET_FILES="60 a\n10 b\n30 old",
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(records[-1][0], "delete")

    def test_a_large_deletion_stays_blocked_on_the_next_night(self) -> None:
        state = self.calls.with_name("bucket-state")
        state.write_text("40 a\n60 old\n", encoding="utf-8")
        nights = [
            self.run_copy(SOURCE_FILES="40 a\n60 new-1\n60 new-2", BUCKET_STATE=str(state))
            for _ in range(2)
        ]
        self.assertNotIn(0, [result.returncode for result, _ in nights], nights[1][0].stdout)
        self.assertEqual([records[-1][0] for _, records in nights], ["lsf", "lsf"])
        self.assertEqual(state.read_text(encoding="utf-8"), "40 a\n60 old\n")
        for result, _ in nights:
            self.assertIn("over 40%; nothing was copied or deleted", result.stdout)

    def test_a_checked_large_deletion_can_be_allowed_for_one_run(self) -> None:
        files = {"SOURCE_FILES": "40 a", "BUCKET_FILES": "40 a\n60 old"}
        result, records = self.run_copy(ORACLE_DR_MAX_DELETE_PERCENT="60", **files)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(records[-1][0], "delete")
        for value in ("101", "-1", "4x"):
            with self.subTest(value=value):
                result, records = self.run_copy(ORACLE_DR_MAX_DELETE_PERCENT=value, **files)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(records, [])

    def test_records_the_success_time(self) -> None:
        result, _ = self.run_copy()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        payload = json.loads(self.marker.read_text(encoding="utf-8"))
        self.assertEqual(payload["contractVersion"], 1)
        self.assertIsNotNone(datetime.fromisoformat(payload["lastSuccessAt"]).tzinfo)
        self.assertEqual([path.name for path in self.marker.parent.iterdir()], [self.marker.name])

    def test_finishes_ok_when_the_success_time_cannot_be_written(self) -> None:
        blocker = Path(self.env["ORACLE_DR_STATUS_DIR"])
        blocker.write_text("not a directory", encoding="utf-8")
        result, _ = self.run_copy()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("WARN: could not write the Oracle copy success marker", result.stdout)
        self.assertEqual(result.stdout.splitlines()[-1], "RESULT=OK")

    def test_runs_after_a_failed_backup(self) -> None:
        result, _ = self.run_copy(BACKUP_STATE="failed")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_stops_at_the_failed_step(self) -> None:
        opened = ["lsf", "timeout", "restic"]
        listed = [*opened, "lsf", "lsf"]
        copied = [*listed, "copy", "check"]
        too_large = 14 * 1024**3 + 1
        cases = [
            ({"FAIL_RESTIC": "1"}, "password does not open the source", ["lsf", "timeout", "restic"]),
            ({"NO_SOURCE_CONFIG": "1"}, "source has no restic config file", ["lsf"]),
            ({"FAIL_LIST": "SOURCE"}, "could not list the source files", [*opened, "lsf"]),
            ({"FAIL_LIST": "BUCKET"}, "could not list the Oracle bucket", listed),
            ({"BUCKET_FILES": "broken"}, "could not compare the source", listed),
            ({"FAIL_COPY": "1"}, "Oracle copy failed", [*listed, "copy"]),
            ({"FAIL_CHECK": "1"}, "Oracle copy verification failed", copied),
            ({"SOURCE_FILES": "90 a", "BUCKET_FILES": "90 a\n5 b\n5 c"}, "over 40%; nothing was copied or deleted", listed),
            ({"SOURCE_FILES": "59 a\n0 b", "BUCKET_FILES": "59 a\n0 b\n41 c"}, "over 40%; nothing was copied or deleted", listed),
            ({"SOURCE_FILES": "90 a", "BUCKET_FILES": "90 a\n0 b\n5 c", "ORACLE_DR_MAX_DELETE_PERCENT": "70",
              "FAIL_DELETE": "1"}, "Oracle cleanup failed", [*copied, "delete"]),
            ({"BACKUP_STATE": "active"}, "Google Drive DR backup is running", []),
            ({"BACKUP_STATE": "activating"}, "Google Drive DR backup is running", []),
            ({"BACKUP_STATE": "deactivating"}, "Google Drive DR backup is running", []),
            ({"FAIL_SYSTEMCTL": "1"}, "could not read Google Drive DR backup state", []),
            ({"SOURCE_FILES": f"{too_large} a"}, "nothing was copied", listed),
        ]
        for overrides, message, commands in cases:
            with self.subTest(overrides=overrides):
                result, records = self.run_copy(**overrides)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(message, result.stdout)
                self.assertNotIn("RESULT=OK", result.stdout)
                self.assertFalse(self.marker.exists())
                self.assertEqual([record[0] for record in records], ["test-systemctl", *commands])

    def test_fails_before_running_commands_when_a_required_file_is_missing(self) -> None:
        for key in (
            "ORACLE_DR_ENV_FILE", "ORACLE_DR_OCI_CONFIG", "ORACLE_DR_RCLONE_CONFIG",
            "ORACLE_DR_RESTIC_PASSWORD_FILE", "ORACLE_DR_RCLONE",
        ):
            with self.subTest(key=key):
                path = Path(self.env[key])
                saved = path.with_name(path.name + ".saved")
                path.rename(saved)
                try:
                    result, records = self.run_copy()
                finally:
                    saved.rename(path)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("RESULT=FAILED", result.stdout)
                self.assertIn(self.env[key], result.stdout)
                self.assertEqual(records, [])

    def test_fails_when_an_oracle_setting_is_empty(self) -> None:
        for empty_key in ORACLE_ENV:
            with self.subTest(key=empty_key):
                self.write_oracle_env({**ORACLE_ENV, empty_key: ""})
                result, records = self.run_copy()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(f"{empty_key} is empty or missing in oracle.env", result.stdout)
                self.assertEqual([record[0] for record in records], ["test-systemctl"])


if __name__ == "__main__":
    unittest.main()
