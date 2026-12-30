import subprocess
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[2] / "google_drive_dr" / "offline-dr-copy.sh"


class OfflineCopyTests(unittest.TestCase):
    def test_failure_after_mount_unmounts_owned_media_and_stops_before_sync(self):
        script = SCRIPT.read_text()
        # Replace host discovery and mount with a private directory. No device access.
        script = script[:script.index("# preconditions")] + """
MOUNTED_BY_US=1
umount() { echo unmounted-test >> "$D/events"; }
sync() { :; }
restic() { :; }
timeout() { return "$OPEN_STATUS"; }
df() { echo 999999; }
rclone() {
  case "$3" in
    lsf) echo config ;;
    size) echo '{"bytes":1}' ;;
    copy) echo ': Copied (new)'; return 7 ;;
    *) echo "$3" >> "$D/events"; return 1 ;;
  esac
}
""" + script[script.index("DEST=$MNT/business-pi5"):]
        script = script.replace("/root/offline-dr", "$PWD").replace("/mnt/offline-dr", "$PWD/usb")
        for status in ("0", "1"):
            with self.subTest(open_status=status), tempfile.TemporaryDirectory() as temp:
                result = subprocess.run(["bash", "-c", script], cwd=temp, env={"OPEN_STATUS": status,
                                        "PATH": "/usr/bin:/bin"}, capture_output=True, text=True)
                log = (Path(temp) / "latest.log").read_text()
                self.assertNotEqual(result.returncode, 0, log)
                self.assertIn("RESULT=FAILED", log)
                self.assertNotIn("RESULT=OK", log)
                self.assertEqual((Path(temp) / "events").read_text(), "unmounted-test\n")
                if status == "0":
                    self.assertEqual(result.returncode, 7, log)
