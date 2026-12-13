---
title: Pi4 SD-card backup and card replacement ExecPlan
tags: [plan, backup, SD card, Google Drive, Raspberry Pi 4]
last-verified: 2026-09-30
related: [../decisions/ADR-20260930-pi4-sd-card-backup.md, ../runbooks/pi4-sd-card-backup.md]
category: plans
---

# Pi4 SD-card backup and card replacement

This ExecPlan is a living document and follows `.agent/PLANS.md`.

## Purpose / Big Picture

Every Pi4 kiosk boots from a consumer SD card, and cards wear out. Before this work, a dead card meant rebuilding the kiosk by hand. Nothing could turn a blank card back into a working kiosk: the old recovery command was removed on 2026-08-08, and the standard release only updates kiosks that are already set up. After this work, the Business Pi5 keeps a weekly encrypted copy of each kiosk's card on its own SSD, and another on Google Drive. When a card dies, an operator puts a new card in a USB reader on the Pi5 and runs one command. The card is ready to go back into the same kiosk. Success is a drill: a kiosk boots from a restored card and passes the standard health checks.

## Progress

- [x] 2026-09-30: Measured the fleet read-only: seven Pi4 kiosks on Raspberry Pi OS trixie, 9–21 GB used on 29–58 GB cards, 0.8–1.5 GB written per day, two-partition DOS tables with PARTUUID references. Google Drive had 1.65 TiB free; the Pi5 SSD was 84% used; restic 0.18.0 was installed.
- [x] 2026-09-30: The user chose image backup over provisioning automation, and allowed restoring a terminal's identity onto its own replacement card. At first Google Drive was the only storage. The user then chose the Pi5 SSD as the working copy with a Google Drive copy, because the Internet link is slow. Daily image retention (#1586) frees the SSD.
- [x] 2026-09-30: Implemented `scripts/pi4_sd_backup` (plan and runner), the dedicated playbook, the units, the CI classification, 18 unit tests, the ADR, and the Runbook.
- [ ] Merge after #1586 has freed the Pi5 SSD, then run the dedicated playbook on the Pi5 (timer disabled) and one manual backup of all kiosks.
- [ ] Physical drill on one kiosk with a spare card and a USB reader on the Pi5. Record host, run id, elapsed time, and health results here.
- [ ] Enable the weekly timer after the drill passes.

## Surprises & Discoveries

- Observation: `restic forget --group-by host,tags` cannot keep the three parts of one run together. The run tag differs every week, so grouping by it keeps everything, and grouping by host alone would keep one part per week. Evidence: restic keeps one snapshot per time bucket in each group. Retention is therefore decided per run in `plan.snapshots_to_forget`.
- Observation: kiosks already mount `/` with `noatime`, and trixie mounts `/tmp` as tmpfs, so `--one-file-system` skips it.

## Decision Log

- Decision: pull from the Pi5 with `restic backup --stdin-from-command` over SSH as the Pi5 deploy user. Rationale: no temporary files are staged, the Drive token stays on one host, and restic keeps no snapshot when the reading command fails. Date/Author: 2026-09-30 / Claude.
- Decision: since 2026-12-13, boot and root are fetched with rsync into a per-kiosk mirror on the Pi5 and snapshotted from there; only the partition table is still streamed. Rationale: the tar stream sent the whole card every week, and over slow Wi-Fi one kiosk took 3 hours. See ADR-20260930. Date/Author: 2026-12-13 / Claude.
- Decision: keep the working copy on the Pi5 SSD and copy it to Google Drive with `restic copy`. Rationale: a LAN restore takes minutes, while the Internet link is slow; the Drive copy covers loss of the Pi5. Date/Author: 2026-09-30 / user and Claude.
- Decision: reuse the Business Pi5 DR rclone configuration and restic password, in separate repository paths. Rationale: no new secret to take into offline custody. Date/Author: 2026-09-30 / Claude.
- Decision: keep the saved `label-id` when repartitioning. Rationale: PARTUUIDs stay valid, so the restored card boots without editing `fstab` or `cmdline.txt`. Date/Author: 2026-09-30 / Claude.

## Outcomes & Retrospective

Open until the drill passes.

## Context and Orientation

`scripts/pi4_sd_backup/plan.py` holds every decision as pure functions: target validation, the sfdisk script, the rsync and restic arguments, the snapshot-format check for restore, run selection, retention, partition-table rewriting, and device safety checks. `scripts/pi4_sd_backup/runner.py` is the CLI (`backup`, `list`, `restore`) that runs rsync, restic, `lsblk`, `sfdisk`, `mkfs` and, for runs made before the change to rsync, `tar`. `infrastructure/ansible/playbooks/deploy-pi4-sd-backup.yml` installs the runner on `raspberrypi5` and writes the kiosk list from the `kiosk` inventory group. The operator steps are in `docs/runbooks/pi4-sd-card-backup.md`.

## Validation and Acceptance

Run `python3 -m unittest scripts/deploy/tests/test_pi4_sd_backup.py`, and expect 18 passing tests. The deploy-contract CI job runs the same file. Acceptance is the drill in the Runbook. After the first manual backup, `list` shows every kiosk. A spare card restored for one kiosk boots in that kiosk. The kiosk screen, NFC, `status-agent`, and a standard deploy limited to that host all succeed. The original card then goes back in.

## Idempotence and Recovery

Backups only add snapshots, and a failed kiosk leaves none. Rerunning the playbook rewrites only the runner, the kiosk list, and the units. Restore erases only the named card, after the safety checks pass. The original card of a drilled kiosk is never written.
