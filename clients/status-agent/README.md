## Raspberry Pi Status Agent

サーバー側の `/api/clients/status` に 1 分毎でメトリクスを送信する軽量エージェントです。  
CPU 使用率・メモリ使用率・ディスク使用率・CPU 温度・稼働時間・IP アドレスを収集し、`x-client-key` 認証で API へ送信します。

### 構成ファイル

1. 設定ファイルを複製して編集します。

```bash
sudo cp /opt/RaspberryPiSystem_002/clients/status-agent/status-agent.conf.example /etc/raspi-status-agent.conf
sudo nano /etc/raspi-status-agent.conf
```

必須パラメータ:

| 変数 | 説明 |
| --- | --- |
| `API_BASE_URL` | APIのベースURL (`https://raspi5.local:8080/api` など) |
| `CLIENT_ID` | 端末を一意に識別するID（表示名にも使用） |
| `CLIENT_KEY` | `clientDevice.apiKey` と同じ値 (`x-client-key` ヘッダーに使用) |

任意パラメータ: `LOCATION`（ローカルログに表示）、`LOG_FILE`, `REQUEST_TIMEOUT`, `TLS_SKIP_VERIFY` など。  
詳しくは `status-agent.conf.example` を参照してください。

Pi4 SDカード予防保全用パラメータ:

| 変数 | 既定値 | 説明 |
| --- | --- | --- |
| `STORAGE_HEALTH_ENABLED` | `0` | `1` の時だけSDヘルス監視ログを `payload.logs` に追加 |
| `STORAGE_HEALTH_INTERVAL_SECONDS` | `3600` | SDヘルス監視の実行間隔。status heartbeatは毎分のまま、SDヘルスだけ既定1時間ごと |
| `STORAGE_HEALTH_DISK_WARN_PCT` | `80` | `/` のディスク使用率またはinode使用率がこの値以上なら `WARN` |
| `STORAGE_HEALTH_DISK_ERROR_PCT` | `90` | `/` のディスク使用率またはinode使用率がこの値以上なら `ERROR` |
| `STORAGE_HEALTH_STATE_FILE` | `/run/raspi-status-agent/storage-health-last-run` | 最終実行時刻の記録先。`/run` はtmpfsなのでSDカードへ書き込まない |
| `STORAGE_HEALTH_WEAR_STATE_FILE` | `/run/raspi-status-agent/storage-wear-state.json` | 書込量の標本と「起動後に報告済み」の記録。tmpfsなので再起動で消え、カーネルの書込カウンタや起動後フラグと同じく起動ごとにやり直す |
| `STORAGE_HEALTH_WRITE_WARN_GB_PER_DAY` | `10` | 直近24時間（最低12時間）の平均書込量がこの値(GB/日)以上なら `WARN`。2026-09-30の実測はPi4 7台で約0.8〜1.5GB/日 |
| `STATUS_AGENT_LOG_SUCCESS` | `0` | 成功時のローカルログ追記。SDカード書込削減のため既定は無効 |

OS安全更新監視用パラメータ（Pi5 / Pi4 / Pi3共通）:

| 変数 | 既定値 | 説明 |
| --- | --- | --- |
| `OS_SECURITY_UPDATE_STATE_FILE` | `/var/lib/raspi-os-security-update/state.json` | 更新ジョブの状態。ファイルがない・読めない・不正な場合は通知しない |
| `OS_SECURITY_UPDATE_STALE_DAYS` | `15` | 最終成功（なければ導入日）からこの日数を超えると未更新を通知 |
| `OS_SECURITY_UPDATE_HEALTH_STATE_FILE` | `/var/lib/raspi-os-security-update/requests/os-update-health.json` | episodeと送信済み状態。POST成功後だけ送信済みにし、未送信の異常は24時間ごとに再試行。復旧もPOST成功まで再送する。再起動をまたいで復旧を知らせるため、tmpfsには置かない |

更新失敗・長期未更新とその復旧は `os_update_health` としてChatのシステム通知に送ります。Slackには配送せず、パッケージ一覧や自由文は送信しません。

### 手動実行テスト

```bash
cd /opt/RaspberryPiSystem_002/clients/status-agent
STATUS_AGENT_CONFIG=/etc/raspi-status-agent.conf ./status-agent.py --dry-run
```

`--dry-run` でペイロードを標準出力に表示し、HTTP送信せずに終了します。本番送信を確認したい場合はオプションを外して実行してください。成功するとサーバー側の `clients.status` / `clients.logs` テーブルに記録されます。失敗時は標準出力、または `LOG_FILE` にエラー理由が出力されます。

### systemd Timer の設定

1. ユニットファイルを配置:

```bash
sudo cp /opt/RaspberryPiSystem_002/clients/status-agent/status-agent.service /etc/systemd/system/
sudo cp /opt/RaspberryPiSystem_002/clients/status-agent/status-agent.timer /etc/systemd/system/
```

2. 有効化 & 起動:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now status-agent.timer
```

3. 動作確認:

```bash
systemctl status status-agent.timer
journalctl -u status-agent.service -n 30 -f
```

### メトリクス計測の仕様

| 項目 | 取得方法 |
| --- | --- |
| CPU 使用率 | `/proc/stat` を 0.5 秒間隔で 2 回読み取り、差分から算出 |
| メモリ使用率 | `/proc/meminfo` の `MemTotal` / `MemAvailable` から算出 |
| ディスク使用率 | `/` の `shutil.disk_usage` |
| CPU 温度 | `/sys/class/thermal/thermal_zone0/temp` が存在すれば読み取り |
| アップタイム | `/proc/uptime` |
| Last Boot | `uptimeSeconds` を現在時刻から減算して ISO8601 形式で送信 |
| SDヘルスログ | 有効時のみ既定1時間ごとに `/proc/1/mounts`, `/`, kernel log, `vcgencmd get_throttled` を確認 |

### SDカード予防保全ログ

`STORAGE_HEALTH_ENABLED=1` の時、次の兆候を既存APIの `ClientLog` に送ります。DB schemaやAPI schemaは変更しません。通常実行では `STORAGE_HEALTH_INTERVAL_SECONDS` ごとに確認し、`--dry-run` では現場確認のため毎回確認します。

| 兆候 | レベル |
| --- | --- |
| root filesystem が read-only (`ro`) | `ERROR` |
| ext4のroot partitionの `/sys/fs/ext4/<partition>/errors_count` が0より大きい（`ext4_errors_recorded`）。未取得・非ext4は通知しない | `ERROR` |
| kernel log の `mmc` error / `I/O error` / `EXT4-fs error` / read-only remount | `ERROR` |
| `/` のディスク使用率またはinode使用率が閾値以上 | `WARN` / `ERROR` |
| `vcgencmd get_throttled` の現在低電圧 | `ERROR` |
| `vcgencmd get_throttled` の現在throttle/温度制限 | `WARN` |
| `vcgencmd get_throttled` の起動後低電圧フラグ（`0x10000`）。起動ごとに1回だけ送る | `WARN` |
| `/sys/block/<disk>/stat` の書込量が閾値GB/日以上 | `WARN` |
| 1日1回の摩耗レポート（書込GB/日、ext4累計書込量、カード容量の何倍か、カード名と製造年月） | `INFO`（Alertにしない） |

kernel logは、既定では実行間隔+5分ぶんを見ます。1時間ごとの運用でも短時間のI/O errorを見逃しにくくするためです。送信ログの `context` は `{ category: "storage_health", signal, rootSource, raw, observedAt }` 形式です。1回のPOSTで追加するSDヘルスログは最大10件です。

起動後低電圧フラグと摩耗レポートは、APIへの送信が成功した時だけ「送信済み」と記録します。送信失敗や `--dry-run` では次回また送ります。摩耗レポートの `context` には `writeGbPerDay`、`lifetimeWriteGb`、`cardSizeGb`、`cardWriteMultiple`、`cardName`、`cardDate` が追加で入ります。`/admin/clients` の端末ログで、交換時期の目安（書込ペースと累計）を端末ごとに比べられます。

`WARN` / `ERROR` のSDヘルスログは、API側でDB `Alert` と `AlertDelivery(SLACK)` に昇格されます。Slack配送先は既存Alerts Dispatcherの `storage-*` ルートに従い、通常は `ops` です。同じ端末・同じsignalの未確認Alertが残っている間は追加Alertを作らず、通知連打を抑えます。

### Pi4周辺機器ヘルス

Ansibleはinventoryで有効なNFC、バーコード、トルクレンチAgentだけを毎分確認します。Pi3 signageでは無効です。最初の異常は`/run/raspi-status-agent/terminal-agent-health.json`へ記録するだけで、2回連続したときに既存の`ClientLog`とAlerts Dispatcherへ通知します。

| Agent | 異常条件 |
| --- | --- |
| NFC | status到達不能、`readerConnected`がtrueでない、または`queueSize`が0でない |
| Barcode | status到達不能、`readerConnected`がtrueでない(`candidateCount`が2以上のときは接続扱い)、または`candidateCount`が2以上(リーダーが2台以上。WARN) |
| Torque | health到達不能、または`ok`がtrueでない |

同一episodeでは通知を1件に抑え、復旧をINFOで記録した後の再発は新しいepisodeとして通知します。NFC UID、`lastEvent`、token、URL、Agentの生レスポンスは状態ファイル・ClientLog・Slackへ送りません。APIが受理できなかったログは通知済みにせず、次のtimer実行で再送します。Slack配送自体の一時失敗は、既存AlertDeliveryが再試行します。

`TERMINAL_AGENTS_JSON`は端末で手動変更せずinventoryを正本とします。NFCキュー滞留は自動削除しません。業務イベントの可能性があるため、原因を確認してから明示的に扱います。

運用確認:

```bash
STATUS_AGENT_CONFIG=/etc/raspi-status-agent.conf /opt/RaspberryPiSystem_002/clients/status-agent/status-agent.py --dry-run
journalctl -u status-agent.service -n 50
vcgencmd get_throttled
findmnt -no OPTIONS /
```

### 機器台帳

`DEVICE_INVENTORY_ENABLED=1`(Ansible が server・kiosk・signage で有効にする)のとき、起動後の最初の送信と、その後は1日1回、本体・CPU・メモリ・ストレージ(ルートの親デバイスの名前・製造元ID・容量・種類)と、無線でつないでいる親機(BSSID・SSID・周波数、`iw scan dump` のキャッシュにある WPS の型番と Wi-Fi の世代)を `inventory` として送ります。電波を出すスキャンや他の機器への問い合わせはしません。読めなかった項目は送りません。API はこれを週次サマリー巻末の「機器台帳」と、`/admin/clients` の「ネットワーク機器」タブに使います。親機の型番などで読めない欄は、そのタブで人が入れます。

### トラブルシューティング

| 事象 | 対応 |
| --- | --- |
| TLS 証明書エラー | `TLS_SKIP_VERIFY=1` を一時的に設定（社内ネットワークのみ推奨） |
| 接続タイムアウト | `REQUEST_TIMEOUT` を 20 秒程度に延長、または API の疎通を確認 |
| CPU 温度が取得できない | `vcgencmd` コマンドを有効にするか、thermal ゾーンのパスを `TEMPERATURE_FILE` で指定 |
| ログを残したい | `LOG_FILE=/var/log/raspi-status-agent.log` を指定し、`journalctl` と併用 |

### フォルダ構成

```
clients/status-agent/
├── README.md
├── device_inventory.py          # 機器台帳用の本体・ストレージ・親機の読み取り
├── storage_health.py            # SDカード予防保全ログの判定
├── terminal_agent_health.py     # 周辺機器の連続異常・episode判定
├── status-agent.py              # メトリクス収集 & 送信スクリプト
├── status-agent.conf.example    # 設定テンプレート
├── status-agent.service         # systemd service (oneshot)
├── status-agent.timer           # 1分毎に起動する systemd timer
└── tests/                       # macOSでも実行できるユニットテスト
```

このフォルダごと `rsync` / `ansible` で配布し、`/etc/raspi-status-agent.conf` を端末ごとに上書きして運用します。***
