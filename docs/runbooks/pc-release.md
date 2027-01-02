---
title: 自宅の PC から業務用 Pi5 へ反映する
status: active
scope: one-time setup and use of the PC release path
last_verified: 2027-01-02
source_of_truth: docs/runbooks/pc-release.md
related_docs:
  - ./pc-pi5-watch.md
  - ../guides/deployment.md
---

# 自宅の PC から業務用 Pi5 へ反映する

毎回の承認はない(2027-01-02 の決定)。PC ができるのは「main の先端を、いつもの手順で反映する」ことと状態の読み取りだけ。
**まだ設置していない。** 下の設置は Mac の担当が管理者として1回で行う。鍵、住所、端末の名前はこのリポジトリに書かない。

## 流れ

1. `python3 scripts/release-gate/pc/release.py verify <SHA>`: 検証場の利用者が、main の先端の版を検証場の19番に立て、3本の台本を流す。
2. `python3 scripts/release-gate/pc/release.py start <SHA>`: 反映の利用者が、6時間以内の合格がある版だけを Pi5 に頼む。
3. `python3 scripts/release-gate/pc/release.py wait <SHA>`: 状態の記録で、版が変わり、反映が終わり、健康なことを待つ。

Pi5 は、次を全部自分で確かめて始める: 停止の印がない、ほかの反映が動いていない、SHA が main の先端、必須の検査が合格、今の版から前へ進む。
渡せる指定は SHA だけで、対象は Pi5 の管理者が書いたファイルで決まる。

## 残る危険

- 反映の中身は Pi5 の管理者として動く。検査に通ってマージされた変更なら、この入口や停止の印も書き換えられる。
- レビューの重要な指摘が0件であることは、GitHub でも Pi5 でも強制されない。
- 検証場の合否を確かめるのは PC だけで、Pi5 は知らない。
- 戻すときは、取り消しの PR をマージして同じ道で反映する。古い版を直接は指定できない。
- 3本のどれかに前からの不具合があると、全部の反映が止まる。

## 止め方

Pi5 で `sudo touch /etc/release-gate/stop`。解除は削除。始まった反映は止まらない。

## 設置(Mac の担当、1回)

記号: `U` は Pi5 でいつも反映に使う利用者(inventory の `ansible_user`)、`E` は Pi5 の入口の利用者(状態の読み取りで作った物)、
`V` は PC で `~/kenshoba` を持つ検証の利用者、`L` はいつもの反映の `--limit`(Pi5 を必ず含む)。
プログラムは、このリポジトリの main の確認した版から写し、写した SHA を控える。

### 0. 先に確かめる(通らなければ、ここで止めて理由を返す)

Pi5 で、専用の写しを作って計画を出す。`<写し>` は `/var/lib/release-gate/checkout`。

```bash
sudo install -d -o root -g root -m 755 /var/lib/release-gate
sudo install -d -o U -g U -m 755 <写し>
sudo runuser -u U -- git clone https://github.com/denkoushi/RaspberryPiSystem_002 <写し>
sudo install -o U -g U -m 600 /opt/RaspberryPiSystem_002/infrastructure/ansible/.vault-pass <写し>/infrastructure/ansible/.vault-pass
cd <写し> && sudo runuser -u U -- env -i HOME=/home/U USER=U LOGNAME=U LANG=C.UTF-8 \
  PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  /bin/bash scripts/update-all-clients.sh main infrastructure/ansible/inventory.yml --limit 'L' --print-plan
```

- 同じ環境で、`U` から inventory の実行先(Pi5 自身)への `ssh -o BatchMode=yes` が通り、その先で `sudo -n true` が通る。
- 計画がほかの Git 管理外のファイル(`certs/` など)を求めたら、`/opt` から同じように写す。

### 1. Pi5

1. `scripts/release-gate/pi5/` の3つを `/usr/local/lib/release-gate/` に `root:root 0644` で置く(フォルダは `0755`)。
2. `/etc/release-gate/release.json`(`root:root 0644`、フォルダ `0755`):

```json
{"limit": "L", "checkout": "/var/lib/release-gate/checkout", "user": "U"}
```

3. `visudo` で足す:

```text
E ALL=(root) NOPASSWD: /usr/bin/python3 -I /usr/local/lib/release-gate/start_release.py
```

4. 状態の読み取りの `authorized_keys` の行は変えない(入口の場所が違えば、上の場所に直す)。反映の鍵(5で作る)の行を足す:

```text
restrict,from="<PCの住所>",command="/usr/bin/python3 -I /usr/local/lib/release-gate/release_gate_entry.py release" <反映の公開鍵>
```

### 2. PC

1. 反映の利用者を作る: `sudo useradd -m -s /bin/bash pi5release`(パスワードなし、`sudo`・`docker` に入れない、ホームは `0700`)。
2. 置き場を作ってプログラムを置く:

```bash
sudo install -d -o root -g root -m 755 /usr/local/lib/pi5-release /etc/pi5-release
sudo install -o root -g root -m 644 scripts/release-gate/pc/verify_gate.py scripts/release-gate/pc/release_call.py /usr/local/lib/pi5-release/
sudo install -d -o V -g V -m 755 /var/lib/pi5-verify /var/lib/pi5-verify/results
echo '{"verificationUser":"V"}' | sudo tee /etc/pi5-release/config.json >/dev/null
sudo loginctl enable-linger V
```

3. 依頼用の鍵は `agent` が作り済みで、`agent` の ssh 設定の `pi5-verify` と `pi5-release` が指している。`V` がその `User` と違えば直す。
4. `V` の `authorized_keys` に足す: `restrict,command="/usr/bin/python3 -I /usr/local/lib/pi5-release/verify_gate.py" <pi5-verify の公開鍵>`
5. `pi5release` の `authorized_keys`(`.ssh` は `0700`、ファイルは `0600`)に足す: `restrict,command="/usr/bin/python3 -I /usr/local/lib/pi5-release/release_call.py" <pi5-release の公開鍵>`
6. `pi5release` で `ssh-keygen -t ecdsa -b 384 -N ''` により反映の鍵を作り、公開鍵を1の4に使う。ssh 設定に `pi5-release-start`(Pi5 の住所、`User E`、その鍵、`IdentitiesOnly yes`)を作り、確認済みの Pi5 のホスト鍵を置く。

### 3. 確かめる

- `agent` から `pi5release` のホームと反映の鍵が読めず、`/var/lib/pi5-verify/` と `/usr/local/lib/pi5-release/` に書けない。
- `pi5release` で `echo '{"schemaVersion":1,"command":"status"}' | ssh -T pi5-release-start` が状態を返し、`ssh pi5-release-start id` は断られる。
- `echo '{"schemaVersion":1,"command":"start","sha":"0000000000000000000000000000000000000000"}' | ssh -T pi5-release-start` が `not_main_tip` で断られる。
- `sudo touch /etc/release-gate/stop` の間は同じ依頼が `stopped` になる。確かめたら削除する。
- `agent` で `echo '{}' | ssh -T pi5-release` と `echo '{}' | ssh -T pi5-verify` が `invalid_request` になる。

### 4. 使い始めの条件

- 鍵を登録した時点の `/var/lib/pi5-watch/status.json` の版、反映中か、健康の3つが、Mac から Pi5 を直接読んだ値と同じ。
- Mac が行う反映の間に `status.json` の `deploying` が `true` になり、終わって版が変わる。
- この2つが済んだら結果を返す。最初の反映は PC の `agent` が上の「流れ」で行う。24時間の見比べは待たない(別に行う)。

## 戻し方

- Pi5: 足した sudo の行と `authorized_keys` の行を消す。`/etc/release-gate/`、`/var/lib/release-gate/`、`start_release.py` を消す。状態の読み取りはそのまま。
- PC: `pi5release`、`/usr/local/lib/pi5-release/`、`/etc/pi5-release/`、`/var/lib/pi5-verify/` を消し、`V` の `authorized_keys` の行を消す。
