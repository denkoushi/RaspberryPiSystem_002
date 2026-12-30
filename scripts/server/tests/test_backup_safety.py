import gzip
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import unittest


SERVER = Path(__file__).resolve().parents[1]


class BackupSafetyTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="backup test ")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.backups = self.root / "backups"
        self.backups.mkdir()
        self.env = dict(PATH=f"{self.root}:/usr/bin:/bin", TMPDIR=str(self.root),
                        BACKUP_OFFLINE_MOUNT=str(self.root / "absent"),
                        BACKUP_DECRYPTION_KEY="test")
        shutil.copytree(SERVER / "lib", self.root / "lib")
        self.stub("docker", 'echo "$@" > called; echo dump; exit "${STATUS:-0}"')
        self.stub("gpg", '''
if [ "$1" = --list-keys ]; then exit 0; fi
while [ "$1" != --output ]; do shift; done
shift; out=$1; shift
if [ "$1" = -- ]; then shift; fi
cp "$1" "$out"
exit "${GPG_STATUS:-0}"''')

    def stub(self, name, body):
        path = self.root / name
        path.write_text("#!/bin/bash\n" + body + "\n")
        path.chmod(0o700)

    def execute(self, name, *args, answer="yes", **env):
        script = self.root / name
        script.write_text((SERVER / name).read_text().replace("/opt/backups", str(self.backups))
                          .replace("/opt/RaspberryPiSystem_002", str(self.root)))
        return subprocess.run(["bash", script, *args], cwd=self.root, env={**self.env, **env},
                              input=answer + "\n", capture_output=True, text=True)

    def old(self, name):
        path = self.backups / name
        path.parent.mkdir(exist_ok=True)
        path.touch()
        os.utime(path, (1, 1))
        return path

    def test_partial_dump_does_not_publish_or_prune(self):
        old = self.old("db_backup_20000101_000000.sql.gz")
        result = self.execute("backup-encrypted.sh", STATUS="7")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(list(self.backups.iterdir()), [old])

    def test_empty_dump_is_rejected_even_on_zero_exit(self):
        self.stub("docker", "exit 0")
        result = self.execute("backup-encrypted.sh")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(list(self.backups.iterdir()), [])

    def test_standard_retention_keeps_encrypted_and_foreign_files(self):
        old = self.old("docker_env_20000101_000000.env")
        keep = [self.old("api_env_20000101_000000.env.gpg"), self.old("manual.env")]
        subprocess.run(["bash", "-c", 'source "$1"; prune_local_backups "$2" 30 standard',
                        "test", SERVER / "lib/local-backup.sh", self.backups], check=True)
        self.assertFalse(old.exists())
        self.assertTrue(all(path.exists() for path in keep))

    def test_failed_encryption_and_tar_leave_no_output(self):
        (self.root / "storage/photos").mkdir(parents=True)
        result = self.execute("backup-encrypted.sh", BACKUP_ENCRYPTION_KEY="test", GPG_STATUS="2")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(list(self.backups.iterdir()), [])
        self.stub("tar", 'echo partial > "$2"; exit 1')
        result = self.execute("backup-encrypted.sh")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(list(self.backups.iterdir()), [])

    def test_only_owned_generations_expire_and_single_photo_directory_is_saved(self):
        old = self.old("db_backup_20000101_000000.sql.gz.gpg")
        keep = [self.old(name) for name in ("other.env", "external.gz", "manual.gpg",
                                             "sub/db_backup_20000101_000000.sql.gz")]
        (self.root / "storage/photos").mkdir(parents=True)
        result = self.execute("backup-encrypted.sh", BACKUP_ENCRYPTION_KEY="test")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(old.exists())
        self.assertTrue(all(path.exists() for path in keep))
        db = next(self.backups.glob("db_backup_*.gz.gpg"))
        self.assertEqual(db.stat().st_mode & 0o077, 0)
        self.assertEqual(gzip.decompress(db.read_bytes()), b"dump\n")
        with tarfile.open(next(self.backups.glob("photos_*.gz.gpg"))) as archive:
            self.assertIn("photos", archive.getnames())

    def test_corrupt_gzip_never_reaches_psql(self):
        path = self.root / "bad.gz"
        path.write_bytes(gzip.compress(b"partial")[:-4])
        for name in ("restore.sh", "restore-encrypted.sh"):
            result = self.execute(name, path)
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse((self.root / "called").exists())

    def test_sql_error_stops_standard_restore(self):
        path = self.root / "dump.gz"
        path.write_bytes(gzip.compress(b"test"))
        result = self.execute("restore.sh", path, STATUS="3")
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("リストア完了", result.stdout)
        self.assertIn("ON_ERROR_STOP=on", (self.root / "called").read_text())

    def test_decryption_cleanup_and_sql_failure(self):
        path = self.root / "dump.gz.gpg"
        path.write_bytes(gzip.compress(b"test"))
        neighbor = self.root / "dump.gz"
        neighbor.write_bytes(b"keep")
        for options, expected in [({"answer": "no"}, 0), ({"GPG_STATUS": "2"}, 2), ({"STATUS": "3"}, 3)]:
            result = self.execute("restore-encrypted.sh", path, **options)
            self.assertEqual(result.returncode, expected, result.stderr)
            self.assertNotIn("リストア完了", result.stdout)
            self.assertFalse(list(self.root.glob("restore.????????")))
            self.assertEqual(neighbor.read_bytes(), b"keep")
        self.assertIn("ON_ERROR_STOP=on", (self.root / "called").read_text())
