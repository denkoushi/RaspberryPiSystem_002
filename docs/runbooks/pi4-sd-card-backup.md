---
title: Pi4 SD-card backup and card replacement Runbook
tags: [operations, backup, restore, SD card, Google Drive, restic, Raspberry Pi 4, kiosk]
audience: [operators, recovery operators]
last-verified: 2026-12-13
related: [../decisions/ADR-20260930-pi4-sd-card-backup.md, ../plans/pi4-sd-card-backup-execplan.md, ./google-drive-disaster-recovery.md, ../guides/status-agent.md]
category: runbooks
update-frequency: medium
---

# Pi4 SD-card backup and card replacement Runbook

Once a week the Business Pi5 backs up each Pi4 kiosk's boot drive to its own SSD and then copies the backup to Google Drive. Since the change decided on 2026-12-13, the Pi5 keeps a plain copy (mirror) of each kiosk under `/var/lib/raspi-pi4-sd-backup/mirror/<host>` and fetches only changed files with rsync, then snapshots the mirror with restic. When a card dies, the Pi5 writes that kiosk's latest backup from its SSD onto a new card, which takes minutes over the LAN, and the card goes back into the same kiosk. The Drive copy is used only when the Pi5 itself is lost. The design and the identity rule are in [ADR-20260930](../decisions/ADR-20260930-pi4-sd-card-backup.md).

Warnings that a card is failing come from the status-agent SD health logs (see [status-agent guide](../guides/status-agent.md) section 5). A kiosk that stops reporting entirely triggers the heartbeat alert (section 5.2).

## Install or update the runner (Pi5)

This is not part of the standard fleet deploy. Run it on the Pi5 from a clean checkout of the target SHA. The Business Pi5 Google Drive DR credentials must already be in place.

    cd /opt/RaspberryPiSystem_002/infrastructure/ansible
    ansible-playbook playbooks/deploy-pi4-sd-backup.yml --limit raspberrypi5

This installs `/opt/raspi-pi4-sd-backup` and rsync, creates the root-only directory `/var/lib/raspi-pi4-sd-backup` for the repository and the mirrors (about 7 GB per kiosk), writes `/etc/raspi-pi4-sd-backup/targets.json` from the `kiosk` inventory group minus `pi4_sd_backup_excluded_hosts` (raspi4-assembly-02 is on a mobile router at about 15 KB/s and timed out on 2026-10-27), and installs the backup service, its failure-alert service, and a timer. The timer is disabled unless `-e pi4_sd_backup_timer_enabled=true` is passed; pass it on every update once the timer is in use. Run the playbook again after adding or removing a kiosk or changing its storage type in the inventory.

For SSD-booted kiosks (`kiosk_storage_type: ssd`), the root backup also skips each Chromium profile's `GPUCache`, `IndexedDB`, and `Service Worker` (including `Service Worker/CacheStorage`) directories; HTTP `Cache` and `Code Cache` under `~/.cache/chromium` are already skipped for all kiosks by `/home/*/.cache`. On the next sync, rsync's `--delete-excluded` removes these directories from the Pi5 mirror. Skipping live Chromium LevelDB avoids copying inconsistent databases or rolling back already-synced state on restore, and keeps large rebuildable caches off the Pi5 mirror and WAN link (offline writes are drained to the server on reconnect and cannot be captured by weekly online backups while disconnected anyway). A restore from that backup therefore cannot recover unsynced data held in IndexedDB, and offline caches rebuild after reconnecting.

## First backup and enabling the weekly timer

Start one backup by hand and follow it. The first run, and the first run after the 2026-12-13 change to rsync, copies every card in full and takes a few hours; later runs fetch only changed files. After the change to rsync, the next copy to Google Drive also uploads about one full set of cards again, because file-tree snapshots do not share data with the old tar snapshots. A second backup started while one runs is refused (`refused`, "another backup is running"). The first copy to Google Drive uploads everything over the slow link and may take much longer.

rsync is capped at 5000 KiB/s per kiosk (`pi4_sd_backup_rsync_bwlimit`, 0 for no cap). When the SSH link to a kiosk drops (rsync exit 255, as on 2026-12-14 when one kiosk's Wi-Fi stopped for about six minutes; see KB-454), the runner waits 300 seconds and runs the same rsync again, up to twice (`pi4_sd_backup_rsync_retry_wait_seconds`, `pi4_sd_backup_rsync_retries`), logging `fetch_retry`. Only after the last try fails does it log `fetch_failed` and skip that kiosk's snapshot.

    sudo systemctl start --no-block raspi-pi4-sd-backup.service
    journalctl -u raspi-pi4-sd-backup.service -f

Each kiosk logs `host_start`, two `part_fetched` lines (boot, root; `exit_code` 24 means some files vanished while being read, which is normal), three `part_done` lines (table, boot, root), and `host_done`. A kiosk that could not be read logs `fetch_failed` and gets no snapshot in that run. Then come `retention`, `offsite_done` (or `offsite_failed`), and `backup_finished` with any failed hosts. A failed host keeps no partial snapshot, and a failed off-site copy leaves the local backup intact. A kiosk removed from the inventory keeps its mirror; delete `/var/lib/raspi-pi4-sd-backup/mirror/<host>` by hand once its backups are no longer needed.

A failed run starts `raspi-pi4-sd-backup-alert.service` (`OnFailure=`), which posts a `storage-backup-pi4-sd-failed` alert to the floating chat naming the hosts that were not backed up, or saying the run stopped partway. A run skipped by a missing credential file (`ConditionPathExists`) is not a failure and sends no alert. この通知は、最後の失敗から14日間は一覧に残る（ほかのファイル由来の通知は48時間）。

Every backup runs `restic unlock` locally before backing up hosts and off-site after repository initialization, before copying; only locks restic considers stale are removed, and unlock failures are logged without stopping the backup.
Local retention failures log `retention_failed` and still allow the off-site copy and `backup_finished` (with `retention_ok: false`), while the run exits nonzero. Failure events include the last stderr line, capped at 300 characters, when available.
On 2026-11-15, stale locks from interrupted runs on 10/23 and 10/28 blocked local retention and prevented the first off-site copy; the locks were manually cleared with `restic unlock`.

Check what is stored locally (add `--offsite` to check Google Drive):

    sudo sh -c 'set -a; . /etc/raspi-pi4-sd-backup/backup.env; cd /opt/raspi-pi4-sd-backup; python3 -m pi4_sd_backup.runner list'

When every kiosk shows a backup, enable the Sunday 12:00 JST timer:

    ansible-playbook playbooks/deploy-pi4-sd-backup.yml --limit raspberrypi5 -e pi4_sd_backup_timer_enabled=true

## Replacing a dead card

You need a new card at least as large as the kiosk's used space (`list` shows the size). A card of the same size as the old one is safest. For an SSD-booted kiosk (`kiosk_storage_type: ssd`), use a replacement USB SSD instead (expected to satisfy the same `/dev/sdX`, `usb` transport, two-partition, and `label-id` checks, though a full restore drill onto a USB SSD is not yet verified); if you restore onto a different media type than before, update `kiosk_storage_type` in `inventory.yml` and re-run `deploy-pi4-sd-backup.yml` (with `-e pi4_sd_backup_timer_enabled=true` when the timer is in use) and the kiosk's standard release so both backup exclusions and journald limits match. You also need a USB card reader plugged into the Pi5, or the Pi5's own SD slot (it boots from its SSD, so the slot is free).

1. Take the dead card out of the kiosk. From now on it must never go back into any device, because the restored card carries the same terminal identity. Destroy it or label it clearly.
2. Put the new card in the USB reader on the Pi5 and find its device name. Pick the disk whose size matches the card and whose transport is `usb`, for example `/dev/sdb`. A card in the Pi5's built-in slot shows as `/dev/mmcblk0` with transport `mmc`. The Pi5's own SSD holds `/` and is refused anyway. If the desktop mounted the card under `/media`, unmount it first with `udisksctl unmount -b <partition>`.

        lsblk -d -o NAME,SIZE,TRAN,RM,MODEL

3. Restore the kiosk's latest backup. `--confirm-host` must repeat the host name exactly. All data on the card is erased.

        sudo sh -c 'set -a; . /etc/raspi-pi4-sd-backup/backup.env; cd /opt/raspi-pi4-sd-backup; python3 -m pi4_sd_backup.runner restore --host raspi4-kensaku-02 --device /dev/sdb --confirm-host raspi4-kensaku-02'

    It reads the Pi5 copy and ends with `restore_done`. It restores both the file-tree snapshots and the tar-stream snapshots made before the change to rsync. It never reads the mirror directly; the mirror may be newer than the latest complete snapshot. Only if the Pi5 copy is gone (for example, the Pi5 SSD failed and was rebuilt), add `--offsite` to read Google Drive instead; that is much slower. `refused` means a safety check stopped it before anything was written, and the reason is in the log line.
4. Remove the card, insert it into the kiosk, and power it on. The kiosk comes back with its old address, SSH keys, Tailscale node, and client key. In `/admin/clients` its heartbeat returns, and the heartbeat alert sends a recovery message if it had fired.
5. Bring the kiosk to the current release with a standard deploy limited to that host (see [deployment guide](../guides/deployment.md)). Anything changed on the kiosk after its last weekly backup is replaced by the deploy.

## Drill

Do a drill before the first real failure, and again after any change to this runner. Use a spare card and a kiosk that can be offline for about 30 minutes. Keep that kiosk's original card aside, unmodified. Restore onto the spare card, boot the kiosk from it, and check the kiosk screen, NFC reading, `status-agent`, and a standard deploy to that host. Then put the original card back in, and wipe the spare card before reusing it. The original and the restored card must never run at the same time. Record the date, host, run id, and elapsed time in the ExecPlan.
