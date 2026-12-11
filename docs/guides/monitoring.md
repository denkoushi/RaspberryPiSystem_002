---
title: 監視・アラートガイド
tags: [運用, 監視, アラート, ヘルスチェック]
audience: [運用者, 開発者]
last-verified: 2025-11-27
related: [backup-and-restore.md, deployment.md]
category: guides
update-frequency: medium
---

# 監視・アラートガイド

最終更新: 2025-11-27

## 概要

本ドキュメントでは、Raspberry Pi 5上で動作するシステムの監視とアラート設定について説明します。

## 監視対象

- **APIヘルスチェック**: データベース接続、メモリ使用量
- **Dockerコンテナ**: コンテナの稼働状態
- **ディスク使用量**: ディスク容量の監視
- **メモリ使用量**: システムメモリの監視
- **メトリクス**: Prometheus形式のメトリクスエンドポイント

## APIヘルスチェック

### エンドポイント

```
GET /api/system/health
```

### レスポンス例

```json
{
  "status": "ok",
  "timestamp": "2025-01-XXT00:00:00.000Z",
  "checks": {
    "database": { "status": "ok" },
    "memory": { "status": "ok" }
  },
  "memory": {
    "rss": 150,
    "heapTotal": 50,
    "heapUsed": 30,
    "external": 10
  },
  "uptime": 3600
}
```

### ステータスコード

- `200`: すべてのチェックが正常
- `503`: 1つ以上のチェックが失敗

## メトリクスエンドポイント

### エンドポイント

```
GET /api/system/metrics
```

### レスポンス形式

Prometheus形式のテキストを返します。

### メトリクス一覧

- `db_connections_total`: データベース接続数
- `loans_active_total`: アクティブな貸出数
- `employees_active_total`: アクティブな従業員数
- `items_active_total`: アクティブなアイテム数
- `process_memory_bytes`: プロセスメモリ使用量（バイト）
- `process_uptime_seconds`: プロセス起動時間（秒）
- `nodejs_version_info`: Node.jsバージョン情報

### 使用例

API の 8080 はホストに公開されていない（本番 API は blue/green の `api-blue` / `api-green`）。gateway（443）経由で取得する。

```bash
# メトリクスを取得（Pi5 上で実行）
curl -ksS https://localhost/api/system/metrics

# Prometheusでスクレイプする場合
# prometheus.ymlに以下を追加:
#   - job_name: 'raspberry-pi-system'
#     scheme: https
#     static_configs:
#       - targets: ['<Pi5>:443']
#     metrics_path: '/api/system/metrics'
```

## 監視スクリプト

`scripts/server/monitor.sh`を使用してシステム全体を監視できます。

**注意**: 現行の `monitor.sh` は API ヘルスチェックに `http://localhost:8080/api` を使う。8080 はホストへ公開されていないため、API ヘルスチェックは `ERROR: API health check failed` として記録される。API は `curl -ksS https://localhost/api/system/health` で確認する。

### 使用方法

```bash
# 手動実行
/opt/RaspberryPiSystem_002/scripts/server/monitor.sh

# cronで定期実行（5分ごと）
*/5 * * * * /opt/RaspberryPiSystem_002/scripts/server/monitor.sh >> /var/log/system-monitor.log 2>&1
```

### 監視項目

1. **APIヘルスチェック**: `/api/system/health`エンドポイントの確認
2. **Dockerコンテナ**: すべてのコンテナが稼働中か確認
3. **ディスク使用量**: 段階的な閾値で監視（10年運用対応）
   - **警告（WARNING）**: 70%を超えている場合
   - **アラート（ALERT）**: 80%を超えている場合 → `storage-usage-high`アラートを生成
   - **クリティカル（ERROR）**: 90%を超えている場合 → `storage-usage-high`アラートを生成
4. **メモリ使用量**: 90%を超えている場合はエラー、80%を超えている場合は警告

### ログ出力

監視結果は`/var/log/system-monitor.log`に記録されます。

### アラート通知

`monitor.sh` は冒頭で `ALERT_EMAIL=""` を代入するため、`ALERT_EMAIL` 環境変数を設定しても空に上書きされ、メール通知は送信されない。通知するには、スクリプト内の `ALERT_EMAIL` の値を変更する必要がある（本番への変更は PR 経由で行う）。

### Pi5 の定期処理の失敗

`security-monitor.service` と `storage-maintenance.service` が失敗すると、`OnFailure=` で `pi5-job-failure-alert@<ユニット名>.service` が動き、通知の受付箱に `pi5-scheduled-job-failed:<ユニット名>` を書く。管理画面とキオスクのチャットには「Pi5 の定期処理」として、ユニットごとに別の通知で出る(同じユニットは24時間に1回)。2026-11-19 以降、`security-monitor.service` が6回失敗したのに誰にも知らされなかったため足した。原因は `journalctl -u <ユニット名>` で見る。ユニットは server ロールの `monitoring.yml` にあり、標準の反映では届かない(届け方は [deployment.md](deployment.md#標準の反映で届かない変更) の `harden-server-ports.yml`)。

## 外部監視ツールとの連携

### Prometheus

Prometheusを使用してメトリクスを収集する場合：

```yaml
# prometheus.yml
scrape_configs:
  - job_name: 'raspberry-pi-system'
    static_configs:
      - targets: ['raspberry-pi-5:443']
    scheme: https
    metrics_path: '/api/system/metrics'
    scrape_interval: 30s
```

### Grafana

Grafanaでダッシュボードを作成する場合：

1. Prometheusをデータソースとして追加
2. 以下のクエリを使用してダッシュボードを作成：
   - `loans_active_total`: アクティブな貸出数
   - `employees_active_total`: アクティブな従業員数
   - `items_active_total`: アクティブなアイテム数
   - `process_memory_bytes{type="heapUsed"}`: ヒープメモリ使用量

### Nagios / Zabbix

HTTPチェックプラグインを使用して`/api/system/health`エンドポイントを監視：

```bash
# Nagios例
check_http -H raspberry-pi-5 -S -p 443 -u /api/system/health -e "200"
```

## トラブルシューティング

### APIヘルスチェックが失敗する

1. Dockerコンテナが稼働しているか確認（本番のAPI/Web/gatewayはbluegreen project、DBは `docker-compose.server.yml` の `db`）：
   ```bash
   docker ps --format '{{.Names}}\t{{.Status}}'
   ```

2. APIログを確認（Pi5の /opt/RaspberryPiSystem_002 で、稼働中スロットのcontainerを読む）：
   ```bash
   docker logs --tail 200 "bluegreen-$(python3 scripts/server/resolve-active-backup-api.py logs/deploy/bluegreen/Caddyfile)-1"
   ```

3. データベース接続を確認：
   ```bash
   docker compose -f infrastructure/docker/docker-compose.server.yml exec db \
     psql -U postgres -d borrow_return -c "SELECT 1;"
   ```

### メトリクスエンドポイントが応答しない

1. APIサーバーが稼働しているか確認
2. エンドポイントのパスが正しいか確認（`/api/system/metrics`）
3. ファイアウォール設定を確認

### 監視スクリプトがエラーを報告する

1. ログファイルを確認：
   ```bash
   tail -f /var/log/system-monitor.log
   ```

2. 手動で各チェックを実行：
   ```bash
   curl -ksS https://localhost/api/system/health
   docker ps --format '{{.Names}}\t{{.Status}}'
   df -h /
   free -h
   ```

## ストレージ監視とアラート

### ディスク使用量の段階的監視（10年運用対応）

`monitor.sh`はディスク使用量を段階的に監視し、閾値を超えた場合にファイルベースアラートを生成します：

- **70%超**: 警告ログを出力（アラートは生成しない）
- **80%超**: `storage-usage-high`アラートを生成（管理コンソールに表示）
- **90%超**: `storage-usage-high`アラートを生成（管理コンソールに表示）、エラーとして終了

### アラートの確認方法

生成されたアラートは`/opt/RaspberryPiSystem_002/alerts/alert-*.json`に保存され、管理コンソールのダッシュボード（`/admin`）で確認できます。

**アラートの種類**:
- `storage-usage-high`: ディスク使用量が80%または90%を超えた場合
- `storage-maintenance-failed`: ストレージメンテナンスが失敗した場合

詳細は [ローカル環境対応の通知機能ガイド](./local-alerts.md) を参照してください。

## ベストプラクティス

1. **定期的な監視**: cronで5分ごとに監視スクリプトを実行
2. **ログローテーション**: ログファイルが大きくなりすぎないようにローテーション設定
3. **アラート閾値の調整**: 環境に応じてディスク使用量やメモリ使用量の閾値を調整
4. **外部監視ツールの活用**: PrometheusやGrafanaを使用して可視化
5. **バックアップとの連携**: 監視スクリプトとバックアップスクリプトを連携させて、異常検知時に自動バックアップを実行
6. **ストレージメンテナンスの自動化**: `storage-maintenance.service`（systemd timer）で毎日自動実行され、signage履歴を削除する。月次未完了時は、対象を限定したPi5旧リリースイメージ整理も実行する（詳細は [Pi5単一SSD・業務ファイル保存Runbook](../runbooks/pi5-local-file-storage.md#pi5-docker旧リリースイメージ整理)）。月初のBuild Cache整理は従来どおり維持する
7. **Pi4のストレージメンテナンス**: `pi4-storage-maintenance.timer` が毎日3時30分（電源断時は次回起動後）に `/usr/local/sbin/pi4-storage-maintenance.sh` を実行する。稼働中のイメージと、リポジトリごとに直前1つ（端末で最後にタグ付けされた順）のリリースイメージ、24時間以内にタグ付けされたrollbackイメージだけを残し、他の旧リリースイメージ・古いrollbackタグ・旧ローカルビルドイメージ・Build Cache・aptキャッシュを削除する。Chromiumキオスクでは未使用のFirefox本体とプロファイルも削除する。ユニットとスクリプトは標準リリース（`release_kiosk`）で配布される。削除対象だけを確認するには `sudo PI4_STORAGE_DRY_RUN=1 /usr/local/sbin/pi4-storage-maintenance.sh`、実行結果は `journalctl -u pi4-storage-maintenance.service` で確認する

## キオスク画面エラーの記録と調査

`/kiosk` 画面の未捕捉例外、未処理 Promise、ErrorBoundary 到達、API 通信断・タイムアウト・5xx を
`ClientLog` の `ERROR` に記録する。401 以外の 4xx と成功時の 10 秒以上の応答は `WARN`。
既存の貸出・返却ログとは別に、`context.category = kiosk_ui_error` で検索できる。

- 共通: `kind`, `route`（pathname）, `occurredAt`（ISO）, `count`, `incidentCode`, `online`, `releaseSha`（ビルド時設定がある場合）。
- API: `method`, `urlPath`（クエリなし）, `status`, `apiCode`, `requestId`, `durationMs`。
- 例外: `name`, `stack`（最大 2000 文字）。画面クラッシュは `recoveryDecision` に自動復旧判断も記録。
- サーバで `clientDeviceId`, `clientDeviceName` を付与し、登録端末の `statusClientId` があれば `clientId` を補正する。
- 同じ失敗は送信待ちの間 `count` に集約。5 秒ごとに送信を試み、クラッシュは即時。同じ失敗の再送は 1 分に 1 行まで。
  無害な `ResizeObserver loop` の window エラーは記録しない。
  未送信分は localStorage に最大 50 件保持し、起動・通信復帰で再送する（保存できないブラウザではメモリのみ）。
  送信試行は直近 1 分に最大 20 行。上限超過・キュー満杯で捨てた件数は次の送信の `droppedCount` に記録する。
- body・ヘッダ・入力値を収集せず、例外文中のクエリや資格情報をマスクする。
- Slack は既存の端末周辺機器アラートと同じ配送ルート。エラー画面が出た `render_crash` は即時、それ以外
  （自動リロードで復旧した `render_crash` を含む）は同じ登録端末の直近 10 分の `ERROR` 件数（`count` 合計）が 3 以上。
  `WARN` は通知せず、確認済みを含め端末ごとに 30 分抑制。
- API 起動後 3 分間に保存された行は件数に数えない（デプロイの再起動で全端末が通知を出すのを防ぐ。記録は残る）。

現場からフォールバック画面の「記録番号」と時刻を聞き、管理者認証付きで次を取得する。
`since` は保存時刻で絞り、実際の発生時刻は `occurredAt` で確認する（通信断後の再送に注意）。

```text
GET /api/clients/logs?category=kiosk_ui_error&clientId=raspberrypi4-kiosk1&since=2026-10-08T00:00:00Z
```

DB を直接読む場合（端末 ID・日時・記録番号は調査対象へ置き換える）:

```sql
SELECT "clientId", "createdAt", level, message, context
FROM "ClientLog"
WHERE context->>'category' = 'kiosk_ui_error'
  AND "clientId" = 'raspberrypi4-kiosk1'
  AND "createdAt" >= '2026-10-08T00:00:00Z'
  AND context->>'incidentCode' = 'A7K2Q9'
ORDER BY "createdAt" DESC;
```

`route`・`kind`・`count` で影響を把握し、`requestId` があれば API 構造化ログの同じ ID と照合する。


## キオスクの通信品質と応答時間の調査

- `network_health`: Linux status-agent が毎分測定し、通常5分に1行 (`INFO`) を status の `logs` に追加。
  既定経路の `interface`, `linkType`、Wi-Fi の `signalDbm`, `linkQuality`（ドライバの生値）, `txBitrateMbps`,
  `frequencyMhz`, `ssid`, `bssid` を取得できる範囲で記録。取得元は `/proc/net/wireless` と sysfs、補完のみ `iw link`。
  `carrierChangesDelta`, `rxErrorsDelta`, `txErrorsDelta`, `rxDroppedDelta`, `txDroppedDelta` は窓内の増分合計。
  直前の既存status送信の `statusPostMs`, `statusPostOk` を次回に載せる（追加通信なし）。
  `samples`, `windowStart`（UNIX秒）, `windowSeconds`, `signalDbmMin/Avg/Max`, `statusPostMsMin/Avg/Max` は窓の集計。
  -75 dBm以下・carrier変化・送信失敗・3000ms以上はその分に `WARN`。同じ理由は5分抑制。
  WARNは途中の窓のスナップショットで、通常集計と重複し得る。既存logsが20件なら追加分を省略。
  `/etc/raspi-status-agent.conf` の `NETWORK_HEALTH_ENABLED=0` で無効化（項目なしは有効）。
- `kiosk_net_stats`: `/kiosk` のAPI応答をメモリで5分集計し1行 (`INFO`) 送信。0件・送信失敗は捨てる。
  `route`, `windowStart`（ISO UTC）, `windowSeconds`, `requests`, `failures`（応答なし+5xx）, `p50Ms`, `p95Ms`, `maxMs`,
  `online`、取得できれば `effectiveType`, `downlinkMbps`, `rttMs`。分位点は最初の最大500件、件数・最大は全件対象。
  背景タブでタイマーが遅れても5分窓を維持し、送信のみ遅延し得る。端末情報は `clientDeviceId`, `clientDeviceName`、`clientId` をAPIで補正。
  `/clients/logs`、stream/SSE、WebRTCシグナリングは除外し、URL・クエリ・body・ヘッダ・入力値を記録しない。
- 両カテゴリはSlack通知なし。30日より古い行を毎日JST 03:20に最大5000行×10バッチ削除（大量残存分は翌日へ）。
  他カテゴリは削除しない。通信断時はログが欠け得るため、欠測を良好と解釈しない。

管理者認証付きで端末・UTC期間を絞る。画面側は同じURLで `category=kiosk_net_stats` に切り替える。

```text
GET /api/clients/logs?category=network_health&clientId=raspberrypi4-kiosk1&since=2026-10-08T00:00:00Z
```

端末ごと・JST時間帯ごとに通常窓の平均電波強度と画面p95を比較するSQL例（保存時刻基準、窓p95の平均/最大）:

```sql
SELECT "clientId",
  date_trunc('hour', ("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tokyo') AS hour_jst,
  avg((context->>'signalDbmAvg')::numeric) FILTER (WHERE context->>'category' = 'network_health') AS signal_dbm_avg,
  avg((context->>'p95Ms')::numeric) FILTER (WHERE context->>'category' = 'kiosk_net_stats') AS window_p95_ms_avg,
  max((context->>'p95Ms')::numeric) FILTER (WHERE context->>'category' = 'kiosk_net_stats') AS window_p95_ms_max
FROM "ClientLog"
WHERE (context->>'category' = 'kiosk_net_stats'
  OR (context->>'category' = 'network_health' AND (context->>'windowSeconds')::numeric >= 300))
  AND "createdAt" >= '2026-10-08T00:00:00'::timestamp
GROUP BY "clientId", hour_jst ORDER BY "clientId", hour_jst;
```
