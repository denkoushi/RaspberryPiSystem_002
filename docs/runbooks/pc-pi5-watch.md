---
title: 自宅の PC から業務用 Pi5 の状態を読む
status: active
scope: read-only Pi5 release status and health watch from the home PC
last_verified: 2027-01-01
source_of_truth: docs/runbooks/pc-pi5-watch.md
related_docs:
  - ./mac-pi5-watchdog.md
  - ../guides/deployment.md
---

# 自宅の PC から業務用 Pi5 の状態を読む

## 何をするか

- 1分ごと: 読むだけの鍵で Pi5 に `status` を聞き、`/var/lib/pi5-watch/status.json` に置く。
- 5分ごと: Pi5 の健康確認を読み、`state.json` と `watch.log` に残す。通知も Pi5 への書き込みもしない。

`status.json` は `ok` と `readAt`(PC の時計)で判断する。`observedAt` は Pi5 の時計なので鮮度には使わない。
`deploying` の `null` は「分からない」。本番の版は `imageSha` で見る。
`lastRetainedRun` は、Pi5 に記録が残っている反映のうち最も新しいもの。最後の反映とは限らない(下の「限界」)。

**まだ設置していない。** 以下は Mac の担当が管理者として行う。置く前に、写す元の commit の SHA を控える。
鍵、住所、Tailscale 上の名前、証明書の値は、このリポジトリに書かない。

## Pi5 に置く

1. パスワードで入れない専用の利用者を作る。管理者の権限は、下の4の1行のほかに与えない。
2. `scripts/release-gate/pi5/release_gate_entry.py` を、管理者だけが書ける場所に置く。
3. その利用者の `authorized_keys` に、PC の読むだけの鍵を1行で登録する。利用者自身が書き換えられない持ち主と権限にする。

```text
restrict,from="<PCの住所>",command="/usr/bin/python3 -I <入口の絶対パス>" <公開鍵>
```

4. `scripts/release-gate/pi5/read_image_sha.py` を、管理者だけが書ける `/usr/local/lib/release-gate/` に置く。
   本番の版の記録は管理者だけが読めるので、版の SHA だけを返すこのプログラム1つだけを sudo で許す(`visudo` で確かめる)。

```text
<入口の利用者> ALL=(root) NOPASSWD: /usr/bin/python3 -I /usr/local/lib/release-gate/read_image_sha.py
```

## PC に置く

1. 見張りの利用者を作る(AI の利用者とは別)。
2. その利用者の ssh 設定に `pi5-release-gate` という接続名を作り、鍵と、確認済みの Pi5 のホスト鍵を置く。
3. 管理者だけが書ける `/usr/local/lib/pi5-watch/` に次の2つを置く。
   - `scripts/release-gate/pc/read_pi5_status.py`
   - `scripts/mac/pi5-watchdog/pi5-watchdog.sh`
4. `/etc/pi5-watch.env` に `PI5_WATCHDOG_URL` と `PI5_WATCHDOG_CERT_SHA256` を書く(意味は [Mac の見張り](./mac-pi5-watchdog.md))。
5. `scripts/release-gate/pc/systemd/` の4つを `/etc/systemd/system/` に置き、始める。

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now pi5-status@<見張りの利用者>.timer pi5-watch@<見張りの利用者>.timer
```

## 確かめ方

- `status.json` が `ok: true` で、`readAt` が1分ごとに進む。`null` の項目があれば理由を調べる。
- `imageSha` が、最後に成功した反映の版と同じになる。
- Pi5 で入口の利用者の `sudo -n -l` に、上の1行だけが出る。
- 次の反映の間に `deploying` が `true` になる。ならなければ、`/proc/locks` の装置番号が lock のファイルと一致しているかを調べる。
- 見張りの利用者から `ssh pi5-release-gate` で、シェル、別のコマンド、`scp`、`sftp`、ポート転送がすべて断られる。
- AI の利用者 `agent` から、鍵と見張りの利用者のホームが読めず、`/var/lib/pi5-watch/` に書けない。
- 見張りの利用者で `tailscale status --json` と `tailscale ping` が動く。
  動かないと、Pi5 が止まっていても `path_issue` になり、down と判断できない。
- 24時間、Mac の見張りと判断が食い違わない。

## 外し方

```bash
sudo systemctl disable --now pi5-status@<見張りの利用者>.timer pi5-watch@<見張りの利用者>.timer
```

その後、PC の unit、プログラム、`/etc/pi5-watch.env` と、Pi5 の `authorized_keys` の行、sudo の設定、プログラム2つ、利用者を取り除く。

## 限界

- 通知はしない。PC が止まっている間や経路が切れている間は分からない。Mac の見張りは残す。
- 復旧の Chat への記録と「Pi5 は止まっていなかった」の判定は Mac だけが行う。
- 反映の処理中かどうかは、実行中の単位と lock の保持から見る。実機の Pi5 では未確認。
- 月次のイメージ整理と反映前の点検も同じ lock を取るので、その間も `deploying` は `true` になる。
- `--detach` を付けずに成功した反映は Pi5 に記録が残らない。次に古い反映の結果が `lastRetainedRun` に出ることがあり、Pi5 の再起動の後は `null` になる。
  反映の成否をこれだけで決めず、始めた反映の実行番号と `runId` が同じことを確かめ、`imageSha` も見る。
