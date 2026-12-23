# Slack Webhook URL設定手順

## 概要

Slack通知を4系統（deploy/ops/security/support）に分類するため、各チャンネルのIncoming Webhook URLを取得してAnsible Vaultに設定します。

## 前提条件

- 4つのSlackチャンネルが作成済み（`#rps-deploy`, `#rps-ops`, `#rps-security`, `#rps-support`）
- Slackワークスペースの管理者権限、またはIncoming Webhookを作成する権限があること

## 手順

### 1. 各チャンネルのIncoming Webhook URLを取得

各チャンネルごとに以下の手順を繰り返します：

1. **Slackアプリの設定画面を開く**
   - Slackワークスペースで「設定と管理」→「アプリを管理」を開く
   - または、https://api.slack.com/apps にアクセス

2. **Incoming Webhooksを有効化**
   - 「機能」→「Incoming Webhooks」を選択
   - 「Incoming Webhooksを有効にする」をONにする

3. **Webhookを追加**
   - 「Webhook URLを追加」をクリック
   - 投稿先チャンネルを選択（例: `#rps-deploy`）
   - 「許可」をクリック

4. **Webhook URLをコピー**
   - 生成されたWebhook URL（例: `https://hooks.slack.com/services/TFG0Z5X53/B0A6W3S6468/...`）をコピー
   - **重要**: このURLは機密情報です。他人に共有しないでください

5. **他のチャンネルでも繰り返す**
   - `#rps-ops`, `#rps-security`, `#rps-support` についても同様にWebhook URLを取得

### 2. Ansible VaultにWebhook URLを設定

取得したWebhook URLをAnsible Vaultに設定します：

```bash
# Pi5のvault.ymlを編集
ansible-vault edit infrastructure/ansible/host_vars/raspberrypi5/vault.yml
```

以下の変数に取得したWebhook URLを設定します：

```yaml
# Alerts Dispatcher Slack Webhooks (route-based)
vault_alerts_slack_webhook_deploy: "https://hooks.slack.com/services/..."  # #rps-deployのURL
vault_alerts_slack_webhook_ops: "https://hooks.slack.com/services/..."      # #rps-opsのURL
vault_alerts_slack_webhook_security: "https://hooks.slack.com/services/..." # #rps-securityのURL
vault_alerts_slack_webhook_support: "https://hooks.slack.com/services/..."  # #rps-supportのURL

# キオスクサポート直送もsupportチャンネルへ（既存のGeneralから変更）
vault_slack_kiosk_support_webhook_url: "https://hooks.slack.com/services/..."  # #rps-supportのURL（上記と同じ）
```

**注意**: 
- `vault_slack_kiosk_support_webhook_url` は既存のGeneralチャンネルのWebhook URLが設定されている可能性があります。これを `#rps-support` のWebhook URLに更新してください。

### 3. デプロイと検証

Webhook URL設定後、デプロイを実行します：

```bash
./scripts/update-all-clients.sh main infrastructure/ansible/inventory.yml --print-plan --limit raspberrypi5
./scripts/update-all-clients.sh main infrastructure/ansible/inventory.yml --limit raspberrypi5
```

手順の正本は [deployment.md](./deployment.md) です。

デプロイ後、各routeKeyのテストアラートを生成して、正しいチャンネルに着弾することを確認します：

```bash
# deployチャンネル確認
./scripts/generate-alert.sh ansible-update-failed "テスト: デプロイ失敗" "テスト用メッセージ"

# opsチャンネル確認
./scripts/generate-alert.sh storage-usage-high "テスト: ストレージ使用量警告" "テスト用メッセージ"

# securityチャンネル確認（API経由）
# 管理画面でユーザーのロールを変更すると、role_changeアラートが生成されます

# supportチャンネル確認
./scripts/generate-alert.sh kiosk-support-test "テスト: キオスクサポート" "テスト用メッセージ"
```

### 4. 自動反映（標準デプロイ）

標準デプロイ（[deployment.md](./deployment.md)）は Pi5 の既存の`.env`をそのまま使い、Vaultの値から作り直しません。`.env`を作り直すのは`infrastructure/ansible/roles/server`の`docker.env.j2`だけで、標準デプロイはこの role を実行しません。Vault を更新したら、server role を流す専用 playbook を Mac の main checkout から`--check --diff`で確かめてから実行するか、運用者に反映方法を確認してください。Pi5本番のAPIはblue/green構成（`docker-compose.phase3.yml`の`api-blue`/`api-green`）のため、containerを手動で再起動しないでください。

## ホスト系セキュリティ通知（alert_webhook_url）

アラートディスパッチャの4系統（`ALERTS_SLACK_WEBHOOK_*`）とは別に、Pi5 のホスト側スクリプト `security-monitor.sh`（`infrastructure/ansible/templates/security-monitor.sh.j2`）と夜間検査の cron（`infrastructure/ansible/roles/server/tasks/malware-files.yml`）から呼ばれる `trivy-image-scan.sh` は、Ansible 変数 `alert_webhook_url` へ直接通知します（タイムアウトは `alert_webhook_timeout_seconds`、既定5秒）。

- 既定値は `group_vars/all.yml` と `group_vars/staging.yml` で空文字（通知しない）
- Pi5 上で git 管理ファイルを直接編集せず、Ansible 変数として設定する。配布は `roles/server/tasks/monitoring.yml` と `malware-files.yml`（`trivy-image-scan.sh`。値はスクリプトのテンプレートに入る）で、どちらも Pi5 へは標準デプロイの最後の Pi5 の play で届く（#3585、#3604）
- 値を Vault 管理にするかは運用者の確認が必要

## トラブルシューティング

### Webhook URLが設定されていない場合

- 未設定（空文字）のrouteKeyのアラートはSlackに送信されません（ファイル生成のみ）
- `infrastructure/docker/.env` を確認して、環境変数が正しく設定されているか確認してください

### アラートが正しいチャンネルに着弾しない場合

1. `infrastructure/docker/.env` で環境変数を確認
2. APIコンテナのログを確認: `docker logs <api-container-name>`
3. `apps/api/src/services/alerts/alerts-config.ts` のルーティング設定を確認

### デプロイが環境変数検証で失敗する場合

**症状**: デプロイが fail-fast し、`Missing required environment variables` が表示される

**原因と対策**:

1. **Webhook URLの未設定**
   - `ALERTS_DISPATCHER_ENABLED=true` の場合、4系統のWebhook URLが空だと検証で失敗
   - 対策: Vaultで4系統すべてを設定してから再デプロイ

2. **その他の失敗**
   - Pi5 上での `git pull`、`vault.yml` の権限変更、`.env` の削除、テンプレートの手動レンダリングは行わない
   - 標準経路（[deployment.md](./deployment.md)）で再実行し、止まった場合は [deploy-status-recovery.md](../runbooks/deploy-status-recovery.md) に従う
   - 過去の事例は [KB-176](../knowledge-base/infrastructure/ansible-deployment.md#kb-176-slack通知チャンネル分離のデプロイトラブルシューティング環境変数反映問題) を参照

### 環境変数がコンテナに反映されているか確認（任意）

```bash
# Pi5上で実行。稼働中のAPIスロットで、変数名だけを表示する（Webhook URLは表示しない）
cd /opt/RaspberryPiSystem_002
scripts/server/run-in-active-api.sh printenv | grep '^ALERTS_' | cut -d= -f1

# 期待される出力:
# ALERTS_DISPATCHER_ENABLED
# ALERTS_SLACK_WEBHOOK_DEPLOY
# ALERTS_SLACK_WEBHOOK_OPS
# ALERTS_SLACK_WEBHOOK_SECURITY
# ALERTS_SLACK_WEBHOOK_SUPPORT
```

### テスト通知の送信

```bash
# 各routeKeyのテストアラートを生成
./scripts/generate-alert.sh ansible-update-failed "テスト" "deploy確認用"
./scripts/generate-alert.sh storage-usage-high "テスト" "ops確認用"
./scripts/generate-alert.sh kiosk-support-test "テスト" "support確認用"
# security: 管理画面でユーザーのロールを変更するとrole_changeアラートが生成されます
```

### DBでアラート配信状態を確認

```bash
# Pi5の /opt/RaspberryPiSystem_002 で実行（DBは本番でも docker-compose.server.yml の db）
# Prismaの命名規則に注意（大文字 + ダブルクォート）
docker compose -f infrastructure/docker/docker-compose.server.yml exec -T db \
  psql -U postgres -d borrow_return \
  -c "SELECT a.type, d.status, d.\"sentAt\" FROM \"Alert\" a JOIN \"AlertDelivery\" d ON a.id = d.\"alertId\" ORDER BY a.\"createdAt\" DESC LIMIT 5;"
```

## 実機検証完了（2026-01-18）

4系統すべてのSlackチャンネルで通知受信を確認済み：
- ✅ `#rps-deploy`: `ansible-update-failed`アラート
- ✅ `#rps-ops`: `storage-usage-high`アラート
- ✅ `#rps-security`: `role_change`アラート
- ✅ `#rps-support`: `kiosk-support-test`アラート

## Gmail認証切れ通知機能（2026-02-06実装）

CSVインポート定期実行時にGmail認証切れが発生した場合、自動的に`#rps-ops`チャンネルにSlack通知が送信されます。

### 動作仕様

- **通知タイミング**: CSVインポート定期実行時のみ（手動実行時は通知されない）
- **検知条件**: `GmailReauthRequiredError`または`invalid_grant`エラーが発生した場合
- **アラートタイプ**: `gmail-oauth-expired`
- **ルーティング**: `ops`チャンネル（`#rps-ops`）
- **メッセージ**: 「Gmail認証が切れています。管理コンソールの「OAuth認証」を実行してください。」
- **重複抑制**: fingerprintベースのdedupeで連続通知を抑制（1回のみ通知）

### 確認方法

Gmail認証切れが発生した場合、`#rps-ops`チャンネルに以下のような通知が表示されます：

```
🔔 Alert (ops)
*Type*: gmail-oauth-expired
*Severity*: WARNING
*Message*: Gmail認証が切れています。管理コンソールの「OAuth認証」を実行してください。
```

### 対応手順

1. 管理コンソール → Gmail設定 → 「OAuth認証」を実行
2. Gmailの認証画面で許可を実行
3. 再認証後、次回のCSVインポート定期実行で正常に動作することを確認

### 関連KB

- [KB-229](../knowledge-base/api.md#kb-229-gmail認証切れ時のslack通知機能追加): Gmail認証切れ時のSlack通知機能追加
- [KB-230](../knowledge-base/api.md#kb-230-gmail認証切れの実機調査と回復): Gmail認証切れの実機調査と回復
- [KB-190](../knowledge-base/api.md#kb-190-gmail-oauthのinvalid_grantでcsv取り込みが500になる): Gmail OAuthのinvalid_grantエラー対応
- [KB-215](../knowledge-base/api.md#kb-215-gmail-oauthリフレッシュトークンの7日間制限問題未検証アプリ): Gmail OAuthリフレッシュトークンの7日間制限問題

## 関連ドキュメント

- [デプロイガイド](../archive/deployments/legacy-operator-guide-through-2026-07.md#slack通知のチャンネル分離2026-01-18実装)
- [Alerts Platform Phase2設計](../plans/alerts-platform-phase2.md)
- [KB-176: Slack通知チャンネル分離のデプロイトラブルシューティング](../knowledge-base/infrastructure/ansible-deployment.md#kb-176-slack通知チャンネル分離のデプロイトラブルシューティング環境変数反映問題)
