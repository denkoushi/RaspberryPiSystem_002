# 🛰️ status-agent セットアップガイド

Raspberry Pi クライアントが 1 分間隔で `/api/clients/status` にメトリクスを送信するための常駐エージェントです。  
CPU / メモリ / ディスク / 温度 / 稼働時間を計測し、`x-client-key` で Fastify API に報告します。

> **適用範囲**: 本番の Pi4/Pi3 は標準 route（`release_kiosk` / `release_signage`）が status-agent・timer・`/etc/raspi-status-agent.conf` を配置する（[deployment.md](./deployment.md)）。§2〜4 の手動手順は開発端末と macOS 用で、本番端末の初回導入には使わない（[client-initial-setup.md](./client-initial-setup.md)）。

---

## 1. 前提条件

| 項目 | 内容 |
| --- | --- |
| OS | Raspberry Pi OS (Debian 系。Python3 がプリインストール) |
| 依存ツール | 追加パッケージ不要（標準ライブラリのみ） |
| 配置先 | Pi4（`release_kiosk`）: `/usr/local/lib/raspi-status-agent/status-agent.py`／Pi3（`release_signage`）: `/usr/local/bin/raspi-signage-status-agent.pyz`／開発端末: リポジトリの `clients/status-agent` |
| 設定ファイル | `/etc/raspi-status-agent.conf` |
| 認証 | `clientDevice.apiKey` と同じ `x-client-key` |

---

## 2. 設定ファイルの作成

```bash
sudo cp /opt/RaspberryPiSystem_002/clients/status-agent/status-agent.conf.example /etc/raspi-status-agent.conf
sudo nano /etc/raspi-status-agent.conf
```

必須項目:

| 変数 | 意味 |
| --- | --- |
| `API_BASE_URL` | 例: `https://<Pi5 の Tailscale IP>/api`（Caddy経由のHTTPS。ポート8080は外部公開されていない） |
| `CLIENT_ID` | クライアントを一意に特定するID |
| `CLIENT_KEY` | サーバーに登録済みのクライアントキー |

任意設定: `LOG_FILE`, `REQUEST_TIMEOUT`, `TLS_SKIP_VERIFY`, `TEMPERATURE_FILE`, `LOCATION` など。

Pi4 SDカード予防保全:

| 変数 | 既定値 | 意味 |
| --- | --- | --- |
| `STORAGE_HEALTH_ENABLED` | `0` | `1` の時だけSDヘルス監視ログを `payload.logs` に追加 |
| `STORAGE_HEALTH_INTERVAL_SECONDS` | `3600` | SDヘルス監視の実行間隔。status heartbeatは毎分のまま、SDヘルスだけ既定1時間ごと |
| `STORAGE_HEALTH_DISK_WARN_PCT` | `80` | `/` のディスク使用率またはinode使用率がこの値以上なら `WARN` |
| `STORAGE_HEALTH_DISK_ERROR_PCT` | `90` | `/` のディスク使用率またはinode使用率がこの値以上なら `ERROR` |
| `STORAGE_HEALTH_STATE_FILE` | `/run/raspi-status-agent/storage-health-last-run` | 最終実行時刻の記録先。`/run` はtmpfsなのでSDカードへ書き込まない |
| `STORAGE_HEALTH_WEAR_STATE_FILE` | `/run/raspi-status-agent/storage-wear-state.json` | 書込量の標本と「起動後に報告済み」の記録。tmpfsなので再起動で消え、カーネルの書込カウンタや起動後フラグと同じく起動ごとにやり直す |
| `STORAGE_HEALTH_WRITE_WARN_GB_PER_DAY` | `10` | 直近24時間（最低12時間）の平均書込量がこの値(GB/日)以上なら `WARN`。2026-09-30の実測はPi4 7台で約0.8〜1.5GB/日 |
| `STATUS_AGENT_LOG_SUCCESS` | `0` | 成功時のローカルログ追記。SDカード書込削減のため既定は無効 |

---

## 3. 手動テスト

```bash
cd /opt/RaspberryPiSystem_002/clients/status-agent
STATUS_AGENT_CONFIG=/etc/raspi-status-agent.conf ./status-agent.py --dry-run
```

`--dry-run` を外すと実際に API へ送信します。`LOG_FILE` を指定すると `/var/log/raspi-status-agent.log` に実行ログが追記されます。

---

## 4. systemd への登録

```bash
sudo cp clients/status-agent/status-agent.service /etc/systemd/system/
sudo cp clients/status-agent/status-agent.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now status-agent.timer
```

動作確認:

```bash
systemctl status status-agent.timer
journalctl -u status-agent.service -n 20
```

`status-agent.timer` は起動 90 秒後から 60 秒間隔で `status-agent.service` を実行します。

---

## 5. 送信されるメトリクス

| フィールド | 説明 |
| --- | --- |
| `clientId` | 設定ファイルの `CLIENT_ID` |
| `hostname` / `ipAddress` | `hostname` コマンド / ソケットで取得 |
| `cpuUsage` | `/proc/stat` を 0.5 秒間隔でサンプリング |
| `memoryUsage` | `/proc/meminfo` (`MemAvailable`) |
| `diskUsage` | `shutil.disk_usage('/')` |
| `temperature` | thermal ゾーン (`/sys/class/thermal/thermal_zone0/temp`) が存在すれば添付 |
| `uptimeSeconds` / `lastBoot` | `/proc/uptime` から算出 |
| `logs` | デフォルトは空配列。`STORAGE_HEALTH_ENABLED=1` かつ実行間隔に達した時だけSDヘルス兆候を追加 |

### 5.1 SDカード予防保全ログ

Pi4 kiosk groupではAnsibleにより `STORAGE_HEALTH_ENABLED=1` を配布します。Pi5（2026-10-01、`release_pi5/tasks/host-status-agent-storage.yml`）とPi3 Signage（`release_signage/tasks/host-status-agent-storage.yml`）は、標準リリースのたびに既存の `/etc/raspi-status-agent.conf` の同じ行を `1` にします。Pi3は毎週火曜03:00に再起動するため、書込ペースと摩耗レポートは起動から12時間たつまで出ません（再起動する火曜は15時以降に出ます）。通常実行では `STORAGE_HEALTH_INTERVAL_SECONDS=3600` により1時間ごとに確認し、`--dry-run` では現場確認のため毎回確認します。

検出対象:

| 兆候 | レベル |
| --- | --- |
| root filesystem が read-only (`ro`) | `ERROR` |
| kernel log の `mmc` error / `I/O error` / `EXT4-fs error` / read-only remount | `ERROR` |
| `/` のディスク使用率またはinode使用率が閾値以上 | `WARN` / `ERROR` |
| `vcgencmd get_throttled` の現在低電圧 | `ERROR` |
| `vcgencmd get_throttled` の現在throttle/温度制限 | `WARN` |
| `vcgencmd get_throttled` の起動後低電圧フラグ（`0x10000`）。起動ごとに1回だけ送る | `WARN` |
| `/sys/block/<disk>/stat` の書込量が閾値GB/日以上 | `WARN` |
| 1日1回の摩耗レポート（書込GB/日、ext4累計書込量、カード容量の何倍か、カード名と製造年月） | `INFO`（Alertにしない） |

kernel logは、既定では実行間隔+5分ぶんを見ます。1時間ごとの運用でも短時間のI/O errorを見逃しにくくするためです。ログは既存の `ClientLog` に保存され、`context` は `{ category: "storage_health", signal, rootSource, raw, observedAt }` 形式です。1回のPOSTで追加するSDヘルスログは最大10件です。

起動後低電圧フラグと摩耗レポートは、APIへの送信が成功した時だけ「送信済み」と記録します。送信失敗や `--dry-run` では次回また送ります。摩耗レポートの `context` には `writeGbPerDay`、`lifetimeWriteGb`、`cardSizeGb`、`cardWriteMultiple`、`cardName`、`cardDate` が追加で入ります。`/admin/clients` の端末ログで、交換時期の目安（書込ペースと累計）を端末ごとに比べられます。

`WARN` / `ERROR` のSDヘルスログは、API側でDB `Alert` と `AlertDelivery(SLACK)` に昇格されます。Slack配送先は既存Alerts Dispatcherの `storage-*` ルートに従い、通常は `ops` です。同じ端末・同じsignalの未確認Alertが残っている間は追加Alertを作らず、通知連打を抑えます。

運用確認:

```bash
STATUS_AGENT_CONFIG=/etc/raspi-status-agent.conf /opt/RaspberryPiSystem_002/clients/status-agent/status-agent.py --dry-run
journalctl -u status-agent.service -n 50
vcgencmd get_throttled
findmnt -no OPTIONS /
```

### 5.2 連絡途絶の通知

SDカードが壊れると端末上のstatus-agentも止まるため、SDヘルスログは届きません。その代わりにPi5 APIが毎分 `ClientStatus.lastSeen` を見回り、工場のPi端末から10分以上heartbeatが来なければ `client-heartbeat-stale`（WARNING）をSlack `ops` に送ります。途絶1回につき1件だけ送り、端末が戻ると途絶Alertを確認済みにして `client-heartbeat-recovered`（INFO）を送ります。通知前に戻った短い途絶は、確認済みにするだけで何も送りません。

| 環境変数（Pi5 API） | 既定値 | 説明 |
| --- | --- | --- |
| `CLIENT_HEARTBEAT_ALERT_ENABLED` | `true` | `false` で見回りを止める。`ALERTS_DISPATCHER_MODE=db` の時だけ動く |
| `CLIENT_HEARTBEAT_STALE_MINUTES` | `10` | 無連絡がこの分数を超えたら通知 |
| `CLIENT_HEARTBEAT_CLIENT_ID_PATTERN` | `^(raspi\|raspberrypi)` | 対象にする `clientId` の正規表現。開発用Mac（`mac-kiosk-*`）や自宅のZero 2 W（`zero2w-*`）は対象外 |

`statusClientId` を持つ登録端末を、定期連絡が届くべき端末の台帳として扱います。監視対象の端末が登録後一度も報告しない場合は、登録から10分を超えると通知します。台帳の端末は7日を超えて無連絡でも監視を続けます。撤去した端末の通知を止めるには、管理画面のクライアント一覧から端末を削除してください。

台帳にない端末は、7日を超えて無連絡なら見回りの対象から外します。API自身が起動した直後は、端末が再送してくるまで（10分間）判定しません。キオスクの電源オフ操作で止めた端末も通知されます。意図した停止なら対応は不要です。管理画面の「無連絡端末」の集計も同じ分数（既定10分）で判定します。

---

## 6. トラブルシューティング

| 症状 | 対策 |
| --- | --- |
| `CLIENT_KEY_REQUIRED` | 設定ファイルの `CLIENT_KEY` がサーバーに登録されているか確認 |
| TLS 証明書エラー | CA配布、証明書SAN、端末時刻を確認する。`TLS_SKIP_VERIFY=1`は移行中の既存設定に限り、新規の恒久対処にはしない |
| CPU 温度が `null` | `TEMPERATURE_FILE` で thermal パスを明示 |
| systemd が失敗する | `journalctl -u status-agent.service -xe` で詳細を確認 |
| `/admin/clients` にSDヘルスログが出ない | Pi4 kioskの `/etc/raspi-status-agent.conf` で `STORAGE_HEALTH_ENABLED=1` か確認。通常は1時間ごとのため、即時確認は `--dry-run` を使う |
| SDヘルス異常のSlack通知が届かない | Pi5 API環境で `ALERTS_DISPATCHER_MODE=db`, `ALERTS_DB_DISPATCHER_ENABLED=true`, `ALERTS_SLACK_WEBHOOK_OPS` が設定されているか確認 |
| 成功ログが `/var/log/raspi-status-agent.log` に出ない | 既定では書込削減のため正常。必要時のみ `STATUS_AGENT_LOG_SUCCESS=1` を一時設定 |
| `INVALIDARGUMENT` エラー | `API_BASE_URL` が正しく設定されているか確認（`http://localhost:8080/api`は使用不可。`https://<Pi5のIP>/api`を使用） |
| サーバー側（Pi5）でstatus-agentが動作しない | Pi5のホストからはDocker内部ネットワークの`localhost:8080`にアクセスできないため、Caddy経由（HTTPS 443）でAPIにアクセスする必要がある（[KB-129](../knowledge-base/infrastructure/ansible-deployment.md#kb-129-pi5サーバー側のstatus-agent設定ファイルが古い設定のまま)参照） |

---

## 7. macOS 向けセットアップ

macOS では Linux 専用の `/proc` ファイルシステムが存在しないため、専用の `status-agent-macos.py` を使用します。

### 7.1 設定ファイルの作成

```bash
cat > ~/.status-agent.conf << 'EOF'
# macOS status-agent configuration
API_BASE_URL=https://<Pi5 の Tailscale IP>/api
CLIENT_ID=mac-kiosk-1
CLIENT_KEY=<サーバーに登録済みのクライアントキー>
TLS_SKIP_VERIFY=0
LOCATION=開発環境
REQUEST_TIMEOUT=10
EOF
```

**注意**: `CLIENT_ID` と `CLIENT_KEY` はデータベースの `ClientDevice` テーブルに登録されている値と一致させてください。

### 7.2 手動テスト

```bash
cd /path/to/RaspberryPiSystem_002/clients/status-agent
STATUS_AGENT_CONFIG=~/.status-agent.conf python3 status-agent-macos.py --dry-run
```

`--dry-run` を外すと実際に API へ送信します。

### 7.3 launchd への登録（1分間隔で自動実行）

```bash
cat > ~/Library/LaunchAgents/com.raspberrypisystem.status-agent.plist << 'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.raspberrypisystem.status-agent</string>
    <key>ProgramArguments</key>
    <array>
        <string>/usr/bin/python3</string>
        <string>/path/to/RaspberryPiSystem_002/clients/status-agent/status-agent-macos.py</string>
    </array>
    <key>EnvironmentVariables</key>
    <dict>
        <key>STATUS_AGENT_CONFIG</key>
        <string>/Users/<username>/.status-agent.conf</string>
    </dict>
    <key>StartInterval</key>
    <integer>60</integer>
    <key>RunAtLoad</key>
    <true/>
    <key>StandardOutPath</key>
    <string>/tmp/status-agent.log</string>
    <key>StandardErrorPath</key>
    <string>/tmp/status-agent.err</string>
</dict>
</plist>
EOF
```

**注意**: パスを実際の環境に合わせて変更してください。

### 7.4 launchd エージェントの起動

```bash
launchctl load ~/Library/LaunchAgents/com.raspberrypisystem.status-agent.plist
launchctl list | grep status-agent
```

### 7.5 launchd エージェントの停止・削除

```bash
launchctl unload ~/Library/LaunchAgents/com.raspberrypisystem.status-agent.plist
rm ~/Library/LaunchAgents/com.raspberrypisystem.status-agent.plist
```

---

## 8. 参考

- 詳細なファイル構成・コメント付き手順: `clients/status-agent/README.md`
- API 側の受け皿: `apps/api/src/routes/clients/core.ts`（`POST /api/clients/status`）
- 管理画面の実装タスク: `docs/plans/production-deployment-phase2-execplan.md`
