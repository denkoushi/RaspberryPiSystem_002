# 本番環境セットアップガイド

最終更新: 2025-12-18

## HTTPSの強制

本番環境では、HTTPSを強制することを推奨します。カメラAPIなどのブラウザAPIを使用する場合は、HTTPS接続が必須です。

Pi5 の標準反映では [Phase 3 の Compose](../../infrastructure/docker/docker-compose.phase3.yml) の `gateway` が 80/443 番ポートを受けます。`GATEWAY_CONFIG_FILE` が指定する `/srv/bluegreen/Caddyfile` を使い、`${PI5_PROJECT_DIR:-/opt/RaspberryPiSystem_002}/certs` を `/srv/certs` に読み取り専用でマウントします。[HTTPS 用テンプレート](../../infrastructure/docker/Caddyfile.gateway.template) が読むファイルは `cert.pem` と `key.pem` です。

## HTTPS設定方法の選択

以下の方法1・2と開発環境の説明は、`docker-compose.server.yml` 単体で `web` を起動する構成向けです。ここでの `PI5_CERTS_DIR`、`USE_LOCAL_CERTS`、`DOMAIN` の変更は標準反映の `gateway` には効きません。

### 方法1: 自己署名証明書を使用したHTTPS（工場現場での運用に推奨）

**推奨理由:**
- ローカルネットワーク内でのみアクセスする工場現場に最適
- インターネット接続が不要
- ドメイン名が不要
- セットアップが簡単で、メンテナンスが容易

**メリット:**
- ✅ インターネット接続不要（オフライン環境でも動作）
- ✅ ドメイン名不要（IPアドレスまたはローカルホスト名でアクセス可能）
- ✅ セットアップが簡単（一度設定すれば永続的）
- ✅ 証明書の有効期限切れの心配がない（長期間有効な証明書を生成可能）
- ✅ セキュリティ要件を満たす（HTTPS接続によりカメラAPIが動作）

**デメリット:**
- ⚠️ 初回アクセス時にブラウザが警告を表示（証明書を信頼する必要がある）
- ⚠️ 証明書を各クライアント端末にインストールする必要がある（一度だけ）

**設定手順:**

1. **自己署名証明書の生成**

   Raspberry Pi 5で以下のコマンドを実行：

   ```bash
   sudo mkdir -p /opt/RaspberryPiSystem_002/certs
   cd /opt/RaspberryPiSystem_002/certs
   
   sudo openssl req -x509 -newkey rsa:4096 -keyout key.pem -out cert.pem -days 3650 -nodes \
     -subj "/C=JP/ST=Tokyo/L=Tokyo/O=Factory/CN=raspberrypi.local"
   
   sudo chmod 644 cert.pem
   sudo chmod 600 key.pem
   sudo chown $USER:$USER cert.pem key.pem
   ```

2. **Docker Compose設定の確認**

   [サーバー用 Compose](../../infrastructure/docker/docker-compose.server.yml) の `web` は `USE_LOCAL_CERTS: "true"` を設定済みです。`PI5_CERTS_DIR`（既定は `/opt/RaspberryPiSystem_002/certs`）を `/srv/certs` に読み取り専用でマウントします。配置先に `cert.pem` と `key.pem` があることを確認してください。

3. **証明書の信頼設定（各クライアント端末）**

   Raspberry Pi 4（クライアント）のブラウザで証明書を信頼する必要があります。

---

### 方法2: Let's Encryptを使用したHTTPS

**前提条件:**
- ドメイン名が設定されていること
- ポート80と443が外部からアクセス可能であること
- インターネット接続が安定していること

**メリット:**
- ✅ ブラウザが自動的に証明書を信頼（警告なし）
- ✅ 無料で証明書を取得可能
- ✅ 証明書の自動更新が可能（Caddyが自動で処理）

**デメリット:**
- ❌ インターネット接続が必須（証明書の取得と更新のため）
- ❌ ドメイン名が必要
- ❌ DNS設定が必要
- ❌ ポート80と443が外部からアクセス可能である必要がある

**設定手順:**

1. **環境変数の設定**

   `docker-compose.server.yml` の `web.environment` から `USE_LOCAL_CERTS` を外し、以下の環境変数を設定します。既存の他の設定は保持します。`.env` に追加するだけでは、現行の Compose はこの2変数をコンテナに渡しません。

   ```yaml
   web:
     environment:
       DOMAIN: your-domain.com
       CADDY_ADMIN_EMAIL: admin@your-domain.com
     ports:
       - "80:80"
       - "443:443"
   ```

2. **Caddyfile.productionの使用**

   [Web の起動処理](../../infrastructure/docker/Dockerfile.web)は、値が空でない変数を `GATEWAY_CONFIG_FILE` → `SLOT_API_UPSTREAM` → `USE_LOCAL_CERTS` → `DOMAIN` の順で判定します。`DOMAIN` が選ばれた場合に `Caddyfile.production` を使用します。

3. **証明書の自動取得**

   CaddyはLet's Encryptを使用して自動的に証明書を取得します。

4. **HTTPからHTTPSへのリダイレクト**

   HTTPアクセスは自動的にHTTPSにリダイレクトされます。

---

### 開発環境での動作

上記4変数がすべて未設定または空の場合、開発用の`Caddyfile`（HTTPのみ）が使用されます。

**注意:** 開発環境でカメラAPIを使用する場合は、`USE_LOCAL_CERTS=true`を設定してHTTPSを有効化してください。

---

## セキュリティヘッダー

標準反映の [gateway の HTTPS 設定](../../infrastructure/docker/Caddyfile.gateway.template) には以下のヘッダーがあります。

- `Strict-Transport-Security`: HSTS（HTTP Strict Transport Security）
- `X-Content-Type-Options`: MIMEタイプスニッフィング対策
- `X-Frame-Options`: クリックジャッキング対策
- `Referrer-Policy`: リファラー情報の制御

---

## トラブルシューティング

### 証明書の警告が表示される（自己署名証明書の場合）

- 各クライアント端末で証明書を信頼する設定を行ってください

### 証明書が取得できない（単体構成の Let's Encrypt の場合）

- ポート80と443が外部からアクセス可能であることを確認
- ドメインのDNS設定が正しいことを確認
- ファイアウォールでポート80と443が開いていることを確認

### HTTPリダイレクトが動作しない

Pi5 の標準構成では、[release_pi5 のプロジェクト名](../../infrastructure/ansible/roles/release_pi5/defaults/main.yml) とサービス名で入口を特定し、表示されたコンテナ ID を使って Caddy のログを確認します。

```bash
docker ps -a --filter label=com.docker.compose.project=bluegreen --filter label=com.docker.compose.service=gateway
docker logs --tail 100 CONTAINER_ID
```

単体構成では `web` の `DOMAIN` と `USE_LOCAL_CERTS` を確認します。

### HTTPS接続できない

- ポート443が開いていることを確認：`sudo netstat -tlnp | grep 443`
- ファイアウォールでポート443が許可されていることを確認
- Pi5 の標準構成では上記の `docker ps -a` で `gateway` の起動状態とポート割り当てを確認

### カメラAPIが動作しない

- HTTPS接続が確立されていることを確認（アドレスバーに鍵アイコンが表示される）
- ブラウザのコンソールでエラーを確認
- `navigator.mediaDevices`が存在することを確認（開発者ツールのコンソールで `navigator.mediaDevices` を実行）

---

## 環境変数の管理

### 重要な原則

**リモートリポジトリに置かない情報**:
- **機密情報**: パスワード、APIキー、トークンなど
- **デバイス固有の設定**: IPアドレス、証明書ファイルなど
- **本番環境の環境変数**: `.env`ファイル（`.env.example`はリポジトリに含まれる）

**リモートリポジトリに置く情報**:
- **テンプレートファイル**: `.env.example`、Ansibleテンプレート（`.j2`ファイル）
- **デフォルト値**: 開発環境用のデフォルト設定
- **設定の構造**: どの環境変数が必要か、どのような形式か

### 環境変数ファイルの種類

システムでは以下の環境変数ファイルが使用されます：

| ファイル | 場所 | 用途 | リポジトリに含まれるか |
|---------|------|------|---------------------|
| `apps/api/.env` | Pi5上 | APIサーバーの環境変数 | ❌ 含まれない（`.env.example`は含まれる） |
| `apps/web/.env` | Pi5上 | Webサーバーの環境変数 | ❌ 含まれない（`.env.example`は含まれる） |
| `infrastructure/docker/.env` | Pi5上 | Docker Composeの環境変数 | ❌ 含まれない |
| `clients/nfc-agent/.env` | Pi4上 | NFCエージェントの環境変数 | ❌ 含まれない（`.env.example`は含まれる） |

### 新しいPi5で環境構築する際の手順

#### ステップ1: リポジトリをクローン

```bash
# Pi5上で実行
cd /opt
git clone https://github.com/denkoushi/RaspberryPiSystem_002.git RaspberryPiSystem_002
cd RaspberryPiSystem_002
```

#### ステップ2: 暗号化Vaultへ本番資格情報を設定

本番の`.env`を手作業で作成しません。通常工場の暗号化Vaultへ、DB管理者、
`raspi_app`用URL、`raspi_migrator`用URLを別々に設定します。値はログ、PR、
チャットへ出さず、URL内のパスワードはpercent-encodeしてください。

通常APIには`raspi_app`だけが渡されます。migration用URLは
`/etc/raspi-database/migration.env`、DB初期化用パスワードは別のroot管理
ファイルへ配置され、通常APIからは参照できません。

#### ステップ3: DBロールを事前準備

24時間以内の検証済みDBバックアップを指定し、別承認後に
`prepare-pi5-database-roles.yml`を実行します。この処理は`raspi_app`と
`raspi_migrator`を作成して所有権を移しますが、稼働中APIの接続先や
`postgres`パスワードは変更しません。

#### ステップ4: 標準デプロイで設定を反映

本番反映は`update-all-clients.sh`だけを使用します。Ansibleが
`apps/api/.env`、`infrastructure/docker/.env`、root管理のDB資格情報ファイルを
生成します。内部Blue/GreenコマンドやComposeを直接実行しないでください。

#### ステップ5: 証明書ファイルの配置

```bash
# 証明書ディレクトリを作成
sudo mkdir -p /opt/RaspberryPiSystem_002/certs

# 既存のPi5から証明書ファイルをコピー（または新規生成）
# 既存のPi5から:
# scp <Pi5 のユーザー名>@<Pi5 の Tailscale IP>:/opt/RaspberryPiSystem_002/certs/* /opt/RaspberryPiSystem_002/certs/

# または新規生成（上記の「自己署名証明書の生成」セクションを参照）
```

#### ステップ6: IPアドレス設定の更新

```bash
# group_vars/all.ymlのIPアドレスを新しいPi5のIPアドレスに更新
nano infrastructure/ansible/group_vars/all.yml

# 現在のIPアドレスを確認
hostname -I

# local_network.raspberrypi5_ip を新しいIPアドレスに更新
# tailscale_network.raspberrypi5_ip をTailscale IPアドレスに更新（Tailscaleを使用する場合）
```

`network_mode`とIPの切り替えは[環境構築ガイド](./environment-setup.md) Step 3を正本とする。

#### ステップ7: 標準デプロイで起動

Pi5上で`pnpm install`、`prisma generate`、`docker compose ... up -d`を直接実行しません。
運用端末のcheckoutから[デプロイメントガイド](./deployment.md)の`--print-plan`で対象を確認し、
`--limit raspberrypi5`で反映します。

#### ステップ8: データベースのリストア（既存データがある場合）

```bash
# バックアップファイルからリストア
cd /opt/RaspberryPiSystem_002
./scripts/server/restore.sh /opt/backups/db_backup_YYYYMMDD_HHMMSS.sql.gz
```

#### ステップ9: 動作確認

```bash
# ヘルスチェック
curl -k https://localhost/api/system/health

# データベース接続確認
docker compose -f infrastructure/docker/docker-compose.server.yml exec db \
  psql -U postgres -d borrow_return -c "SELECT COUNT(*) FROM \"Loan\";"
```

### 環境変数の管理ベストプラクティス

#### 1. パスワードの生成と管理

```bash
# 強力なパスワードを生成
openssl rand -base64 32

# パスワードを安全に保存
# - パスワードマネージャーを使用
# - Ansible Vaultを使用（Ansibleで管理する場合）
# - 暗号化されたUSBメディアに保存
```

#### 2. 環境変数ファイルの保護

```bash
# ファイルのパーミッションを設定（所有者のみ読み書き可能）
chmod 600 apps/api/.env
chmod 600 infrastructure/docker/.env

# .gitignoreに.envファイルが含まれていることを確認
grep -q "\.env$" .gitignore && echo "OK" || echo "WARNING: .env not in .gitignore"
```

#### 3. 環境変数の変更時の対応

環境変数を変更した場合：

1. **変更を記録**: 変更内容をメモ（パスワードマネージャーなど）
2. **バックアップを実行**: `./scripts/server/backup.sh`でバックアップ
3. **標準デプロイで反映**: Composeの`down`/`up`を直接実行せず、[デプロイメントガイド](./deployment.md)の`--print-plan` → `--limit raspberrypi5`で反映する

### デバイス固有設定の管理

#### Pi5（サーバー）にのみ存在する情報

| 情報の種類 | 場所 | バックアップが必要か | 管理方法 |
|-----------|------|-------------------|---------|
| **環境変数ファイル** | `apps/api/.env`, `apps/web/.env`, `infrastructure/docker/.env` | ✅ **必須** | `.env.example`をコピーして作成、バックアップスクリプトで自動バックアップ |
| **証明書ファイル** | `/opt/RaspberryPiSystem_002/certs/` | ✅ **必須** | 自己署名証明書を生成、手動でバックアップ |
| **IPアドレス設定** | `infrastructure/ansible/group_vars/all.yml` | ⚠️ **推奨** | Ansible変数で管理、リポジトリに含まれる（デバイスごとに異なる値） |
| **データベース** | Dockerボリューム `db-data` | ✅ **必須** | バックアップスクリプトで自動バックアップ |
| **写真・PDFファイル** | `/opt/RaspberryPiSystem_002/storage/` | ✅ **必須** | バックアップスクリプトで自動バックアップ |

#### Pi4（キオスク）にのみ存在する情報

| 情報の種類 | 場所 | バックアップが必要か | 管理方法 |
|-----------|------|-------------------|---------|
| **環境変数ファイル** | `clients/nfc-agent/.env` | ⚠️ **推奨** | `.env.example`をコピーして作成、Ansibleでデプロイ可能 |
| **NFCリーダー設定** | システム設定 | ❌ 不要 | ハードウェア設定、再設定可能 |

#### Pi3（サイネージ）にのみ存在する情報

| 情報の種類 | 場所 | バックアップが必要か | 管理方法 |
|-----------|------|-------------------|---------|
| **ブラウザ設定** | Chromium設定 | ❌ 不要 | 再設定可能 |

### 既存のPi5から新しいPi5へ移行する場合

#### コピーすべきファイル

1. **環境変数ファイル**（`.env`）
   ```bash
   # 既存のPi5からコピー
   # 注意: パスワードなどの機密情報が含まれるため、安全な方法でコピーすること
   scp <Pi5 のユーザー名>@<Pi5 の Tailscale IP>:/opt/RaspberryPiSystem_002/apps/api/.env /opt/RaspberryPiSystem_002/apps/api/.env
   scp <Pi5 のユーザー名>@<Pi5 の Tailscale IP>:/opt/RaspberryPiSystem_002/infrastructure/docker/.env /opt/RaspberryPiSystem_002/infrastructure/docker/.env
   
   # ファイルのパーミッションを設定
   chmod 600 /opt/RaspberryPiSystem_002/apps/api/.env
   chmod 600 /opt/RaspberryPiSystem_002/infrastructure/docker/.env
   ```

2. **証明書ファイル**（`certs/`）
   ```bash
   # 既存のPi5からコピー
   scp -r <Pi5 のユーザー名>@<Pi5 の Tailscale IP>:/opt/RaspberryPiSystem_002/certs /opt/RaspberryPiSystem_002/
   
   # ファイルのパーミッションを設定
   sudo chmod 644 /opt/RaspberryPiSystem_002/certs/cert.pem
   sudo chmod 600 /opt/RaspberryPiSystem_002/certs/key.pem
   ```

3. **データベースバックアップ**（既存データを復元する場合）
   ```bash
   # バックアップディレクトリを作成
   mkdir -p /opt/backups
   
   # 既存のPi5から最新のバックアップをコピー
   scp <Pi5 のユーザー名>@<Pi5 の Tailscale IP>:/opt/backups/db_backup_*.sql.gz /opt/backups/
   ```

## 関連ドキュメント

- [端末の中身](../architecture/overview.md#3-端末の中身) - キオスクとサイネージの構成
- [アーキテクチャ概要](../architecture/overview.md) - システム全体のアーキテクチャ
- [デプロイメントガイド](./deployment.md) - デプロイ手順の詳細
- [バックアップ・リストア手順](./backup-and-restore.md) - バックアップとリストアの詳細
