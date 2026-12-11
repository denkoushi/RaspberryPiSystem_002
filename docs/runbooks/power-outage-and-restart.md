---
title: "Runbook: 計画停電と停電明けの立ち上げ"
tags: [運用, 電源, 停電, 時刻, NTP, Pi5, Pi4, runbook]
audience: [運用者, 開発者]
last-verified: 2026-12-11
related:
  - ./kiosk-power-operation-recovery.md
  - ./pi5-restore-drill.md
  - ./device-model-roles.md
category: runbooks
---

# Runbook: 計画停電と停電明けの立ち上げ

## 目的

工場の停電(計画停電と突然の停電)の前後で、Pi5 と Pi4 キオスクを安全に止め、復電後に全台を戻し、記録の時刻がずれていないことを確かめる。

キオスク画面の電源ボタンが効かないときは [kiosk-power-operation-recovery.md](./kiosk-power-operation-recovery.md) を使う。この手順書は停電そのものを扱う。

## 前提(2026-12-11 に実機で確認)

- Pi5・Pi4・Pi3 とも `systemd-timesyncd` が OS の既定のまま有効で、`2.debian.pool.ntp.org`(インターネット)に時刻を合わせる。Ansible はこの設定を管理していない(管理しているのは Zero 用の `watch-cam.yml` と `zero-edge.yml` だけ)。
- Pi4 は時計(RTC)を持たない。起動直後は前回止めた時刻で動き、NTP に届いた時点で正しい時刻へ飛ぶ。
- Pi5 は RTC を持つが、時計の電池を付けていないので、停電の間の時刻を保てない。2026-12-05 の停電明けは、止めた時刻(06:16 JST)から起動し、11:26:14 JST に NTP で直った(`journalctl -b -2`)。Docker と API もこの誤った時刻で立ち上がった。
- 工場の LAN は LTE のホームルーター経由でインターネットに出る。復電後にインターネットが戻らないと、Pi5 も端末も時刻を合わせられない。
- UPS は無い。停電すると全台が電源断になる。
- キオスクは Tailscale のアドレスで Pi5 を開く(`infrastructure/ansible/group_vars/all.yml` の `network_mode: "tailscale"`)。インターネットが切れたまま Tailscale が工場内で通じ続けるかは確かめていない。
- `zero2w-*` は試作機なので、この手順の確認対象から外す。

## 計画停電の前

1. 停電の時刻と、止める時刻を決める。端末は停電の15分以上前、Pi5 は端末の後に止める。
2. 計画停電の前は、人が止めるのを基本とする(端末はキオスク画面の電源オフ、最後に Pi5)。止める仕組みに systemd の単発タイマーを使う場合は、**今が止める時間帯の中か**を実行時に確かめる。
   - 2026-12-05 は、前日に人がキオスク画面から止めた5台で、残っていたタイマーが復電後の時刻合わせの瞬間に発火し、再び電源が切れた(給電は続いていたので、現地で電源を入れ直すまで戻らなかった)。
   - 時計の無い Pi は「止まっていた間に過ぎた予定」を、時刻が合った瞬間に実行する。`Persistent=false` だけでは防げない。
   - 例(06:00〜06:30 の間だけ止める)。**未試験**。使う前に予備機か kensaku-stonebase01 で、時間帯の外では何もしないことを確かめる:

     ```ini
     # /etc/systemd/system/outage-poweroff-YYYYMMDD.service
     [Service]
     Type=oneshot
     ExecCondition=/bin/sh -c 'now=$(date +%%H%%M); [ "$(date +%%F)" = "YYYY-MM-DD" ] && [ "$now" -ge 0600 ] && [ "$now" -lt 0630 ]'
     ExecStart=/usr/bin/systemctl poweroff
     ```

   - 復電後に残りのタイマーを消す片付けは、起動直後の発火に間に合わないので頼らない。
3. 前日に現場の人が画面から電源を切ることがある。それでも上の時間帯の確かめがあれば再停止しない。

## 停電の間

- Pi5 が止まると、Pi4 キオスクは再読み込みや起動のたびに保守画面になる(画面を毎回 Pi5 から読み込むため)。
- 開いたままの画面では、持出・返却・計測機器・吊具、在庫、パレットの操作が端末に溜まり、Pi5 が戻ると自動で送られる。それ以外の画面は操作できない。

## 復電の後

1. 立ち上がり順は、ルーター類 → Pi5 → 端末。Pi5 が先に正しい時刻になるのが望ましいが、端末が先に起きても、溜めた操作は Pi5 に届いた時点で送られる。
2. Pi5 の時刻が合ったことを確かめる。

   ```bash
   timedatectl show -p NTPSynchronized -p TimeUSec
   journalctl -b --no-pager -o short-iso | grep -m2 -E "Initial clock synchronization|Contacted time server"
   ```

   `NTPSynchronized=yes` にならないときは、インターネット(LTE ルーター)を先に直す。時刻が合わないまま現場の作業を始めると、その間の記録の時刻がずれる。
3. 全端末が戻ったことを Pi5 で確かめる。Mac から Pi4 へは直接届かないので、Pi5 の DB の `"ClientStatus"`(`lastSeen` と `lastBoot` は UTC。+9時間で JST)と `tailscale status` を見る。
4. 戻らない端末は、給電されたまま電源が切れている可能性がある(上の 2026-12-05 の例)。現地で電源を入れ直す。
5. 停電明けの数分の記録を確かめる。Pi5 の時刻が合う前(起動から NTP 同期まで)に作られた記録は、時刻が止めた時点のまま入る。該当の時間帯に記録があれば、その件数と表を記録に残す。

## 時刻が記録に入る経路

- 多くの記録の時刻は Pi5 の DB の `now()`。停電明けで Pi5 の時刻が合う前は、止めた時刻に近い値が入る。
- 持出・返却は、端末で溜めた操作の端末時刻を使う。サーバ時刻より5分以上先、または7日より前ならサーバ時刻を使う(`apps/api/src/services/loan/loan-event.ts`)。端末の時計が止めた時刻のままだと、7日以内の過去の時刻が入りうる。
- パレットの読み取りも、持出・返却と同じ判定で端末時刻を使う(`apps/api/src/services/pallet-visualization/pallet-event.ts`)。
- 比べて、Zero の棚スキャナーは NTP で時刻が合った読み取りだけを溜める(`apps/api/src/routes/mobile-placement/index.ts` の `scannedAt`)。キオスクの持出・返却とパレットにはこの歯止めが無い。
- トルクは、`recordedAt` が API に届いた時の Pi5 の時刻(端末から送り直した分は届いた時刻)、`deviceRecordedAt` が計測器の時計(参考として保存)。両者の食い違いは検査していない。
