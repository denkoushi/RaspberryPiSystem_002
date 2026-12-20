"""Pure decisions for the Pi4 SD backup: commands, snapshot choice, and restore safety.

Nothing here runs a process, so every rule can be unit-tested on a Mac.
"""

from __future__ import annotations

import datetime as dt
import json
import re
import shlex
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Mapping, Sequence

BACKUP_TAG = "pi4-sd"
VALID_STORAGE_TYPES = ("sd", "ssd")
PARTS = ("table", "boot", "root")
# Only the partition table is still read as a stream. boot.tar and root.tar are the
# names of the tar streams that runs before 2026-12 stored; restore still reads them.
STDIN_FILENAMES = {"table": "partition-table.sfdisk", "boot": "boot.tar", "root": "root.tar"}
# Parts copied with rsync into a per-kiosk mirror on the Pi5, then snapshotted as files.
MIRRORED_PARTS = ("boot", "root")
# The table is stored last: restic can save a boot or root snapshot with unreadable
# files (exit 3), and a run without its table is never taken as a complete backup.
SNAPSHOT_ORDER = ("boot", "root", "table")
REMOTE_SOURCES = {"boot": "/boot/firmware/", "root": "/"}
KEEP_WEEKLY = 4
KEEP_MONTHLY = 6

HOST_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")
USER_PATTERN = re.compile(r"^[a-z_][a-z0-9_-]{0,31}$")
ADDRESS_PATTERN = re.compile(r"^[A-Za-z0-9.:-]{1,253}$")
RUN_ID_PATTERN = re.compile(r"^\d{8}T\d{6}Z$")

# Paths that are rebuilt at boot, are caches, or would hold another card's swap.
# Mount points of other filesystems (/proc, /sys, /dev, /run, /tmp, /boot/firmware)
# are skipped by --one-file-system, but their empty directories are kept.
# Patterns are anchored at the root of the transfer, which is the kiosk's /.
ROOT_EXCLUDES = (
    "/var/log/journal",
    "/var/cache/apt/archives",
    "/var/tmp",
    "/home/*/.cache",
    "/root/.cache",
    "/swapfile",
    "/var/swap",
    "/lost+found",
)
# SSD kiosks hold persistent offline caches under Chromium's profile.
# HTTP Cache / Code Cache under ~/.cache/chromium are already excluded by /home/*/.cache,
# and excluding Service Worker also skips Service Worker/CacheStorage.
# Skipping live Chromium LevelDB (IndexedDB) avoids rsyncing inconsistent databases or
# rolling back synced state on restore; offline caches rebuild from the server online.
SSD_ROOT_EXCLUDES = (
    "/home/*/.config/chromium/*/GPUCache",
    "/home/*/.config/chromium/*/IndexedDB",
    "/home/*/.config/chromium/*/Service Worker",
)

# Archive mode with hard links, numeric owners, and no crossing into other
# filesystems. --delete keeps the mirror equal to the card; --delete-excluded also
# drops anything a later exclude covers.
RSYNC_COMMON = ("rsync", "-aH", "--numeric-ids", "--one-file-system", "--delete", "--delete-excluded")
# The root filesystem carries ACLs and extended attributes; the FAT boot partition has none.
RSYNC_PART_OPTIONS = {"boot": (), "root": ("-A", "-X")}
# Kiosks are on Wi-Fi; a cap keeps one backup from filling the link for long.
DEFAULT_RSYNC_BWLIMIT = 5000  # KiB/s, 0 means no cap
# rsync exits 24 when a file vanished while it was read. A kiosk keeps running
# during the backup, so that is expected; any other non-zero exit is a failure.
RSYNC_OK_EXIT_CODES = (0, 24)
SSH_OPTIONS = (
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=20",
    "-o",
    "ServerAliveInterval=30",
    "-o",
    "ServerAliveCountMax=4",
    "-o",
    "StrictHostKeyChecking=accept-new",
)


class PlanError(ValueError):
    """An input that must stop the operation before anything is written."""


@dataclass(frozen=True)
class Target:
    host: str
    address: str
    user: str
    storage_type: str = "sd"


def load_targets(raw: str) -> list[Target]:
    try:
        records = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise PlanError("targets file is not valid JSON") from exc
    if not isinstance(records, list):
        raise PlanError("targets file must be a JSON list")
    targets: list[Target] = []
    seen: set[str] = set()
    for record in records:
        if not isinstance(record, dict):
            raise PlanError("each target must be an object")
        host, address, user = (str(record.get(key, "")) for key in ("host", "address", "user"))
        if not HOST_PATTERN.match(host):
            raise PlanError(f"invalid host name: {host!r}")
        if not ADDRESS_PATTERN.match(address):
            raise PlanError(f"invalid address for {host}")
        if not USER_PATTERN.match(user):
            raise PlanError(f"invalid SSH user for {host}")
        storage_type = record.get("storage_type")
        if storage_type is None:
            storage_type = "sd"
        if not isinstance(storage_type, str) or storage_type not in VALID_STORAGE_TYPES:
            raise PlanError(f"invalid storage_type for {host}: {storage_type!r}")
        if host in seen:
            raise PlanError(f"duplicate host: {host}")
        seen.add(host)
        targets.append(Target(host=host, address=address, user=user, storage_type=storage_type))
    return targets


def remote_script(part: str) -> str:
    """Shell run with sudo on the Pi4 that writes the partition table to stdout."""

    if part == "table":
        return (
            'disk="$(lsblk -no PKNAME "$(findmnt -no SOURCE /)")" && '
            '[ -n "$disk" ] && sfdisk --dump "/dev/$disk"'
        )
    raise PlanError(f"unknown streamed part: {part}")


def _check_ssh_user(ssh_user: str) -> None:
    if not USER_PATTERN.match(ssh_user):
        raise PlanError("invalid Pi5 SSH user")


def ssh_command(target: Target, part: str, *, ssh_user: str) -> list[str]:
    """Command restic runs to read one part; SSH runs as the Pi5 deploy user."""

    _check_ssh_user(ssh_user)
    remote = "sudo -n sh -c " + shlex.quote(remote_script(part))
    return [
        "runuser",
        "-u",
        ssh_user,
        "--",
        "ssh",
        *SSH_OPTIONS,
        f"{target.user}@{target.address}",
        remote,
    ]


def _check_run_id(run_id: str) -> None:
    if not RUN_ID_PATTERN.match(run_id):
        raise PlanError("invalid run id")


def _snapshot_tags(target: Target, part: str, run_id: str) -> list[str]:
    _check_run_id(run_id)
    return ["--host", target.host, "--tag", BACKUP_TAG, "--tag", f"part:{part}", "--tag", f"run:{run_id}"]


def backup_args(target: Target, part: str, run_id: str, *, ssh_user: str) -> list[str]:
    """restic arguments that store the partition table read over SSH."""

    if part != "table":
        raise PlanError(f"{part} is mirrored, not streamed")
    return [
        "backup",
        "--quiet",
        "--json",
        *_snapshot_tags(target, part, run_id),
        "--stdin-filename",
        STDIN_FILENAMES[part],
        "--stdin-from-command",
        "--",
        *ssh_command(target, part, ssh_user=ssh_user),
    ]


def mirror_path(mirror_root: Path | str, host: str, part: str) -> Path:
    if not HOST_PATTERN.match(host) or part not in MIRRORED_PARTS:
        raise PlanError(f"no mirror for {host} {part}")
    return Path(mirror_root) / host / part


def rsync_args(
    target: Target,
    part: str,
    destination: Path | str,
    *,
    ssh_user: str,
    bwlimit: int = DEFAULT_RSYNC_BWLIMIT,
) -> list[str]:
    """rsync run as root on the Pi5 that brings one mirror up to date with the card.

    Only ssh runs as the Pi5 deploy user, which holds the kiosk SSH key; rsync
    itself stays root so the mirror keeps owners, ACLs and extended attributes.
    The kiosk only reads, through ``sudo -n rsync``.
    """

    if part not in MIRRORED_PARTS:
        raise PlanError(f"unknown mirrored part: {part}")
    if bwlimit < 0:
        raise PlanError("rsync bwlimit must be non-negative")
    _check_ssh_user(ssh_user)
    host = f"[{target.address}]" if ":" in target.address else target.address
    excludes = ROOT_EXCLUDES if part == "root" else ()
    if part == "root" and target.storage_type == "ssd":
        excludes += SSD_ROOT_EXCLUDES
    return [
        *RSYNC_COMMON,
        *([f"--bwlimit={bwlimit}"] if bwlimit else []),
        *RSYNC_PART_OPTIONS[part],
        *(f"--exclude={path}" for path in excludes),
        "--rsync-path=sudo -n rsync",
        "--rsh=" + " ".join(["runuser", "-u", ssh_user, "--", "ssh", *SSH_OPTIONS]),
        f"{target.user}@{host}:{REMOTE_SOURCES[part]}",
        f"{destination}/",
    ]


def mirror_backup_args(target: Target, part: str, run_id: str, mirror: Path | str) -> list[str]:
    """restic arguments that snapshot one mirror directory as files."""

    if part not in MIRRORED_PARTS:
        raise PlanError(f"unknown mirrored part: {part}")
    return ["backup", "--quiet", "--json", *_snapshot_tags(target, part, run_id), str(mirror)]


def snapshot_filter_args(target: Target, part: str, run_id: str) -> list[str]:
    """restic ``snapshots`` arguments that find the snapshot of one part of one run."""

    _check_run_id(run_id)
    return ["--host", target.host, "--tag", f"{BACKUP_TAG},part:{part},run:{run_id}"]


@dataclass(frozen=True)
class PartSource:
    """Where a part's content sits in its snapshot: a tar file or a directory tree."""

    kind: str  # "tar" or "tree"
    path: str


def part_source(snapshot: Mapping[str, object], part: str) -> PartSource:
    """Tell an old tar-stream snapshot from a mirrored directory snapshot."""

    paths = snapshot.get("paths")
    if not isinstance(paths, list) or len(paths) != 1 or not isinstance(paths[0], str):
        raise PlanError(f"snapshot {snapshot.get('id')} of {part} does not hold exactly one path")
    path = paths[0]
    if part in MIRRORED_PARTS and path == f"/{STDIN_FILENAMES[part]}":
        return PartSource("tar", path)
    if part in MIRRORED_PARTS and path.startswith("/") and path.endswith(f"/{part}") and ".." not in path.split("/"):
        return PartSource("tree", path)
    raise PlanError(f"snapshot {snapshot.get('id')} of {part} has an unexpected path {path!r}")


@dataclass(frozen=True)
class CompleteRun:
    run_id: str
    snapshot_ids: Mapping[str, str]


def _tag_value(tags: Iterable[str], prefix: str) -> str | None:
    for tag in tags:
        if tag.startswith(prefix):
            return tag[len(prefix):]
    return None


def latest_complete_run(snapshots: Sequence[Mapping[str, object]], host: str) -> CompleteRun:
    """Pick the newest run for which all three parts of ``host`` exist."""

    runs = _runs_by_host(snapshots).get(host, {})
    complete = sorted(run for run, parts in runs.items() if set(parts) == set(PARTS))
    if not complete:
        raise PlanError(f"no complete backup (table, boot and root from one run) for {host}")
    newest = complete[-1]
    return CompleteRun(run_id=newest, snapshot_ids=runs[newest])


def _runs_by_host(snapshots: Sequence[Mapping[str, object]]) -> dict[str, dict[str, dict[str, str]]]:
    """host -> run id -> part -> snapshot id."""

    hosts: dict[str, dict[str, dict[str, str]]] = {}
    for snapshot in snapshots:
        host = snapshot.get("hostname")
        tags = snapshot.get("tags") or []
        snapshot_id = snapshot.get("id")
        if not isinstance(host, str) or not isinstance(tags, list) or not isinstance(snapshot_id, str):
            continue
        if BACKUP_TAG not in tags:
            continue
        run_id = _tag_value(tags, "run:")
        part = _tag_value(tags, "part:")
        if not run_id or part not in PARTS:
            continue
        hosts.setdefault(host, {}).setdefault(run_id, {})[part] = snapshot_id
    return hosts


def _run_time(run_id: str) -> dt.datetime:
    return dt.datetime.strptime(run_id, "%Y%m%dT%H%M%SZ")


def snapshots_to_forget(snapshots: Sequence[Mapping[str, object]]) -> list[str]:
    """Per host, keep the newest complete run of each of the last weeks and months.

    restic's own ``forget --group-by`` cannot keep the three parts of one run
    together, so retention is decided here per run. Incomplete runs are kept
    only while they are newer than the newest complete run (a run in progress).
    """

    forget: list[str] = []
    for runs in _runs_by_host(snapshots).values():
        complete = sorted((run for run, parts in runs.items() if set(parts) == set(PARTS)), reverse=True)
        keep: set[str] = set()
        weeks: list[tuple[int, int]] = []
        months: list[tuple[int, int]] = []
        for run in complete:
            when = _run_time(run)
            week = when.isocalendar()[:2]
            month = (when.year, when.month)
            if week not in weeks and len(weeks) < KEEP_WEEKLY:
                weeks.append(week)
                keep.add(run)
            if month not in months and len(months) < KEEP_MONTHLY:
                months.append(month)
                keep.add(run)
        newest_complete = complete[0] if complete else ""
        for run, parts in runs.items():
            if run in keep or run > newest_complete:
                continue
            forget.extend(parts.values())
    return sorted(forget)


def fill_card_table(sfdisk_dump: str) -> str:
    """Keep the disk identifier and partition starts, but let the last partition fill the card.

    Keeping ``label-id`` keeps every PARTUUID, which ``/etc/fstab`` and
    ``cmdline.txt`` refer to, so the restored card boots without edits.
    """

    lines = []
    partition_lines = []
    for line in sfdisk_dump.splitlines():
        stripped = line.strip()
        if stripped.startswith(("last-lba:", "device:", "first-lba:")):
            continue
        if stripped.startswith("/dev/"):
            partition_lines.append(len(lines))
        lines.append(line)
    if len(partition_lines) != 2:
        raise PlanError("expected exactly two partitions (boot and root) in the saved table")
    if not any(line.strip().startswith("label-id:") for line in lines):
        raise PlanError("saved partition table has no label-id")
    last = partition_lines[-1]
    lines[last] = re.sub(r",\s*size=\s*\d+", "", lines[last])
    return "\n".join(lines) + "\n"


def partition_path(device: str, number: int) -> str:
    suffix = f"p{number}" if re.search(r"\d$", device) else str(number)
    return f"{device}{suffix}"


DEVICE_PATTERN = re.compile(r"^/dev/(sd[a-z]|mmcblk\d+)$")


@dataclass(frozen=True)
class DeviceFacts:
    device: str
    size_bytes: int
    removable: bool
    transport: str
    mounted_paths: Sequence[str]
    holds_system_root: bool


def check_restore_device(facts: DeviceFacts, *, required_bytes: int) -> None:
    """Refuse anything that is not an unmounted removable card large enough."""

    if not DEVICE_PATTERN.match(facts.device):
        raise PlanError(f"{facts.device} is not a whole-disk /dev/sdX or /dev/mmcblkN device")
    if facts.holds_system_root:
        raise PlanError(f"{facts.device} holds the running system; refusing")
    # The Pi5's built-in SD slot reports RM=0 and transport mmc; the root check above keeps
    # a Pi that boots from its SD card from writing over itself.
    sd_slot = facts.device.startswith("/dev/mmcblk") and facts.transport == "mmc"
    if not (facts.removable or facts.transport == "usb" or sd_slot):
        raise PlanError(f"{facts.device} is neither removable, on USB, nor an SD slot; refusing")
    if facts.mounted_paths:
        raise PlanError(f"{facts.device} has mounted partitions: {', '.join(facts.mounted_paths)}")
    if facts.size_bytes < required_bytes:
        raise PlanError(
            f"{facts.device} is {facts.size_bytes / 1e9:.1f} GB; the backup needs "
            f"at least {required_bytes / 1e9:.1f} GB"
        )


def restore_tar_args(archive: Path | str) -> list[str]:
    return [
        "tar",
        "--extract",
        "--file=-",
        "--preserve-permissions",
        "--numeric-owner",
        "--xattrs",
        "--xattrs-include=*",
        "--acls",
        f"--directory={archive}",
    ]


PARTUUID_PATTERN = re.compile(r"PARTUUID=([0-9A-Fa-f-]+)")


def referenced_partuuids(fstab: str, cmdline: str) -> set[str]:
    """PARTUUIDs the restored system will look for at boot."""

    found = set(PARTUUID_PATTERN.findall(cmdline))
    for line in fstab.splitlines():
        if line.strip().startswith("#"):
            continue
        found.update(PARTUUID_PATTERN.findall(line))
    return {value.lower() for value in found}
