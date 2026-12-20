from __future__ import annotations

import datetime as dt
import io
import json
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import Mock, call, patch

import yaml
from jinja2 import Environment

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts"))

from pi4_sd_backup import alert, plan, runner  # noqa: E402

# Captured read-only from raspi4-kensaku-02 on 2026-09-30.
SFDISK_DUMP = """label: dos
label-id: 0x8d29df8b
device: /dev/mmcblk0
unit: sectors
sector-size: 512

/dev/mmcblk0p1 : start=       16384, size=     1048576, type=c
/dev/mmcblk0p2 : start=     1064960, size=    60011520, type=83
"""
FSTAB = """proc            /proc           proc    defaults          0       0
PARTUUID=8d29df8b-01  /boot/firmware  vfat    defaults          0       2
PARTUUID=8d29df8b-02  /               ext4    defaults,noatime  0       1
"""
CMDLINE = "console=tty1 root=PARTUUID=8d29df8b-02 rootfstype=ext4 fsck.repair=yes rootwait quiet\n"

TARGET = plan.Target(host="raspi4-kensaku-02", address="192.168.10.50", user="tools05")


def snapshot(snapshot_id: str, host: str, part: str, run_id: str, size: int = 0) -> dict[str, object]:
    return {
        "id": snapshot_id,
        "hostname": host,
        "tags": [plan.BACKUP_TAG, f"part:{part}", f"run:{run_id}"],
        "summary": {"total_bytes_processed": size},
    }


def full_run(host: str, run_id: str, prefix: str) -> list[dict[str, object]]:
    return [snapshot(f"{prefix}-{part}", host, part, run_id, 1_000) for part in plan.PARTS]


class TargetsTest(unittest.TestCase):
    def test_loads_valid_targets(self) -> None:
        raw = json.dumps([{"host": "raspi4-a", "address": "192.168.10.5", "user": "tools03"}])
        self.assertEqual(plan.load_targets(raw), [plan.Target("raspi4-a", "192.168.10.5", "tools03", "sd")])

    def test_storage_type(self) -> None:
        record = {"host": "raspi4-a", "address": "1.2.3.4", "user": "u"}
        for value, expected in ((None, "sd"), ("sd", "sd"), ("ssd", "ssd")):
            raw = json.dumps([dict(record, storage_type=value)])
            self.assertEqual(plan.load_targets(raw)[0].storage_type, expected)
        for value in ("nvme", "", 123, False, []):
            with self.subTest(value=value), self.assertRaises(plan.PlanError):
                plan.load_targets(json.dumps([dict(record, storage_type=value)]))

    def test_inventory_and_rendered_targets(self) -> None:
        ansible = ROOT / "infrastructure/ansible"
        group_vars = yaml.safe_load((ansible / "group_vars/all.yml").read_text())
        valid_storage_types = group_vars["kiosk_valid_storage_types"]
        self.assertEqual(tuple(valid_storage_types), plan.VALID_STORAGE_TYPES)
        inventory = yaml.safe_load((ansible / "inventory.yml").read_text())
        hosts = inventory["all"]["children"]["clients"]["children"]["kiosk"]["hosts"]
        for name, host in hosts.items():
            raw_type = host.get("kiosk_storage_type")
            self.assertTrue(
                raw_type is None or (isinstance(raw_type, str) and raw_type in plan.VALID_STORAGE_TYPES),
                f"invalid kiosk_storage_type for {name}: {raw_type!r}",
            )
        ssd_hosts = {name for name, host in hosts.items() if host.get("kiosk_storage_type") == "ssd"}
        self.assertIn("raspi4-sendai-01", ssd_hosts)

        play = yaml.safe_load((ansible / "playbooks/deploy-pi4-sd-backup.yml").read_text())[0]
        tasks = play["tasks"]
        assert_idx, assert_task = next(
            (i, task) for i, task in enumerate(tasks)
            if "ansible.builtin.assert" in task
            and "kiosk_storage_type" in str(task["ansible.builtin.assert"].get("that", ""))
        )
        write_idx, write_task = next(
            (i, task) for i, task in enumerate(tasks)
            if task.get("ansible.builtin.copy", {}).get("dest") == "{{ pi4_sd_backup_targets_file }}"
        )
        self.assertLess(assert_idx, write_idx)

        env = Environment(trim_blocks=True, keep_trailing_newline=True)
        env.filters.update(to_json=json.dumps, difference=lambda items, excluded: [i for i in items if i not in excluded])
        assert_expr = env.compile_expression(assert_task["ansible.builtin.assert"]["that"][0])
        template = env.from_string(write_task["ansible.builtin.copy"]["content"])
        excluded = play["vars"]["pi4_sd_backup_excluded_hosts"]
        # Substitute resolved addresses for inventory expressions that require network vars.
        hostvars = {name: dict(host, ansible_host=name) for name, host in hosts.items()}
        active_hosts = [name for name in hosts if name not in excluded]

        for name in active_hosts:
            self.assertTrue(assert_expr(item=name, hostvars=hostvars, kiosk_valid_storage_types=valid_storage_types))

        def render():
            return template.render(groups={"kiosk": list(hosts)}, hostvars=hostvars,
                                   pi4_sd_backup_excluded_hosts=excluded)

        records = [
            {"host": name, "address": name, "user": host["ansible_user"],
             **({"storage_type": "ssd"} if name in ssd_hosts else {})}
            for name, host in hosts.items() if name not in excluded
        ]
        expected = "[\n" + ",\n".join("  " + json.dumps(record) for record in records) + "\n]\n"
        self.assertEqual(render(), expected)
        self.assertEqual(
            {t.host for t in plan.load_targets(render()) if t.storage_type == "ssd"},
            ssd_hosts - set(excluded),
        )

        sample = next(iter(ssd_hosts - set(excluded)))
        records_without_sample = [
            {k: v for k, v in record.items() if not (record["host"] == sample and k == "storage_type")}
            for record in records
        ]
        expected_without_sample = "[\n" + ",\n".join("  " + json.dumps(record) for record in records_without_sample) + "\n]\n"
        for sd_equiv in ("sd", None):
            hostvars[sample]["kiosk_storage_type"] = sd_equiv
            self.assertTrue(assert_expr(item=sample, hostvars=hostvars, kiosk_valid_storage_types=valid_storage_types))
            self.assertEqual(render(), expected_without_sample)
        del hostvars[sample]["kiosk_storage_type"]
        self.assertTrue(assert_expr(item=sample, hostvars=hostvars, kiosk_valid_storage_types=valid_storage_types))
        self.assertEqual(render(), expected_without_sample)

        for bad in ("nvme", "", 123, False, []):
            with self.subTest(bad=bad):
                hostvars[sample]["kiosk_storage_type"] = bad
                self.assertFalse(assert_expr(item=sample, hostvars=hostvars, kiosk_valid_storage_types=valid_storage_types))
                with self.assertRaises(plan.PlanError):
                    plan.load_targets(render())

    def test_rejects_shell_metacharacters_and_duplicates(self) -> None:
        for record in (
            {"host": "raspi4;rm", "address": "1.2.3.4", "user": "u"},
            {"host": "raspi4-a", "address": "1.2.3.4 -oProxyCommand=x", "user": "u"},
            {"host": "raspi4-a", "address": "1.2.3.4", "user": "u$(id)"},
        ):
            with self.assertRaises(plan.PlanError):
                plan.load_targets(json.dumps([record]))
        duplicate = {"host": "raspi4-a", "address": "1.2.3.4", "user": "u"}
        with self.assertRaises(plan.PlanError):
            plan.load_targets(json.dumps([duplicate, duplicate]))


class BackupCommandTest(unittest.TestCase):
    def test_rsync_excludes_by_storage_and_partition(self) -> None:
        ssd = plan.Target(TARGET.host, TARGET.address, TARGET.user, storage_type="ssd")
        chromium = ("GPUCache", "IndexedDB", "Service Worker")
        self.assertEqual(plan.SSD_ROOT_EXCLUDES, tuple(f"/home/*/.config/chromium/*/{name}" for name in chromium))
        for target, paths in ((TARGET, plan.ROOT_EXCLUDES), (ssd, plan.ROOT_EXCLUDES + plan.SSD_ROOT_EXCLUDES)):
            args = plan.rsync_args(target, "root", "/m", ssh_user="u")
            self.assertEqual([a for a in args if a.startswith("--exclude=")], [f"--exclude={p}" for p in paths])
        boot = plan.rsync_args(ssd, "boot", "/m", ssh_user="u")
        self.assertEqual(boot, plan.rsync_args(TARGET, "boot", "/m", ssh_user="u"))
        self.assertFalse(any(a.startswith("--exclude=") for a in boot))

    def test_rsync_bandwidth_limit_defaults_to_5000_kib_per_second(self) -> None:
        args = plan.rsync_args(TARGET, "root", "/m", ssh_user="u")
        self.assertIn("--bwlimit=5000", args)

    def test_zero_disables_rsync_bandwidth_limit(self) -> None:
        args = plan.rsync_args(TARGET, "boot", "/m", ssh_user="u", bwlimit=0)
        self.assertFalse(any(arg.startswith("--bwlimit") for arg in args))

    def test_table_is_streamed_over_ssh_as_the_pi5_deploy_user(self) -> None:
        args = plan.backup_args(TARGET, "table", "20260930T120000Z", ssh_user="denkon5sd02")

        self.assertEqual(args[:2], ["backup", "--quiet"])
        self.assertIn("--stdin-from-command", args)
        self.assertEqual(args[args.index("--host") + 1], "raspi4-kensaku-02")
        self.assertIn("run:20260930T120000Z", args)
        command = args[args.index("--") + 1:]
        self.assertEqual(command[:4], ["runuser", "-u", "denkon5sd02", "--"])
        self.assertIn("tools05@192.168.10.50", command)
        self.assertTrue(command[-1].startswith("sudo -n sh -c "))
        self.assertIn("sfdisk --dump", command[-1])
        with self.assertRaises(plan.PlanError):
            plan.backup_args(TARGET, "root", "20260930T120000Z", ssh_user="denkon5sd02")
        with self.assertRaises(plan.PlanError):
            plan.remote_script("root")

    def test_root_is_fetched_with_rsync_reading_through_sudo_on_the_kiosk(self) -> None:
        args = plan.rsync_args(TARGET, "root", "/m/raspi4-kensaku-02/root", ssh_user="denkon5sd02")

        self.assertEqual(args[0], "rsync")
        for option in ("-aH", "-A", "-X", "--numeric-ids", "--one-file-system", "--delete", "--delete-excluded"):
            self.assertIn(option, args)
        self.assertIn("--rsync-path=sudo -n rsync", args)
        rsh = next(arg for arg in args if arg.startswith("--rsh="))
        self.assertTrue(rsh.startswith("--rsh=runuser -u denkon5sd02 -- ssh -o BatchMode=yes"))
        self.assertNotIn("'", rsh)
        for path in ("/var/log/journal", "/var/cache/apt/archives", "/home/*/.cache", "/swapfile", "/var/swap"):
            self.assertIn(f"--exclude={path}", args)
        self.assertEqual(args[-2:], ["tools05@192.168.10.50:/", "/m/raspi4-kensaku-02/root/"])

    def test_boot_is_fetched_without_acls_or_root_excludes(self) -> None:
        args = plan.rsync_args(TARGET, "boot", "/m/raspi4-kensaku-02/boot", ssh_user="denkon5sd02")

        self.assertNotIn("-A", args)
        self.assertFalse(any(arg.startswith("--exclude=") for arg in args))
        self.assertEqual(args[-2], "tools05@192.168.10.50:/boot/firmware/")
        ipv6 = plan.Target("raspi4-a", "fd7a::1", "tools01")
        self.assertEqual(plan.rsync_args(ipv6, "boot", "/m", ssh_user="u")[-2], "tools01@[fd7a::1]:/boot/firmware/")
        with self.assertRaises(plan.PlanError):
            plan.rsync_args(TARGET, "table", "/m", ssh_user="denkon5sd02")
        with self.assertRaises(plan.PlanError):
            plan.rsync_args(TARGET, "root", "/m", ssh_user="u$(id)")

    def test_mirror_snapshot_stores_the_directory_with_the_run_tags(self) -> None:
        mirror = plan.mirror_path("/m", "raspi4-kensaku-02", "root")
        args = plan.mirror_backup_args(TARGET, "root", "20260930T120000Z", mirror)

        self.assertEqual(str(mirror), "/m/raspi4-kensaku-02/root")
        self.assertNotIn("--stdin-from-command", args)
        self.assertEqual(args[-1], "/m/raspi4-kensaku-02/root")
        for tag in (plan.BACKUP_TAG, "part:root", "run:20260930T120000Z"):
            self.assertIn(tag, args)
        with self.assertRaises(plan.PlanError):
            plan.mirror_path("/m", "../etc", "root")

    def test_only_vanished_files_are_tolerated(self) -> None:
        self.assertEqual(plan.RSYNC_OK_EXIT_CODES, (0, 24))


class PartSourceTest(unittest.TestCase):
    def test_tells_old_tar_snapshots_from_mirrored_trees(self) -> None:
        old = {"id": "a", "paths": ["/root.tar"]}
        new = {"id": "b", "paths": ["/var/lib/raspi-pi4-sd-backup/mirror/raspi4-a/root"]}
        self.assertEqual(plan.part_source(old, "root"), plan.PartSource("tar", "/root.tar"))
        self.assertEqual(plan.part_source({"id": "c", "paths": ["/boot.tar"]}, "boot").kind, "tar")
        self.assertEqual(plan.part_source(new, "root"), plan.PartSource("tree", new["paths"][0]))

    def test_refuses_unexpected_paths(self) -> None:
        for snapshot in ({"id": "a"}, {"id": "a", "paths": ["/x", "/y"]}, {"id": "a", "paths": ["relative"]},
                         {"id": "a", "paths": ["/m/../root"]}, {"id": "a", "paths": ["/etc"]},
                         {"id": "a", "paths": ["/boot.tar"]}):
            with self.assertRaises(plan.PlanError):
                plan.part_source(snapshot, "root")
        with self.assertRaises(plan.PlanError):
            plan.part_source({"id": "a", "paths": ["/partition-table.sfdisk"]}, "table")

    def test_restore_refuses_a_bad_snapshot_before_touching_the_card(self) -> None:
        snapshots = full_run("raspi4-a", "20261004T030000Z", "r")
        for record in snapshots:
            record["paths"] = ["/etc"]
        calls: list[list[str]] = []

        def fake_run(args, **_kwargs):
            calls.append(list(args))
            return subprocess.CompletedProcess(args, 0, b"", b"")

        settings = runner.Settings("/local", "", "/pw", "/rc", "/t", "denkon5sd02")
        with self.assertRaises(plan.PlanError):
            runner.cmd_restore(settings, FakeRestic(snapshots), "raspi4-a", "/dev/sdb", "raspi4-a", fake_run)
        self.assertEqual(calls, [])

    def test_restore_uses_tar_for_old_runs_and_restic_restore_for_trees(self) -> None:
        restic = FakeRestic([])
        with patch.object(runner, "_dump_into") as dump:
            runner._restore_part(restic, {"id": "old", "paths": ["/root.tar"]}, "root", "/mnt/r")
        dump.assert_called_once_with(restic, "old", "root.tar", "/mnt/r")
        self.assertEqual(restic.calls, [])

        runner._restore_part(restic, {"id": "new", "paths": ["/m/raspi4-a/boot"]}, "boot", "/mnt/b")
        self.assertEqual(restic.calls, [["restore", "new:/m/raspi4-a/boot", "--target", "/mnt/b"]])


class RetentionTest(unittest.TestCase):
    def test_latest_complete_run_ignores_partial_runs(self) -> None:
        snapshots = full_run("raspi4-a", "20260920T030000Z", "old") + [
            snapshot("new-table", "raspi4-a", "table", "20260927T030000Z"),
            snapshot("new-boot", "raspi4-a", "boot", "20260927T030000Z"),
        ]
        run = plan.latest_complete_run(snapshots, "raspi4-a")
        self.assertEqual(run.run_id, "20260920T030000Z")
        self.assertEqual(run.snapshot_ids["root"], "old-root")
        with self.assertRaises(plan.PlanError):
            plan.latest_complete_run(snapshots, "raspi4-b")

    def test_keeps_four_weeks_and_six_months_per_host(self) -> None:
        start = dt.datetime(2026, 1, 4, 3, 0)
        snapshots = []
        run_ids = []
        for week in range(40):
            run_id = (start + dt.timedelta(weeks=week)).strftime("%Y%m%dT%H%M%SZ")
            run_ids.append(run_id)
            snapshots += full_run("raspi4-a", run_id, run_id)
        forgotten = set(plan.snapshots_to_forget(snapshots))
        kept_runs = {run for run in run_ids if f"{run}-root" not in forgotten}

        self.assertTrue(set(run_ids[-4:]) <= kept_runs)
        self.assertLessEqual(len(kept_runs), 4 + 6)
        self.assertGreaterEqual(len(kept_runs), 6)
        for run in kept_runs:
            self.assertNotIn(f"{run}-table", forgotten)
            self.assertNotIn(f"{run}-boot", forgotten)

    def test_partial_run_newer_than_complete_is_kept_older_is_dropped(self) -> None:
        snapshots = (
            [snapshot("stale-table", "raspi4-a", "table", "20260901T030000Z")]
            + full_run("raspi4-a", "20260920T030000Z", "good")
            + [snapshot("fresh-table", "raspi4-a", "table", "20260927T030000Z")]
        )
        self.assertEqual(plan.snapshots_to_forget(snapshots), ["stale-table"])


class RestoreTest(unittest.TestCase):
    def test_table_keeps_label_id_and_fills_the_card(self) -> None:
        table = plan.fill_card_table(SFDISK_DUMP)

        self.assertIn("label-id: 0x8d29df8b", table)
        self.assertNotIn("device:", table)
        self.assertIn("start=       16384, size=     1048576", table)
        root_line = [line for line in table.splitlines() if "start=     1064960" in line][0]
        self.assertNotIn("size=", root_line)

    def test_table_must_have_two_partitions_and_label_id(self) -> None:
        with self.assertRaises(plan.PlanError):
            plan.fill_card_table(SFDISK_DUMP.replace("label-id: 0x8d29df8b\n", ""))
        with self.assertRaises(plan.PlanError):
            plan.fill_card_table(SFDISK_DUMP.replace("/dev/mmcblk0p2", "#"))

    def test_partuuids_referenced_at_boot(self) -> None:
        self.assertEqual(plan.referenced_partuuids(FSTAB, CMDLINE), {"8d29df8b-01", "8d29df8b-02"})

    def test_partition_names(self) -> None:
        self.assertEqual(plan.partition_path("/dev/sdb", 2), "/dev/sdb2")
        self.assertEqual(plan.partition_path("/dev/mmcblk1", 1), "/dev/mmcblk1p1")

    def test_device_safety(self) -> None:
        good = plan.DeviceFacts("/dev/sdb", 32_000_000_000, True, "usb", [], False)
        plan.check_restore_device(good, required_bytes=10_000_000_000)
        sd_slot = plan.DeviceFacts("/dev/mmcblk0", 31_900_000_000, False, "mmc", [], False)
        plan.check_restore_device(sd_slot, required_bytes=10_000_000_000)
        refusals = [
            plan.DeviceFacts("/dev/mmcblk0", 31_900_000_000, False, "mmc", [], True),
            plan.DeviceFacts("/dev/sdb", 32_000_000_000, False, "mmc", [], False),
            plan.DeviceFacts("/dev/sdb1", 32_000_000_000, True, "usb", [], False),
            plan.DeviceFacts("/dev/sda", 1_000_000_000_000, False, "usb", [], True),
            plan.DeviceFacts("/dev/sdb", 32_000_000_000, False, "sata", [], False),
            plan.DeviceFacts("/dev/sdb", 32_000_000_000, True, "usb", ["/media/x"], False),
            plan.DeviceFacts("/dev/sdb", 8_000_000_000, True, "usb", [], False),
        ]
        for facts in refusals:
            with self.assertRaises(plan.PlanError):
                plan.check_restore_device(facts, required_bytes=10_000_000_000)


class FakeRestic(runner.Restic):
    def __init__(
        self,
        snapshots: list[dict[str, object]],
        fail_hosts: set[str] = frozenset(),
        backup_codes: dict[tuple[str, str], int] | None = None,
        repository: str = "/local",
        fail_copy: bool = False,
        fail_commands: dict[str, int] | None = None,
        stderr: bytes | str = b"",
        repository_exists: bool = True,
    ) -> None:
        settings = runner.Settings("/local", "rclone:google-drive:x", "/pw", "/rc", "/targets", "denkon5sd02")
        super().__init__(settings, repository)
        self.calls: list[list[str]] = []
        self.stored = snapshots
        self.fail_hosts = fail_hosts
        self.backup_codes = backup_codes or {}
        self.fail_copy = fail_copy
        self.fail_commands = fail_commands or {}
        self.stderr = stderr
        self.repository_exists = repository_exists

    def __call__(self, args, *, check=True, capture=True):  # type: ignore[override]
        self.calls.append(list(args))
        code = 0
        if args[0] == "cat" and not self.repository_exists:
            code = 1
        if args[0] in self.fail_commands:
            code = self.fail_commands[args[0]]
            if check:
                raise subprocess.CalledProcessError(code, ["restic", *args], stderr=self.stderr)
        if args[0] == "copy" and self.fail_copy:
            raise subprocess.CalledProcessError(1, ["restic", *args], stderr=self.stderr)
        if args[0] == "backup":
            host = args[args.index("--host") + 1]
            part = next(arg for arg in args if arg.startswith("part:"))[len("part:"):]
            code = self.backup_codes.get((host, part), 1 if host in self.fail_hosts else 0)
        if args[0] == "snapshots":
            return subprocess.CompletedProcess(args, 0, json.dumps(self.stored).encode(), b"")
        return subprocess.CompletedProcess(args, code, b"", self.stderr)


class FakeRsync:
    def __init__(self, codes: dict[tuple[str, str], int] | None = None) -> None:
        self.calls: list[list[str]] = []
        self.codes = codes or {}

    def __call__(self, args, **_kwargs):
        self.calls.append(list(args))
        source = args[-2]
        part = "boot" if source.endswith("/boot/firmware/") else "root"
        user = source.split("@")[0]
        host = {"tools01": "raspi4-a", "tools02": "raspi4-b"}[user]
        code = self.codes.get((host, part), 0)
        return subprocess.CompletedProcess(args, code, None, b"rsync error\n" if code else b"")


class FetchMirrorsTest(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.env = {
            "PI4_SD_BACKUP_MIRROR_ROOT": directory.name,
            "PI4_SD_BACKUP_PI5_SSH_USER": "denkon5sd02",
        }
        self.sleep = Mock()
        self.output = io.StringIO()

    def fetch(self, *codes: int) -> bool:
        self.run_rsync = Mock(side_effect=[
            subprocess.CompletedProcess(["rsync"], code, stderr=b"rsync error\n" if code else b"")
            for code in codes
        ])
        with redirect_stdout(self.output):
            result = runner.fetch_mirrors(runner.Settings.from_env(self.env), TARGET, self.run_rsync, self.sleep)
        self.events = [json.loads(line) for line in self.output.getvalue().splitlines()]
        return result

    def test_invalid_rsync_settings_are_rejected(self) -> None:
        for suffix in ("BWLIMIT", "RETRIES", "RETRY_WAIT_SECONDS"):
            name = f"PI4_SD_BACKUP_RSYNC_{suffix}"
            for value in ("-1", "", "1.5", "abc"):
                with self.subTest(name=name, value=value):
                    with self.assertRaisesRegex(plan.PlanError, name):
                        runner.Settings.from_env({name: value})

    def test_zero_bandwidth_setting_disables_limit_for_both_parts(self) -> None:
        self.env["PI4_SD_BACKUP_RSYNC_BWLIMIT"] = "0"
        self.assertTrue(self.fetch(0, 0))
        for invocation in self.run_rsync.call_args_list:
            self.assertFalse(any(arg.startswith("--bwlimit") for arg in invocation.args[0]))

    def test_disconnect_retries_only_the_failed_part_with_the_same_arguments(self) -> None:
        self.env["PI4_SD_BACKUP_RSYNC_BWLIMIT"] = "1200"
        self.env["PI4_SD_BACKUP_RSYNC_RETRY_WAIT_SECONDS"] = "17"
        self.assertTrue(self.fetch(0, 255, 0))
        self.sleep.assert_called_once_with(17)
        boot, root, retry = self.run_rsync.call_args_list
        self.assertIn("--bwlimit=1200", boot.args[0])
        self.assertIn("--bwlimit=1200", root.args[0])
        self.assertEqual(root, retry)
        self.assertEqual([e["event"] for e in self.events], ["part_fetched", "fetch_retry", "part_fetched"])
        event = self.events[1]
        self.assertEqual(event["host"], TARGET.host)
        self.assertEqual(event["part"], "root")
        self.assertEqual(event["attempt"], 1)
        self.assertEqual(event["exit_code"], 255)

    def test_persistent_disconnect_exhausts_two_default_retries(self) -> None:
        self.assertFalse(self.fetch(255, 255, 255))
        self.assertEqual(self.run_rsync.call_count, 3)
        self.assertEqual(self.sleep.call_args_list, [call(300), call(300)])
        self.assertEqual([e["event"] for e in self.events], ["fetch_retry", "fetch_retry", "fetch_failed"])
        self.assertEqual([e["attempt"] for e in self.events[:2]], [1, 2])
        self.assertEqual(self.events[-1]["exit_code"], 255)
        self.assertEqual(self.events[-1]["stderr"], "rsync error")

    def test_retries_are_counted_separately_for_each_part(self) -> None:
        self.env["PI4_SD_BACKUP_RSYNC_RETRIES"] = "1"
        self.assertTrue(self.fetch(255, 0, 255, 24))
        retries = [e for e in self.events if e["event"] == "fetch_retry"]
        self.assertEqual([(e["part"], e["attempt"]) for e in retries], [("boot", 1), ("root", 1)])

    def test_zero_retries_fails_immediately_on_disconnect(self) -> None:
        self.env["PI4_SD_BACKUP_RSYNC_RETRIES"] = "0"
        self.assertFalse(self.fetch(255))
        self.sleep.assert_not_called()
        self.assertEqual([e["event"] for e in self.events], ["fetch_failed"])

    def test_different_error_stops_remaining_retries(self) -> None:
        self.assertFalse(self.fetch(255, 23))
        self.sleep.assert_called_once_with(300)
        self.assertEqual([e["event"] for e in self.events], ["fetch_retry", "fetch_failed"])
        self.assertEqual(self.events[-1]["exit_code"], 23)

    def test_other_failures_do_not_retry(self) -> None:
        self.assertFalse(self.fetch(23))
        self.run_rsync.assert_called_once()
        self.sleep.assert_not_called()
        self.assertEqual([e["event"] for e in self.events], ["fetch_failed"])
        self.assertEqual(self.events[0]["exit_code"], 23)


class BackupRunTest(unittest.TestCase):
    def run_backup(
        self,
        restic: FakeRestic,
        hosts: list[str],
        offsite: FakeRestic | None = None,
        rsync: FakeRsync | None = None,
    ) -> int:
        with tempfile.TemporaryDirectory() as directory:
            targets = Path(directory) / "targets.json"
            targets.write_text(
                json.dumps(
                    [
                        {"host": "raspi4-a", "address": "10.0.0.1", "user": "tools01"},
                        {"host": "raspi4-b", "address": "10.0.0.2", "user": "tools02"},
                    ]
                ),
                encoding="utf-8",
            )
            mirror_root = Path(directory) / "mirror"
            settings = runner.Settings("/local", "rclone:google-drive:x", "/pw", "/rc", str(targets), "denkon5sd02",
                                       str(mirror_root))
            when = dt.datetime(2026, 10, 4, 3, 0, tzinfo=dt.timezone.utc)
            code = runner.cmd_backup(settings, restic, hosts, when, offsite, rsync or FakeRsync())
            self.mirror_mode = mirror_root.stat().st_mode & 0o777 if mirror_root.exists() else None
            return code

    def test_unlocks_before_backup_and_offsite_copy_without_remove_all(self) -> None:
        local = FakeRestic([])
        offsite = FakeRestic([], repository="rclone:google-drive:x", repository_exists=False)
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(self.run_backup(local, ["raspi4-a"], offsite), 0)

        self.assertEqual(local.calls[:2], [["cat", "config"], ["unlock"]])
        self.assertEqual(local.calls[2][0], "backup")
        self.assertEqual(self.mirror_mode, 0o700)
        self.assertEqual(offsite.calls[:3], [["cat", "config"], ["init"], ["unlock"]])
        self.assertEqual(offsite.calls[3][0], "copy")
        self.assertTrue(all("--remove-all" not in call for call in local.calls + offsite.calls))
        finished = json.loads(output.getvalue().splitlines()[-1])
        self.assertTrue(finished["retention_ok"])

    def test_offsite_init_failure_does_not_unlock_or_copy(self) -> None:
        offsite = FakeRestic([], repository="rclone:google-drive:x", repository_exists=False,
                             fail_commands={"init": 1})
        self.assertEqual(self.run_backup(FakeRestic([]), ["raspi4-a"], offsite), 1)
        self.assertEqual(offsite.calls, [["cat", "config"], ["init"]])

    def test_retention_failure_still_copies_offsite_and_finishes(self) -> None:
        local = FakeRestic([snapshot("orphan", "raspi4-a", "table", "20260101T030000Z")]
                           + full_run("raspi4-a", "20260927T030000Z", "recent"),
                           fail_commands={"forget": 11}, stderr=b"details\nrepository is already locked\n")
        offsite = FakeRestic([], repository="rclone:google-drive:x")
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(self.run_backup(local, ["raspi4-a"], offsite), 1)

        self.assertTrue(any(call[0] == "copy" for call in offsite.calls))
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        failure = next(event for event in events if event["event"] == "retention_failed")
        self.assertEqual(failure["repository"], "/local")
        self.assertEqual(failure["exit_code"], 11)
        self.assertEqual(failure["stderr"], "repository is already locked")
        self.assertEqual(events[-1]["event"], "backup_finished")
        self.assertFalse(events[-1]["retention_ok"])
        self.assertTrue(events[-1]["offsite_ok"])

    def test_unlock_failures_log_stderr_and_continue(self) -> None:
        local = FakeRestic([], fail_commands={"unlock": 11}, stderr=b"details\nlocal locked\n")
        offsite = FakeRestic([], repository="rclone:google-drive:x",
                            fail_commands={"unlock": 11}, stderr="details\noffsite locked\n")
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(self.run_backup(local, ["raspi4-a"], offsite), 0)

        events = [json.loads(line) for line in output.getvalue().splitlines()]
        failures = [event for event in events if event["event"] == "unlock_failed"]
        self.assertEqual([event["stderr"] for event in failures], ["local locked", "offsite locked"])
        self.assertEqual([event["exit_code"] for event in failures], [11, 11])
        self.assertTrue(any(call[0] == "backup" for call in local.calls))
        self.assertTrue(any(call[0] == "copy" for call in offsite.calls))

    def test_part_and_offsite_failures_log_only_last_stderr_line(self) -> None:
        local = FakeRestic([], fail_hosts={"raspi4-a"}, stderr=b"details\n" + b"x" * 350 + b"\n")
        offsite = FakeRestic([], repository="rclone:google-drive:x", fail_copy=True,
                            stderr=b"details\ncopy failed\n")
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(self.run_backup(local, ["raspi4-a"], offsite), 1)

        events = [json.loads(line) for line in output.getvalue().splitlines()]
        part = next(event for event in events if event["event"] == "part_failed")
        self.assertEqual(part["stderr"], "x" * 300)
        offsite_failure = next(event for event in events if event["event"] == "offsite_failed")
        self.assertEqual(offsite_failure["stderr"], "copy failed")

    def test_main_command_failure_logs_stderr_when_present(self) -> None:
        for stderr in (b"details\ncommand failed\n", None):
            with self.subTest(stderr=stderr):
                output = io.StringIO()
                error = subprocess.CalledProcessError(11, ["restic", "cat", "config"], stderr=stderr)
                with patch.object(runner, "cmd_backup", side_effect=error), redirect_stdout(output):
                    self.assertEqual(runner.main(["backup"]), 3)
                event = json.loads(output.getvalue())
                self.assertEqual(event["event"], "command_failed")
                if stderr:
                    self.assertEqual(event["stderr"], "command failed")
                else:
                    self.assertNotIn("stderr", event)

    def test_backs_up_three_parts_per_host_and_reports_failures(self) -> None:
        restic = FakeRestic([], fail_hosts={"raspi4-b"})
        rsync = FakeRsync()
        output = io.StringIO()
        with redirect_stdout(output):
            exit_code = self.run_backup(restic, [], rsync=rsync)

        self.assertEqual(exit_code, 1)
        backups = [call for call in restic.calls if call[0] == "backup"]
        a_parts = [next(arg for arg in call if arg.startswith("part:")) for call in backups if "raspi4-a" in call]
        self.assertEqual(a_parts, ["part:boot", "part:root", "part:table"])
        a_backups = [call for call in backups if "raspi4-a" in call]
        self.assertTrue(a_backups[1][-1].endswith("/mirror/raspi4-a/root"))
        # Both mirrors are fetched before any snapshot is taken.
        self.assertEqual([call[-2] for call in rsync.calls[:2]], ["tools01@10.0.0.1:/boot/firmware/", "tools01@10.0.0.1:/"])
        # The failing host stops after its first part.
        self.assertEqual(len([call for call in backups if "raspi4-b" in call]), 1)
        self.assertTrue(all("run:20261004T030000Z" in call for call in backups))

    def test_failed_fetch_takes_no_snapshot_of_that_host(self) -> None:
        restic = FakeRestic([])
        rsync = FakeRsync({("raspi4-b", "root"): 23})
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(self.run_backup(restic, [], rsync=rsync), 1)

        backups = [call for call in restic.calls if call[0] == "backup"]
        self.assertEqual(len([call for call in backups if "raspi4-a" in call]), 3)
        self.assertFalse([call for call in backups if "raspi4-b" in call])
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        failure = next(event for event in events if event["event"] == "fetch_failed")
        self.assertEqual((failure["host"], failure["part"], failure["exit_code"]), ("raspi4-b", "root", 23))
        self.assertEqual(events[-1]["failed_hosts"], ["raspi4-b"])

    def test_vanished_files_during_fetch_are_not_a_failure(self) -> None:
        restic = FakeRestic([])
        with redirect_stdout(io.StringIO()):
            self.assertEqual(self.run_backup(restic, ["raspi4-a"], rsync=FakeRsync({("raspi4-a", "root"): 24})), 0)
        self.assertEqual(len([call for call in restic.calls if call[0] == "backup"]), 3)

    def test_snapshot_saved_with_unreadable_files_is_forgotten(self) -> None:
        partial = snapshot("partial-root", "raspi4-a", "root", "20261004T030000Z")
        restic = FakeRestic([partial], backup_codes={("raspi4-a", "root"): 3})
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(self.run_backup(restic, ["raspi4-a"]), 1)

        lookup = next(call for call in restic.calls if call[0] == "snapshots" and "--host" in call)
        self.assertIn("pi4-sd,part:root,run:20261004T030000Z", lookup)
        self.assertIn(["forget", "--quiet", "partial-root"], restic.calls)
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual(events[-1]["failed_hosts"], ["raspi4-a"])

    def test_run_stays_incomplete_when_the_partial_snapshot_cannot_be_forgotten(self) -> None:
        partial = snapshot("partial-root", "raspi4-a", "root", "20261004T030000Z")
        restic = FakeRestic([partial], backup_codes={("raspi4-a", "root"): 3}, fail_commands={"forget": 11})
        with redirect_stdout(io.StringIO()):
            self.assertEqual(self.run_backup(restic, ["raspi4-a"]), 1)
        parts = [next(arg for arg in call if arg.startswith("part:")) for call in restic.calls if call[0] == "backup"]
        # Without its table the run is never a complete backup, so restore cannot pick it.
        self.assertEqual(parts, ["part:boot", "part:root"])

    def test_second_backup_is_refused_while_one_runs(self) -> None:
        import fcntl

        with tempfile.TemporaryDirectory() as directory:
            settings = runner.Settings("/local", "", "/pw", "/rc", "/targets.json", "denkon5sd02", directory)
            with open(Path(directory) / ".lock", "w", encoding="utf-8") as held:
                fcntl.flock(held, fcntl.LOCK_EX)
                with patch.object(runner, "load_targets", return_value=[]), self.assertRaises(plan.PlanError):
                    runner.cmd_backup(settings, FakeRestic([]), [], dt.datetime(2026, 10, 4, tzinfo=dt.timezone.utc),
                                      None, FakeRsync())

    def test_forgets_and_prunes_only_when_something_expired(self) -> None:
        restic = FakeRestic(full_run("raspi4-a", "20260101T030000Z", "ancient")
                            + [snapshot("orphan", "raspi4-a", "table", "20251201T030000Z")]
                            + full_run("raspi4-a", "20260927T030000Z", "recent"))
        self.assertEqual(self.run_backup(restic, ["raspi4-a"]), 0)
        forget = [call for call in restic.calls if call[0] == "forget"]
        self.assertEqual(forget, [["forget", "--quiet", "orphan"]])
        self.assertIn(["prune", "--quiet"], restic.calls)

    def test_copies_to_google_drive_after_the_local_backup(self) -> None:
        local = FakeRestic([])
        offsite = FakeRestic([], repository="rclone:google-drive:x")
        self.assertEqual(self.run_backup(local, ["raspi4-a"], offsite), 0)

        self.assertTrue(all(call[0] != "copy" for call in local.calls))
        copy = [call for call in offsite.calls if call[0] == "copy"][0]
        self.assertEqual(copy[copy.index("--from-repo") + 1], "/local")
        self.assertIn("pi4-sd", copy)

    def test_offsite_failure_keeps_the_local_backup_but_fails_the_run(self) -> None:
        local = FakeRestic([])
        offsite = FakeRestic([], repository="rclone:google-drive:x", fail_copy=True)
        self.assertEqual(self.run_backup(local, ["raspi4-a"], offsite), 1)
        self.assertEqual(len([call for call in local.calls if call[0] == "backup"]), 3)

    def test_unknown_host_is_refused(self) -> None:
        with self.assertRaises(plan.PlanError):
            self.run_backup(FakeRestic([]), ["raspi4-z"])


class FailureAlertTest(unittest.TestCase):
    def send(self, *lines: str, env: dict[str, str] | None = None) -> list[str]:
        calls: list[list[str]] = []

        def fake_run(args, **_kwargs):
            calls.append(args)
            return subprocess.CompletedProcess(args, 0, "\n".join(lines), "")

        settings = {"MONITOR_INVOCATION_ID": "abc", "PI4_SD_BACKUP_ALERT_SCRIPT": "/alert.sh"}
        self.assertEqual(alert.main(settings if env is None else env, fake_run), 0)
        self.assertEqual(calls[-1][:3], ["/bin/bash", "/alert.sh", "storage-backup-pi4-sd-failed"])
        return calls[-1]

    def test_names_every_problem_of_the_finished_run(self) -> None:
        finished = {"event": "backup_finished", "failed_hosts": ["a", "b"], "offsite_ok": False, "retention_ok": False}
        self.assertEqual(
            self.send("Starting", json.dumps(finished))[3],
            "端末のSDカードのバックアップが失敗しました"
            "(取れなかった端末: a、b。Google Driveへの写しに失敗。古いバックアップの整理に失敗)",
        )

    def test_unfinished_run_still_alerts(self) -> None:
        stopped = "端末のSDカードのバックアップが途中で止まりました"
        self.assertEqual(self.send('{"event": "host_start"}')[3], stopped)
        self.assertEqual(self.send(env={"PI4_SD_BACKUP_ALERT_SCRIPT": "/alert.sh"})[3], stopped)

    def test_failed_backup_unit_starts_the_alert_unit(self) -> None:
        ansible = ROOT / "infrastructure/ansible"
        unit = (ansible / "templates/raspi-pi4-sd-backup.service.j2").read_text(encoding="utf-8")
        playbook = (ansible / "playbooks/deploy-pi4-sd-backup.yml").read_text(encoding="utf-8")
        self.assertIn("OnFailure={{ pi4_sd_backup_alert_service_name }}", unit.split("[Service]")[0])
        self.assertIn("src: raspi-pi4-sd-backup-alert.service.j2", playbook)
        self.assertIn("- alert.py", playbook)


if __name__ == "__main__":
    unittest.main()
