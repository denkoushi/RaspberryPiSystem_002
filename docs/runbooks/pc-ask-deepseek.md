---
title: 自宅の PC から Pi5 経由で DeepSeek に質問する
status: active
scope: one-time setup and use of the PC question-only path to DeepSeek
last_verified: 2027-01-02
source_of_truth: docs/runbooks/pc-ask-deepseek.md
related_docs:
  - ./pc-release.md
---

# 自宅の PC から Pi5 経由で DeepSeek に質問する

自宅の PC → Pi5 → DGX の順に質問を送り、答えを受け取る。鍵、住所、端末の名前はこのリポジトリに書かない。

## できることとできないこと

- できるのは質問を送って答えを受け取ることだけ。シェル、ファイル転送、ポート転送、DeepSeek の起動や停止はできない。
- DeepSeek は PC のファイルを読めない。読ませたい物は本文を送る(下の道具にファイルを指定する)。依頼は 400,000 バイトまで。
- 業務と同じ DeepSeek を共用する。この入口からは同時に1件だけ。
- 1件の上限は5分。超えたら受け取れた所までを返す。
- Pi5 の記録(journalctl の `deepseek-ask`)に残るのは文字数、秒、結果だけで、中身は残らない。

## 使い方

```bash
python3 scripts/release-gate/pc/ask_deepseek.py --question '不具合の原因になりそうな所は?' path/to/file.py
echo '短い質問' | python3 scripts/release-gate/pc/ask_deepseek.py
```

`--system <ファイル>`、`--max-tokens <1〜16384、既定8192>`、`--thinking` を足せる。ファイルは順につなぎ、`-` は標準入力。
答えは標準出力、状態は標準エラーに出る。終了コードは、成功が 0、途中まで(切断、時間切れ、出力の上限)が 3、失敗が 2。

## 止め方

Pi5 の `E` の `authorized_keys` からこの鍵の行を消す。始まった質問は止まらない(長くても5分で終わる)。

## 設置(Mac の担当が管理者として1回)

記号: `E` は Pi5 の入口の利用者(状態の読み取りで作った物)。

### 0. 先に確かめる(通らなければ、ここで止めて理由を返す)

Pi5 の `/opt/RaspberryPiSystem_002/infrastructure/docker/.env` を、値を表示せずに確かめる。2行とも `ok` になること。
URL は `100.64.0.0/10` の住所の `http://<IPv4>:38081` だけを使える。

```bash
sudo python3 - <<'PY'
import ipaddress, re
path = "/opt/RaspberryPiSystem_002/infrastructure/docker/.env"
values = dict(l.rstrip("\r\n").split("=", 1) for l in open(path) if "=" in l)
url = re.fullmatch(r"""["']?http://([0-9.]+):38081/?["']?""", values.get("LOCAL_LLM_BASE_URL", ""))
print("url", "ok" if url and ipaddress.ip_address(url[1]) in ipaddress.ip_network("100.64.0.0/10") else "ng")
print("token", "ok" if values.get("LOCAL_LLM_SHARED_TOKEN", "").strip("\"'") else "ng")
PY
```

### 1. Pi5

1. main の確認した版の `scripts/release-gate/pi5/ask_deepseek.py` を `/usr/local/lib/deepseek-ask/ask_deepseek.py` に `root:root 0644`(フォルダは `0755`)で置き、写した SHA を控える。アプリの反映では入らないので、直したら写し直す。
2. `visudo` で足す:

```text
E ALL=(root) NOPASSWD: /usr/bin/python3 -I /usr/local/lib/deepseek-ask/ask_deepseek.py
```

   引数まで書いてあるので、ほかの引数を足した実行は許されない(末尾に `""` は足さない。足すと一致しなくなる)。

3. `E` の `authorized_keys` に足す(公開鍵は PC の `agent` の `~/.ssh/pi5-ask.pub`):

```text
restrict,from="<PCの住所>",command="/usr/bin/sudo -n /usr/bin/python3 -I /usr/local/lib/deepseek-ask/ask_deepseek.py" <公開鍵>
```

### 2. PC

1. 鍵は `agent` の `~/.ssh/pi5-ask`(ecdsa 384、パスフレーズなし)として作成済み。
2. `agent` の `~/.ssh/config` に足す:

```text
Host pi5-ask
  HostName <Pi5の住所>
  User E
  IdentityFile ~/.ssh/pi5-ask
  IdentitiesOnly yes
  ServerAliveInterval 30
```

3. 確認済みの Pi5 のホスト鍵を `agent` の `known_hosts` に置く。

### 3. 確かめる(`agent` で)

- 短い質問で答えが返る。
- `echo | ssh -T pi5-ask id` が `invalid_request` になる(強制コマンドは指定した命令を無視する)。
- `sftp pi5-ask` が使えない。`ssh -N -o ExitOnForwardFailure=yes -L 18443:127.0.0.1:443 pi5-ask` につないでも転送は通らない。
- 1件の実行中に2件目を送ると `busy` になる。
- Pi5 の `journalctl -t deepseek-ask` に、質問や答えの中身と token がない。

## 戻し方

- Pi5: `authorized_keys` の行と sudo の行を消し、`/usr/local/lib/deepseek-ask/` を消す。
- PC: `agent` の ssh 設定の `Host pi5-ask` と `~/.ssh/pi5-ask`、`~/.ssh/pi5-ask.pub` を消す。
