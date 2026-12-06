---
id: KB-413
title: Kiosk browser canary on StoneBase01 — Firefox to Chromium for faster screens
status: active
scope: Pi4 kiosk browser engine (canary on raspi4-kensaku-stonebase01; all Pi4 kiosks since the 2026-10-02 fleet rollout), IBus / Mozc Japanese input
date: 2026-10-02
source_of_truth: true
related_code:
  - infrastructure/ansible/inventory.yml
  - infrastructure/ansible/roles/kiosk/defaults/main.yml
  - infrastructure/ansible/roles/kiosk/tasks/resolve-browser.yml
  - infrastructure/ansible/templates/kiosk-launch.sh.j2
validation:
  - scripts/deploy/tests/test_ansible_standard_release.py
---

# KB-413: Kiosk browser canary on StoneBase01 — Firefox to Chromium

## Context

- Goal: make kiosk screens respond faster. All seven Pi4 kiosks run Firefox since 2026-03 (moved off Chromium 142 because Japanese input broke, see [KB-investigation-kiosk-ime-and-power-regression](../archive/knowledge-base/KB-investigation-kiosk-ime-and-power-regression.md)).
- 2026-10-02 isolated measurement on `raspi4-kensaku-stonebase01` (headless labwc + Xwayland, one first load and two reloads per condition, production Firefox running on the same Pi4), `/kiosk/production-schedule` until 「検索してください。」 appears:

| Condition | First | Reload 1 | Reload 2 |
|---|---|---|---|
| Chromium 142 | 7.4 s | 2.1 s | 1.9 s |
| Firefox 145, current prefs (cache off) | 17.2 s | 10.0 s | 8.0 s |
| Firefox 145, cache on | 20.8 s | 10.7 s | 13.1 s |

- In the same isolated session, Chromium with `--ozone-platform=x11 --gtk-version=3` converted and committed `nihongo → 日本語` through IBus/Mozc with OS-level key events (XTest). The March attempt used `--ozone-platform=x11` only.

## What Changed

(Canary state on 2026-10-02. Current: every Pi4 kiosk runs Chromium and the pin is in the `kiosk` group vars, see Fleet rollout.)

- `raspi4-kensaku-stonebase01` only: `kiosk_browser_engine: "chromium"`.
- Chromium flags gain `--gtk-version=3`.
- `resolve-browser.yml` falls back to `/usr/bin/chromium` when `/usr/bin/chromium-browser` is missing. StoneBase01 (Debian trixie) has no compatibility symlink, and the standard release never creates it, so the launcher would otherwise point at a missing binary.

## Known Limits (decide before any wider rollout)

- The server certificate is self-signed (CN is the Tailscale host name, no SAN, valid to 2035) and the kiosks connect by IP, so importing it as trusted would still fail on the name. Chromium therefore pins the server key: with `kiosk_server_cert_spki_sha256` set, the launcher passes `--ignore-certificate-errors-spki-list=<pin> --user-data-dir=~/.config/chromium` instead of `--ignore-certificate-errors`. Set for StoneBase01 only at first (current: `kiosk` group vars, so every kiosk); a host without the variable keeps the blanket switch. The release compares the pin with the key the server presents and stops before the switch when they differ. Recreating the server certificate with a new key means updating the pin first.
- Pin value: `openssl s_client -connect <pi5>:443 </dev/null 2>/dev/null | openssl x509 -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64`.
- Verified off the device (Debian 13 Chromium in a container against the Pi5): the right pin loads the kiosk page, a wrong pin and no flag both fail with `ERR_CERT_AUTHORITY_INVALID`. Google Chrome on macOS ignores the pin list, so do not use it to test this.
- Do not start a test browser on a kiosk that is in use: a headless probe on StoneBase01 made gnome-keyring show its password window on the real screen (2026-10-02).
- `--remote-debugging-port=9222` stays bound to 127.0.0.1.
- The standard release only stages the launcher when the release carries Pi4 agent services. A release with an empty agent set restarts the browser without changing the engine; read `/usr/local/bin/kiosk-launch.sh` on the device to confirm.
- IBus settings and the Firefox profile are owned by the `kiosk` role (full provisioning), not by the standard release. This change does not touch them.
- Never attach Marionette/WebDriver to the production Firefox profile (KB-412).

## Acceptance Checks On The Device

1. Normal session shows the kiosk app in Chromium.
2. Physical keyboard: 全角/半角 or Ctrl+Space toggles, candidates can be chosen and committed, still works after moving between fields and after a reload.
3. One `ibus-daemon` process.
4. Browser choice and Japanese input survive a reboot.
5. 生産スケジュールの表示・検索・スクロール, NFC, power buttons.
6. A release after this one reaches the screen (`_appRef` changes, no stale bundle).
7. Same screen and same operations timed against Firefox.

## Results

### 2026-10-02 first deploy: Chromium started with no flags

- Run `20261002-042206-50585c` (release `a9224655`) switched StoneBase01 to Chromium at 13:36 JST. Firefox closed and a password window appeared.
- Read on the device: the launcher had `BROWSER_ENGINE="chromium"` and `BROWSER_BIN="/usr/bin/chromium"`, but `CHROMIUM_FLAGS` held only `--app` and `--unsafely-treat-insecure-origin-as-secure`. `COMMON_FLAGS` was empty. `gnome-keyring-daemon` and `gcr-prompter` were running (the password window). `kiosk-browser.service` stayed active, so the release health check passed.
- Root cause: `kiosk_browser_flags_chromium` and `kiosk_browser_flags_common` are defaults of the `kiosk` role. `release_kiosk` renders the launcher itself and only includes `resolve-browser` from that role, so the defaults were out of scope and the template fell back to empty lists. Firefox was unaffected because its flags have defaults inside the template.
- Fix: `release_kiosk` reads the `kiosk` role defaults for the two flag lists (a host override still wins) and refuses to stage a Chromium launcher that lacks `--ozone-platform=x11`, `--gtk-version=3` or `--password-store=basic`. The common flags are applied for Chromium only, so the Firefox kiosks keep starting exactly as before.
- Lesson: the template tests rendered the launcher with flags passed in by hand. Check a launcher change by rendering it through the role that ships it (a local `ansible-playbook` run of the `release_kiosk` tasks did reproduce the empty flags and confirm the fix).

### 2026-10-02 second deploy: Chromium works on the device

- Run `20261002-045820-77189a` (release `1d7a49ed`). Read on the device: the running Chromium has `--ozone-platform=x11 --gtk-version=3 --password-store=basic --ignore-certificate-errors --start-maximized`, no `gcr-prompter`, one `ibus-daemon`, `diagnose-ime.sh` passes, three agents on the new SHA.
- Checked on the device by the user: screen shown, Japanese input with the physical keyboard (toggle, candidates, commit), NFC and power buttons all work. Screens feel much faster than on Firefox. No timing numbers were taken (not required).
- One remaining complaint: typing Japanese in the 順位ボード note dialog lags slightly.
  - The dialog keeps its draft in local state, so the board is not re-rendered per keystroke.
  - Raspberry Pi OS adds `--force-renderer-accessibility` to every Chromium start (`/etc/chromium.d/00-rpi-vars`). With it, each keystroke updates the accessibility tree of the whole page, which is costly on a large board. `--disable-renderer-accessibility` was added to the kiosk flags to cancel it. Whether this removes the lag is to be confirmed on the device; if it does not, look at the IBus preedit path next.

## Fleet rollout (2026-10-02 21:00 JST)

- All seven Pi4 kiosks are set to `kiosk_browser_engine: "chromium"`; the certificate pin moved to the `kiosk` group vars. Read before the change: every kiosk has `/usr/bin/chromium` (142 on raspberrypi4, raspi4-robodrill01, raspi4-fjv60-80 and StoneBase01; 147 on raspi4-sessaku-01; 149 on raspi4-assembly-01 and raspi4-kensaku-02), `openssl`, and one `ibus-daemon`.
- The change (#1650) was inventory-only, which the classifier did not treat as a Pi4 kiosk release file, so its release set named no agent and the plan showed `pi4ReleaseFiles: skipped`. Running CI on `main` by hand does not help: a `workflow_dispatch` run builds the agent images but the publish and release-set jobs only run on push. `inventory.yml` is now classified as a Pi4 kiosk release file, so an inventory change publishes the three agents and stages the kiosk files.
- Japanese input on Chromium 147 and 149 was not tested before the rollout; check each kiosk with its physical keyboard.
- To take one kiosk back to Firefox, set its `kiosk_browser_engine` to `"firefox"`, merge, and release with `--limit <host>` once the plan shows `pi4ReleaseFiles: staged`.

## Typing still felt slow (2026-10-13): idle drawing load from the floating Chat button

- Complaint: keyboard input still feels slow, on more than one kiosk. No keystroke timing was taken; the numbers below are the idle load only.
- Read on all seven kiosks with nobody touching them (`top`, 8 to 10 s average): Chromium GPU process 33 to 56 %, renderer 20 to 33 %, labwc 7 to 14 %, Xwayland 5 to 8 %, load average 1.8 to 3.4. No undervoltage or throttling, 46 to 58 °C, no swap, one `ibus-daemon`.
- Read on StoneBase01 through the existing debugging port (attached to the running page, no new browser): the only running animations were the eight `hermes-matrix-stream` streaks on the floating Chat button. With them running the page recalculated style about 320 times per 10 s; with them paused for 16 s, once. `top` over the same windows: GPU process 56 % to 7 %, renderer 32 % to 6 %, labwc 11 % to 2 %, Xwayland 8 % to 1 %.
- The streaks were paused during interaction on the planning board only (commit `590282d2`). They are now paused during pointer, wheel, scroll and key activity on every screen and resume 1.2 s after the last activity.
- Not settled: whether this removes the typing lag (to be checked on a device after deploy), and whether `--disable-renderer-accessibility` wins over the `--force-renderer-accessibility` that Raspberry Pi OS adds (both are on the command line). StoneBase01 moved from Chromium 142 to 154 by an OS update on 2026-10-02 21:08, after the check recorded above.
- Measuring a live kiosk: read `/proc`, `top` and the debugging port over SSH. Do not inject keys and do not start a second browser.

## Rollback

To take one kiosk back to Firefox, set that host's `kiosk_browser_engine` to `"firefox"`, merge, and run the standard release with `--limit <host>` once `--print-plan` shows `pi4ReleaseFiles: staged` (same as Fleet rollout). Do not revert PR #1621 for one kiosk: since the fleet rollout it also removes the Chromium flags and the `/usr/bin/chromium` fallback used by every Pi4 kiosk. The Firefox profile `kiosk-system` is left untouched by this change.

Since 2026-10-02 an `inventory.yml` change is classified as a Pi4 kiosk release file, so setting a kiosk's `kiosk_browser_engine` back to `"firefox"` is delivered by the standard release as well. Always confirm `pi4ReleaseFiles: staged` in the plan and read the launcher on the device afterwards.

## Floating Chat button streaks: one step per second (2026-10-13)

- Follow-up to the idle drawing load found the same day (the eight `hermes-matrix-stream` streaks on the floating Chat button). The user asked for a much lighter motion instead of none.
- Candidates were applied to the running page on StoneBase01 for 14 s each through the debugging port (a temporary `<style>`, removed afterwards) and read with `top` (8 s average, GPU process / renderer):

| Variant | GPU process | Renderer |
|---|---|---|
| As shipped (60 fps, linear, 1.8 s) | 48 to 62 % | 27 to 31 % |
| Only 2 of 8 streaks | 55 % | 37 % |
| No `text-shadow` | 51 % | 30 % |
| `step-end`, one step per second (8 s cycle) | 9 to 18 % | 3 to 7 % |
| `step-end`, two steps per second (4 s cycle) | 9 to 13 % | 5 to 8 % |
| No animation | 0 to 4 % | 0 to 1 % |

- The cost follows the number of frames drawn, not the number of streaks or the shadow. Chosen: `step-end`, 8 s cycle, delays in whole seconds so all eight streaks change in the same frame.
- The readings are noisy (the kiosk was in use and its browser restarted once during the session); two rounds with another page or `apt-get` active were discarded. Treat the table as "about one fifth of the load", not as exact figures.
- Still running an animation costs more than none. If the idle load matters again, remove the motion entirely.

## Deploy and device check of the two streak changes (2026-10-13)

- Merged: #1987 (pause during interaction on every screen) as `e3583ac6`, #1988 (one step per second) as `cf73213f`. Both went to Pi5 in one release, run `20261013-085005-4eb4fe`, finished 17:55 JST, failed=0. Rollback floor: `fa1ec1d8`. Pi4 and Pi3 were not redeployed; the kiosks pick the change up from the web app served by Pi5.
- Read after the deploy through the debugging port (no new browser): StoneBase01, assembly-01 and raspberrypi4 had the new stylesheet loaded and the streaks computed as `steps(1)`, 8 s. The other four kiosks were not read.
- StoneBase01 idle after the deploy (`top`, 8 s): heaviest Chromium process about 5 %. The page open at that moment (`/kiosk/assembly/manuals/workshop`) reported no running animations, so the load with the stepped streaks moving was not re-read after the deploy.
- Device check by the user (reported through the tracker session): the streaks step about once per second, they stop while typing and resume about one second later, and typing is no longer slow. All three OK.
- Keystroke timing in milliseconds was never taken, before or after. The result rests on the idle-load readings and the user's check. Whether `--disable-renderer-accessibility` wins over `--force-renderer-accessibility` remains unchecked.

## Floating Chat button streaks removed (2026-12-06)

- The aiwa tablet (JA2-TBA1002, MT8168, 4 cores, Android 12, WebView 158) ran the 配膳 app on `/kiosk/mobile-placement` with the camera closed. Read with `adb shell top` and the WebView debugging port: the app process used about 150 to 210 % and its renderer about 105 to 115 % of 400 %. The only running animations were the eight `hermes-matrix-stream` streaks, even at one step per second. Renderer main thread busy 4.4 s of 5 s.
- With the streaks paused for 5 s: app process 9 %, renderer 3 %, main thread busy 0.08 s of 5 s. The user reported the camera preview as jerky and heavy on this tablet.
- The user agreed to stop the motion. The streaks now stand still at opacity 0.35 on every screen (the former reduced-motion look); the keyframes and the pause rules are gone.
