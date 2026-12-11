# 検証チェックリスト

最終更新: 2026-06-24（順位ボード `+人` 人工数表示回復・8H/10H 切替・Gantt 縦バー累積境界仕様 §6.6.31 反映）。**2026-06-05 追記**: 資源カード行強調レイアウト §6.6.30。**2026-06-01 追記**: 完了後フッタ工程チップ装飾再同期 §6.6.29。

## 概要

本ドキュメントでは、運用・保守性の向上機能のラズパイでの検証手順を説明します。

> 各節の「回帰（自動）」にある `./scripts/deploy/verify-phase12-real.sh` 全体は global-rank auto-generate 等の POST/PUT を含む。非破壊確認として無条件に実行せず、[deployment.md の共有application smoke](./deployment.md#共有application-smoke) の制約に従い、明示された GET/service-only 部分だけを使う。各節の PASS 件数は当時の実施記録である。

## 検証環境

- **Raspberry Pi 5**: サーバー（API/DB/Web UI）
- **Raspberry Pi 4**: クライアント（キオスク + NFCリーダー）

## 検証項目

### 0. バックアップ・リストア機能の検証

**検証概要**: バックアップとリストア機能が正常に動作することを確認

**検証手順**: [バックアップ検証チェックリスト](./backup-verification-checklist.md) を参照

**検証頻度**:
- 月次検証: 毎月1回（バックアップ履歴の確認）
- 四半期検証: 3ヶ月に1回（リストアテスト）

### 1. オフライン耐性機能の検証

#### 1.1 オフライン時の動作確認

**問題**: ネットワークが切れている時、NFCカードをかざしてもイベントが失われてしまう

**解決策**: オフライン時にイベントをキューに保存し、ネットワークが復旧したら自動的に再送する

**検証手順**:

1. **準備**
   ```bash
   # ラズパイ4でNFCエージェントを起動
   cd /opt/RaspberryPiSystem_002/clients/nfc-agent
   poetry run python -m nfc_agent
   ```

2. **ブラウザでキオスク画面を開く**
   - `https://<ラズパイ5のIP>/kiosk` にアクセス
   - WebSocket接続が確立される

3. **オフライン時の動作確認**
   - ブラウザを閉じる（WebSocket接続を切断）
   - NFCカードをかざす（複数回かざしてもOK）
   - キューに保存されているか確認：
     ```bash
     curl http://localhost:7071/api/agent/queue
     ```
     - 結果に `"events": [...]` が表示されればOK
     - イベントが保存されていることを確認

4. **オンライン復帰後の再送確認**
   - ブラウザでキオスク画面を再度開く（WebSocket接続を再確立）
   - キューが空になることを確認：
     ```bash
     curl http://localhost:7071/api/agent/queue
     ```
     - `"events": []` が表示されればOK
     - イベントが再送されたことを確認
   - キオスク画面でイベントが処理されることを確認

**期待される結果**: 
- ✅ オフライン時にかざしたカードのイベントが、オンライン復帰後に自動的に再送され、キオスク画面で処理される
- ❌ イベントが失われる、または再送されない

#### 1.2 USB一括登録機能の検証

**検証概要**: USBメモリからのCSVファイル一括登録機能の実機検証

**CSVファイル形式**:

`<nfc-uid-N>` は検証に使う NFC タグの UID（14 文字の 16 進数）に置き換える。

従業員CSV (`employees.csv`):
```csv
employeeCode,lastName,firstName,nfcTagUid,department,contact,status
0001,山田,太郎,<nfc-uid-1>,製造部,090-1234-5678,ACTIVE
0002,佐藤,花子,<nfc-uid-2>,品質管理部,090-2345-6789,ACTIVE
```

**注意**: `displayName`（氏名）は`lastName + firstName`で自動生成されます。CSVには含めません。

アイテムCSV (`items.csv`):
```csv
itemCode,name,nfcTagUid,category,storageLocation,status,notes
TO0001,ドライバーセット,<nfc-uid-3>,工具,工具庫A,AVAILABLE,常用工具
TO0002,メジャー,<nfc-uid-4>,測定器具,工具庫B,AVAILABLE,
```

**検証手順**:

1. **CSVファイルの準備**
   - `employees.csv` と `items.csv` を準備
   - UTF-8エンコーディングで保存
   - ヘッダー行を含める

2. **管理画面で一括登録ページにアクセス**
   - ブラウザで管理画面にログイン: `https://<ラズパイ5のIP>/login`
   - ユーザー名: `admin`、パスワード: 初期パスワード（`apps/api/prisma/seed.js` の値。初回ログイン後に変更）
   - 一括登録ページにアクセス: `https://<ラズパイ5のIP>/admin/import`

3. **CSVファイルをアップロード**
   - 従業員CSVを選択
   - アイテムCSVを選択（オプション）
   - 「既存データをクリアしてから取り込み」にチェックを入れるか選択
   - 「取り込み開始」ボタンをクリック

4. **取り込み結果を確認**
   - 成功メッセージの確認（「最新ジョブ ID: ...」が表示される）
   - 取込履歴の確認（ステータスが「COMPLETED」であることを確認）

5. **データが正しく登録されているか確認**
   - 従業員一覧を確認
   - アイテム一覧を確認

**期待される結果**:
- ✅ CSVファイルが正常にアップロードされる
- ✅ 取り込みが完了する
- ✅ データが正しく登録される
- ✅ 取込履歴にジョブが記録される

**トラブルシューティング**:
- CSVファイルがアップロードされない → ファイルサイズ、エンコーディング、ヘッダー行を確認
- 取り込みが失敗する → ブラウザのコンソール、APIログを確認
- データが登録されない → 取込履歴でジョブのステータスを確認

### 2. バックアップ・リストア機能

#### 1.1 バックアップスクリプトの検証

```bash
# ラズパイ5で実行
cd /opt/RaspberryPiSystem_002

# バックアップを実行
./scripts/server/backup.sh

# バックアップファイルの確認
ls -lh /opt/backups/

# 期待される結果:
# - db_backup_YYYYMMDD_HHMMSS.sql.gz が作成される
# - api_env_YYYYMMDD_HHMMSS.env が作成される
# - ファイルサイズが0でないことを確認
```

#### 1.2 リストアスクリプトの検証

```bash
# ラズパイ5で実行
cd /opt/RaspberryPiSystem_002

# テストデータを作成（既存データがある場合はスキップ）
# 管理画面から従業員やアイテムを追加

# バックアップを取得
./scripts/server/backup.sh
BACKUP_FILE=$(ls -t /opt/backups/db_backup_*.sql.gz | head -1)

# テストデータを削除（管理画面から）

# リストアを実行
./scripts/server/restore.sh "$BACKUP_FILE"

# 期待される結果:
# - リストアが成功する
# - 削除したデータが復元される
```

### 3. 監視・アラート機能

#### 2.1 システムヘルスチェックエンドポイント

```bash
# ラズパイ5で実行
curl -k https://localhost/api/system/health

# 期待される結果:
# {
#   "status": "ok",
#   "timestamp": "2025-01-XXT...",
#   "checks": {
#     "database": { "status": "ok" },
#     "memory": { "status": "ok" }
#   },
#   "memory": { ... },
#   "uptime": ...
# }
```

#### 2.2 メトリクスエンドポイント

```bash
# ラズパイ5で実行
curl -k https://localhost/api/system/metrics

# 期待される結果:
# Prometheus形式のメトリクスが返される
# - db_connections_total
# - loans_active_total
# - employees_active_total
# - items_active_total
# - process_memory_bytes
# - process_uptime_seconds
```

#### 2.3 監視スクリプトの検証

```bash
# ラズパイ5で実行
cd /opt/RaspberryPiSystem_002

# 監視スクリプトを実行
./scripts/server/monitor.sh

# 期待される結果:
# - すべてのチェックが成功する
# - /var/log/system-monitor.log にログが記録される

# ログの確認
tail -20 /var/log/system-monitor.log
```

#### 2.4 異常状態の検証

> 当時の手順（現行: 本番 API は `docker-compose.phase3.yml` の blue/green 稼働スロットで動き、`docker-compose.server.yml` の `api` は使われないため、下記コマンドは使えない。本番 API を止めて監視を確かめる手順は [本番 API を止めて戻す練習 Runbook](../runbooks/pi5-api-stop-drill.md) を正本とし、実施はオーナー判断とする）。

```bash
# ラズパイ5で実行

# APIコンテナを停止
docker compose -f infrastructure/docker/docker-compose.server.yml stop api

# 監視スクリプトを実行（エラーが検出されることを確認）
./scripts/server/monitor.sh
# 期待される結果: エラーが報告される

# APIコンテナを再起動
docker compose -f infrastructure/docker/docker-compose.server.yml start api
```

### 4. デプロイスクリプトの検証

#### 3.1 デプロイスクリプトの実行

`scripts/server/deploy.sh` は廃止済み。標準デプロイは `scripts/update-all-clients.sh <branch> infrastructure/ansible/inventory.yml` を使う（まず `--print-plan` で対象を確認し、実行時は `--limit PATTERN` か `--full-fleet` を付ける）。手順は [deployment.md](./deployment.md) を正本とする。

#### 3.2 デプロイ後の動作確認

```bash
# ラズパイ5で実行

# APIヘルスチェック
curl -k https://localhost/api/system/health

# 認証テスト
TOKEN=$(curl -sk -X POST https://localhost/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"<password>"}' | \
  grep -o '"accessToken":"[^"]*' | cut -d'"' -f4)

# APIリクエストテスト
curl -k -H "Authorization: Bearer $TOKEN" \
  https://localhost/api/tools/employees

# 期待される結果:
# - すべてのリクエストが成功する
# - データが正しく返される
```

### 5. CI/CDパイプラインの検証

#### 4.1 GitHub Actionsの確認

GitHubリポジトリのActionsタブで以下を確認：

- `main`ブランチへのプッシュ時にCIパイプラインが実行される
- 固定check `ci-required` が成功し、選択された条件付きjobがすべて成功する
- `codeql` / `gitleaks` ワークフローが成功する（`main`向け）

#### 4.2 ローカルでのCI実行（オプション）

```bash
# Macで実行（オプション）
cd /Users/<user>/RaspberryPiSystem_002

# 依存関係のインストール
pnpm install

# 共有型パッケージのビルド
cd packages/shared-types && pnpm build && cd ../..

# APIのビルド
cd apps/api && pnpm build && cd ../..

# APIのテスト（PostgreSQLが必要）
# DockerでPostgreSQLを起動してから実行
cd apps/api && pnpm test && cd ../..

# Webのビルド
cd apps/web && pnpm build && cd ../..
```

### 6. CSVフォーマット仕様実装の検証（2025-12-31）

**検証概要**: 新しく実装されたCSVフォーマット仕様（従業員の`lastName`/`firstName`、計測機器の`department`、吊具の`usableYears`）の実機検証

**関連ドキュメント**: [CSVインポート・エクスポート仕様](./csv-import-export.md)

#### 6.1 データベーススキーマ確認（自動検証済み）

- [x] Prismaマイグレーションが正常に適用されているか確認
- [x] `Employee`テーブルに`lastName`と`firstName`フィールドが追加されているか
- [x] `MeasuringInstrument`テーブルに`department`フィールドが追加されているか
- [x] `RiggingGear`テーブルに`usableYears`フィールドが追加されているか

**検証結果（2025-12-31）**: ✅ すべて正常

#### 6.2 従業員CSVインポート（新フォーマット）

**検証手順**:

1. **CSVファイルの準備**
   - 以下のCSVファイルを作成（UTF-8エンコーディング）:
   ```csv
   employeeCode,lastName,firstName,department,nfcTagUid,status
   9999,山田,太郎,製造部,<nfc-uid-1>,ACTIVE
   9998,佐藤,花子,品質管理部,,ACTIVE
   9997,鈴木,一郎,製造部,<nfc-uid-3>,INACTIVE
   ```

2. **管理画面でCSVインポート**
   - 管理画面にログイン: `https://<Pi5 の Tailscale IP>/admin`
   - 「マスターデータインポート」ページにアクセス
   - CSVファイルをアップロード
   - インポート結果を確認

**確認ポイント**:
- [x] インポートが成功するか
- [x] `displayName`が「山田 太郎」「佐藤 花子」のように自動生成されているか
- [x] 管理画面の従業員一覧で`displayName`が正しく表示されるか
- [x] 編集画面で`lastName`と`firstName`が個別に表示・編集できるか

**検証日時**: 2025-12-31
**検証結果**: ✅ 成功

#### 6.3 計測機器CSVインポート（新フィールド）

**検証手順**:

1. **CSVファイルの準備**
   - 以下のCSVファイルを作成（UTF-8エンコーディング、BOMなし）:
   ```csv
   managementNumber,name,storageLocation,department,measurementRange,calibrationExpiryDate,status,rfidTagUid
   MI-TEST-001,テスト計測機器1,工具庫A,品質管理部,0-100mm,2025-12-31,AVAILABLE,04TEST001001
   MI-TEST-002,テスト計測機器2,工具庫B,製造部,0-200mm,2026-06-30,AVAILABLE,04TEST002002
   ```
   - ファイル名は `measuring-instruments.csv` として保存
   - 注意: `rfidTagUid`は既存データと重複しない値を使用してください

2. **管理画面でCSVインポート（UI経由）**
   - 管理画面にログイン: `https://<Pi5 の Tailscale IP>/admin`
   - 「一括登録」タブにアクセス: `https://<Pi5 の Tailscale IP>/admin/import`
   - 「計測機器CSV (measuring-instruments.csv)」セクションでCSVファイルを選択
   - 選択したファイル名が表示されることを確認
   - 「既存データをクリアしてから取り込み（計測機器CSVのみ）」にチェックを入れるか選択
   - 「取り込み開始」ボタンをクリック
   - インポート結果を確認

**確認ポイント**:
- [x] インポートが成功するか
- [x] `department`フィールドが正しく保存されているか
- [x] 管理画面の計測機器一覧（`/admin/tools/measuring-instruments`）で`department`が表示されるか（現行: 一覧はキオスク `/kiosk/tag-desk`）
- [x] 編集画面で`department`が表示・編集できるか
- [x] UIDの手動編集が反映されるか（キーボードで入力した値が保存後に表示されるか）

**検証日時**: 2025-01-XX
**検証結果**: ✅ 成功

**備考**: 
- UID編集時のバグ（複数タグ問題）を修正し、手動編集が正常に反映されることを確認
- 詳細は [knowledge-base/api.md#kb-118](../knowledge-base/api.md#kb-118-計測機器uid編集時の複数タグ問題の修正) / [knowledge-base/frontend.md#kb-119](../knowledge-base/frontend.md#kb-119-計測機器uid編集時の手動編集フラグ管理) を参照

#### 6.4 吊具CSVインポート（新フィールド）

**検証手順**:

1. **CSVファイルの準備**
   - 以下のCSVファイルを作成（UTF-8エンコーディング）。任意列 **`idNum`（旧番号）** を含めてもよい（ヘッダー候補: `idNum`, `ID_num`, `旧番号`。詳細は [csv-import-export.md](./csv-import-export.md)）:
   ```csv
   managementNumber,name,storageLocation,department,startedAt,usableYears,maxLoadTon,lengthMm,widthMm,thicknessMm,status,notes,rfidTagUid,idNum
   RG-TEST-001,テスト吊具1,工具庫A,製造部,2020-01-01,10,10,5000,100,20,AVAILABLE,テスト用,<nfc-uid-1>,101
   RG-TEST-002,テスト吊具2,工具庫B,品質管理部,2021-06-01,5,5,3000,80,15,AVAILABLE,,<nfc-uid-3>,
   ```

2. **管理画面でCSVインポート（UI経由）**
   - 管理画面にログイン: `https://<Pi5 の Tailscale IP>/admin`
   - 「一括登録」タブにアクセス: `https://<Pi5 の Tailscale IP>/admin/import`
   - 「吊具CSV (rigging-gears.csv)」セクションでCSVファイルを選択
   - 選択したファイル名が表示されることを確認
   - 「既存データをクリアしてから取り込み（吊具CSVのみ）」にチェックを入れるか選択
   - 「取り込み開始」ボタンをクリック
   - インポート結果を確認

**確認ポイント**:
- [x] インポートが成功するか
- [x] `usableYears`フィールドが正しく保存されているか
- [x] 管理画面の吊具一覧で`usableYears`が表示されるか
- [x] 編集画面で`usableYears`が表示・編集できるか
- [ ] `idNum`（旧番号）列を含めた取り込みで、一覧・検索・一意制約（重複時は失敗）が期待どおりか（[KB-312](../knowledge-base/KB-312-rigging-idnum-deploy-verification.md)）

**検証日時**: 2025-01-XX
**検証結果**: ✅ 成功

**備考**: 
- CSVインポートが正常に動作し、`usableYears`フィールドが正しく保存・表示されることを確認
- レイアウト改善により、一覧表と編集フォームが重ならず、使いやすくなったことを確認

#### 6.5 バリデーションエラーの確認

**6.5.1 必須項目エラー**

**検証手順**:
1. `lastName`が空のCSVを作成:
   ```csv
   employeeCode,lastName,firstName,department
   9996,,太郎,製造部
   ```
2. アップロードしてエラーメッセージを確認

**確認ポイント**:
- [ ] 「苗字は必須です」というエラーメッセージが表示されるか

**検証日時**: _______________
**検証結果**: ☐ 成功 ☐ 失敗（エラー内容: _______________）

**6.5.2 フォーマットエラー**

**検証手順**:
1. `employeeCode`が数字4桁以外のCSVを作成:
   ```csv
   employeeCode,lastName,firstName
   ABC,山田,太郎
   ```
2. アップロードしてエラーメッセージを確認

**確認ポイント**:
- [ ] 「社員コードは数字4桁である必要があります」というエラーメッセージが表示されるか

**検証日時**: _______________
**検証結果**: ☐ 成功 ☐ 失敗（エラー内容: _______________）

#### 6.6 管理コンソールUI確認

> 6.6.1〜6.6.3 は過去の実施記録。`/admin/tools/employees`・`/admin/tools/measuring-instruments`・`/admin/tools/rigging-gears` は現在「タグ管理」への案内だけを表示し、登録・編集はキオスクの `/kiosk/tag-desk` で行う。再検証は `/kiosk/tag-desk` で行う。

**6.6.1 従業員管理画面（`/admin/tools/employees`）**

**確認ポイント**:
- [x] 一覧表示で`displayName`が正しく表示されるか
- [x] 「新規作成」ボタンをクリックしてフォームを開く
- [x] `lastName`と`firstName`の入力フィールドが表示されるか
- [x] `displayName`フィールドが表示されないか（自動生成のため）
- [x] 既存従業員を編集して`lastName`と`firstName`が個別に表示されるか
- [x] 保存時に`displayName`が自動生成されるか

**検証日時**: 2025-12-31
**検証結果**: ✅ 成功

**6.6.2 計測機器管理画面（`/admin/tools/measuring-instruments`）**

**確認ポイント**:
- [x] 一覧表示で`department`列が表示されるか（データがある場合）
- [x] 「新規作成」ボタンをクリックしてフォームを開く
- [x] `department`選択フィールド（ドロップダウン）が表示されるか
- [x] 部署候補が従業員マスターから取得されているか（`GET /api/tools/departments`）
- [x] `department`が正しく保存・更新されるか
- [x] 既存の計測機器を編集して`department`を変更できるか

**検証手順**:
1. 管理画面にログイン: `https://<Pi5 の Tailscale IP>/admin`
2. 「計測機器」タブにアクセス: `https://<Pi5 の Tailscale IP>/admin/tools/measuring-instruments`
3. 一覧表に「部署」列が表示されることを確認
4. 「新規作成」または既存の計測機器の「編集」をクリック
5. フォームに「部署」選択フィールドが表示されることを確認
6. ドロップダウンに従業員マスターの部署が候補として表示されることを確認
7. 部署を選択して保存
8. 一覧表で保存した部署が表示されることを確認

**検証日時**: 2026-01-03
**検証結果**: ✅ 成功

**6.6.3 吊具管理画面（`/admin/tools/rigging-gears`）**

**確認ポイント**:
- [x] 一覧表示で`usableYears`列が表示されるか（データがある場合）
- [x] 「新規作成」ボタンをクリックしてフォームを開く
- [x] `usableYears`入力フィールドが表示されるか
- [x] `usableYears`が正しく保存・更新されるか
- [x] 一覧表と編集フォームが重ならず、使いやすいか
- [ ] **旧番号（`idNum`）**: フォームに「旧番号」があること、一覧に「旧番号」列があること、検索プレースホルダに「旧番号」が含まれること、同一 `idNum` を別レコードに付与すると保存が拒否されること（[KB-312](../knowledge-base/KB-312-rigging-idnum-deploy-verification.md)）

**検証日時**: 2025-01-XX
**検証結果**: ✅ 成功

**備考**: 
- `usableYears`フィールドが正しく表示・編集できることを確認
- レイアウト改善により、一覧表と編集フォームが別のCardとして分離され、縦配置になったことを確認
- 編集フォーム内のフィールドが2列のグリッドレイアウトで表示されることを確認

**6.6.4 キオスク持出一覧・サイネージ（吊具 `idNum` とアイコン削除）**

**確認ポイント**:
- [ ] キオスク持出一覧（`/kiosk/tag` 右ペイン）で計測機器・吊具・工具カードの絵文字アイコン（📏/⚙️/🔧）が表示されないか
- [ ] 吊具カードで **管理番号と同一行**に idNum の**値**が表示されるか（未設定は `-`。**持出一覧では「旧番号:」ラベルは付けない** ― 吊具持出 `/kiosk/rigging/borrow` の詳細ブロックは従来どおり「旧番号」行あり）
- [ ] **返却・取消**ボタンが、カード内の**明細（サムネ＋テキスト）の下段**にあり、長いアイテム名がボタン列と**横並びで幅を奪い合わない**こと（[KB-323](../knowledge-base/KB-323-kiosk-return-card-button-layout.md)）
- [ ] サイネージ持出カードでも吊具のみ旧番号が表示されるか（計測機器・工具は旧番号表示なし）

**検証日時**: _______________
**検証結果**: ☐ 成功 ☐ 失敗（エラー内容: _______________）

**6.6.5 キオスク持出一覧・サイネージ（写真持出ラベル・端末場所）**

**確認ポイント**（[KB-314](../knowledge-base/KB-314-kiosk-loan-card-display-labels.md), [KB-319](../knowledge-base/KB-319-photo-loan-vlm-tool-label.md)）:

- [ ] 写真撮影持出カードの1行目が、**人レビュー表示名 > VLM (`photoToolDisplayName`) > `撮影mode`** になっているか（キオスク `/kiosk/tag`）
- [ ] カード内の場所行に **`端末場所:` プレフィックスが無く**、場所の値のみか
- [ ] `curl -sk https://<Pi5>/api/signage/content` の `tools[]` で、写真貸出の `name` が **上記と同じ優先順**、`clientLocation` がプレフィックス無しか
- [ ] サイネージ実機（Pi3）で `signage-lite` が active、`/run/signage/current.jpg` が更新されているか

**検証日時**: 2026-03-26（API・Pi3 SSH 自動確認済み／キオスク目視は現地推奨）／**2026-03-29**（フェーズ1: Pi5 `health`・DB 人レビュー列・未認証 `photo-label-reviews` **401**・`verify-phase12-real.sh` **PASS 34/0/0**）
**検証結果**: ☑ 成功（API・Pi3・自動回帰） ☐ 失敗（エラー内容: _______________）

**6.6.6 管理画面・写真持出人レビュー（フェーズ1）**

**確認ポイント**（[KB-319](../knowledge-base/KB-319-photo-loan-vlm-tool-label.md) フェーズ1節・**provenance 節**）:

- [ ] `/admin/photo-loan-label-reviews` が ADMIN/MANAGER で開け、一覧・サムネ・レビュー操作ができるか
- [ ] 一覧に **VLM ラベル出自**（`photoToolVlmLabelProvenance`：バッジ）が表示され、PATCH 後も応答と整合するか
- [ ] `GET /api/tools/loans/photo-label-reviews` が未認証で **401** になるか（`./scripts/deploy/verify-phase12-real.sh` に同スモークあり・2026-04-03 時点 **PASS 41/0/0**）

**検証日時**: 2026-03-29（API 401 は Pi5 で確認済み／UI は現地推奨）／**2026-04-03**（provenance・401 を Phase12 へ組み込み・本番 DB 列確認は [KB-319](../knowledge-base/KB-319-photo-loan-vlm-tool-label.md) provenance 節）
**検証結果**: ☑ 成功（API・回帰） ☐ 失敗（エラー内容: _______________）

**6.6.7 類似候補 API（pgvector・管理画面）**

**確認ポイント**（[KB-319](../knowledge-base/KB-319-photo-loan-vlm-tool-label.md)「類似候補ギャラリー」節、[ADR-20260330](../decisions/ADR-20260330-photo-tool-similarity-gallery-pgvector.md)）:

- [ ] 未認証 `GET /api/tools/loans/<uuid>/photo-similar-candidates` が **401** になるか（任意の UUID で可）
- [ ] `PHOTO_TOOL_EMBEDDING_ENABLED=true` かつ埋め込み到達時、管理画面 `/admin/photo-loan-label-reviews` から類似候補が参照できるか（**埋め込み無効時は空配列が仕様**）

**検証コマンド例（401）**:

```bash
curl -sk -o /dev/null -w "%{http_code}\n" "https://<Pi5>/api/tools/loans/00000000-0000-4000-8000-000000000001/photo-similar-candidates"
```

**検証日時**: 2026-03-29（401・`verify-phase12-real.sh` **PASS 34/0/0** を Mac / Tailscale で確認／**埋め込み配線ブランチ**は Pi5 のみ `update-all-clients.sh --limit raspberrypi5` で反映後も同スクリプトで再確認／UI・候補中身は vault で埋め込み ON 後）
**検証結果**: ☑ 成功（認可・Phase12 回帰） ☐ 失敗（エラー内容: _______________）

**手動（埋め込み ON 時）**: Pi5 デプロイ後、`/opt/RaspberryPiSystem_002` で `scripts/server/run-in-active-api.sh printenv PHOTO_TOOL_EMBEDDING_ENABLED PHOTO_TOOL_EMBEDDING_URL PHOTO_TOOL_EMBEDDING_MODEL_ID` を実行し、稼働スロットの値を確認する（`PHOTO_TOOL_EMBEDDING_API_KEY` は表示しない）。既存 GOOD のギャラリー再投入は [photo-tool-similarity-gallery.md](../runbooks/photo-tool-similarity-gallery.md) のバックフィル手順。

**6.6.8 写真持出 VLM・GOOD 類似シャドー補助（任意・ログ）**

**確認ポイント**（[KB-319](../knowledge-base/KB-319-photo-loan-vlm-tool-label.md)「VLM シャドー補助」節、[ADR-20260331](../decisions/ADR-20260331-photo-tool-label-good-assist-shadow.md)、**アクティブ保存ゲート** [ADR-20260404](../decisions/ADR-20260404-photo-tool-label-assist-active-gate.md)）:

- [ ] **既定（シャドー OFF・アクティブ OFF）**でも Phase12 回帰・キオスク表示が壊れていない（`verify-phase12-real.sh`）
- [ ] シャドーを **意図的に ON** した環境で、API ログに `Photo tool label shadow assist inference completed` または `skipped`（debug）が期待どおり出るか
- [ ] ON 時も `Loan.photoToolDisplayName` が **1 回目 VLM のみ**で更新され、キオスク1行目が従来優先順（人 > VLM > `撮影mode`）のままか
- [ ] （任意）`PHOTO_TOOL_LABEL_ASSIST_ACTIVE_ENABLED=true` を入れた環境では、ログの `galleryRowCount` / `activePersistEligible` / `activePersistApplied` / `convergedPersistLabel` と、ゲート通過時のみ **収束 canonical 直採用**（`ASSIST_ACTIVE_CONVERGED`）が期待どおりか（[KB-319](../knowledge-base/KB-319-photo-loan-vlm-tool-label.md)「アクティブ補助」節・「実機確認（アクティブ補助・収束直採用…）」）

**検証日時**: **2026-04-07**: `feat/photo-tool-active-assist-converged-label` を Pi5→Pi4×4 順次デプロイ後 `./scripts/deploy/verify-phase12-real.sh` → **PASS 43/0/0**（[KB-319](../knowledge-base/KB-319-photo-loan-vlm-tool-label.md) 同節）。2026-04-02（**シャドー／アクティブとも既定 OFF** の本番相当で **PASS 40/0/0**・ブランチ `feat/photo-tool-label-assist-active-gate`・Pi5 のみ）。2026-03-29 追記: **シャドー OFF** のみ **PASS 34/0/0**／**2026-04-03**: 未認証 `photo-label-reviews` スモーク追加後 **PASS 41/0/0**（provenance）
**検証結果**: ☑ 成功（回帰・認可） ☐ 失敗（エラー内容: _______________）

**6.6.9 キオスク部品測定（`part-measurement`）**

**確認ポイント**（[KB-320](../knowledge-base/KB-320-kiosk-part-measurement.md)、[kiosk-part-measurement.md](../runbooks/kiosk-part-measurement.md)、[ADR-20260329](../decisions/ADR-20260329-part-measurement-kiosk-record.md)、[ADR-20260330](../decisions/ADR-20260330-part-measurement-visual-template.md)（visual・`displayMarker`））:

- [ ] `./scripts/deploy/verify-phase12-real.sh` が **FAIL 0** で完走する（スクリプト内: `POST /api/part-measurement/resolve-ticket` + 有効な `x-client-key` で `"candidates"`、無キーで **401**；**`GET /api/part-measurement/templates/candidates`** も **401**（無キー）・キー付きで **`"candidates"`**）
- [ ] （手動）キオスク `/kiosk/part-measurement` で照会・記録表・確定まで問題ないか
- [ ] （手動・visual 利用時）図面 Blob 表示・項目の **図番号（表示用）** が列見出しに出るか（[kiosk-part-measurement.md](../runbooks/kiosk-part-measurement.md)）
- [ ] （手動）[KB-320](../knowledge-base/KB-320-kiosk-part-measurement.md)「Current UI spec」どおり、**編集画面** `/kiosk/part-measurement/edit/...` の **上部帯**（メタ + アクション・中央寄せ折返し）が窮屈すぎないか
- [ ] （手動）テンプレ未整備時に **`/kiosk/part-measurement/template/pick`** で候補一覧・図面サムネ・**`clone-for-schedule-key` 経由の記録開始**（3要素は直リンク、2要素/1要素は複製後に記録）が期待どおりか。**2026-04-04 以降**: 1要素候補は **`FHINMEI_ONLY` + `candidateFhinmei`** 由来（テンプレ名の部分一致ではない）。**2026-04-05 以降**: 日程 `fhinmei` は正規化後の候補キーを **`includes` すれば一致**（**2 文字未満のキーは不可**）。類似複数時は **より長い候補キーが先**（並びのタイブレーク）。2要素は **`FHINCD_RESOURCE`** または `THREE_KEY` で工程のみ異なる一致。選択後に作成された **正本 active** が日程の3要素キーで解決することを DB または管理画面で確認できるとよい（[KB-320](../knowledge-base/KB-320-kiosk-part-measurement.md)・[ADR-20260404](../decisions/ADR-20260404-part-measurement-template-pick-kiosk.md)）
- [ ] （手動・**検査図面一覧ハブ** · 2026-05-30）ヘッダー **「検査図面」** → `/kiosk/part-measurement/inspection` で一覧・品番フィルタ（部分一致）・**新規** / **編集** / **履歴**。旧版は保存不可・有効化後に編集可。専用 API: 未認証 `GET /api/part-measurement/inspection-drawing/templates` → **401**（[KB-320](../knowledge-base/KB-320-kiosk-part-measurement.md) curl 例）
- [ ] （手動・**検査図面 OCR 候補** · 2026-07-02）`MD100469601 / 7161サドル / 資源CD033` の図面で丸数字 2→`360`、5→`25`、7→`37` が基準値候補 top5 に出ること。候補は人間が選択し、自動確定されないこと（[ADR-20260702](../decisions/ADR-20260702-part-measurement-drawing-ocr-cache.md)）
- [ ] （手動・**検査図面 名称・公差種別設定** · 2026-07-06/2026-07-08）管理コンソール `/admin/tools/part-measurement-templates` の **検査図面 名称・公差種別** で `幅=幾何公差` を保存すると、キオスク検査図面の `幅` が `上限値` 入力 + `合格範囲 0〜上限値` 表示になり、候補が `0` / `0.001`〜`0.009` / `0.01` / `0.015` / `0.020` / `0.030` / `0.050` に切り替わること。既定では `直角度` / `面粗度` が幾何公差、`幅` / `厚み` が寸法公差。候補外手入力値は保持されること（[KB-320 §名称・公差種別設定](../knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-名称-公差種別設定-2026-07-06)）
- [ ] （手動・**検査図面 UI parity** · 2026-05-30/2026-07-08 · `ccacef85` 以降）一覧フィルタが **折り返し**されること。作成画面で測定点 **名称と基準値/上限値が1行ずつ**、寸法公差は上限/下限2入力、幾何公差は上限値1入力、ツールバーは **保存 → 状態表示 → 保存済み帳票 → 一覧へ戻る** の順、画面下部に旧「図面をタップ…」「一覧プレビューへ」リンクが **ない**こと（[KB-320 §プレビュー](../knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-preview-parity-2026-05-30)）
- [ ] （手動・**検査図面 · 一覧フィルタ overflow** · 2026-05-30 · `e19f9b07` 以降）資源 select が工程ボタン・「履歴を含む」に **視覚的に重ならない**こと（強制リロード後）。任意: 新規作成で資源 select が品番等と **同程度の幅（約 10.5rem）**（[KB-320 §overflow](../knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-library-filter-overflow-2026-05-30) · [Runbook §overflow](../runbooks/kiosk-part-measurement.md#検査図面-一覧フィルタ-overflow-2026-05-30)）
- [x] （手動・**検査図面 · 測定点位置微調整（方向ボタン）/ 丸数字設定改善** · 2026-06-05/2026-07-08 · **`04bb49fe` · Pi5 + Pi4×5 実機/Phase12 OK**）作成/改版で **点を配置** + 測定点選択時、右ペイン上部の `↑ ↓ ← →` 1行ボタンでマーカーが微調整できること · **テスト入力/ガイド試行では非表示** · 保存後位置維持。選択点カードは背景色を維持したまま枠線/ring で強調され、「この点を削除」横の「全削除」は確認後に全点削除すること。保存状態は `保存済み` / `未保存あり` / `入力不足` 等で表示され、入力有効な未保存変更時だけ保存ボタンが押せること（[KB-320 §丸数字設定改善](../knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-丸数字設定改善-2026-07-08) · [KB-320 §十字ボタン](../knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-測定点位置微調整-十字ボタン-2026-06-05) · [Runbook §十字ボタン](../runbooks/kiosk-part-measurement.md#検査図面-測定点位置微調整-十字ボタン-2026-06-05) · [deployment §2026-07-08](../archive/deployments/2026-07.md#inspection-drawing-marker-settings-save-state-2026-07-08)）
- [ ] （手動・**検査図面 · キャンバスズーム** · 2026-05-30 · `364aa184` 以降）テンプレ作成/編集・記録図面 edit でヘッダー余白に **`−` `＋` `□`**（倍率数字なし）· 拡大後パンで **測定点が増えない** · 短タップで 1 点 · 図面枠の高さが従来どおり（[KB-320 §キャンバスズーム](../knowledge-base/KB-320-kiosk-part-measurement.md#検査図面-canvas-zoom-2026-05-30) · [Runbook §キャンバスズーム](../runbooks/kiosk-part-measurement.md#検査図面-キャンバスズーム-2026-05-30)）
- [ ] （手動・**検査図面 DEV プレビュー** · 開発 Mac · 任意）`pnpm dev` → `/dev/kiosk-inspection-drawing-library` と `/dev/kiosk-inspection-drawing-create` が **KioskLayout 配下**で本番と同コンポーネント表示になること（[ADR-20260530](../decisions/ADR-20260530-kiosk-inspection-drawing-dev-preview-parity.md)）
- [ ] （手動・検査図面・記録）図面付き本番テンプレで **数量=1** の記録が **図面 edit** に遷移すること（`quantity≥2` は表形式）
- [x] （手動・**検査図面 · PDF プレビュー** · 2026-06-02 · **`8307c995` · Pi5 目視 OK**）作成/編集で PDF 選択後 **1 ページ目 JPEG が表示**されること（空白にならない）。変換中は保存不可。保存後再読込でも測定点位置がずれないこと（[Runbook §PDF/TIFF 取込](../runbooks/kiosk-part-measurement.md#検査図面--pdf-取込2026-06-02) · [KB-320 §PDF/TIFF 取込](../knowledge-base/KB-320-kiosk-part-measurement.md#検査図面--pdf-取込2026-06-02) · [deployment §PDF プレビュー](../archive/deployments/2026-06.md#kiosk-inspection-drawing-pdf-preview-parity-2026-06-02)）
- [ ] （手動・**検査図面 · TIFF プレビュー** · 2026-06-10）作成/編集で TIFF/TIF 選択後 **JPEG が表示**されること。変換中は保存不可。保存後再読込でも測定点位置がずれないこと。**Mac 自動**: `part-measurement-drawing-tiff.integration.test.ts`（DB 付き）PASS。**残**: Pi 実機目視（[Runbook §PDF/TIFF 取込](../runbooks/kiosk-part-measurement.md#検査図面--pdf-取込2026-06-02) · [KB-320 §PDF/TIFF 取込](../knowledge-base/KB-320-kiosk-part-measurement.md#検査図面--pdf-取込2026-06-02)）
- [x] （手動・**検査図面 · PDF プレビュー失敗** · 2026-06-02 · Pi5）編集画面で不正 PDF / 変換失敗時、**既存図面が維持**されエラーが表示されること（コードレビュー + 単体テストで担保 · 実機は異常 PDF 投入で任意再確認）
- [x] （Mac 自動 · 2026-06-02）`pnpm --dir apps/api exec vitest run part-measurement-drawing-preview` · `pnpm --dir apps/web exec vitest run partMeasurementDrawingLocalPreview usePartMeasurementDrawingLocalPreview inspectionDrawingTemplateImageDisplay` が PASS すること（CI **`26812045529`** でも success）
- [x] （Pi 実機 · 2026-06-02 · Pi5）kiosk `client-key` で `POST /api/part-measurement/drawings/preview` → **401**（無キー）/ **200 image/jpeg**（最小 PDF）· `pdftoppm` **22.12.0** 確認済。save · storage GET · PDF 連打 503 は **Pi5 キオスク目視 OK** 後に Pi4 順次で再確認推奨

**検証コマンド例（resolve-ticket・401）**:

```bash
curl -sk -o /dev/null -w "%{http_code}\n" -X POST "https://<Pi5>/api/part-measurement/resolve-ticket" \
  -H "Content-Type: application/json" \
  -d '{"productNo":"x","processGroup":"cutting"}'
```

**検証日時**: 2026-03-29（Phase2 全 Pi4 反映後・`main` マージ前に `verify-phase12-real.sh` **PASS 37/0/0** を Mac / Tailscale で再確認／キオスク UI の目視は各現場で推奨）／**2026-03-30**（visual template 本番反映後に同スクリプト **PASS 37/0/0**・約 117s／図面 UI は現場目視推奨）／**2026-04-04**（編集画面上部帯反映後・同スクリプト **PASS 41/0/0**・約 106s）／**2026-04-04**（テンプレ候補選択キオスク・`templates/candidates` スモーク追加後 **PASS 43/0/0**・約 311s・Mac / Tailscale・[KB-320](../knowledge-base/KB-320-kiosk-part-measurement.md)）／**2026-04-04**（Pi5 のみ `Dockerfile.web`・Caddy **`go-jose`（CVE-2026-34986）** 反映後の再確認・同スクリプト **PASS 43/0/0**・約 100s・Mac / Tailscale・[ci-cd（Caddy / Trivy 追記）](../knowledge-base/ci-cd.md)）／**2026-04-04**（`feat/part-measurement-template-scope`・Pi5→Pi4×4 順次デプロイ後・同スクリプト **PASS 43/0/0**・約 94s・Mac / Tailscale・Detach Run ID は [KB-320](../knowledge-base/KB-320-kiosk-part-measurement.md) Phase12 節）／**2026-04-05**（`feat/part-measurement-fhinmei-partial-match`・Pi5→Pi4×4 順次デプロイ後・同スクリプト **PASS 42/1/0**・約 132s・Pi3 WARN は運用上スキップ可・[KB-320](../knowledge-base/KB-320-kiosk-part-measurement.md)）／**2026-04-05**（`feat/part-measurement-multi-sheet-parent`・複数記録表・Pi5→Pi4×4 順次・Pi3 除外後・同スクリプト **PASS 42/1/0**・約 **135s**・Pi3 WARN は運用上スキップ可・[KB-320](../knowledge-base/KB-320-kiosk-part-measurement.md)）／**2026-05-30**（検査図面一覧ハブ **`ef78f4dd`**・Pi5 のみデプロイ後・同スクリプト **PASS 42/1/0**・約 **76s**・専用 API 手動/curl は KB-320 参照・Pi4 キオスク目視は未）／**2026-06-02**（検査図面 **PDF プレビュー整合** **`8307c995`** · Pi5 Detach **`20260602-190538-1780`** · 同スクリプト **PASS 41/1/1**・約 **84s** · preview API curl **200/jpeg** · **Pi5 キオスク PDF 目視 OK** · Pi4×4 未 · [deployment §PDF](../archive/deployments/2026-06.md#kiosk-inspection-drawing-pdf-preview-parity-2026-06-02)）
**検証結果**: ☑ 成功（自動） ☐ 失敗（エラー内容: _______________）

**6.6.10 デプロイスクリプト多重起動ロック（`update-all-clients.sh`）**

**確認ポイント**（[deployment.md](./deployment.md)「ロック」、[KB-172](../knowledge-base/infrastructure/ansible-deployment.md#kb-172-デプロイ安定化機能の実装プリフライトロックリソースガードリトライタイムアウト)、[deploy-status-recovery.md](../runbooks/deploy-status-recovery.md)）:

- [ ] 同一 Mac で意図的に 2 本起動したとき、2 本目が **ローカルロック**で停止すること（`logs/.update-all-clients.local.lock`）
- [ ] Pi5 上のロックファイルが JSON 形式で、stale 時のみ除去されること（手動削除は `runPid` 非生存を確認してから Runbook 手順）
- [ ] `./scripts/deploy/verify-phase12-real.sh` が **FAIL 0** で完走すること（FJV が Pi5 から SSH 不可のときは **WARN** になりうる。`deploy-status` が PASS でもジャンプ SSH がタイムアウトする事例あり → [deploy-status-recovery.md](../runbooks/deploy-status-recovery.md) 注記）

**検証日時**: 2026-03-30（`verify-phase12-real.sh` **PASS 35 / WARN 2 / FAIL 0**・Mac / Tailscale。WARN: scheduler ログ件数 0・FJV ジャンプ SSH タイムアウト）
**検証結果**: ☑ 成功（自動・WARN は Runbook 注記どおり解釈） ☐ 失敗（エラー内容: _______________）

**6.6.11 推論基盤フェーズ1（複数プロバイダ・text/vision・要領書オプトイン）**

**確認ポイント**（[ADR-20260402](../decisions/ADR-20260402-inference-foundation-phase1.md)、[KB-313](../knowledge-base/KB-313-kiosk-documents.md)、[KB-319](../knowledge-base/KB-319-photo-loan-vlm-tool-label.md)、[KB-340](../archive/knowledge-base/KB-340-api-ocr-vlm-boundary-refactor-deploy.md)）:

- [ ] Pi5 のみ変更を載せる場合は [deployment.md](./deployment.md) に従い `update-all-clients.sh` + **`--limit raspberrypi5`**（Pi3 はリソース専用手順のみ別途）
- [ ] `./scripts/deploy/verify-phase12-real.sh` が **FAIL 0**（2026-03-30 実測 **PASS 37 / WARN 0 / FAIL 0**・約 95s）
- [ ] 要領書 LLM 要約を本番で **ON** にする場合のみ `KIOSK_DOCUMENT_SUMMARY_INFERENCE_ENABLED=true` と推論プロバイダ設定を確認（OFF のままなら推論ログは出ないことが仕様）
- [ ] （任意）API ログで写真ラベル経路の `component: inference`・`useCase: photo_label` を確認（本文は出ない）
- [ ] （2026-04-11 追記）OCR/VLM **境界整理のみ**（挙動互換）を全台に載せる場合は [KB-340](../archive/knowledge-base/KB-340-api-ocr-vlm-boundary-refactor-deploy.md) の順序（Pi5→Pi4×4→Pi3）と Detach Run ID 例を参照

**検証日時**: 2026-03-30（`verify-phase12-real.sh` **PASS 37 / WARN 0 / FAIL 0**・Mac / Tailscale・Pi5 に `feat/inference-foundation-phase1` 反映後）／**2026-04-11**（`feat/ocr-vlm-boundary-refactor`・**PASS 43 / WARN 0 / FAIL 0**・Pi5→Pi4×4→Pi3 順次・[KB-340](../archive/knowledge-base/KB-340-api-ocr-vlm-boundary-refactor-deploy.md)）
**検証結果**: ☑ 成功（自動） ☐ 失敗（エラー内容: _______________）

**6.6.12 LocalLLM オンデマンド起停（Pi5→Ubuntu HTTP・任意運用）**

> 2026-03〜04 の Ubuntu 時代の確認項目（現行: Ubuntu PC は 2026-04-26 に退役し、LocalLLM は DGX Spark。DGX の確認は [dgx-system-prod-local-llm.md](../runbooks/dgx-system-prod-local-llm.md) を参照）。

**確認ポイント**（[ADR-20260403](../decisions/ADR-20260403-on-demand-local-llm-runtime-control.md)、[local-llm-tailscale-sidecar.md](../runbooks/local-llm-tailscale-sidecar.md)、[KB-318](../knowledge-base/infrastructure/ansible-deployment.md#kb-318-pi5-local-llm-via-docker-env)、[KB-319](../knowledge-base/KB-319-photo-loan-vlm-tool-label.md)）:

- [ ] コード載せ替え後は `./scripts/deploy/verify-phase12-real.sh` が **FAIL 0**（2026-04-01 基準 **PASS 38 / WARN 0 / FAIL 0**・管理 Chat 制御ガードを含む `main` 反映後の目安・約 24〜100s。キオスク群のデプロイ世代により所要時間は変動）。Pi3 はスクリプトが SSH するが、**Pi3 本体へのデプロイ**は deployment ガイドのサイネージ専用手順に従う。
- [ ] 既定 **`LOCAL_LLM_RUNTIME_MODE=always_on`** のままなら制御アダプタは **no-op**（従来の常駐前提で動作）
- [ ] **`on_demand` に切り替える場合**は、Pi5 の `LOCAL_LLM_RUNTIME_CONTROL_*` と Ubuntu の `control-server.mjs`・nginx・ACL を **セットで**確認。推論前後のログ `component: localLlmRuntimeControl`・Ubuntu `nvidia-smi` で起停を確認（Phase12 自動チェックのみではカバーしない）
- [ ] **管理コンソール Chat**: 制御 env 欠落時は **503** / **`LOCAL_LLM_RUNTIME_CONTROL_NOT_CONFIGURED`**（意図的な設定不備エラー）。正しい env は [KB-318](../knowledge-base/infrastructure/ansible-deployment.md#kb-318-pi5-local-llm-via-docker-env)・Runbook「Pi5 API」節。
- [ ] 実働確認では **Pi5→Ubuntu `/start` `/stop` が 200**、**ComfyUI が従来どおり起動・生成でき OOM が出ない**、かつ **アイドル時 `docker compose ps` に `llama-server` が残っていない**ことを確認する

**検証日時**: 2026-03-30（`verify-phase12-real.sh` **PASS 37 / WARN 0 / FAIL 0**・Mac / Tailscale・`feat/on-demand-llm-runtime-control` を Pi5→Pi4×4 順次反映後。続けて `on_demand` 有効化後に Pi5→Ubuntu `/start` `/stop` **200**、ComfyUI 起動・生成 OK、アイドル時 `llama-server` 不在を確認）。**2026-04-01**: `fix/admin-local-llm-chat-on-demand` を `main` マージ後に **PASS 38 / WARN 0 / FAIL 0**。
**検証結果**: ☑ 成功（自動 + 実働） ☐ 失敗（エラー内容: _______________）

**6.6.13 サイネージ: キオスク進捗一覧スロット（`kiosk_progress_overview`）**

**確認ポイント**（[KB-321](../knowledge-base/infrastructure/signage.md#kb-321-キオスク進捗一覧スロットkiosk_progress_overviewのサイネージ表示デプロイ実機検証)、[deployment.md](./deployment.md)）:

- [ ] 管理画面でスケジュールに **`kiosk_progress_overview`** を追加する場合、**`deviceScopeKey` がキオスク表示と一致**していること（必須）。**`seibanPerPage` は 1〜8**（9 以上は cap・4列×2段 JPEG の都合）。
- [ ] `./scripts/deploy/verify-phase12-real.sh` が **FAIL 0**（2026-04-01 基準 **PASS 39 / WARN 0 / FAIL 0**。**secure operator environmentで事前設定した `PI3_SIGNAGE_CLIENT_KEY` → `GET /api/signage/current-image` 200** と **未認証 `POST …/photo-gallery-seed` → 401** を含む）。
- [ ] Pi3 へ載せる変更は [deployment.md](./deployment.md) の標準更新に従い **`--limit raspberrypi3`**・**`--detach`**（確認は `--status RUN_ID`）・**単一起動**（多重 `update-all-clients.sh` 禁止）。
- [ ] （任意・現場）FULL スロット表示時に **ページ送り**・**製番が scheduled のみ**であることの目視。

**検証日時**: 2026-03-31（`verify-phase12-real.sh` **PASS 38 / WARN 0 / FAIL 0**・Mac / Tailscale・`feature/kiosk-progress-overview-two-row-grid` を Pi5→Pi4×4→Pi3 順次反映後）。初回スロット導入時: 2026-04-01（`feature/signage-kiosk-progress-overview`）。**2026-04-01**: スクリプトに `photo-gallery-seed` **401** を追加後の基準は **PASS 39 / WARN 0 / FAIL 0**。
**検証結果**: ☑ 成功（自動） ☐ 失敗（エラー内容: _______________）

**6.6.14 写真持出: 管理コンソール ギャラリー教師登録（`photo-gallery-seed`）**

**確認ポイント**（[KB-319](../knowledge-base/KB-319-photo-loan-vlm-tool-label.md)「`photo-gallery-seed`」節）:

- [ ] 未認証 `POST /api/tools/loans/photo-gallery-seed` が **401** になるか（body 不要・`verify-phase12-real.sh` に含む）
- [ ] （手動）`/admin/photo-gallery-seed` で ADMIN/MANAGER が JPEG を送信し、成功時に **貸出ID** が表示されるか
- [ ] （任意・埋め込み ON 時）API ログまたは DB でギャラリー反映を確認（OFF なら母集団は増えないが **401 回帰**は Phase12 で担保）

**検証コマンド例（401）**:

```bash
curl -sk -o /dev/null -w "%{http_code}\n" -X POST "https://<Pi5>/api/tools/loans/photo-gallery-seed"
```

**検証日時**: 2026-04-01（`verify-phase12-real.sh` **PASS 39 / WARN 0 / FAIL 0**・Mac / Tailscale・`feat/admin-photo-gallery-seed` 本番順次デプロイ後）
**検証結果**: ☑ 成功（自動） ☐ 失敗（エラー内容: _______________）

**手動（本番・運用者）**:

- [x] `/admin/photo-gallery-seed` で JPEG 送信・成功時 **貸出ID** 表示（2026-04-01・教師ラベル例「ロックナット締付工具」）
- [x] **類似候補なし**表示は、埋め込み無効等で **登録不成功と誤認しない**（[KB-319](../knowledge-base/KB-319-photo-loan-vlm-tool-label.md)「実機確認（運用者）」節）

**6.6.15 サイネージ: 管理コンソール スケジュール一覧（無効レコード再編集・management API）**

**確認ポイント**（[KB-322](../knowledge-base/infrastructure/signage.md#kb-322-管理コンソール-サイネージスケジュール一覧無効レコードの再編集api分離)）:

- [x] （自動）`verify-phase12-real.sh` が **PASS**（回帰・既存 Phase12 観点・2026-04-01）
- [x] `GET /api/signage/schedules`（キオスク。2026-11-08 から登録済み端末のキーかログインが必要）が **有効のみ** を返す（無効は一覧に出ない）（設計＋統合テストで担保）
- [x] 認証付き `GET /api/signage/schedules/management` が **ADMIN/MANAGER** で無効含む一覧に利用できる（管理 UI `/admin/signage-schedules`）（設計＋統合テストで担保・手動の再編集フローは運用で随時）

**デプロイ実績（本変更）**: Pi5 のみ `scripts/update-all-clients.sh --limit raspberrypi5`、Detach Run **`20260401-134910-13950`**（`PLAY RECAP failed=0`）

**検証日時**: 2026-04-01（`verify-phase12-real.sh` **PASS 39 / WARN 0 / FAIL 0**・Mac / Tailscale・`feat/signage-schedules-admin-list` 本番反映後）
**検証結果**: ☑ 成功（自動） ☐ 失敗（エラー内容: _______________）

**6.6.16 生産日程API 補助予定フィールド（部品納期個数連携）**

**確認ポイント**（[KB-297](../knowledge-base/KB-297-kiosk-due-management-workflow.md#部品納期個数csvの補助反映2026-04-01)）:

- [ ] **API契約**: `GET /api/kiosk/production-schedule?pageSize=5`（`x-client-key` 必須）のJSONに **`"plannedQuantity"`** が含まれる（`plannedStartDate` / `plannedEndDate` も同系。補助未照合時は `null` 想定）。
- [ ] **実機回帰基準**: `./scripts/deploy/verify-phase12-real.sh` は **`plannedQuantity` grep** を含み、**PASS 41 / WARN 0 / FAIL 0** が完了ライン（2026-04-03 時点の項目数基準。40 項目は 2026-04-01 当初、`photo-label-reviews` スモーク追加で 41 へ増加）。
- [ ] **手動アップロードと Gmail の整合**: 補助用 `CsvDashboard` へ **`POST /api/csv-dashboards/:id/upload`** した直後も `ProductionScheduleOrderSupplement` 同期が走ること（旧: Gmail のみ）。正本: [KB-326](../knowledge-base/KB-326-manual-upload-order-supplement-sync.md)。
- [ ] **Gmail 補助同期の Prisma エラー（運用・開発）**: `Transaction not found` 等の場合は原因切り分け・修正後の反映手順の正本を [KB-324](../knowledge-base/KB-324-gmail-order-supplement-prisma-transaction.md) で確認（2026-04-02 本番5台反映: ブランチ `fix/order-supplement-sync-transaction`）。

**検証日時**: 2026-04-01（`verify-phase12-real.sh` **PASS 40 / WARN 0 / FAIL 0**・補助 `plannedQuantity` grep 追加後）／**2026-04-03**（`fix/manual-upload-order-supplement-post-ingest`・Pi5 のみ反映後、同スクリプト **PASS 41 / WARN 0 / FAIL 0**）
**検証結果**: ☑ 成功（自動） ☐ 失敗（エラー内容: _______________）

**6.6.17 納期詳細 API effectiveDueDate（部品納期個数フォールバック表示）**

- [ ] **API契約**: `GET /api/kiosk/production-schedule/due-management/triage` で **製番が1件以上**ある前提で、先頭 `fseiban` を取り、`GET /api/kiosk/production-schedule/due-management/seiban/<fseiban>`（**`x-client-key` 必須**）の JSON に **`effectiveDueDate`** と **`effectiveDueDateSource`**（`manual` | `csv` | `null` いずれか）が含まれる。
- [ ] **運用メモ**: Phase12 自動化は **41 項目基準**（2026-04-03 時点。旧 40 は `photo-label-reviews` スモーク追加前）。本項は手動スモーク中心。**参照**: [KB-297 の当該節](../knowledge-base/KB-297-kiosk-due-management-workflow.md#表示用納期-effectiveduedate計画列-ui2026-04-01)。
- [ ] **現場目視（任意）**: キオスク生産スケジュール／手動順番で **指示数・着手日**列が出ること、**手動納期のみ**強調されること（CSV フォールバック日付だけのときは強調されない想定）。
- [ ] **補助CSVの Gmail 取込（本番・任意）**: `CsvDashboard`（件名パターン・列定義）と `config/backup.json` の `csvImports`（`provider: gmail`, `targets[].type: csvDashboards`）が整合していること。ブラウザで無理な場合は [csv-import-export.md の production runbook](./csv-import-export.md#production-runbook-gmail-csv-dashboard-import-via-ssh-and-api) を参照（**手動 run は JSON `{}`**、**Prisma/JWT は api コンテナ内**）。

**検証日時**: 2026-04-01（`verify-phase12-real.sh` **PASS 40 / WARN 0 / FAIL 0**）
**検証結果**: ☑ 成功（自動） ☐ 失敗（エラー内容: _______________）

**6.6.18 キオスク リーダー順位ボード（行完了・順位ドロップダウン・完了フィルタ・機種名フォールバック）**

**確認ポイント**（[KB-297 §行アクション](../knowledge-base/KB-297-kiosk-due-management-workflow.md#行アクション機種名フォールバック2026-04-02)・[§順位変更キャッシュ高速化](../knowledge-base/KB-297-kiosk-due-management-workflow.md#順位変更キャッシュ高速化leaderboardfastpath2026-04-02)・[§UX polish（leader order board）](../knowledge-base/KB-297-kiosk-due-management-workflow.md#ux-polish-leader-order-board-2026-04-02)）:

- [ ] **回帰（自動）**: `./scripts/deploy/verify-phase12-real.sh` が **PASS 40 / WARN 0 / FAIL 0**（2026-04-02 時点の項目数基準・Tailscale 到達前提）。
- [ ] **回帰（任意・Mac・Postgres 起動）**: `pnpm test:postgres:start` の後 `DATABASE_URL=postgresql://postgres:postgres@localhost:5432/borrow_return pnpm --filter @raspi-system/api exec prisma migrate deploy` を済ませ、`pnpm --filter @raspi-system/api test -- kiosk-production-schedule.integration.test.ts -t "leaderboard-board continue profile logs"` が成功すること（**continue 完了後の `rows` が単一 GET `leaderboard-board` と id・total 一致**を含む・[KB-369](../knowledge-base/KB-369-leader-order-board-api-internal-latency.md)）。併せて各 `continue` で **`deltaRows` が配列として存在する**こと（任意・[KB-374](../knowledge-base/KB-374-leaderboard-board-continue-cursor-contract.md#dual-payload-deltarows-2026-05-18)）。
- [x] **表示安定化（2026-05-19・Pi5→Pi4×4 本番反映済）**: 順位ボード表示後 **2 分以上**待機し、行が **一時的に消えて戻る**挙動がないこと（**現場: 表示正常**）。Network で **追補完了後の refetch** でも **`leaderboard-board/continue` が不要に連打されない**こと（[deployment §表示安定化](../archive/deployments/2026-05.md#kiosk-leaderboard-display-stability-refetch-2026-05-19)）。
- [x] **pageSize 80 第1弾（2026-05-19・Pi5+Pi4 全5台反映済）**: 全行揃うまでの体感が従来より短いこと（**現場: 体感速度維持**）。Network で **`leaderboard-board/continue` 回数が減る**こと。行 ID/件数が単発 GET と矛盾しないこと（[deployment §pageSize 80](../archive/deployments/2026-05.md#kiosk-leaderboard-pagesize-80-phase1-2026-05-19)）。
- [ ] **手動（任意・実機/VNC）**: `/kiosk/production-schedule/leader-order-board` で **左ペイン「両方/未完/完了」**、子行の **✓ 完了切替**、**順位 `-`〜10**（`-` で納期ベース自動並びへ）、**機種名**（MH/SH で空だった行が進捗履歴で補完されうること）を目視。
- [ ] **手動（任意・Pi4 推奨）**: **資源内順位**変更直後、**数秒待たずに** UI の並び・ドロップダウンが追従すること（**`leaderBoardFastPath`**・大規模一覧の full refetch 省略）。別台キオスクとの占有表示差は **最大ポーリング間隔**まで起こりうる（KB-297 トラブルシュート）。
- [ ] **手動（任意・UX polish）**: 子行で **FSEIBAN 右横に「◯個」**・**機種名が他画面同様の半角大文字**に見えること。**上端ヘッダー・左ドロワー**および（比較対象あれば）**手動順番下ペイン等のホバー開閉**が従来より素早いこと。[KB-297 §UX polish（leader order board）](../knowledge-base/KB-297-kiosk-due-management-workflow.md#ux-polish-leader-order-board-2026-04-02)。

**検証日時**: 2026-04-02（`verify-phase12-real.sh` **PASS 40 / WARN 0 / FAIL 0**・`feat/kiosk-leader-order-board-ux-polish` 本番反映後・自動回帰済み）
**検証結果**: ☑ 成功（自動） ☐ 失敗（エラー内容: _______________）

**追補（2026-05-19 · `feat/leaderboard-continue-delta-safe` 本番5台）**

**検証日時**: 2026-05-19（`verify-phase12-real.sh` **PASS 43 / WARN 0 / FAIL 0**·`deploy-status` Pi4×4 **PASS**·`status-agent` Pi4×4 **PASS**·現場順位ボード **表示正常・体感速度維持**）
**検証結果**: ☑ 成功（自動+現場） ☐ 失敗（エラー内容: _______________）
**参照**: [KB-374 §Production 2026-05-19](../knowledge-base/KB-374-leaderboard-board-continue-cursor-contract.md#production-deploy--verification2026-05-19--featleaderboard-continue-delta-safe)

**6.6.19 キオスク リーダー順位ボード（製番検索・納期アシスト詳細・左2段スタック）**

**確認ポイント**（[KB-297](../knowledge-base/KB-297-kiosk-due-management-workflow.md)・「順位ボード 納期アシスト UI（左2段スタック…）」追補節）:

- [ ] **回帰（自動）**: `./scripts/deploy/verify-phase12-real.sh` が **PASS 40 / WARN 0 / FAIL 0**（本変更は項目数を増やさない）。
- [ ] **手動（任意・Pi4 / VNC）**: `/kiosk/production-schedule/leader-order-board` で左ドロワー **製番検索**→確定後、**操作パネルの右隣（第2シート）**に部品表・**製番全体納期**・**処理区分別納期**が現れ、**日付モーダルで選んだあとも第2シートが開いたまま**であること（カレンダーがシートの下に隠れないこと）。**Escape** で詳細のみ閉じること。**履歴**チップの追加・選択・削除が既存生産スケジュールと同趣旨で動くこと。
- [ ] **トラブルシュート**: 検索確定しても動かない → 検索履歴 API / `x-client-key` / コンソールを確認（mutation 失敗時は選択を変えない仕様）。カレンダーがシート下／詳細が勝手に閉じる → **`overlayZIndex`**・左 **外枠 hover + `keepOpen`**・Pi5 Web 再ビルド未反映を疑う。[KB-297](../knowledge-base/KB-297-kiosk-due-management-workflow.md) 納期アシスト各節の TS 参照。

**検証日時**: 2026-04-02（`verify-phase12-real.sh` **PASS 40 / WARN 0 / FAIL 0**・`feat/leaderboard-due-assist-left-stack` 本番5台反映後・Mac / Tailscale・自動回帰 **約 60s**）
**検証結果**: ☑ 成功（自動） ☐ 失敗（エラー内容: _______________）

**6.6.20 キオスク リーダー順位ボード（共有 search-state・子行備考・機種名一括 POST）** — **2026-04-17**: 製番補完テーブル・`ingestRunId` 同期を含む変更を本番5台反映後、`./scripts/deploy/verify-phase12-real.sh` **PASS 43 / WARN 0 / FAIL 0**（約 29s）。正本: [KB-350](../knowledge-base/KB-350-seiban-machine-name-supplement-fhinmei-mh-sh.md)。

**確認ポイント**（[KB-297](../knowledge-base/KB-297-kiosk-due-management-workflow.md)・「順位ボード 共有登録製番・子行備考・機種名一括解決（2026-04-02）」節）:

- [ ] **回帰（自動）**: `./scripts/deploy/verify-phase12-real.sh` が **PASS 43 / WARN 0 / FAIL 0**（2026-04-17 時点の項目数。**項目数は従来どおり増分のみ**。新 API はスクリプトの個別 grep 対象外だが Pi5 反映後の総合チェックに含まれる）。
- [ ] **手動（任意・Pi4 / VNC）**: 順位ボード左の **登録製番チップ**が、生産スケジュール本体の **共有履歴**と一致すること。**子行鉛筆**（空＝グレー・有り＝アンバー）で備考の編集・保存ができること。
- [ ] **手動（任意・curl）**: `POST …/kiosk/production-schedule/seiban-machine-names` に **`x-client-key`** と `{"fseibans":["…"]}` で **200**・`machineNames` オブジェクト（**最大 100 製番**・重複除去・trim）。

**検証日時**: 2026-04-02（`verify-phase12-real.sh` **PASS 40 / WARN 0 / FAIL 0**・`feat/kiosk-leader-board-shared-history-notes-machine-names` 本番5台反映後・Mac / Tailscale・約 **54s**）
**検証日時（追記）**: 2026-04-17（**PASS 43 / WARN 0 / FAIL 0**・`feat/seiban-machine-name-supplement-gmail`・製番補完・ingestRunId 同期を含む・約 **29s**）
**検証結果**: ☑ 成功（自動） ☐ 失敗（エラー内容: _______________）

**6.6.21 キオスク リーダー順位ボード（子行レイアウト・製番優先・左ホーバー登録製番パネル）**

**確認ポイント**（[KB-297 §child row layout](../knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-child-row-layout--registered-seiban-panel-2026-04-02)）:

- [ ] **回帰（自動）**: `./scripts/deploy/verify-phase12-real.sh` が **PASS 40 / WARN 0 / FAIL 0**（**項目数は増えない**。API 契約変更なし）。
- [ ] **手動（任意・Pi4 / VNC）**: `/kiosk/production-schedule/leader-order-board` で子行が **上段＝完了・順位・工順（`fkojun`）・納期・備考**、**中段＝製番を含む機種・品目行**、**下段＝品名のみ**になっていること。**製造 order 相当の `productNo` は子行に出ない**こと。左ホーバーで **登録済み製番チップ一覧**が **パネル下方の余白まで使え**、極端に早い内部スクロールだけが主因でないこと。
- [ ] **トラブルシュート**: 表示が旧仕様のまま → **Pi5 Web** 未更新・**対象 Pi4 未デプロイ**・キャッシュ。`deploy-status` と Phase12、`KB-297` の **バンドル確認**を参照。

**検証日時**: 2026-04-03（`verify-phase12-real.sh` **PASS 40 / WARN 0 / FAIL 0**・`feat/leaderboard-card-and-hover-layout` を **Pi5 → Pi4×4** のみ順次反映後・Mac / Tailscale・約 **25s**）
**検証結果**: ☑ 成功（自動） ☐ 失敗（エラー内容: _______________）

**6.6.22 サイネージ: 貸出グリッド HTML（Playwright 経路の内部リファクタ・トークン分離）**

**確認ポイント**（[KB-327](../knowledge-base/infrastructure/signage.md#kb-327-貸出グリッド-playwright--signage_loan_grid_engine-とデプロイ環境のずれ) 追記・[KB-325](../knowledge-base/infrastructure/signage.md#kb-325-split-compact24-loan-cards-pi5-git)）:

- [ ] **回帰（自動）**: `./scripts/deploy/verify-phase12-real.sh` が **PASS 41 / WARN 0 / FAIL 0**（**項目数は増えない**。`GET /api/signage/current-image` + Pi3 `x-client-key` 等の既存スモークで HTML 経路の回帰を含む）。
- [ ] **仕様**: **`SIGNAGE_LOAN_GRID_ENGINE`・splitCompact24 契約は不変**。変更は `loan-grid-document` の組み立てと `loan-card-chrome` / `grid-card-html-tokens` への整理のみ。
- [ ] **トラブルシュート**: JPEG が意図と違う → まず **KB-327**（コンテナ env・`playwright_html`）。デプロイが Mac 側で止まる → **未追跡ファイル**と `ensure_local_repo_ready_for_deploy`（[deployment.md](./deployment.md)・stash）。

**検証日時**: 2026-04-03（上記スクリプト **PASS 41 / WARN 0 / FAIL 0**・`main` に `refactor(api): extract loan grid HTML chrome and layout tokens` 反映後、inventory 6 台を `--limit` 順次・`--foreground` でデプロイ済み・Mac / Tailscale・約 **59s**）
**検証結果**: ☑ 成功（自動） ☐ 失敗（エラー内容: _______________）

<a id="kiosk-leaderboard-order-assignment-auto-release-verification-2026-05-20"></a>**6.6.24 キオスク リーダー順位ボード（資源内順位割当 A+α 自動解放）**

**確認ポイント**（[KB-297 §A+α](../knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-order-assignment-auto-release-a-alpha-2026-05-20)·[deployment §A+α](../archive/deployments/2026-05.md#kiosk-leaderboard-order-assignment-auto-release-a-alpha-2026-05-20)）:

- [ ] **回帰（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（2026-05-20 本番反映後 **約 76–88s**）。
- [ ] **Pi5 API ref**: `/opt/RaspberryPiSystem_002` が **`643e4f4b` 以降**（またはマージ後 `main` HEAD）。
- [ ] **飛び番（デプロイ直後）**: **次回 FKOJUNST / 本体 CSV 同期前**は **幽霊割当が残り得る**（仕様どおり）。同期後に **080/060 等が選べる**か確認。
- [ ] **順位消失（意図確認）**: **実効完了**または **一覧非可視**行の順位が **解放**されること。**完了フィルタ「両方」**で行の有無と整合。
- [ ] **API ログ（任意）**: `[ProductionScheduleOrderAssignmentReconciliation] stale order assignments released`（`scanned` / `released`）。

**トラブルシュート**: 反映直後も飛び番 → 同期未実行・Pi5 ref 確認。CI 失敗（reconcile DI）→ **`643e4f4b`** 参照。

<a id="kiosk-leaderboard-seiban-accent-24-verification-2026-05-20"></a>**6.6.23 キオスク リーダー順位ボード（製番左縁アクセント 24 色）**

**（2026-05-22 以降）**: 全件表示の左縁着色は **撤回**。**現行チェックは [§6.6.28](#kiosk-leaderboard-seiban-accent-no-color-all-items-verification-2026-05-22) を正**とする。本節は **2026-05-20〜2026-05-21 の履歴**。

**確認ポイント**（[KB-297 §24色](../knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-seiban-accent-palette-24-2026-05-20)·[deployment §2026-05-20](../archive/deployments/2026-05.md#kiosk-leaderboard-seiban-accent-palette-24-2026-05-20)）:

- [ ] **回帰（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（2026-05-20 本番反映後 **約 31s**）。
- [ ] **全件表示（OR フィルタ OFF）**: 異なる製番の行で **左縁色の種類が 8 色時代より増えている**こと（被りは残り得る）。**同一製番**は **資源 CD スロット横断で同色**。
- [ ] **登録製番 OR フィルタ ON（~5 件）**: **1 番目〜5 番目の色が 24 色導入前と同じ**（先頭 8 色パレット固定）。同一製番のスロット横断同色を確認。
- [ ] **強制リロード**: 反映直後は **キオスク強制リロード**（§6.6.4）後に目視。Pi5 **`web`** が **`f8c1f6d2` 以降**であること。

**トラブルシュート**: 左縁が 8 色のまま → Pi5 ref / `web` 再ビルド・強制リロード。OR フィルタ 1〜5 色目が変わった → 先頭 8 色不変のはず（ref 確認）。

**検証日時**: 2026-05-20（自動 **43/0/0**·Pi5→Pi4×4 **`--limit` 順次**·Detach **`20260520-141147-19965`** ほか 4 本·**Pi3 除外**）
**検証結果**: ☑ 成功（自動） ☐ 成功（現場目視） ☐ 失敗（エラー内容: _______________）

<a id="kiosk-leaderboard-labor-toggle-display-recovery-2026-06-24"></a>**6.6.31 キオスク リーダー順位ボード（`+人` 人工数表示回復・8H/10H 切替・表示速度維持）**

**現仕様の読み方**: 最終受理状態は `5171e44e` 系の復旧後。`f978c15e` は却下済み Gantt 回帰の履歴であり、現在値と履歴語の整理は [KB-392](../knowledge-base/KB-392-kiosk-leaderboard-spec-source-of-truth.md) を参照。

**確認ポイント**（[Plan: `+人`](../plans/kiosk-leaderboard-labor-minutes-toggle.md#display-recovery-after-performance-fixes-2026-06-24)·[Performance recovery](../plans/leaderboard-defer-totals-performance-recovery.md#cursor-handoff-web-display-stability-and-refresh-cadence2026-06-23-current)·[KB-369](../knowledge-base/KB-369-leader-order-board-api-internal-latency.md)）:

- [ ] **強制リロード**: 反映直後はキオスクを強制リロード（§6.6.4）。旧 SPA は `+人` 押下時に行数は維持しても人工数メタデータが古いまま残る可能性がある。
- [ ] **初回表示速度**: fresh shell 到着後に行操作できること。背景 append / decorations / labor refresh だけで 「一覧を更新中です。」 が出続けないこと。
- [ ] **`+人` OFF**: 通常表示は `machineRequiredMinutes` 基準。速度改善のため、machine-only shell は `includeLabor=false` / `laborRequiredMinutes=0` でよい。
- [ ] **`8H/10H` ボタン位置**: 各資源カードヘッダーで `8H` または `10H` ボタンが `+人` の左隣に表示されること。
- [ ] **`8H/10H` 切替**: 押すたびに表示が `8H` ↔ `10H` へ切り替わり、端末ローカル保存されること（別スロットには波及しない）。
- [ ] **Gantt capacity**: ガント ON で `8H` は `capacityMinutes=480`、`10H` は `capacityMinutes=600` として、行順の累積工数が容量に達する位置を左の縦バーで示すこと。
- [ ] **縦バー表示**: 容量帯ごとに色付き/透明を交互表示し、8H/10H を超えるスロットでは容量帯と端数帯がカード内の累積位置に出ること。総工数でルーラー全体やスクロール高さを伸ばさないこと。
- [ ] **`+人` ON**: 人工数がある行で minute label が `machineRequiredMinutes + laborRequiredMinutes` に変わり、Gantt の 8H/10H 到達位置・端数帯が labor-inclusive 分数に従って変わること。表示速度維持のため、行カード高さ・仮想リスト見積は現行の圧縮/最小高を維持する。
- [ ] **行維持**: `+人` 押下直後、append 済みの長い表示が短い shell/partial append へ collapse しないこと。
- [ ] **metadata overlay/retention**: fresh labor 取得が部分完了の間、返ってきた行から順に人工数が反映され、未取得行は旧表示を維持すること。`includeLabor=true` で一度返った人工数 metadata は同一表示スコープ内で保持され、`includeLabor=false` の machine-only `0` で消えないこと。continue 完了後は全対象行が fresh な人工数になること。

**検証日時**: 2026-06-24（最終受理 commit **`5171e44e`** · all-host deploy **`20260624-175322-20365`** · Phase12 **PASS 43 / WARN 0 / FAIL 0**）
**検証結果**: `a882ac81` で累積境界 Gantt へ復旧、`cca420ac` で人工数 metadata overlay を保持、`5171e44e` で同期表示 layout を安定化。`f978c15e` の deploy/CI/Phase12 成功は却下済み履歴として扱う。

<a id="kiosk-leaderboard-card-row-emphasis-layout-verification-2026-06-05"></a>**6.6.30 キオスク リーダー順位ボード（資源カード行 — 強調レイアウト）**

**確認ポイント**（[KB-297 §カード行強調](../knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-card-row-emphasis-layout-2026-06-05)·[deployment §2026-06-05](../archive/deployments/2026-06.md#kiosk-leaderboard-card-row-emphasis-layout-2026-06-05)）:

- [ ] **回帰（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（2026-06-05 全台反映後 **約 25–29s**）。
- [ ] **納期**: 従来より **大きく**（**20px 相当**）表示されること。
- [ ] **品名・製番・機種名**: **16.5px 相当**で読みやすいこと。
- [ ] **製番**: **品名の右側**に表示（クラスタ行左端ではない）。
- [ ] **クラスタ行**: **品目コード + 個数**のみ（製番は含まない）。
- [ ] **2 列幅**: 顧客名/製番が **無い行**は **全幅** · **ある行**は左右 **約 50% 分割**（不要な truncate なし）。
- [ ] **品名ホバー全文**: 製番ありで **長い品名が truncate** される行で、**マウスオーバー**により **`title` で全文**が確認できること（Web のみ · タッチ/キーボードは対象外）。
- [ ] **カード外寸**: 資源カード全体のサイズが **従来と同じ**こと。
- [ ] **強制リロード**: 反映直後は **キオスク強制リロード**（§6.6.4）。Pi5 **`web`** が **`05ae1a70` 以降**（または `main` マージ後 HEAD）であること。

**トラブルシュート**: 旧フォント → Pi5 ref / Pi4 未リロード。製番がクラスタ左 → 旧 bundle。品名だけ半幅 → `pairLeftColumnClass` 未適用版。長い品名でホバー全文が出ない → 未デプロイ bundle / 強制リロード（§6.6.4）。

**検証日時**: 2026-06-18（自動 **43/0/0**·**Pi5+Pi4×4**·Pi5 バンドル `title:N.partNameLine` 確認）
**検証結果**: ☑ 成功（自動） ☐ 成功（現場目視·ホバー全文） ☐ 失敗（エラー内容: _______________）

<a id="kiosk-leaderboard-completion-decoration-resync-verification-2026-06-01"></a>**6.6.29 キオスク リーダー順位ボード（完了後フッタ工程チップ装飾の再同期）**

**確認ポイント**（[KB-375 §2026-06-01](../knowledge-base/KB-375-kiosk-leaderboard-completion-integrity.md#production-2026-06-01-completion-decoration-resync)·[KB-374 §装飾 stale](../knowledge-base/KB-374-leaderboard-board-continue-cursor-contract.md#完了後フッタ工程チップ装飾の再同期2026-06-01--fixkiosk-leaderboard-completion-decoration-resync)·[deployment §2026-06-01](../archive/deployments/2026-06.md#kiosk-leaderboard-completion-decoration-resync-2026-06-01)）:

- [ ] **回帰（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（2026-06-01 本番反映後 **約 63s**）。
- [ ] **手動 ✓ 直後**: 順位ボードで行 **完了** → **行本体のグレーアウト**と **行下フッタの資源CD工程チップ**が **同時に完了表示**（チップだけ未完が残らない）。
- [ ] **Network（任意）**: 完了操作後 **`leaderboard-decorations` POST** が走ること。同一 **partKey**（製番×品番×部品）の複数表示行がある場合、**代表 row 1 件/partKey** 程度に抑えられていること（全行一括 POST しない）。
- [ ] **他工程完了の追従**: 同一 part の **別工程**を別端末等で完了 → 通常 board refetch / shell 再取得後にフッタチップが整合すること。現行 freshness は **300秒**（[KB-392](../knowledge-base/KB-392-kiosk-leaderboard-spec-source-of-truth.md)）；[KB-374 Phase 2](../knowledge-base/KB-374-leaderboard-board-continue-cursor-contract.md#端末キャッシュ-phase-2-改訂120s-同期swr-操作ロック2026-05-20--featkiosk-leaderboard-cache-120s-swr-lock) の **120s** は当時の履歴値。
- [ ] **強制リロード**: 反映直後は **キオスク強制リロード**（§6.6.4）。Pi5 **`web`** が **`fe31aa99` 以降**（または `main` マージ後 HEAD）であること。

**トラブルシュート**: チップだけ未完 → Pi5 ref / 強制リロード / 旧 bundle（装飾後取りのみ）。POST が行数分 → 代表行/partKey 未適用。

**検証日時**: 2026-06-01（自動 **43/0/0**·**`raspberrypi5` のみ**·Detach **`20260601-210522-21919`**·**Pi3/Pi4 除外**）
**検証結果**: ☑ 成功（自動） ☐ 成功（現場目視） ☐ 失敗（エラー内容: _______________）

<a id="kiosk-leaderboard-seiban-accent-no-color-all-items-verification-2026-05-22"></a>**6.6.28 キオスク リーダー順位ボード（製番左縁 — 全件無色・OR フィルタ時のみ色分け）**

**確認ポイント**（[KB-297 §全件無色](../knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-seiban-accent-no-color-all-items-2026-05-22)·[deployment §2026-05-22 全件無色](../archive/deployments/2026-05.md#kiosk-leaderboard-seiban-accent-no-color-all-items-2026-05-22)）:

- [ ] **回帰（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（2026-05-22 本番反映後 **約 139s**）。
- [ ] **全件表示（OR フィルタ OFF · `OR検索: なし`）**: **すべての行に左縁色が付いていない**こと（`px-2` の均一 padding·`border-l-*` なし）。**製番テキスト行（クラスタ行）は従来どおり表示**。
- [ ] **登録製番 OR フィルタ ON（チップ emerald · 1〜~5 件）**: **1 番目〜N 番目の色が [§24色](#kiosk-leaderboard-seiban-accent-24-verification-2026-05-20) 導入前と同じ**（先頭 8 色固定）。**同一製番**は **資源 CD スロット横断で同色**。
- [ ] **フィルタ OFF → ON → OFF**: チップ押下で **即色付き**·**「製番OR検索を全解除」**で **即無色**（完走済み board のクライアント OR フィルタ·再 fetch 待ちなし）。
- [ ] **強制リロード**: 反映直後は **キオスク強制リロード**（§6.6.4）後に目視。Pi5 **`web`** が **`44777ac7` 以降**（またはマージ後 `main` HEAD）であること。
- [ ] **サイネージ（任意·方針 A）**: **`kiosk_leader_order_cards`** JPEG は **左縁 24 色ハッシュのまま**（キオスク全件無色と **一致しないのが仕様**）。

**トラブルシュート**: 全件表示で色が付く → 旧 SPA / Pi5 `web` 未更新 / 強制リロード。OR ON なのに無色 → チップ未押下·製番空。サイネージだけ色あり → **仕様**（方針 A）。

**検証日時**: 2026-05-22（自動 **43/0/0**·Pi5→Pi4×4 **`--limit` 順次**·Detach **`20260522-211412-3634`** ほか 4 本·**Pi3 除外**）
**検証結果**: ☑ 成功（自動） ☐ 成功（現場目視） ☐ 失敗（エラー内容: _______________）

<a id="kiosk-leaderboard-slot-auto-rank-verification-2026-05-22"></a>**6.6.25 キオスク リーダー順位ボード（資源CDスロット「順位」ボタン・製番順評価 ON 時）**

**確認ポイント**（[KB-297 §スロット順位](../knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-slot-auto-rank-2026-05-22)·[deployment §2026-05-22](../archive/deployments/2026-05.md#kiosk-leaderboard-slot-auto-rank-2026-05-22)）:

- [ ] **回帰（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（2026-05-22 本番反映後 **約 74s**）。
- [ ] **表示条件**: **製番順評価 ON** のときのみ、各 **資源CDカードタイトル右端**に **「順位」** が出る。**OFF** では非表示。
- [ ] **一括付与**: 未完・**順位未設定**行が複数あるスロットで押下 → **表示順の上から最大 5 行**に **`order-usage` 空き番を昇順**付与（例: 1,2 済 → 3,4,5…）。**既存順位行は変更されない**。
- [ ] **無効条件**: **`listIncomplete` ON** 時はボタン **disabled**。空き番 0 / 対象 0 / 実行中も disabled。
- [ ] **共存**: 押下後も **行ごとの順位ドロップダウン**で個別変更できる。
- [ ] **強制リロード**: 反映直後は **キオスク強制リロード**（§6.6.4）。Pi5 **`web`** が **`b74c54a9` 以降**（または **`main` マージ後 HEAD**）。

**トラブルシュート**: ボタンが出ない → 製番順評価 OFF / Pi5 ref / 強制リロード。付与されない → `listIncomplete`·空き番なし·全行順位済み。飛び番 → [KB-297 §A+α](../knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-order-assignment-auto-release-a-alpha-2026-05-20)（幽霊割当）。

**検証日時**: 2026-05-22（自動 **43/0/0**·**`raspberrypi5` のみ**·Detach **`20260522-183756-28111`**·**Pi3 除外**）
**検証結果**: ☑ 成功（自動） ☐ 成功（現場目視） ☐ 失敗（エラー内容: _______________）

<a id="kiosk-leaderboard-manual-order-row-highlight-verification-2026-05-22"></a>**6.6.26 キオスク リーダー順位ボード（手動順位 — サイネージ SVG 行背景 / キオスク履歴）**

**確認ポイント**（[KB-297 §手動順位行](../knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-manual-order-row-highlight-2026-05-22)·[KB-335 §手動順位行](../knowledge-base/infrastructure/signage.md#kb-335-キオスク順位ボード資源cdカードkiosk_leader_order_cardsサイネージ-jpeg)）:

- [ ] **サイネージ（手動）**: `kiosk_leader_order_cards` で **順位付き未完行**の行ブロック背景 **`rgba(71, 85, 105, 0.82)` 相当**（Pi5 **`api`**·`3acf4c5a` 以降）。
- [ ] **キオスク（履歴・行背景案）**: **`949eea9c` 以降は行背景ハイライトなし** — 現行確認は **§6.6.27** を正とする。

<a id="kiosk-leaderboard-row-order-rank-picker-verification-2026-05-22"></a>**6.6.27 キオスク リーダー順位ボード（行内順位ピッカー · 製番順位 UI 統一）**

**確認ポイント**（[KB-297 §行内順位ピッカー](../knowledge-base/KB-297-kiosk-due-management-workflow.md#leader-order-board-row-order-rank-picker-2026-05-22)·[deployment §行内順位](../archive/deployments/2026-05.md#kiosk-leaderboard-row-order-rank-picker-2026-05-22)）:

- [x] **回帰（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（2026-05-22·Detach **`20260522-204821-6687`**·約 **116s**）。
- [x] **UI 種別**: 行内順位は **`<select>` ではなく** タップで **縦リスト Portal**（製番順位ピッカーと同系）。
- [x] **行背景**: 順位付き行も **未設定行と同じ暗背景**（`bg-slate-800/80`）。**行全体が明るくならない**。
- [x] **アンカー（順位 1–10）**: **黄色縁 + 黄色数字（`text-sm`）**。寸法 **`h-7 w-14`**（カードレイアウト不変）。
- [x] **アンカー（「-」）**: 白枠·白文字·11px。
- [x] **完了行**: disabled·ハイライトなし。
- [x] **「-」選択**: 順位解除後、アンカーが **白表示に戻る**。
- [x] **強制リロード**: 反映後 §6.6.4 実施（Pi5 **`web`** **`949eea9c` 以降**）。

**トラブルシュート**: 旧 `<select>` → ref / 強制リロード。行全体が明るい → 旧 **`3acf4c5a`/`f976bdd8`**。サイネージと見え方が違う → **仕様**（§6.6.26 参照）。

**検証日時**: 2026-05-22（自動 **43/0/0**·Detach **`20260522-204821-6687`**·**Pi5 のみ**）
**検証結果**: ☑ 成功（自動） ☑ 成功（現場目視） ☐ 失敗（エラー内容: _______________）

**6.6.26（旧チェックリスト · アーカイブ）**

**確認ポイント**（旧·行背景案 — キオスク **`949eea9c` 以降は不適用**）:

- [ ] **回帰（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（2026-05-22 本番反映後 **約 96s**·**サイネージ `current-image` 含む**）。
- [ ] **キオスク（手動）**: 順位 **1–10 付与済みの未完行**のみ **slate-600 系の行背景**。**順位未設定行**は従来の暗背景。**完了行**は **薄灰 + grayscale のみ**（ハイライトなし）。
- [ ] **共存**: スロット **「順位」ボタン**（§6.6.25）や **行ドロップダウン**で付与した行も **同じハイライト**。
- [ ] **サイネージ（手動）**: `kiosk_leader_order_cards` スロットで **順位付き未完行**の行ブロック背景がキオスクと **同趣旨**（Pi5 **`api`** 更新後·`slideIntervalSeconds` 待ち）。
- [ ] **強制リロード**: 反映直後は **キオスク強制リロード**（§6.6.4）。Pi5 **`web`/`api`** が **`3acf4c5a` 以降**（または **`main` マージ後 HEAD**）。

**トラブルシュート**: キオスクのみ → Pi5 **`web`** ref / 強制リロード。サイネージのみ → Pi5 **`api`** 未更新（**Pi3 デプロイでは直らない**）。完了行まで明るい → **`isCompleted`** / 旧 ref。

**検証日時**: 2026-05-22（自動 **43/0/0**·**`raspberrypi5` のみ**·Detach **`20260522-192111-31816`**·**Pi3 除外**）
**検証結果**: ☑ 成功（自動） ☐ 成功（現場目視） ☐ 失敗（エラー内容: _______________）

#### 6.7 既存データとの互換性確認

**6.7.1 既存従業員データの確認**

**検証手順**:
1. 管理画面の従業員一覧を確認
2. 既存の従業員（`lastName`/`firstName`が`null`）が正常に表示されるか確認
3. 既存従業員を編集して`lastName`と`firstName`を追加できるか確認

**確認ポイント**:
- [ ] `lastName`/`firstName`が`null`でも`displayName`が表示されるか
- [ ] 既存データを編集して`lastName`/`firstName`を追加できるか
- [ ] 追加後に`displayName`が自動更新されるか

**検証日時**: _______________
**検証結果**: ☐ 成功 ☐ 失敗（エラー内容: _______________）

#### 6.8 CSVインポートスケジュール機能

**6.8.1 スケジュール作成（新フォーマット）**

**検証手順**:
1. 一括登録ページ（`/admin/import`）のCSVインポートスケジュール欄を開く
2. 「新規作成」ボタンをクリック
3. スケジュール名、cron式、プロバイダーを設定
4. 「ターゲットを追加」ボタンで複数のターゲットを追加:
   - データタイプ: `employees`
   - ソース: （Gmailの場合）件名パターンを選択
5. 保存

**確認ポイント**:
- [ ] スケジュールが正しく保存されるか
- [ ] 一覧表示でスケジュールが表示されるか
- [ ] スケジュールの表示が人間可読形式（例: "毎週月曜日の午前4時"）になっているか

**検証日時**: _______________
**検証結果**: ☐ 成功 ☐ 失敗（エラー内容: _______________）

#### 6.8.2 Gmail経由CSV取り込み（スケジュール実行）の実機検証

**検証概要**: Gmail経由でのCSVファイル自動取り込み（スケジュール実行）機能の実機検証

**前提条件**:
- Gmail OAuth認証が完了していること（`docs/guides/gmail-setup-guide.md`参照）
- Gmail設定が管理画面で正しく設定されていること（`clientId`, `clientSecret`, `refreshToken`）
- PowerAutomateなどから、指定した件名パターンに合致するCSVファイルが添付されたメールがGmailに送信されていること

**検証手順**:
1. 管理画面にログイン: `https://<Pi5 の Tailscale IP>/admin`
2. 「一括登録」タブにアクセス: `https://<Pi5 の Tailscale IP>/admin/import`
3. 同じ `/admin/import` ページのCSVインポートスケジュール欄を開く
4. 「新規作成」ボタンをクリック
5. スケジュール名、cron式（例: 1分ごとに実行する`* * * * *`）、プロバイダーを`Gmail`に設定
6. 「ターゲットを追加」ボタンでターゲットを追加:
   - データタイプ: `measuring-instruments` (または`employees`, `items`, `rigging-gears`)
   - ソース: Gmailの件名パターン（例: `計測機器CSV`）
7. 「既存データをクリアしてから取り込み」にチェックを入れるか選択
8. 保存
9. スケジュール実行を待つ（cron式による）
10. `GET /api/imports/history`（管理者JWT）で、Gmailからのインポートジョブの `status` が `COMPLETED` になっていることを確認（Webに履歴一覧画面はない）
11. インポートされたデータがキオスクの「タグ管理」（`/kiosk/tag-desk`）の各一覧（例: 計測機器）に正しく反映されていることを確認

**確認ポイント**:
- [x] スケジュールが正しく保存されるか
- [x] スケジュール実行時にGmailからCSVファイルが自動的に取得されるか
- [x] インポート履歴にジョブが記録され、ステータスが`COMPLETED`になるか
- [x] インポートされたデータが管理画面に正しく反映されるか
- [x] 既存データクリアオプションが正しく機能するか
- [x] エラー発生時に履歴に`FAILED`と記録されるか

**手動実行での検証結果（2026-01-03）**:
- ✅ 手動実行（`POST /api/imports/schedule/verify-run-001/run`）でGmailからのCSV取得が正常に動作することを確認
- ✅ Gmail検索クエリ（`subject:"吊具CSVインポート" is:unread`）が正常に動作し、メッセージを検出
- ✅ 添付ファイル（`rigging_tools.csv`, 363バイト）のダウンロードが成功
- ✅ メールのアーカイブ処理が正常に動作（処理済みメールとしてマーク）
- ✅ CSVインポート処理が完了（`riggingGears: processed=2, created=2, updated=0`）
- ✅ データベースに2件の吊具データが正しく保存されていることを確認
- ✅ ログにエラーがなく、すべての処理が正常に完了

**検証日時**: 2026-01-03
**検証結果**: ✅ 成功（手動実行での検証完了。スケジュール実行はPowerAutomate設定後に実施予定）

**備考**: 
- 手動実行ではインポート履歴（`ImportJob`テーブル）にレコードが作成されない（スケジュール実行時のみ作成される仕様）
- PowerAutomateからの自動送信設定後、スケジュール実行でのE2E検証を実施予定

#### 6.9 キオスクサポート機能（Slack通知）

**検証概要**: キオスクUIから管理者への問い合わせ機能（Slack通知）の実機検証

**前提条件**:
- Slackワークスペースが作成済みであること
- Slack Incoming Webhookが作成され、Webhook URLが取得済みであること
- Pi5側の環境変数に`SLACK_KIOSK_SUPPORT_WEBHOOK_URL`が設定されていること

**検証手順**:
1. 管理画面にログイン: `https://<Pi5 の Tailscale IP>/admin`
2. Pi5側の環境変数を確認:
   ```bash
   ssh <Pi5 のユーザー名>@<Pi5 の Tailscale IP>
   cd /opt/RaspberryPiSystem_002
   # Webhook URL は秘密情報なので値を表示せず、設定の有無だけを確認する
   scripts/server/run-in-active-api.sh sh -c 'test -n "$SLACK_KIOSK_SUPPORT_WEBHOOK_URL" && echo set || echo unset'
   ```
3. キオスク画面にアクセス: `https://<Pi5 の Tailscale IP>/kiosk`
4. ヘッダーの「お問い合わせ」ボタンをクリック
5. モーダルが表示されることを確認
6. **送信者ドロップダウン**から社員を選択（必須）
7. **依頼内容ドロップダウン**から「現場まで来てください。」を選択（必須）
8. **打合せ日時**を確認（デフォルトで現在の日時が設定されている）
9. **詳細（任意）**欄に任意のメッセージを入力（任意）
10. 「送信」ボタンをクリック
11. モーダルが閉じ、送信成功が確認できることを確認
12. Slackチャンネルで通知が受信されることを確認（送信者、依頼内容、打合せ日時、詳細が含まれるか）
13. 管理画面の「クライアント」タブ（`/admin/clients`）で、サポートログが記録されていることを確認

**確認ポイント**:
- [x] 「お問い合わせ」ボタンが表示されるか（ヘッダーのナビゲーションメニューに移動）
- [x] モーダルが正しく表示されるか
- [x] **送信者ドロップダウン**が表示され、社員名簿から選択できるか
- [x] **依頼内容ドロップダウン**が表示され、「現場まで来てください。」を選択できるか
- [x] **打合せ日時**フィールドが表示され、デフォルトで現在の日時が設定されているか
- [x] **詳細（任意）**テキストエリアが表示されるか
- [x] 送信者と依頼内容が必須項目として機能するか（未選択時は送信ボタンが無効化されるか）
- [x] 送信後、モーダルが閉じるか
- [x] Slack通知が正しく送信されるか（送信者、依頼内容、打合せ日時、詳細が含まれるか）
- [x] クライアントログに`[SUPPORT]`プレフィックス付きで記録されるか
- [x] レート制限が機能するか（1分に3件まで）
- [x] `x-client-key`なしで401エラーが返るか

**検証日時**: 2026-01-03（基本機能）、2026-01-03（レート制限・認証検証）、2026-01-03（フォームデザイン変更後）
**検証結果**: ✅ 成功（全項目完了）

**検証詳細**:
- **UI確認**: ヘッダーのナビゲーションメニューに「お問い合わせ」ボタンが表示され、クリックでモーダルが開くことを確認
- **フォームデザイン確認**:
  - 送信者ドロップダウンが表示され、社員名簿から選択可能であることを確認
  - 依頼内容ドロップダウンが表示され、「現場まで来てください。」を選択可能であることを確認
  - 打合せ日時フィールドが表示され、デフォルトで現在の日時が設定されていることを確認
  - 詳細（任意）テキストエリアが表示されることを確認
- **メッセージ送信**: 送信者を選択し、依頼内容を「現場まで来てください。」に設定し、打合せ日時を確認（デフォルト値）、詳細を入力して送信を実行
- **Slack通知**: `#general`チャンネルに通知が正常に届き、以下の情報が含まれることを確認:
  - 送信者: 選択した社員名
  - 依頼内容: 「現場まで来てください。」
  - 打合せ日時: 選択した日時（またはデフォルト値）
  - 詳細: 入力したメッセージ
  - クライアントID、端末名、場所、画面、Request ID
- **ClientLog記録**: データベースに以下のログが記録されていることを確認:
  - clientId: クライアントID
  - level: `INFO`
  - message: `[SUPPORT]`プレフィックス付きのメッセージ
  - kind: `kiosk-support`
  - page: 現在のページパス
  - userMessage: 送信者、依頼内容、打合せ日時、詳細を含む完全なメッセージ
- **APIログ**: エラーなし、正常に処理されたことを確認（ステータスコード200）
- **SlackWebhookログ**: `[SlackWebhook] Notification sent successfully`が記録されていることを確認
- **レート制限検証**: 1分間に4件連続送信し、1-3件目はHTTP 200 OK、4件目はHTTP 429 Too Many Requests（`RATE_LIMIT_EXCEEDED`）が返ることを確認
- **`x-client-key`なし検証**: `x-client-key`ヘッダーなしでリクエストを送信し、HTTP 401 Unauthorized（`CLIENT_KEY_REQUIRED`）が返ることを確認

**備考**: 
- Slack Webhook URLが設定されていない場合、通知はスキップされるが、ログは正常に保存される
- レート制限は端末単位（`x-client-key`）で適用される
- 送信失敗時もユーザー体験を優先し、APIは200を返す（エラーはログに記録）
- 打合せ日時は、モーダルが開かれた時点の日時がデフォルト値として設定される
- 送信者と依頼内容は必須項目で、未選択時は送信ボタンが無効化される

## 検証の優先順位（CSVフォーマット仕様実装）

1. **最優先**: 6.2（従業員CSVインポート）、6.3（計測機器CSVインポート）、6.4（吊具CSVインポート）
2. **次**: 6.6（管理コンソールUI確認）
3. **最後**: 6.5（バリデーションエラー）、6.7（既存データ互換性）、6.8（スケジュール機能）

## 検証結果の記録

検証が完了したら、以下の情報を記録してください：

- 検証日時
- 検証環境（ラズパイ5/4のバージョン、OSバージョンなど）
- 検証結果（成功/失敗、エラーメッセージなど）
- 問題点と対応方法

## トラブルシューティング

### バックアップが失敗する

- バックアップディレクトリの権限を確認: `ls -ld /opt/backups`
- Dockerコンテナが起動しているか確認: `docker ps`（API/Web は blue/green の `bluegreen-*`、DB は `docker-compose.server.yml` の `db`）

### 監視スクリプトがエラーを報告する

- APIが起動しているか確認: `curl -k https://localhost/api/system/health`
- Dockerコンテナの状態を確認: `docker ps`（同上）
- ログを確認: `tail -50 /var/log/system-monitor.log`

### デプロイスクリプトが失敗する

- [deploy-status-recovery.md](../runbooks/deploy-status-recovery.md) と [deployment.md](./deployment.md) を参照
