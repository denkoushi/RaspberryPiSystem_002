---
title: 開発ガイド
tags: [開発, セットアップ, 環境構築]
audience: [開発者, 新規参加者]
last-verified: 2025-11-27
related: [deployment.md, ../architecture/overview.md]
category: guides
update-frequency: medium
---

# 開発ガイド

最終更新: 2026-06-06（Cursor 状態DB復旧後の Agent 作業ルール追記）

## 概要

本ドキュメントでは、Raspberry Pi System 002の開発環境のセットアップと開発手順を説明します。

## Cursor 状態DB復旧後の Agent 作業（2026-06-06） {#cursor-状態db復旧後の-agent-作業2026-06-06}

Cursor の `state.vscdb` 破損・肥大化により **チャット/Agent 履歴が失われた場合**でも、**ローカルリポジトリ・`docs/`・Git・未コミット WIP は残る**。Agent はチャット履歴に依存せず、リポジトリ内ドキュメントから文脈を再構築する。

**正本**: [mac-storage-migration §state.vscdb](./mac-storage-migration.md#cursor-statevscdb-の破損肥大化2026-06-06-追記)

**履歴参照**: [`EXEC_PLAN` §Cursor復旧](../../EXEC_PLAN.md#cursor-state-db-recovery-2026-06-06) は legacy historical log としてのみ参照する。

### 復旧直後のルール

| 項目 | 扱い |
|------|------|
| 未コミット変更 | **WIP** — 破棄しない（例: Hermes Discord command sync） |
| 本番デプロイ / Pi 実機 | **明示依頼まで実行しない** |
| 秘密情報 | 勝手に探索・表示しない |
| 最初の作業 | `AGENTS.md` · `docs/AI_START_HERE.md` · `.cursor/rules/` · 関連する KB / Runbook / ADR / Plan を読む |

### 文脈の再構築手順

1. `git status` / `git log -5` でブランチと未コミット WIP を確認
2. [docs/AI_START_HERE.md](../AI_START_HERE.md) の開始順で、該当する `.cursor/rules/` を確認
3. 作業内容に対応する KB / Runbook / ADR / Plan を参照し、現在正本を確認
4. WIP があれば [mac-storage-migration §state.vscdb](./mac-storage-migration.md#cursor-statevscdb-の破損肥大化2026-06-06-追記) と該当 KB（例: daily pilot（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-private-pi5-hermes-daily-pilot.md`））を参照
5. ユーザーが依頼するまで **コード変更・デプロイは保留**

### Mac 開発環境（外部SSD）

Cursor の Application Support / `.cursor` を外部SSD（例: `/Volumes/SSD01/MacOffload/Cursor/`）へ逃がす手順は [mac-storage-migration.md](./mac-storage-migration.md)。**2026-06-06 時点では外部SSD運用を継続**し、`state.vscdb` サイズと `SQLITE_CORRUPT` を監視する（[KB-388](../archive/knowledge-base/KB-388-cursor-state-db-corruption-external-ssd-recovery.md)）。

## 前提条件

- Node.js 24以上
- pnpm（`package.json` の `packageManager` に合わせる）
- Python 3.11+
- Poetry
- Docker & Docker Compose
- Git

## セットアップ手順

### 1. リポジトリのクローン

```bash
git clone https://github.com/denkoushi/RaspberryPiSystem_002.git
cd RaspberryPiSystem_002
```

### 2. 依存関係のインストール

```bash
npm install -g "$(node -p "require('./package.json').packageManager")"
pnpm install
poetry install -C clients/nfc-agent
```

### 3. 環境変数の設定

```bash
# API環境変数
cp apps/api/.env.example apps/api/.env
# apps/api/.envを編集して、実際の値を設定

# NFCエージェント環境変数
cp clients/nfc-agent/.env.example clients/nfc-agent/.env
```

### 4. データベースのセットアップ

```bash
# Docker Composeでデータベースを起動(初回はDBが空なので許可を付ける)
POSTGRES_MAJOR_UPGRADE_ALLOW_INITDB=1 docker compose -f infrastructure/docker/docker-compose.server.yml up -d db

# マイグレーションを実行
cd apps/api
pnpm prisma migrate dev

# シードデータを投入（オプション）
pnpm prisma:seed
```

### 5. 開発サーバーの起動

#### APIサーバー

```bash
cd apps/api
pnpm dev
```

APIサーバーは`http://localhost:8080`で起動します。

#### Webアプリケーション

```bash
cd apps/web
pnpm dev
```

Webアプリケーションは`http://localhost:5173`で起動します。

## 開発ワークフロー

### ブランチ戦略

- `main`: 本番環境用ブランチ
- `develop`: 開発用ブランチ
- `feature/*`: 機能追加用ブランチ
- `refactor/*`: リファクタリング用ブランチ
- `fix/*`: バグ修正用ブランチ

### コミットメッセージ

コミットメッセージは以下の形式に従ってください：

```
<type>: <subject>

<body>
```

**Type**:
- `feat`: 新機能
- `fix`: バグ修正
- `docs`: ドキュメント
- `style`: コードスタイル
- `refactor`: リファクタリング
- `test`: テスト
- `chore`: その他

### 開発フロー

1. **ブランチ作成**
   ```bash
   git checkout -b feature/your-feature-name
   ```

2. **コード編集**
   - API: `apps/api/src/`
   - Web UI: `apps/web/src/`
   - 共通型: `packages/shared-types/src/`

3. **ビルド確認**
   ```bash
   # API
   cd apps/api
   pnpm build

   # Web UI
   cd apps/web
   pnpm build

   # 共通型
   cd packages/shared-types
   pnpm build
   ```

4. **Lintチェック**
   ```bash
   # 全プロジェクトのlintチェック
   pnpm lint --max-warnings=0
   ```
   
   **注意**: pre-commitフックが有効になっているため、コミット時に、コミットするファイルのlintチェックが自動的に実行されます（全体のlintはCIが実行します）。
   lint違反がある場合はコミットが拒否されます。

5. **テスト実行**
   ```bash
   # APIテスト
   cd apps/api
   pnpm test

   # Web UIテスト
   cd apps/web
   pnpm test

   # すべてのテスト
   pnpm -r test
   ```

6. **UI検証（デプロイ前推奨）**
   
   **重要**: UI変更を行った場合は、デプロイ前にCursor内のブラウザで検証することで、デプロイ時間を短縮し、効率的にUI確認ができます。
   
   ```bash
   # 1. データベースを起動（ローカル開発用にポートを公開）
   cd /path/to/RaspberryPiSystem_002
   # docker-compose.server.ymlでdbのportsを有効化（ローカル開発時のみ）
   # DBを空から作るときだけ、次の行の先頭に POSTGRES_MAJOR_UPGRADE_ALLOW_INITDB=1 を付ける
   docker compose -f infrastructure/docker/docker-compose.server.yml up -d db
   
   # 2. 環境変数を設定（必要に応じて）
   cd apps/api
   echo 'DATABASE_URL="postgresql://postgres:postgres@localhost:5432/borrow_return"' >> .env
   
   # 3. データベースのマイグレーションとシード
   pnpm prisma migrate deploy
   pnpm prisma:seed
   
   # 4. APIサーバーを起動（別ターミナル）
   pnpm dev
   # APIサーバーは http://localhost:8080 で起動
   
   # 5. Webアプリケーションを起動（別ターミナル）
   cd apps/web
   echo 'VITE_API_BASE_URL="http://localhost:8080/api"' > .env.local
   pnpm dev --host --port 5173
   # Webアプリケーションは http://localhost:5173 で起動
   
   # 6. Cursor内のブラウザで確認
   # Cursorのブラウザ機能を使用して http://localhost:5173 にアクセス
   # ログイン（`admin` / 初期パスワード（`apps/api/prisma/seed.js` の値。初回ログイン後に変更））してUI変更を確認
   ```
   
   **メリット**:
   - デプロイ前にUIを確認できるため、デプロイ時間を短縮
   - ローカル環境で高速に動作確認が可能
   - デプロイ後の不具合を事前に発見できる
   
   **注意**:
   - ローカル開発用の設定（データベースポート公開など）は本番環境とは異なる場合があります
   - 完全な動作確認には実機検証も必要です

7. **コミット・プッシュ**
   ```bash
   git add .
   git commit -m "feat: your feature description"
   git push origin feature/your-feature-name
   ```

## テストの実行

### ユニットテスト

```bash
# APIのテスト
cd apps/api
pnpm test

# Web UIのテスト
cd apps/web
pnpm test

# すべてのテスト
pnpm -r test
```

### E2Eテスト（Playwright）

前提: PostgreSQL、APIサーバー、Webサーバーが起動している必要があります。

```bash
# E2Eテスト実行
pnpm test:e2e

# E2Eテスト（UIモード）
pnpm test:e2e:ui

# E2Eテスト（ヘッドモード）
pnpm test:e2e:headed
```

**E2E smoke テスト（`pnpm test:e2e:smoke`）をローカルで実行する場合**:
- `CI=true` が必要（Playwright の webServer 起動に使用。未設定だと起動しない）
- PostgreSQL のマイグレーション・シードが必須（`client-key-raspberrypi4-kiosk1` が DB に存在しないと 401 になる）
- 手順例: `pnpm test:postgres:start` → `pnpm prisma migrate deploy` → `pnpm prisma db seed`（`apps/api` で実行）→ `CI=true DATABASE_URL=... pnpm test:e2e:smoke`
- 詳細は [KB-025](../knowledge-base/ci-cd.md#kb-025-e2eスモークkioskがナビゲーション不可視で失敗する) を参照

## ビルド

```bash
# 共有型パッケージのビルド
cd packages/shared-types
pnpm build

# APIのビルド
cd apps/api
pnpm build

# Webのビルド
cd apps/web
pnpm build
```

## デバッグ時のクイックリファレンス

### 🔍 エラーが発生したら

**すべてのエラーレスポンスには`requestId`が含まれています。これを使ってログを検索できます。**

```bash
# 1. エラーレスポンスからrequestIdを取得
# 例: {"message": "...", "requestId": "req-abc123", ...}

# 2. ログでrequestIdを検索
docker compose -f infrastructure/docker/docker-compose.server.yml logs api | grep "req-abc123"

# 3. エラーコードで検索（構造化ログ）
docker compose -f infrastructure/docker/docker-compose.server.yml logs api | jq 'select(.errorCode == "VALIDATION_ERROR")'
```

### 📋 よく使うデバッグコマンド

```bash
# エラーログのみを表示（警告以上）
docker compose -f infrastructure/docker/docker-compose.server.yml logs api --tail 100 | grep -E '"level":(40|50)'

# 特定のエラーコードで検索
docker compose -f infrastructure/docker/docker-compose.server.yml logs api | jq 'select(.errorCode == "P2002")'

# バリデーションエラーの詳細を確認
curl -X POST http://localhost:8080/api/tools/employees \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"employeeCode": "0001"}' | jq '.issues'

# ログレベルを変更（デバッグ時）
# .envファイルで LOG_LEVEL=debug に設定して再起動
```

### 📚 詳細なドキュメント

- [エラーハンドリングガイド](./error-handling.md) - エラーレスポンス形式、エラーコード一覧
- [ログ出力ガイド](./logging.md) - ログレベルの設定、ログの確認方法

## コードスタイル

### Lint準拠の自動強制

本プロジェクトでは、**仕組み上、必ずlint準拠のコードが生成される**ようになっています：

1. **pre-commitフック**: コミット時に、コミットするファイルのlintチェックが自動的に実行されます
   - lintの設定・`package.json`・`tsconfig` を変えたコミットでは、全体のlintが実行されます
   - lint違反がある場合はコミットが拒否されます
   - `.husky/pre-commit`で設定されています

2. **CI/CD**: GitHub Actionsで`pnpm lint --max-warnings=0`が実行されます
   - lint違反がある場合はCIが失敗し、マージできません
   - `.github/workflows/ci.yml`で設定されています

3. **開発時の手動チェック**: 必要に応じて`pnpm lint`を実行できます

### TypeScript

- 型チェックは `pnpm --filter @raspi-system/api typecheck` と `pnpm --filter @raspi-system/web typecheck` を使う（TypeScript 7。API・Webとも数秒で終わる）
  - 先に `pnpm --filter "./packages/*" run build` と `pnpm --filter @raspi-system/api exec prisma generate` を流す。共通パッケージや Prisma の schema を変えたら流し直す（`typecheck` は作り直さない）
  - `dist` を作る `build`、ESLint、エディタは TypeScript 5.9 のまま。typescript-eslint が 7 に対応したら1つにまとめる
- ESLintとPrettierを使用
- 型安全性を重視
- 明示的な型注釈を推奨
- `any`の使用を避ける（lintで警告されます）
- エラーハンドリングを適切に実装

### 命名規則

- **変数・関数**: camelCase
- **クラス**: PascalCase
- **定数**: UPPER_SNAKE_CASE
- **ファイル**: 
  - ルート: `kebab-case.ts`（例: `employee-routes.ts`）
  - サービス: `camelCase.service.ts`（例: `employeeService.ts`）
  - コンポーネント: `PascalCase.tsx`（例: `EmployeePage.tsx`）

### ディレクトリ構造

新規モジュールを追加する際は、以下の構造に従う：

```
routes/{module}/
  ├── index.ts
  ├── {resource}/
  │   ├── index.ts
  │   ├── list.ts
  │   └── schemas.ts
```

## アーキテクチャ

### モノレポ構造

```
RaspberryPiSystem_002/
├── apps/
│   ├── api/          # Fastify APIサーバー
│   └── web/          # React Webアプリケーション
├── packages/
│   └── shared-types/ # 共有型定義
├── clients/
│   └── nfc-agent/   # NFCエージェント（Python）
└── infrastructure/
    └── docker/       # Docker設定
```

### API構造

- **Routes**: エンドポイントの定義
- **Services**: ビジネスロジック
- **Lib**: 共通ライブラリ（Prisma、認証など）
- **Plugins**: Fastifyプラグイン

### フロントエンド構造

- **Components**: Reactコンポーネント
- **Pages**: ページコンポーネント
- **Hooks**: カスタムフック
- **State**: XStateステートマシン
- **Services**: API呼び出し

## モジュール追加手順

### 1. APIルートの追加

```bash
# ディレクトリ作成
mkdir -p apps/api/src/routes/{module}/{resource}

# ルートファイル作成
touch apps/api/src/routes/{module}/{resource}/index.ts
```

### 2. サービス層の追加

```bash
# ディレクトリ作成
mkdir -p apps/api/src/services/{module}

# サービスファイル作成
touch apps/api/src/services/{module}/{resource}.service.ts
```

### 3. ルート登録

`apps/api/src/routes/index.ts`に新規モジュールのルートを登録：

```typescript
import { register{Module}Routes } from './{module}/index.js';

await register{Module}Routes(subApp);
```

### 4. フロントエンドページの追加

```bash
# ディレクトリ作成
mkdir -p apps/web/src/pages/{module}

# ページファイル作成
touch apps/web/src/pages/{module}/{Resource}Page.tsx
```

### 5. ルーティング登録

`apps/web/src/App.tsx`に新規ページのルートを登録：

```typescript
<Route path="{module}">
  <Route path="{resource}" element={<{Resource}Page />} />
</Route>
```

## デバッグ

### APIサーバー

```bash
# ログレベルを変更
LOG_LEVEL=debug pnpm dev

# Dockerコンテナのログ確認
docker compose -f infrastructure/docker/docker-compose.server.yml logs api

# コンテナ内でシェル実行
docker compose -f infrastructure/docker/docker-compose.server.yml exec api sh
```

### Webアプリケーション

```bash
# 開発モードで起動（ホットリロード有効）
cd apps/web
pnpm dev

# ブラウザの開発者ツールを使用
```

### リモートデバッグ（MacからRaspberry Pi 5へ）

本番 Pi5 上で `git pull`・`docker compose restart` などの手動操作は行わない。更新は [deployment.md](./deployment.md) の `scripts/update-all-clients.sh`、失敗・停止時の確認と復旧は [deploy-status-recovery.md](../runbooks/deploy-status-recovery.md) に従う。

詳細は [MacからRaspberry Pi 5へのSSH接続ガイド](./mac-ssh-access.md) を参照してください。

## トラブルシューティング

### 依存関係のエラー

```bash
# 依存関係を再インストール
rm -rf node_modules pnpm-lock.yaml
pnpm install
```

### データベース接続エラー

```bash
# Dockerコンテナの状態を確認
docker compose -f infrastructure/docker/docker-compose.server.yml ps

# データベースログを確認
docker compose -f infrastructure/docker/docker-compose.server.yml logs db
```

### Prismaエラー

```bash
# Prismaクライアントを再生成
cd apps/api
pnpm prisma generate

# マイグレーションをリセット（開発環境のみ）
pnpm prisma migrate reset
```

詳細は [トラブルシューティングナレッジベース](../knowledge-base/troubleshooting-knowledge.md) を参照してください。

## 参考資料

- [API概要](../api/overview.md)
- [アーキテクチャ概要](../architecture/overview.md)
- [デプロイメントガイド](./deployment.md)
- [AI Start Here](../AI_START_HERE.md)
