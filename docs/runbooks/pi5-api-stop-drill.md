---
title: 本番 API を止めて戻す練習 Runbook
tags: [operations, drill, blue-green, monitoring, Raspberry Pi 5]
audience: [operators]
last-verified: 2026-12-11
related: [./deploy-status-recovery.md, ./mac-pi5-watchdog.md, ./pi5-restore-drill.md, ../guides/verification-checklist.md]
category: runbooks
update-frequency: low
---

# 本番 API を止めて戻す練習 Runbook

## 目的

本番 Pi5 の API が止まったとき、次の3つが起きるかを記録で確かめる。

1. 端末と見張り(Mac の [Pi5 見張り](./mac-pi5-watchdog.md))が、止まったことに気づく。
2. API が戻った後、端末が自分でつなぎ直す。
3. 止まっている間に端末に溜まった分が、戻った後に届く。

実施はオーナーの判断で、業務時間外に行う。止める時間は30分を上限とする。

## 決めごと

- 止めるのは、稼働中のスロット(`api-blue` か `api-green` の、入口が指している方)の API の箱1つだけ。入口(`gateway`)、画面(`web-*`)、DB は触らない。
- 止めるには `docker stop`、戻すには同じ箱に `docker start` を使う。`docker compose up`・`down`・`restart`、箱の作り直し、入口の設定の書き換えはしない。`up` は箱を作り直し、反映の仕組みが記録した箱と食い違うため。
- この Runbook の `docker stop` / `docker start` は、練習のための例外である。[デプロイ停止・復旧 Runbook](./deploy-status-recovery.md#禁止事項) の「個別 container を操作して成功状態を作る」には使わない。
- 練習の前から片付けが終わるまで、マージと反映を止めてもらう(進捗追跡の会話に頼む)。そのとき、見張りの down 通知は練習によるもので対応不要と伝える。反映中に止めない。
- process kill、lock・run 情報の手編集はしない。

## 止めている間に起きること

- 入口は動いているので、端末の API 呼び出しはすぐ 502 で失敗する。Pi5 の電源が落ちたとき(応答なし・時間切れ)とは失敗の仕方が違う。画面の読み込み自体は通ることがある。
- API の中で動く定時処理(取り込みなど)は止まる。業務用 Hermes の回答も失敗する。
- Pi5 の定時処理のうち、稼働中の API の中で動くもの(`scripts/server/run-in-active-api.sh` を使うもの)は失敗する。練習の前に `systemctl list-timers` で、止める時間帯に動く予定が無いことを見る。
- Mac の見張りは down を通知し、3分を超えて止めればチャットに停止の記録が残る。これは確かめたいことの1つなので消さない。
- 止めている間に Pi5 を再起動しても、`docker stop` した箱は自動では起きない(再起動方針が `unless-stopped` のため)。そのときも下の「戻す」を行う。

## 手順

コマンドはすべて Pi5 の上で、運用者のユーザーで実行する。`docker` が permission denied になるときは、`docker` の前に `sudo` を付ける。時刻は JST で記録表に書く。

### 1. 前の確かめ

```bash
cd /opt/RaspberryPiSystem_002
PROJECT_DIR=/opt/RaspberryPiSystem_002
COMPOSE_PROJECT=bluegreen
HEALTH_URL=https://localhost/api/system/health
RECORD="$HOME/api-stop-drill-$(date +%Y%m%d).txt"

ACTIVE=$(python3 "$PROJECT_DIR/scripts/server/resolve-active-backup-api.py" "$PROJECT_DIR/logs/deploy/bluegreen/Caddyfile")
CID=$(docker ps -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" --filter "label=com.docker.compose.service=$ACTIVE")
echo "$ACTIVE $CID" | tee "$RECORD"
test "$(echo "$CID" | wc -w)" -eq 1 && echo "ID は1つ"
docker inspect -f '{{.State.Health.Status}} {{.HostConfig.RestartPolicy.Name}}' "$CID"
curl -sk -o /dev/null -w '%{http_code}\n' "$HEALTH_URL"
systemctl list-timers --no-pager | head -20
```

次がすべてそろうときだけ先へ進む。

- 1行目が `api-blue` か `api-green` と、箱の ID 1つ。「ID は1つ」と出る。
- `healthy unless-stopped` と出る。
- 健康確認が `200`。
- 進捗追跡から、マージと反映を止めたと返事がある。

ID は記録ファイル(`~/api-stop-drill-日付.txt`)にも残る。4 は接続が切れた後でも、そのまま貼れば動く。

### 2. 止める

```bash
date '+%F %T %Z' | tee -a "$RECORD"
docker stop "$CID"
docker inspect -f '{{.State.Status}}' "$CID"
curl -sk -o /dev/null -w '%{http_code}\n' "$HEALTH_URL"
```

`exited` と `502` が出れば止まっている。止めた時刻を記録表に書く。

### 3. 止めている間に見ること

- 各端末の画面の様子と、未送信の件数(出る端末だけ)。
- Mac の見張りの通知の時刻と、`~/Library/Logs/raspi-pi5-watchdog.log` の行。
- 30分を超えそうなら、観察の途中でも戻す。

### 4. 戻す

```bash
PROJECT_DIR=/opt/RaspberryPiSystem_002
HEALTH_URL=https://localhost/api/system/health
RECORD="$HOME/api-stop-drill-$(date +%Y%m%d).txt"
read ACTIVE CID < "$RECORD"; echo "$ACTIVE $CID"
date '+%F %T %Z' | tee -a "$RECORD"
docker start "$CID"
for i in $(seq 1 60); do
  s=$(docker inspect -f '{{.State.Health.Status}}' "$CID")
  echo "$s"; [ "$s" = healthy ] && break; sleep 5
done
curl -sk -o /dev/null -w '%{http_code}\n' "$HEALTH_URL"
docker exec "$CID" node -e "fetch('http://127.0.0.1:8080/api/system/deploy-readiness/internal').then(async r=>{const b=await r.json();const s=b.scheduler||{};console.log(r.status,b.ready,b.database,s.role)}).catch(e=>{console.log('fail',e.message);process.exit(1)})"
python3 "$PROJECT_DIR/scripts/server/resolve-active-backup-api.py" "$PROJECT_DIR/logs/deploy/bluegreen/Caddyfile"
date '+%F %T %Z' | tee -a "$RECORD"
```

次がそろえば戻っている。

- 最後に `healthy`、健康確認が `200`。
- 準備の確認が `200 true ready leader`。`standby` のときは、1分おいて同じ行を流し直す。
- 稼働スロットが、1 で記録したものと同じ。

5分たっても `healthy` にならない、または `docker start` が失敗したときは、`docker logs --tail 100 "$CID"` を記録に残す。箱を作り直さず、反映も流さずに、そこで止めてオーナーに判断を仰ぐ。標準の反映は稼働中の API が動いていることを前提にしているので、止まった API を反映では戻せない。

### 5. 戻った後に見ること

- 各端末が、操作なしでつなぎ直したか。つなぎ直した時刻。
- 止めている間に端末で行った操作が、Pi5 に届いたか(未送信の件数が0に戻ったか、記録が入ったか)。
- Mac の見張りが recovered を出したか。チャットの停止の記録の時刻。
- 最後に、進捗追跡へ「練習が終わった、マージと反映を再開してよい」と伝える。

## 記録表

| 回 | 日付 | 止めた時刻 | 戻した時刻 | 見張りの通知 | 端末のつなぎ直し | 溜まった分の到着 | 気づいたこと |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | | | | | | | |

## Mac での確かめ(2026-12-11)

本番と同じ形の模型(稼働スロットの API の箱、画面の箱、入口の Caddy を1つの compose project に置き、同じ書き方の Caddyfile を使う)で、1・2・4 のコマンドを流した。

- 稼働スロットの解決、ID が1つ、`healthy unless-stopped` を確認した。
- `docker stop` の後、箱は `exited`、入口からの健康確認は `502` だった。入口と画面の箱は動いたままだった。
- 4 は 1・2 と別の新しいシェルで流し、記録ファイルから ID を読み直せることを確かめた。
- `docker start` の後、同じ ID のまま `healthy` に戻り、入口からの健康確認は `200` に戻った。
- 準備の確認のコマンドも通った。模型は決まった値を返すので、これは書き方の確かめで、中身の確かめではない。
- 確かめていないこと: 本番のイメージでの起き上がり時間、スケジューラの leader の戻り、Pi5 の再起動をまたいだときの動き、端末と見張りの動き。これらは本番の練習で記録する。
