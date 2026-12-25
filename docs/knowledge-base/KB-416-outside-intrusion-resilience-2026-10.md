# KB-416: Lowering the risk of an outside intrusion that stops operations (2026-10)

- Status: `active`
- Scope: Pi5 server host (OS packages, backup lanes, monitoring), Pi4 kiosks and the Pi3 signage device (OS packages), release tooling for host configuration

## Context

After the access-control fixes and the device credential rotation of 2026-10-06 ([KB-415](./KB-415-ai-security-scan-2026-10.md)), the system owner set the goal as: reduce, to a realistic level, the risk that someone breaks in from outside and leaves the system unable to operate. On 2026-10-07 the controls that decide that outcome were checked on the real devices, read-only: what is reachable from outside, whether a backup can actually be restored, whether failures are noticed, and whether security updates are applied.

This repository is public. This record names areas and outcomes and leaves out anything that would help an attacker with an item that is still open.

## Symptoms Or Trigger

No incident. The owner asked whether the system is exposed to the common pattern of intrusions through unapplied updates, and whether anything keeps the devices current.

## Investigation

What was found on the devices (all ten: Pi5, seven Pi4, Pi3; read-only commands run by the owner):

- Exposure matched the design. The Pi5 firewall was active with the documented rules, SSH accepted keys only, the intrusion-ban service and the 15-minute security monitor were running, and no tunnel or public sharing feature was in use.
- The nightly full snapshot to off-site storage had succeeded on each of the last four nights. An isolated restore check of the newest snapshot passed on 2026-10-07 (11:21 to 11:32 JST, about 2.9 GB, stage `restore_check_complete`); the size matches the sum of the application data directories plus the database dump. The last recorded restore attempt before that, in January, had not completed.
- No device applied OS updates automatically: `unattended-upgrades` was not installed and `APT::Periodic` was unset everywhere. Package lists were fresh and nothing was held or pinned; upgrades were simply never applied. The Pi5 had 245 pending packages, including a kernel series change.
- The monthly and quarterly backup verification runs had failed on 2026-10-04. They had correctly found that some targets of the daily backup lane had not been backed up for about six weeks. Nothing alerted, so nobody knew for three days. The same data is inside the nightly snapshot.
- `logrotate.service` had been failing daily because one of our files repeated log paths that packages already rotate.
- The security monitor sent false "unexpected port" alerts for short-lived outbound UDP sockets such as the time-sync client.

Two mistakes in my own checks are worth recording because they produced wrong answers that looked right:

- A package count of "0 upgradable" was reported for nine devices. The check matched English text, and those devices print Japanese. Only the one English-locale device showed its real count. Any check that parses tool output must force the locale (`LC_ALL=C`, and through `sudo` use `sudo env LC_ALL=C ...` because `sudo` resets the environment).
- "The verification timers are running" was reported from the timer list alone. A timer that fires is not a job that succeeds; `systemctl --failed` and the unit result must be read as well.

## Root Cause

The controls had been built one at a time and each was correct, but nothing closed the loop: updates were available and not applied, verification ran and its failure went nowhere, and the off-site copies are all reachable with credentials that live on the server they protect.

## Fix

Done on 2026-10-07:

| Change | PR | Commit on `main` | In production |
| --- | --- | --- | --- |
| Pending OS packages applied on the Pi5 by hand: 231 upgraded, kernel, boot firmware, bootloader, Docker and Tailscale kept back, no reboot, application up throughout (12:00 to 12:11 JST) | none | none | yes |
| Scheduled backup failure queues an ops alert; the nightly snapshot unit gets an on-failure alert unit | #1787 | `aa629bbe` | API part released (run `20261007-032350-30ac43`); unit files applied with the dedicated DR playbook on 2026-11-18 (`c2823fd9`) |
| Security monitor no longer alerts on short-lived outbound UDP sockets | #1786 | `ee2591e7` | needs the server role |
| Backup verification failure queues an ops alert; duplicate logrotate entries removed | #1792 | `d2e453fb` | needs the server role |
| The standard Pi5 release installs `unattended-upgrades`: Debian security origin only, no automatic reboot, Docker, Tailscale, kernel, firmware and Chromium excluded | #1788 | `69d0199c` | released (run `20261007-034510-c5ed02`); dry run shows the single allowed origin, the exclusion list and nothing pending; first automatic run 2026-10-08 06:03 JST |
| Reboot-requiring packages applied on the Pi5 by hand after the nightly off-site backup finished (21:39 JST), with the owner at the device: kernel 6.12.47 to 6.18.50, boot firmware `1:1.20260915-1`, `rpi-eeprom` 28.33-1, Docker 29.8.2, Compose plugin 5.6.0, containerd 2.3.6, Tailscale 1.102.5; package run 21:47 to 21:53, reboot 21:54, back at 21:55. The bootloader EEPROM itself was not flashed | none | none | yes |

Done on 2026-10-13, by the owner at the Pi5 with scripts kept in the deploy user's home on the Pi5 (`offline-dr-copy.sh`, `rotate-dr-password.sh`; neither is in this repository):

- Offline copy. The encrypted Google Drive repository `business-pi5` was copied to a USB stick (231 GB, FAT32) and the stick was removed and stored away from the Pi5. First run 10:13 to 11:34 JST: 529 files, about 8.5 GB.
- Password replaced. The repository password had no copy outside the Pi5, and while one was being made the value was shown in an assistant session. A new password was generated on the Pi5 (never displayed), added as a second key, the password file switched, and the old key removed with hard delete so that it does not stay in the Drive trash (13:18 JST). The new value was moved to the owner's password manager through the clipboard and compared by hash. Only this repository uses the password file today; the Pi4 SD-card lane, which would share it, is not installed.
- Stick refreshed after the replacement (13:29 JST). The copy script now mirrors the `keys/` folder, so the old key file was deleted from the stick as well.

Monthly offline copy (owner at the Pi5; do not start it while the nightly backup runs or within two hours before it):

1. Plug the stick into the Pi5. It must be the only USB disk besides the system disk.
2. `sudo systemd-run --unit=offline-dr-copy-<YYYYMMDD> /opt/raspi-google-drive-dr/offline-dr-copy.sh` (replace `<YYYYMMDD>` with the copy date).
3. Wait for the unit to finish and read `/root/offline-dr/latest.log`: it must end with `RESULT=OK`, after `0 differences found` and `no errors were found`.
4. The script unmounts the stick. Remove it and store it away from the Pi5, and not together with the password.

The script only reads Google Drive, copies without deleting (except stale key files on the stick), verifies every pack with `restic check --read-data` and lists the snapshots.

The [dedicated DR playbook](../../infrastructure/ansible/playbooks/deploy-google-drive-disaster-recovery.yml) installs the [copy script](../../scripts/google_drive_dr/offline-dr-copy.sh) and the daily 09:00 Asia/Tokyo check. The check sends a kiosk system notice when the last successful copy is over 30 days old or missing. A successful copy stops new reminders, and the notice closes automatically 48 hours after the last reminder.

The copy script first checks that the Pi5's restic password still opens the Google Drive repository and stops without touching the stick if it does not. It never overwrites a file already on the stick (`rclone copy --immutable`); restic files never change, so a changed file fails the following `rclone check` and the run stops. Changes to the script reach the Pi5 only through the dedicated DR playbook, not the standard rolling update.

Oracle Object Storage holds a second off-site copy, mirrored nightly at 04:30 Asia/Tokyo. The run uploads new files, verifies them, and then deletes the files that restic has pruned from Google Drive. No monthly manual cleanup is needed. A service failure queues an operations alert.

The bucket keeps each deleted file as a previous version for 7 days, and an Oracle lifecycle rule then removes it (Oracle may take up to another 24 hours). The Pi5's Oracle key must be able to delete current files but not previous versions, overwrite files, or change bucket settings. Set these up in this order, because without versioning a deletion is permanent: if the bucket already holds pruned files, empty it first (their previous versions would exceed the free tier), enable bucket versioning, add the 7-day lifecycle rule for previous versions, grant the Pi5 key object deletion, then install the script. The script cannot check that versioning is on.

Before copying, the script lists both sides and decides exactly which files to delete. It copies nothing when Google Drive exceeds 14 GiB, which leaves the rest of the 20 GB free tier for previous versions. When more than 40% of the bucket's files or bytes are gone from Google Drive (normal weekly pruning is about a quarter), it copies nothing, deletes nothing and fails, every night until a person deals with it: copying new files would lower that share, so a later night would delete without anyone having checked. New backups do not reach Oracle while it is stopped, so find out quickly why the files disappeared. If the deletion is right, for example after several weeks of failed runs, allow it for one run on the Pi5: `sudo ORACLE_DR_MAX_DELETE_PERCENT=100 /opt/raspi-google-drive-dr/oracle-dr-copy.sh`. Never delete individual objects by date: restic shares data between snapshots, so that can corrupt every snapshot.

The `dr-cleanup` user (with MFA) is only for exceptional manual cleanup. An Oracle Monitoring alarm, `dr-bucket-over-17gib`, emails the operator from outside the Pi5 when the bucket's stored size exceeds 17 GiB. Oracle alarms cannot watch for a once-a-day write: a `PutRequests ... absent(26h)` alarm fired even though that morning's copy had succeeded, so it was disabled. Check daily copy success in the Pi5 copy log. The alarm is the check that includes previous versions; the script counts current files only.

The Google Drive backup and the Oracle copy each write their last success time to `/opt/RaspberryPiSystem_002/alerts/backup-status-google-drive-dr.json` and `backup-status-oracle-dr-copy.json`. The API's system notice evaluator (every 5 minutes) opens a kiosk system notice when either is older than 36 hours and closes it when a new success is written; a missing file raises no notice. The runner and script changes reach the Pi5 only through the dedicated DR playbook.

The monthly and quarterly backup verification (`backup-verify-monthly` / `backup-verify-quarterly`) write `backup-status-verify-monthly.json` and `backup-status-verify-quarterly.json` in the same directory when they pass. The evaluator opens a notice when the monthly one is older than 40 days or the quarterly one older than 100 days. Because these timers once stopped firing silently from 2026-03 (#1564), a missing verification file is created with the current time instead of being ignored, so a timer that never runs after deploy still opens the notice. This change reaches the Pi5 through the standard API deploy.

Kiosk reboot and power-off requests wait in `/opt/RaspberryPiSystem_002/power-actions/` until `pi5-power-dispatcher` (#1903) hands them to Ansible and moves them to `processed/` or `failed/`. The same evaluator keeps one maintenance-facing notice (`pi5-power:queue`; it is listed on terminals but not counted as unread) open while a top-level request is older than 15 minutes (the dispatcher expires requests after 5 minutes, and a reboot run waits at most another 5) or a request moved to `failed/` (failed, invalid, or expired) in the last hour. Nobody on site can act on a single failure, so it closes by itself after an hour, silently (no "recovered" message, since nothing was repaired). While open, the body is re-posted at most hourly, so a new backlog after a failure shows within an hour. `failed/` is never pruned, so only the last hour counts, judged by when the request was moved there (the later of the file's mtime, which `mv` keeps, and its ctime, which `mv` sets). A missing queue directory is a mount fault, not "no requests": the evaluator logs a warning and leaves the notice as it is. The notices carry counts only, not file names. This change reaches the Pi5 through the standard API deploy.

### Factory Wi-Fi driver flaw (2026-12-17)

A public report described a flaw in a vendor Wi-Fi driver (MediaTek `mt_wifi`) that lets a nearby attacker join a WPA2/WPA3 network without the password, with no vendor fix. The factory network was checked device by device on 2026-12-17 against the hardware revision shown in each device's own admin page, not against the model name, because the same model ships with different chips. The main router uses another vendor's chip and is not affected.

- The one affected access point (a 2.4 GHz repeater for the assembly area) was reflashed to OpenWrt, whose `mt76` driver is a different code base. It bridges with `relayd` (5 GHz client to the main router, 2.4 GHz access point). The vendor flash was dumped first and kept off the repository. Root login is key-only; the web UI password and the Wi-Fi keys were entered by the owner.
- On that repeater, Wi-Fi channel 11 was the fastest and channel 1 the slowest for the kiosk; the earlier "channel 1 fixed" note applied to the vendor firmware only. The `mt7615` firmware's automatic receive-sensitivity control (SCS) is turned off at boot through debugfs. A 5 GHz access point, fewer antennas and lower transmit power did not help.
- The assembly kiosk's built-in Wi-Fi was unstable with the reflashed repeater, so it now uses a USB adapter (`rtw88_8821au`). `dtoverlay=disable-wifi` keeps the built-in chip off; the standard release adds it on hosts with `kiosk_disable_onboard_wifi: true` and never reboots.
- Kiosk SSH no longer accepts passwords (#3789), so a device that joins the network cannot guess its way into a kiosk.

### Remote screen retired and SSH keys only (2026-12-25)

The owner no longer uses the remote screen (VNC), so #4000 turns it off instead of narrowing who can reach it.

- Pi5: `wayvnc` and `wayvnc-control` are stopped, disabled and masked, the firewall no longer allows 5900, and the security monitor no longer lists 5900 as expected, so a listener that comes back raises a notice. `harden-server-ports.yml` delivers this; the standard release does not.
- Pi4 kiosks: the standard release stops and masks the same two units.
- Pi3 signage and the shelf scanner: the same SSH settings as the kiosks (keys only).
- The package and its settings stay on the devices. How to turn it back on: [vnc-tailscale-recovery.md](../runbooks/vnc-tailscale-recovery.md).
- The kiosk "view screen" feature uses the browser and WebRTC, not VNC, and is not affected.

## Prevention

- Force the locale in every check that parses command output, and read results, not schedules.
- A job that verifies something must alert when it fails; otherwise it only produces a log.
- Host configuration that matters for safety should be converged by the standard release where the existing role split allows it, so it cannot drift. What only the server role delivers must be applied on purpose after each change to it.
- A secret shown on a screen that an assistant session can read counts as disclosed. Move secrets through the clipboard or a file, compare by hash, and replace the secret if it was shown.
- Replacing a restic password does not change the repository master key: remove the old key file with hard delete, check the storage trash, and refresh every offline copy, or the old password still opens them.
- Applying a large backlog of OS packages: keep back the kernel, boot firmware, the container runtime and the remote-access agent unless a reboot is planned with someone at the device; copy the boot partition first; run the package step as a detached unit, because the remote-access agent restarts under it; start after the nightly backup, not across it; expect passwordless `sudo` to be briefly unavailable while its packages are replaced.

## Validation

- Restore check and package run: times and results above; after the package run the listening sockets, firewall, SSH settings, masked services and container count were unchanged, the API health check returned 200, and only the two initramfs files for the running kernel differed on the boot partition.
- Reboot-requiring update: the package plan removed nothing; after the reboot the kernel was `6.18.50+rpt-rpi-2712`, nine of nine containers were up with every health check passing, the API and web images and the API retrieval-source setting were the same as before, the listening sockets were unchanged, the firewall was active, the API health check returned 200, no package was pending and the nightly backup and automatic-update timers were scheduled. The boot partition copy from before the run is in `/root/os-update-20261007/` on the Pi5.
- Releases after the package run: `20261007-032350-30ac43` (`failed=0`) and `20261007-034510-c5ed02` (`failed=0 rescued=0`), all four entry URLs 200.
- Local test runs before each PR: #1786 14, #1787 18 API and 12 contract, #1788 76, #1792 20 (one skipped).
- Offline copy and password replacement (2026-10-13): first copy `rclone check` 0 differences, `restic check --read-data` no errors, 13 snapshots (latest 2026-10-12 23:03). Replacement: one key left in the repository, 13 snapshots readable with the new password, the old password rejected, no key file in the Drive trash, password file `root:root` `0600`. Refresh: 512 packs read with no errors using the new password, 0 differences, one file deleted from the stick's `keys/` folder, stick unmounted.
- Remote screen and SSH (2026-12-25, #4000): the Pi5 standard release `20261225-025007-1a2b91` ended with `failed=0 rescued=0`. `harden-server-ports.yml` then changed only the two `wayvnc` units and the 5900 firewall rules (`failed=0`); a new SSH connection worked, `/kiosk` returned 200, and 5900 was closed from a kiosk over the factory LAN and the private network. The shelf scanner accepts keys only.
- Remote screen and SSH on the terminals (2026-12-25): standard releases `20261225-034210-47b05a` (six kiosks), `20261225-042316-1cb262` (Pi3), `20261225-050916-fb1921` (`assembly-02`) and `20261225-053434-b753a7` (`sendai-01`, `kensaku-stonebase01`). On all nine kiosks the two `wayvnc` units are masked and inactive and nothing listens on 5900; on the Pi3 they were already disabled and stay inactive. Every terminal accepts an SSH key and refuses passwords. The kiosks showed their usual work screens, and the Pi3 viewer kept redrawing about every 30 seconds.

## Open Items

- Done. The offline copy script is in the repository, and the dedicated playbook installs the 30-day reminder. The owner still refreshes the copy by hand and has no paper copy of the repository password (password manager only).
- The Pi5 bootloader EEPROM update is still offered and not applied. The OS package backlog on the Pi4 kiosks and the Pi3 is also open; there the kiosk browser version is being moved deliberately ([KB-413](./KB-413-kiosk-chromium-canary-stonebase01.md)).
- #1786 and #1792 are on the Pi5 (checked read-only on 2026-12-11). #1828 (security monitor) is not yet applied; the delivery route and the current state are in the [deployment guide](../guides/deployment.md#標準の反映で届かない変更). The #1787 unit files were applied with the dedicated DR playbook on 2026-11-18.
- A reboot-required notice; extending automatic security updates to the kiosks.
- The stale targets of the daily backup lane are owned by the session working on that lane.
- Factory Wi-Fi, other access points (read from their beacons on 2026-12-17/18): the main router is Qualcomm and the 5 GHz extender Broadcom, so neither is affected. The LTE home router's Wi-Fi is MediaTek, so on 2026-12-18 its 2.4 GHz and 5 GHz radios were turned off; the two kiosks that used it (`kensaku-stonebase01`, `sendai-01`) now join the main router's 2.4 GHz network.
- Factory Wi-Fi: the repeater runs OpenWrt 24.10.8 (r29233) since 2026-12-17, settings kept. A 10 MB copy from the Pi5 now takes 12–15 s to the assembly kiosk (16–21 s on the earlier release) and about 4 s from it (6–10 s); with the vendor firmware it was about 3 s. The 5 GHz uplink is not the cause: the same copy to the repeater itself takes about 3 s. The slow part is the repeater sending to the kiosk's USB adapter, on either band: with the kiosk moved to a 5 GHz access point on the repeater (channel 44, -68 to -71 dBm) the copy took 13–25 s, while the copy to the repeater stayed at about 3 s and the channel was idle over half the time. Sharing the 5 GHz radio with the uplink is therefore not the limit. Whether the repeater's `mt76` driver or the kiosk's `rtw88_8821au` driver is at fault cannot be told apart remotely. Other services that still accept connections from the factory network are tracked by the owner.
- Account checks outside the repository (two-factor on the network, storage and mail accounts; removing unused devices from the private network) are with the system owner.

## References

- PRs #1786, #1787, #1788, #1792
- [KB-415](./KB-415-ai-security-scan-2026-10.md), `docs/runbooks/google-drive-disaster-recovery.md`, `docs/plans/security-client-key-rotation-phase-b.md`
