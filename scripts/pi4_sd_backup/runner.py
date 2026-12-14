"""CLI for the Pi4 SD backup: ``backup``, ``list`` and ``restore``.

Runs on the Business Pi5 as root. Secrets are read from files by path only
and never printed.
"""

from __future__ import annotations

import argparse
import datetime as dt
import fcntl
import json
import os
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Mapping, Sequence

from . import plan

# The Pi5 SSD holds the working copy so a card can be rebuilt over the LAN in
# minutes; Google Drive holds an off-site copy for when the Pi5 itself is lost.
DEFAULT_REPOSITORY = "/var/lib/raspi-pi4-sd-backup/repository"
DEFAULT_OFFSITE_REPOSITORY = "rclone:google-drive:RaspberryPiSystem_002/pi4-sd"
# Per-kiosk copies of / and /boot/firmware that rsync keeps up to date, so only
# changed files cross the network; restic then snapshots them on the Pi5.
DEFAULT_MIRROR_ROOT = "/var/lib/raspi-pi4-sd-backup/mirror"
DEFAULT_TARGETS_FILE = "/etc/raspi-pi4-sd-backup/targets.json"
# The Business Pi5 DR lane already keeps these under offline custody; the Pi4
# lane is a separate repository that reuses them rather than adding new secrets.
DEFAULT_PASSWORD_FILE = "/etc/raspi-google-drive-dr/restic-password"
DEFAULT_RCLONE_CONFIG = "/etc/raspi-google-drive-dr/rclone.conf"
RESTORE_MARGIN = 1.15


def log(event: str, **fields: object) -> None:
    record = {"time": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"), "event": event, **fields}
    print(json.dumps(record, ensure_ascii=False), flush=True)


def stderr_fields(stderr: bytes | str | None) -> dict[str, str]:
    if isinstance(stderr, bytes):
        stderr = stderr.decode("utf-8", errors="replace")
    lines = (stderr or "").rstrip().splitlines()
    return {"stderr": lines[-1][-300:]} if lines else {}


@dataclass(frozen=True)
class Settings:
    repository: str
    offsite_repository: str
    password_file: str
    rclone_config: str
    targets_file: str
    ssh_user: str
    mirror_root: str = DEFAULT_MIRROR_ROOT
    rsync_bwlimit: int = plan.DEFAULT_RSYNC_BWLIMIT
    rsync_retries: int = 2
    rsync_retry_wait_seconds: int = 300

    @classmethod
    def from_env(cls, env: Mapping[str, str]) -> "Settings":
        def nonnegative_int(name: str, default: int) -> int:
            value = env.get(name, str(default))
            if not value.isascii() or not value.isdecimal():
                raise plan.PlanError(f"{name} must be a non-negative integer")
            return int(value)

        return cls(
            repository=env.get("PI4_SD_BACKUP_REPOSITORY", DEFAULT_REPOSITORY),
            # An empty value turns the off-site copy off.
            offsite_repository=env.get("PI4_SD_BACKUP_OFFSITE_REPOSITORY", DEFAULT_OFFSITE_REPOSITORY),
            password_file=env.get("PI4_SD_BACKUP_PASSWORD_FILE", DEFAULT_PASSWORD_FILE),
            rclone_config=env.get("PI4_SD_BACKUP_RCLONE_CONFIG", DEFAULT_RCLONE_CONFIG),
            targets_file=env.get("PI4_SD_BACKUP_TARGETS", DEFAULT_TARGETS_FILE),
            ssh_user=env.get("PI4_SD_BACKUP_PI5_SSH_USER", ""),
            mirror_root=env.get("PI4_SD_BACKUP_MIRROR_ROOT", DEFAULT_MIRROR_ROOT),
            rsync_bwlimit=nonnegative_int("PI4_SD_BACKUP_RSYNC_BWLIMIT", cls.rsync_bwlimit),
            rsync_retries=nonnegative_int("PI4_SD_BACKUP_RSYNC_RETRIES", cls.rsync_retries),
            rsync_retry_wait_seconds=nonnegative_int(
                "PI4_SD_BACKUP_RSYNC_RETRY_WAIT_SECONDS", cls.rsync_retry_wait_seconds
            ),
        )

    def restic_env(self, repository: str) -> dict[str, str]:
        env = {
            key: value
            for key, value in os.environ.items()
            if key not in {"RESTIC_PASSWORD", "RESTIC_PASSWORD_COMMAND", "RESTIC_PROGRESS_FPS"}
        }
        env.update(
            {
                "RESTIC_REPOSITORY": repository,
                "RESTIC_PASSWORD_FILE": self.password_file,
                "RCLONE_CONFIG": self.rclone_config,
            }
        )
        return env


Run = Callable[..., subprocess.CompletedProcess]


class Restic:
    def __init__(self, settings: Settings, repository: str | None = None, run: Run = subprocess.run) -> None:
        self.settings = settings
        self.repository = repository or settings.repository
        self.run = run

    def env(self) -> dict[str, str]:
        return self.settings.restic_env(self.repository)

    def __call__(self, args: Sequence[str], *, check: bool = True, capture: bool = True) -> subprocess.CompletedProcess:
        return self.run(
            ["restic", *args],
            env=self.env(),
            check=check,
            stdout=subprocess.PIPE if capture else None,
            stderr=subprocess.PIPE if capture else None,
        )

    def ensure_repository(self) -> None:
        if self(["cat", "config"], check=False).returncode != 0:
            log("repository_init", repository=self.repository)
            self(["init"])

    def unlock(self) -> None:
        try:
            self(["unlock"])
        except subprocess.CalledProcessError as exc:
            log("unlock_failed", repository=self.repository, exit_code=exc.returncode, **stderr_fields(exc.stderr))

    def snapshots(self) -> list[dict[str, object]]:
        result = self(["snapshots", "--json", "--tag", plan.BACKUP_TAG])
        records = json.loads(result.stdout or b"[]")
        return records if isinstance(records, list) else []


def load_targets(settings: Settings) -> list[plan.Target]:
    return plan.load_targets(Path(settings.targets_file).read_text(encoding="utf-8"))


def apply_retention(restic: Restic) -> int:
    forget = plan.snapshots_to_forget(restic.snapshots())
    if forget:
        restic(["forget", "--quiet", *forget])
        restic(["prune", "--quiet"])
    log("retention", repository=restic.repository, forgotten_snapshots=len(forget))
    return len(forget)


def copy_offsite(settings: Settings, offsite: Restic) -> bool:
    """Copy snapshots missing off-site; the slow Internet leg never blocks the local backup."""

    try:
        offsite.ensure_repository()
        offsite.unlock()
        offsite(
            [
                "copy",
                "--quiet",
                "--from-repo",
                settings.repository,
                "--from-password-file",
                settings.password_file,
                "--tag",
                plan.BACKUP_TAG,
            ]
        )
        apply_retention(offsite)
    except subprocess.CalledProcessError as exc:
        log("offsite_failed", repository=offsite.repository, exit_code=exc.returncode, **stderr_fields(exc.stderr))
        return False
    log("offsite_done", repository=offsite.repository)
    return True


def fetch_mirrors(
    settings: Settings,
    target: plan.Target,
    run: Run,
    sleep: Callable[[float], None] = time.sleep,
) -> bool:
    """Bring the kiosk's mirrors up to date; False when any rsync failed."""

    # The mirrors hold the kiosks' files unencrypted, including their SSH host keys,
    # so the directory above them is root-only.
    root = Path(settings.mirror_root)
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    root.chmod(0o700)
    for part in plan.MIRRORED_PARTS:
        mirror = plan.mirror_path(root, target.host, part)
        mirror.mkdir(mode=0o700, parents=True, exist_ok=True)
        args = plan.rsync_args(target, part, mirror, ssh_user=settings.ssh_user, bwlimit=settings.rsync_bwlimit)
        for attempt in range(settings.rsync_retries + 1):
            result = run(args, check=False, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            if result.returncode != 255 or attempt == settings.rsync_retries:
                break
            log("fetch_retry", host=target.host, part=part, attempt=attempt + 1, exit_code=result.returncode)
            sleep(settings.rsync_retry_wait_seconds)
        if result.returncode not in plan.RSYNC_OK_EXIT_CODES:
            log("fetch_failed", host=target.host, part=part, exit_code=result.returncode, **stderr_fields(result.stderr))
            return False
        log("part_fetched", host=target.host, part=part, exit_code=result.returncode)
    return True


def forget_partial_snapshot(restic: Restic, target: plan.Target, part: str, run_id: str) -> None:
    """restic exits 3 when it saved a snapshot but could not read some files; drop it."""

    try:
        result = restic(["snapshots", "--json", *plan.snapshot_filter_args(target, part, run_id)])
        records = json.loads(result.stdout or b"[]")
        ids = [str(record["id"]) for record in records if isinstance(record, dict) and record.get("id")]
        if ids:
            restic(["forget", "--quiet", *ids])
            log("partial_snapshot_forgotten", host=target.host, part=part, snapshots=len(ids))
    except (subprocess.CalledProcessError, ValueError, KeyError) as exc:
        log("partial_snapshot_forget_failed", host=target.host, part=part,
            exit_code=getattr(exc, "returncode", None), **stderr_fields(getattr(exc, "stderr", None)))


def back_up_host(settings: Settings, restic: Restic, target: plan.Target, run_id: str, run: Run) -> bool:
    # A kiosk whose files could not be fetched gets no snapshot at all, so an
    # offline or broken kiosk cannot produce a partial "latest" run.
    if not fetch_mirrors(settings, target, run):
        return False
    for part in plan.SNAPSHOT_ORDER:
        if part == "table":
            args = plan.backup_args(target, part, run_id, ssh_user=settings.ssh_user)
        else:
            mirror = plan.mirror_path(settings.mirror_root, target.host, part)
            args = plan.mirror_backup_args(target, part, run_id, mirror)
        result = restic(args, check=False)
        if result.returncode != 0:
            if part != "table":
                forget_partial_snapshot(restic, target, part, run_id)
            log("part_failed", host=target.host, part=part, exit_code=result.returncode, **stderr_fields(result.stderr))
            return False
        log("part_done", host=target.host, part=part)
    return True


def cmd_backup(
    settings: Settings,
    restic: Restic,
    hosts: Sequence[str],
    now: dt.datetime,
    offsite: Restic | None = None,
    run: Run = subprocess.run,
) -> int:
    if not settings.ssh_user:
        raise plan.PlanError("PI4_SD_BACKUP_PI5_SSH_USER is not set")
    targets = load_targets(settings)
    if hosts:
        unknown = set(hosts) - {target.host for target in targets}
        if unknown:
            raise plan.PlanError(f"unknown host(s): {', '.join(sorted(unknown))}")
        targets = [target for target in targets if target.host in hosts]
    run_id = now.strftime("%Y%m%dT%H%M%SZ")
    root = Path(settings.mirror_root)
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Two backups at once would let one rsync change a mirror while the other's
    # restic reads it.
    with open(root / ".lock", "w", encoding="utf-8") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise plan.PlanError("another backup is running") from exc
        restic.ensure_repository()
        restic.unlock()

        failed: list[str] = []
        for target in targets:
            log("host_start", host=target.host, run_id=run_id)
            if back_up_host(settings, restic, target, run_id, run):
                log("host_done", host=target.host, run_id=run_id)
            else:
                failed.append(target.host)

    retention_ok = True
    try:
        apply_retention(restic)
    except subprocess.CalledProcessError as exc:
        retention_ok = False
        log("retention_failed", repository=restic.repository, exit_code=exc.returncode, **stderr_fields(exc.stderr))
    offsite_ok = copy_offsite(settings, offsite) if offsite is not None else True
    log("backup_finished", run_id=run_id, failed_hosts=failed, offsite_ok=offsite_ok, retention_ok=retention_ok)
    return 1 if failed or not offsite_ok or not retention_ok else 0


def cmd_list(restic: Restic) -> int:
    snapshots = restic.snapshots()
    hosts = sorted({str(s.get("hostname")) for s in snapshots})
    for host in hosts:
        try:
            run = plan.latest_complete_run(snapshots, host)
        except plan.PlanError:
            print(f"{host}\t(no complete backup)")
            continue
        size = _restore_bytes(snapshots, run)
        print(f"{host}\t{run.run_id}\t{size / 1e9:.1f} GB")
    return 0


def _restore_bytes(snapshots: Sequence[Mapping[str, object]], run: plan.CompleteRun) -> int:
    total = 0
    wanted = set(run.snapshot_ids.values())
    for snapshot in snapshots:
        if snapshot.get("id") in wanted:
            summary = snapshot.get("summary") or {}
            if isinstance(summary, dict):
                total += int(summary.get("total_bytes_processed") or 0)
    return total


def _device_facts(device: str, run: Run) -> plan.DeviceFacts:
    listing = json.loads(
        run(
            ["lsblk", "--json", "--bytes", "--output", "PATH,SIZE,RM,TRAN,MOUNTPOINTS", device],
            check=True,
            stdout=subprocess.PIPE,
        ).stdout
    )
    disk = listing["blockdevices"][0]
    mounted = [
        mount
        for node in [disk, *disk.get("children", [])]
        for mount in (node.get("mountpoints") or [])
        if mount
    ]
    root_source = run(["findmnt", "-no", "SOURCE", "/"], check=True, stdout=subprocess.PIPE).stdout.decode().strip()
    root_disk = run(["lsblk", "-no", "PKNAME", root_source], check=True, stdout=subprocess.PIPE).stdout.decode().strip()
    return plan.DeviceFacts(
        device=device,
        size_bytes=int(disk.get("size") or 0),
        removable=bool(disk.get("rm")),
        transport=str(disk.get("tran") or ""),
        mounted_paths=mounted,
        holds_system_root=bool(root_disk) and device == f"/dev/{root_disk}",
    )


def _dump_into(restic: Restic, snapshot_id: str, filename: str, directory: str) -> None:
    dump = subprocess.Popen(
        ["restic", "dump", snapshot_id, f"/{filename}"],
        env=restic.env(),
        stdout=subprocess.PIPE,
    )
    assert dump.stdout is not None
    extract = subprocess.run(plan.restore_tar_args(directory), stdin=dump.stdout, check=False)
    dump.stdout.close()
    if dump.wait() != 0 or extract.returncode != 0:
        raise plan.PlanError(f"restoring {filename} failed (restic {dump.returncode}, tar {extract.returncode})")


def _restore_part(
    restic: Restic, snapshot: Mapping[str, object], part: str, directory: str
) -> None:
    """Write one part into a mounted partition, from a tar stream (older runs) or a file tree."""

    source = plan.part_source(snapshot, part)
    snapshot_id = str(snapshot["id"])
    if source.kind == "tar":
        _dump_into(restic, snapshot_id, plan.STDIN_FILENAMES[part], directory)
        return
    # restic restores numeric owners, modes, ACLs, extended attributes and hard links.
    restic(["restore", f"{snapshot_id}:{source.path}", "--target", directory], capture=False)


def cmd_restore(settings: Settings, restic: Restic, host: str, device: str, confirm_host: str, run: Run) -> int:
    if confirm_host != host:
        raise plan.PlanError("--confirm-host must repeat --host exactly")
    snapshots = restic.snapshots()
    backup = plan.latest_complete_run(snapshots, host)
    by_id = {str(snapshot.get("id")): snapshot for snapshot in snapshots}
    # Refuse an unreadable snapshot before anything on the card is erased.
    for part in plan.MIRRORED_PARTS:
        plan.part_source(by_id[backup.snapshot_ids[part]], part)
    required = int(_restore_bytes(snapshots, backup) * RESTORE_MARGIN)
    plan.check_restore_device(_device_facts(device, run), required_bytes=required)
    log("restore_start", host=host, run_id=backup.run_id, device=device)

    table = restic(["dump", backup.snapshot_ids["table"], f"/{plan.STDIN_FILENAMES['table']}"]).stdout.decode()
    run(["wipefs", "--all", device], check=True)
    run(["sfdisk", "--wipe", "always", "--wipe-partitions", "always", device],
        input=plan.fill_card_table(table).encode(), check=True)
    run(["partprobe", device], check=True)
    run(["udevadm", "settle"], check=True)
    boot_part, root_part = plan.partition_path(device, 1), plan.partition_path(device, 2)
    run(["mkfs.vfat", "-F", "32", "-n", "bootfs", boot_part], check=True)
    run(["mkfs.ext4", "-F", "-q", "-L", "rootfs", root_part], check=True)

    with tempfile.TemporaryDirectory(prefix="pi4-sd-restore-") as work:
        root_dir = Path(work) / "root"
        root_dir.mkdir()
        run(["mount", root_part, str(root_dir)], check=True)
        try:
            _restore_part(restic, by_id[backup.snapshot_ids["root"]], "root", str(root_dir))
            boot_dir = root_dir / "boot" / "firmware"
            boot_dir.mkdir(parents=True, exist_ok=True)
            run(["mount", boot_part, str(boot_dir)], check=True)
            try:
                _restore_part(restic, by_id[backup.snapshot_ids["boot"]], "boot", str(boot_dir))
                _verify_partuuids(root_dir, boot_dir, [boot_part, root_part], run)
            finally:
                run(["umount", str(boot_dir)], check=True)
        finally:
            run(["sync"], check=False)
            run(["umount", str(root_dir)], check=True)
    log("restore_done", host=host, run_id=backup.run_id, device=device)
    return 0


def _verify_partuuids(root_dir: Path, boot_dir: Path, partitions: Sequence[str], run: Run) -> None:
    actual = {
        run(["blkid", "-s", "PARTUUID", "-o", "value", part], check=True, stdout=subprocess.PIPE)
        .stdout.decode()
        .strip()
        .lower()
        for part in partitions
    }
    referenced = plan.referenced_partuuids(
        (root_dir / "etc" / "fstab").read_text(encoding="utf-8"),
        (boot_dir / "cmdline.txt").read_text(encoding="utf-8"),
    )
    missing = referenced - actual
    if missing:
        raise plan.PlanError(f"restored card does not provide PARTUUID(s) {sorted(missing)}; it would not boot")


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="pi4_sd_backup")
    sub = parser.add_subparsers(dest="command", required=True)
    backup = sub.add_parser("backup", help="back up every target (or --host) to Google Drive")
    backup.add_argument("--host", action="append", default=[])
    listing = sub.add_parser("list", help="show the newest complete backup per host")
    listing.add_argument("--offsite", action="store_true", help="read the Google Drive copy")
    restore = sub.add_parser("restore", help="write a host's newest backup onto a new card")
    restore.add_argument("--host", required=True)
    restore.add_argument("--device", required=True, help="whole card device in a USB reader or the Pi5 SD slot, e.g. /dev/sdb or /dev/mmcblk0")
    restore.add_argument("--confirm-host", required=True, help="repeat --host to confirm")
    restore.add_argument(
        "--offsite", action="store_true", help="restore from the Google Drive copy (slow; when the Pi5 copy is lost)"
    )
    args = parser.parse_args(argv)

    settings = Settings.from_env(os.environ)
    local = Restic(settings)
    offsite = Restic(settings, settings.offsite_repository) if settings.offsite_repository else None
    use_offsite = bool(getattr(args, "offsite", False))
    source = offsite if use_offsite and offsite is not None else local
    try:
        if use_offsite and offsite is None:
            raise plan.PlanError("--offsite needs PI4_SD_BACKUP_OFFSITE_REPOSITORY")
        if args.command == "backup":
            return cmd_backup(settings, local, args.host, dt.datetime.now(dt.timezone.utc), offsite)
        if args.command == "list":
            return cmd_list(source)
        return cmd_restore(settings, source, args.host, args.device, args.confirm_host, subprocess.run)
    except plan.PlanError as exc:
        log("refused", reason=str(exc))
        return 2
    except subprocess.CalledProcessError as exc:
        log("command_failed", command=str(exc.cmd[0]), exit_code=exc.returncode, **stderr_fields(exc.stderr))
        return 3


if __name__ == "__main__":
    sys.exit(main())
