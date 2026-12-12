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
   - 止めるタイマーは `infrastructure/ansible/playbooks/schedule-outage-poweroff.yml` で入れる(#3571)。止める時間帯(1時間以内、停電の前に終わる)の中で、時刻が NTP で合っているときだけ電源を切る。時間帯の外や時刻が合っていないときは何もしない。`--limit` には inventory の端末名をそのまま書く(例: `raspi4-kensaku-stonebase01`。グループ名や `all` は通らない)。Pi5 から流す例(06:00〜06:30 に止め、07:00 に停電):

     ```bash
     ansible-playbook -i inventory.yml playbooks/schedule-outage-poweroff.yml \
       --limit <端末名> -e outage_poweroff_schedule_approved=true \
       -e outage_id=YYYYMMDD \
       -e "outage_poweroff_window_start='YYYY-MM-DD 06:00'" \
       -e "outage_poweroff_window_end='YYYY-MM-DD 06:30'" \
       -e "outage_power_cut_at='YYYY-MM-DD 07:00'"
     ```

   - 今の形(判定を `ExecStart` の中で行う形)は、実機ではまだ試していない。次の計画停電の前に、まず kensaku-stonebase01(`--limit raspi4-kensaku-stonebase01`)だけに入れ、止める時間帯が始まる前に `sudo systemctl start outage-poweroff-YYYYMMDD.service` を流して、電源が切れないことと、`journalctl -u outage-poweroff-YYYYMMDD.service` に `outage-poweroff-guard: deny: before window` が出ることを確かめる。そのあと残りの端末に入れる。playbook は止める時間帯の開始を過ぎると入れるのを断るので、残りの端末への導入も開始前に終える。
   - 復電後に残りのタイマーを消す片付けは、起動直後の発火に間に合わないので頼らない。
3. 前日に現場の人が画面から電源を切ることがある。それでも上の時間帯の確かめがあれば再停止しない。

## 停電の間

- Pi5 が止まると、Pi4 キオスクは再読み込みや起動のたびに保守画面になる(画面を毎回 Pi5 から読み込むため)。
- 開いたままの画面では、持出・返却・計測機器・吊具、在庫、パレットの操作が端末に溜まり、Pi5 が戻ると自動で送られる。それ以外の画面は操作できない。

## Pi5 が止まったときの切り替えの合図(停電に限らない)

- 業務時間中に Pi5 が15分戻らなければ、現場はシステムを使わない作業に切り替え、下の「控え」を取りながら続ける。新しい紙の様式は作らない(手元のメモや作業票の余白でよい)。
- Pi5 を戻す目標時間は未定。Mac での復元練習([pi5-restore-drill.md](./pi5-restore-drill.md))の結果を見て決める。

### 止まっている間に最低限控えること(1件ごと)

- 共通: いつ(時刻)、だれ、どの製番か品物か。
- 持出・返却: 品物の番号、持出か返却か。
- 在庫: 品目、増やしたか減らしたかと数。
- パレット: パレットの番号、置いた場所。
- トルク: 締めたボルト(箇所)、表示された値、使ったレンチの番号。
- 自主検査・部品測定: 項目ごとの測った値。
- 製番ボード: 着いた・終わった工程。

### 戻った後の入れ直し(機能ごと)

入れ直した記録の時刻は、多くの場合「入れ直した時刻」になる。実際の時刻は控えにだけ残る。この一覧はコードから読んだもので、画面ごとには確かめていない。

- 持出・返却・計測機器・吊具・写真持出、在庫の出し入れ、パレットの移動: 止まる前から開いていた画面で操作した分は自動で送られる。それ以外の分は欠けるので入れ直す。
- 組立の作業記録とトルク、自主検査・部品測定: 止まっている間は入力できず欠ける。品質記録なので入れ直す。
- 製番ボードの着・完了: 欠ける。入れ直さないと進み具合と負荷がずれる。
- モバイルの配膳・棚マスタ・配置の削除、タブレットの検査図面の下書き: 端末に溜まり、戻れば送られる。入れ直しは要らない(端末を初期化しない限り)。
- 見るだけの画面(閲覧、資料・要領書の表示、通話、生産日程の表示、ポータル、購買照会): 入れ直しは要らない。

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
