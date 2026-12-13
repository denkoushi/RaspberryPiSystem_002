# Pi5 軽量可観測性スタック

標準の `docker-compose.server.yml` には含めない、オプトインの監視スタック。API の `/api/system/metrics` を VictoriaMetrics が 30 秒おきに取得し、Docker のコンテナログを Fluent Bit が VictoriaLogs へ送り、vmalert がアラートを評価する。

## 構成とメモリ上限

| サービス | 役割 | mem_limit | cpus | 保持 |
| --- | --- | --- | --- | --- |
| victoriametrics | メトリクス保存・スクレイプ | 256m | 0.50 | 30日 |
| victorialogs | ログ保存 | 256m | 0.50 | 14日 |
| fluent-bit | Docker ログ転送 | 64m | 0.25 | - |
| vmalert | アラート評価 | 64m | 0.25 | - |

合計の上限は約 640MB。VictoriaMetrics/VictoriaLogs の UI・API は `127.0.0.1` だけに公開する(Pi5 上から、または SSH ポートフォワードで見る)。

## 起動・停止

```bash
cd /opt/RaspberryPiSystem_002/infrastructure/docker
docker compose -f docker-compose.observability.yml up -d
docker compose -f docker-compose.observability.yml ps

docker compose -f docker-compose.observability.yml down
```

標準スタック(`docker_default` ネットワーク)が先に起動している必要がある。`PI5_BASE_COMPOSE_PROJECT` を変えている環境では同じ値を渡す。

## クエリ例

```bash
# メトリクス(MetricsQL)
curl -s 'http://127.0.0.1:8428/api/v1/query' --data-urlencode 'query=sum(increase(http_requests_total{status_class="5xx"}[5m]))'
curl -s 'http://127.0.0.1:8428/api/v1/query' --data-urlencode 'query=client_status_max_disk_usage_percent > 80'
curl -s 'http://127.0.0.1:8428/api/v1/query' --data-urlencode 'query=client_status_stale_devices_total > 0'

# ログ(LogsQL)
curl -s 'http://127.0.0.1:9428/select/logsql/query' --data-urlencode 'query=_time:15m "http_request_completed" level:warn' --data-urlencode 'limit=20'
```

出力するメトリクス: `http_requests_total{status_class}`、`http_requests_slow_total`(1秒以上)、`client_status_active_devices_total`、`client_status_stale_devices_total`、`client_status_max_{cpu_usage,memory_usage,disk_usage}_percent`、`client_status_max_temperature_celsius`(温度のある端末が無ければ出さない)。直近24時間に通信のある端末だけを集約し、未認証エンドポイントのため端末名・client_id は出さない(端末別の値は管理画面で見る)。端末のメトリクスは API 側で `SYSTEM_METRICS_DB_AGGREGATES_TTL_MS` の間キャッシュされ、スクレイプのたびに DB を引かない。

## アラート

ルールは `infrastructure/docker/observability/alerts.yml`。vmalert の状態は `docker compose -f docker-compose.observability.yml exec vmalert wget -qO- localhost:8880/api/v1/alerts`。通知先(Slack など)への接続はこのスタックには含めない。

## ロールバック

```bash
docker compose -f docker-compose.observability.yml down            # コンテナだけ停止(データは残る)
docker compose -f docker-compose.observability.yml down -v         # データも削除
```

標準スタックには手を入れていないので、停止すれば元の状態に戻る。API 側のメトリクス追加は読み取り専用の出力追加のみ。

## 補足

- 外部ネットワーク名は `PI5_DOCKER_NETWORK`(既定 `docker_default`)で指定する。scrape 対象は `api` / `api-blue` / `api-green` の3つで、全部止まると `ApiAllSlotsDown` が出る。
- vmalert は `-notifier.blackhole` で評価だけ行う(通知先は未接続)。
- VictoriaLogs は保持14日に加えて `-retention.maxDiskSpaceUsageBytes=1GiB` で容量を制限する。
- Fluent Bit は Pino の JSON ログ(`level`/`event`/`msg` など)を展開し、読み取り位置を `fluentbit-state` ボリュームに保存する。
- journald の収集はこのスタックに含まれない(別工程)。
