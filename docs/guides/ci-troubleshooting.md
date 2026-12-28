---
title: CIテスト失敗のトラブルシューティングガイド
tags: [CI/CD, トラブルシューティング, GitHub Actions]
audience: [開発者]
last-verified: 2026-07-16
related: [../knowledge-base/ci-cd.md, development.md]
category: guides
update-frequency: high
---

# CIテスト失敗のトラブルシューティングガイド

## `api-db-and-infra` の「Wait for PostgreSQL」で失敗する（`borrow_return` 等・フレーク）

**症状**: ジョブ `api` または `db-infra`（旧 `api-db-and-infra`）内の **`Wait for PostgreSQL`**（`scripts/ci/wait-for-postgres.sh`）が失敗し、ログに **参照先 DB 名**（例: `borrow_return`）が**存在しない**旨が出る。

**切り分け**: アプリ改修と**無関係**な一次失敗のとき、GitHub Actions ランナー上の **PostgreSQL コンテナ初期化／マイグレーション順**の一時的な不整合（**フレーク**）として扱う。

**対処（運用）**:
- GitHub UI または `gh run rerun <run_id> --failed` で**失敗ジョブのみ再実行**する
- 再実行で緑化する例: 2026-04-27 の PR #203 系 CI（記録: [KB-358](../knowledge-base/ci-cd.md#kb-358-api-db-and-infra-の-wait-for-postgresql-が-flake-するborrow_return-等)・[EXEC_PLAN.md](../../EXEC_PLAN.md) Surprises）

**再発防止（開発）**:
- 同一段階で連続再発する場合は、workflow の DB 起動手順・テスト用 DB 名の前提を `scripts/ci/` 側で点検する（**必要になったら** Issue/ADR に切り出す）

## Trivy（`aquasecurity/trivy-action`）が解決できない

**症状**: ログ先頭付近で `Unable to resolve action aquasecurity/trivy-action@...` と出てジョブが開始しない。

**対処**: ワークフローで **タグではなく commit SHA に pin** する。背景・手順・再発防止はナレッジ **[KB-310](../knowledge-base/ci-cd.md#kb-310-trivy-action-の-github-actions-参照解決失敗unable-to-resolve-action)** を参照（本リポジトリでは `.github/workflows/ci.yml` を SHA 固定で運用）。

## Trivy が web イメージの Caddy バイナリで CVE を検出してジョブが失敗する

**症状**: `Security scan (Trivy image web)` で `usr/bin/caddy` 由来の CRITICAL 等（例: **CVE-2026-30836** / `github.com/smallstep/certificates`）が報告され、CI が `failure` になる。

**対処（運用上の暫定）**: 上流で修正版 Caddy／ベースイメージへ追従できるまでの間、**`.trivyignore` に該当 CVE を追記**する（既存の KB-307 系 Trivy 運用と同様）。**恒久対策の代替にしない**こと——ベースイメージまたは Caddy の更新で解消できないかを別途追跡する。

**記録（2026-05-16）**: `security-docker`（web イメージ **`usr/bin/caddy`**・`github.com/golang/go`/`stdlib`）で **HIGH** 複数（**CVE-2026-33811**・**CVE-2026-33814**・**CVE-2026-39820**・**CVE-2026-39836**・**CVE-2026-42499**）が報告され **CI が失敗**。**`.trivyignore`** へ追記し **run `25956906908` で success**。コミット **`0e327378`**。**関連 PR/ブランチ**: **`feat/canonical-schedule-disappearance-current-keys`**（本体実装とは独立した **`chore(ci)`**）。
**記録（2026-05-28）**: 同じく `security-docker` の `Security scan (Trivy image web)` で **`usr/bin/caddy` / `stdlib`** の **HIGH 3件**（**CVE-2026-39823**・**CVE-2026-39825**・**CVE-2026-39826**）が報告され **run `26569170631` が failure**。ローカル `docker build -t raspisys-web:ci -f infrastructure/docker/Dockerfile.web .` と `trivy image --severity HIGH,CRITICAL --ignore-unfixed raspisys-web:ci` で再現し、**`.trivyignore`** へ追記して対処。
**記録（2026-10-26）**: Caddy を Go 1.27.3・v2.11.4 でソースビルドするようになり、api・web・Pi4 エージェント・hermes-answer-cache の公開済みイメージと `trivy fs` を除外なし（`--ignore-unfixed --severity HIGH,CRITICAL`）で走査して 0 件だったため、`.trivyignore` の 27 件と `security/dependency-exceptions.json` の対応項目を削除した。再び除外が必要になったら、両方に理由と期限を付けて追記する。

**参照**: [KB-231 追記節（2026-03-31）](../knowledge-base/api.md#kb-231-生産スケジュール登録製番上限の拡張8件20件とサイネージアイテム高さの最適化)（本事例の記録） / [ci-cd.md §セキュリティ例外](../knowledge-base/ci-cd.md)。

## ワークフロー構成（ジョブの見方）

CI は複数ジョブに分割されている。失敗時は **どのジョブか** を先に特定する。

| ジョブ名 | 役割 |
|----------|------|
| `repo-policy` | classifierとworkflow契約。docs-only PRではこのjobだけを実行 |
| `workspace-quality` | lint・共有package build/test・pnpm audit |
| `api` / `api-coverage` / `web` | 対象applicationのtestとbuild。APIは全eventでcoverage付き5 shard、`api-coverage`が合算して閾値判定 |
| `db-infra` | Prisma migration、backup/restore、monitoring |
| `deploy-contract` / `client` | deploy・inventory・Ansible・端末agentの隔離契約。`deploy-contract`は`contracts`・`python-release`・`python-pi4`・`python-rest`の4つを並べて実行（Python testの分け方は`scripts/ci/deploy_contract_python_tests.py`。手元の`run-deploy-contracts-local.sh`は`--part`なしで全部実行） |
| `docker-security` | Trivy（fs + image）とBuildx image build |
| `e2e-smoke` / `e2e-tests` | Playwright smokeとfull E2E（3 shard）。retryで通ったflaky testはstep summaryに出る |
| `ci-required` | 選択jobの成功と非選択jobのskipを集約する固定required check |

共通セットアップは [`.github/actions/setup-pnpm-monorepo`](../../.github/actions/setup-pnpm-monorepo/action.yml) に集約。PostgreSQL 待機は [`scripts/ci/wait-for-postgres.sh`](../../scripts/ci/wait-for-postgres.sh)。

**設計背景・audit ゲート・本番非デプロイ時の扱い**: [KB-353](../knowledge-base/ci-cd.md#kb-353-github-actions-のジョブ分割と-composite-action-による-ci-高速化2026-04-18)。

## 概要

GitHub ActionsのCIテストが失敗した場合、このガイドに従って問題を特定し、必要な情報をAIアシスタントに共有してください。

## ベストプラクティス

### 1. 失敗ログの取得方法

#### 方法A: GitHub ActionsのWeb UIから取得（推奨）

1. GitHubリポジトリの「Actions」タブを開く
2. 失敗したワークフローをクリック
3. 失敗したジョブ（例: `workspace-quality` / `api` / `deploy-contract`）をクリック
4. ログをコピー（右上の「Copy log」ボタン、または手動でコピー）

#### 方法B: GitHub CLIを使用

```bash
# 最新の失敗したワークフローのログを取得
gh run list --limit 1 --json databaseId --jq '.[0].databaseId' | xargs gh run view --log
```

### 2. ログの分析スクリプトを使用

分析スクリプトを使用して、重要な情報だけを抽出します：

```bash
# ログファイルを保存
# （GitHub ActionsのWeb UIからコピーしたログを ci-log.txt に保存）

# 分析スクリプトを実行
bash scripts/ci/analyze-failure.sh ci-log.txt
```

このスクリプトは以下を抽出します：
- 重要なエラーメッセージ
- テスト失敗の詳細
- PostgreSQL関連のエラー
- ビルドエラー
- 環境変数と設定
- テスト実行のサマリー
- タイムアウトエラー

### 3. AIアシスタントに共有する情報

以下の情報を含めてください：

#### 必須情報

1. **エラーメッセージの要約**
   - 主なエラーメッセージ（最初の3-5行）
   - エラーの種類（ビルドエラー、テストエラー、タイムアウトなど）

2. **失敗したステップ**
   - どのステップで失敗したか（例: "Run API tests"）
   - ステップの開始から失敗までのログ（20-30行程度）

3. **テスト実行のサマリー**
   - 実行されたテスト数
   - 失敗したテスト数
   - 失敗したテストの名前

#### 推奨情報

4. **環境情報**
   - Node.jsバージョン
   - pnpmバージョン
   - PostgreSQLの接続状態

5. **関連するコード変更**
   - 最近変更したファイル
   - コミットメッセージ

### 4. ログの共有形式

#### 良い例

```
CIテストが失敗しました。

失敗したステップ: Run API tests
エラーメッセージ:
  Error: Timeout of 30000ms exceeded
  at tests/integration.test.ts:45

テストサマリー:
  Test Files: 10 passed, 1 failed
  Tests: 84 passed, 2 failed

失敗したテスト:
  - POST /api/tools/loans/borrow - should borrow an item successfully
```

#### 悪い例

```
CIが失敗しました。ログ全体を添付します。
（数千行のログが含まれる）
```

## よくある問題と対処法

### 1. PostgreSQL接続エラー

**症状**: `connection refused`、`Can't reach database server at localhost:5432`、`database does not exist` エラー

**確認事項**:
- PostgreSQLコンテナが起動しているか
- データベース名が正しいか（`borrow_return`）
- 接続文字列が正しいか

**対処法**:
- **ローカルテスト時**: `pnpm test:postgres:start` でテスト用 PostgreSQL を起動してから `pnpm test` を実行。Prisma マイグレーションは `pnpm prisma migrate deploy` で適用
- **CI時**: CIワークフローの`Wait for PostgreSQL`ステップを確認、接続確認のログを確認

### 2. タイムアウトエラー

**症状**: `Timeout of 30000ms exceeded`

**確認事項**:
- テストの実行時間が長すぎないか
- データベースクエリが遅いか

**対処法**:
- `vitest.config.ts`のタイムアウト設定を確認
- テストの実行時間を確認

### 3. Prisma Client生成エラー

**症状**: `Prisma Client is not generated` エラー

**確認事項**:
- `Generate Prisma Client`ステップが実行されているか
- `DATABASE_URL`が設定されているか

**対処法**:
- CIワークフローの`Generate Prisma Client`ステップを確認

- 環境変数の設定を確認

### 4. ビルドエラー

**症状**: TypeScriptのコンパイルエラー

**確認事項**:
- 型エラーがないか
- インポートパスが正しいか

**対処法**:
- ローカルで`pnpm build`を実行して確認
- 型エラーを修正

### 5. E2Eスモーク（kiosk）が画面表示に失敗する

**症状**: Playwrightの`kiosk-smoke`でリンクが可視にならず失敗する（/kiosk でナビゲーションが表示されない）。

**チェックリスト（CIで再現性を確保するための最小セット）**:
1. PostgreSQLを起動しているか（`docker run ... postgres-e2e-smoke`）
2. Prisma Clientを生成したか（`pnpm prisma generate`）
3. migrateとseedを実行したか（`pnpm prisma migrate deploy` / `pnpm prisma db seed`）
4. seedに`client-key-raspberrypi4-kiosk1`が含まれているか
5. Vite devサーバーにAPI/WSプロキシがあるか（`vite.config.ts` で `/api` `/ws` を `http://localhost:8080` にフォワード）
6. Playwright起動時に以下を環境変数で渡しているか
   - `VITE_API_BASE_URL=http://localhost:8080/api`
   - `VITE_WS_BASE_URL=ws://localhost:8080/ws`
   - `VITE_DEFAULT_CLIENT_KEY=client-key-raspberrypi4-kiosk1`

**参考ファイル**:
- `.github/workflows/ci.yml`
- `apps/web/vite.config.ts`
- `playwright.config.ts`
- `apps/api/prisma/seed.ts`

### 6. lockfile更新忘れによる frozen-lockfile エラー

**症状**: `ERR_PNPM_OUTDATED_LOCKFILE` で CI が停止（例: shared-types に lint 依存を追加後）

**対処**:
- 依存追加後に必ず `pnpm install` を実行し、`pnpm-lock.yaml` を更新する
- CI では `--frozen-lockfile` がデフォルトのため、lockfile未更新だと止まる

### 7. クリーンアップステップでコンテナ未存在エラー

**症状**: `docker stop postgres-test && docker rm postgres-test` が「コンテナなし」で失敗し、ジョブが中断

**対処**:
- `.github/workflows/ci.yml` のクリーンアップを `docker stop ... && docker rm ... || true` にして未存在を許容

### 8. Lintエラー（import/order違反）

**症状**: `import/order` エラーでlintジョブが失敗

**エラーメッセージ例**:
```
error  There should be at least one empty line between import groups  import/order
error  `../client` import should occur before type import of `@raspi-system/shared-types`  import/order
```

**確認事項**:
- 新規ファイルを作成したか（特にテストファイル）
- import文の順序が正しいか（builtin → external → internal → parent/sibling → type）
- importグループ間に空行があるか

**対処法**:
- ローカルで `pnpm lint --fix` を実行して自動修正
- コミット前に必ず `pnpm lint --max-warnings=0` で確認
- 修正後、再度CIを実行して確認

**予防策**:
- 新規ファイル作成時は必ず `pnpm lint --fix` を実行してからコミット
- VS CodeのESLint拡張機能を有効化してリアルタイムで確認
- コミット前に `pnpm lint --max-warnings=0` で確認する習慣をつける

**参考**: Phase 8実装時に `contracts.client.test.ts` で同様のエラーが発生し、CI run #637-#640が失敗。`pnpm lint --fix` で修正後、run #641で成功。

### 8.5. ユニットテストで Prisma モデル未モック（TypeError: Cannot read properties of undefined (reading 'findMany')）

**症状**: サービス層のユニットテストで、`TypeError: Cannot read properties of undefined (reading 'findMany')` が発生し CI が失敗する。

**背景**: サービスが新たに Prisma モデル（例: `ProductionScheduleProcessingTypeOption`）を参照するようになったが、テストの Prisma モックにそのモデルが含まれていなかった。

**エラーメッセージ例**:
```
TypeError: Cannot read properties of undefined (reading 'findMany')
  at isValidProcessingType (production-schedule-command.service.ts:...)
```

**確認事項**:
- 失敗したテストがモックしている Prisma モデル一覧
- サービスが新規参照している Prisma モデル（`prisma.xxx.findMany` 等）
- テストの `vi.mock` または `prismaMock` に不足モデルがないか

**対処法**:
1. エラースタックから参照されているモデル名を特定（例: `productionScheduleProcessingTypeOption`）
2. テストの Prisma モックに該当モデルを追加（例: `productionScheduleProcessingTypeOption: { findMany: vi.fn().mockResolvedValue([]) }`）
3. テストケースに応じて `mockResolvedValue` の戻り値を調整（空配列・期待値など）
4. ローカルで `pnpm --filter @raspi-system/api test -- <該当テストファイル>` を実行して確認

**予防策**:
- サービスに新規 Prisma 参照を追加した際は、該当サービスのユニットテストを必ず実行
- モック対象の Prisma モデル一覧をテストファイル冒頭で明示しておく

**参考**: 2026-03-07 に `production-schedule-command.service.test.ts` で発生。`isValidProcessingType` が `ProductionScheduleProcessingTypeOption.findMany` を参照するようになったがモックが不足していた。`productionScheduleProcessingTypeOption.findMany` のモックを追加して解決。詳細は [production-schedule-kiosk-execplan.md](../plans/production-schedule-kiosk-execplan.md) の Surprises & Discoveries を参照。

### 8.6. Prisma JSONカラムへの Record<string, unknown> や null の代入でビルド失敗

**症状**: CIの`Build API`ステップで `tsc -p tsconfig.build.json` が失敗し、`Type 'Record<string, unknown> | null' is not assignable to type 'NullableJsonNullValueInput | InputJsonValue | undefined'` などの型エラーが発生する。

**背景**: Prisma の JSON カラム（`Json` 型）では、`null` を明示的に格納するには `Prisma.JsonNull` を指定する必要がある。TypeScript の `null` は直接代入できない。また `Record<string, unknown>` や配列を含むオブジェクトは `Prisma.InputJsonValue` へのキャストが必要。

**対処法**:
1. `null` を格納する場合: `params.value === null ? Prisma.JsonNull : (params.value as Prisma.InputJsonValue)` のように分岐
2. オブジェクトを格納する場合: `payload as Prisma.InputJsonValue` でキャスト
3. `import { Prisma } from '@prisma/client'` を追加

**参照パターン**: `apps/api/src/services/signage/signage.service.ts` の `toPrismaLayoutConfig` メソッド

**詳細**: [KB-299](../knowledge-base/ci-cd.md#kb-299-prisma-jsonカラムへの-recordstring-unknown-や-null-の代入でciビルド失敗)

### 11. `test:coverage` が `TypeError: minimatch is not a function` で失敗する（`test-exclude@6.0.0` と `minimatch@10.x` の非互換）

> **過去の記録**（現行: `apps/api` の coverage provider は `v8`（`package.json` の `test:coverage` と `vitest.config.ts`）。overrides は root `package.json` ではなく `pnpm-workspace.yaml` にあり、`glob: 10.5.0` / `minimatch: 10.2.3` 等で、`test-exclude` の override はない）

**症状**: CIの`Run API tests`ステップで、すべてのテストファイル（90件）が失敗し、以下のエラーが表示される:
```
TypeError: minimatch is not a function
❯ matches ../../node_modules/.pnpm/test-exclude@6.0.0/node_modules/test-exclude/index.js:99:36
❯ TestExclude.shouldInstrument ../../node_modules/.pnpm/test-exclude@6.0.0/node_modules/test-exclude/index.js:102:28
❯ IstanbulCoverageProvider.onFileTransform ../../node_modules/.pnpm/@vitest+coverage-istanbul@1.6.1_vitest@1.6.1/node_modules/@vitest/coverage-istanbul/dist/provider.js:167:27
```

**確認事項**:
- `package.json`の`pnpm.overrides`に`test-exclude`のバージョンが指定されているか
- `minimatch`のバージョンが`10.x`以上か（セキュリティ修正のため）
- `test-exclude@6.0.0`が`minimatch@10.x`と非互換か

**対処法**:
1. `package.json`の`pnpm.overrides`に`"test-exclude": "7.0.1"`を追加（`test-exclude@7.0.1`は`minimatch@10.x`に対応）
2. `test-exclude>glob: 7.2.3`のoverrideを削除（不要になったため）
3. `minimatch`のoverrideを`>=10.2.1`から`10.2.1`に固定（セキュリティ修正のため）
4. `pnpm install --no-frozen-lockfile`で依存関係を更新
5. ローカルで`pnpm --filter @raspi-system/api test:coverage`を実行して確認
6. CIを再実行して確認

**注意**:
- `test-exclude@6.0.0`は`minimatch@10.x`のESMエクスポート形式に対応していないため、`test-exclude@7.0.1`への更新が必要
- セキュリティ修正（`minimatch`のoverride）と互換性修正（`test-exclude`のoverride）を同時に行う場合は、両方の影響を確認する

**参考**: 2026-02-19に発生し、`test-exclude@7.0.1`へのoverride追加で解決。CI成功（Run ID `22163832946`）、デプロイ成功、実機検証で正常表示を確認。詳細は [knowledge-base/ci-cd.md#kb-270](../knowledge-base/ci-cd.md#kb-270-ciのvitest-coverageでtest-excludeとminimatchの非互換エラー) を参照。

### 9. 性能テストの失敗（`Run API tests (coverage shard)` 内の `performance.test.ts`）

**症状**: `Run API tests (coverage shard)` ステップで `performance.test.ts` が失敗し、CIが停止

**エラーメッセージ例**:
```
Error: Response time 2100ms exceeds threshold 1800ms
  at performance.test.ts:45
```

**確認事項**:
- 性能テストの閾値（`PERF_RESPONSE_TIME_THRESHOLD_MS`）が適切か（デフォルト: `1800ms`）
- テスト対象のAPIエンドポイントが正常に動作しているか
- データベースの負荷が高い状態でないか
- CI環境のリソース（CPU/メモリ）が不足していないか

**対処法**:
- ローカルで `pnpm test -- performance` を実行して再現性を確認
- 閾値を一時的に引き上げる（環境変数 `PERF_RESPONSE_TIME_THRESHOLD_MS` を設定）
- パフォーマンスの根本原因を調査（DBクエリの最適化、インデックス追加など）
- CI環境のリソース状況を確認（GitHub Actionsのログで確認）

**よくある原因**:
1. **クライアント認証不足**: `x-client-key` ヘッダーが必要なエンドポイントで未設定
   - 対処: テスト内で `createTestClientDevice()` を呼び出し、`x-client-key` を付与
2. **レスポンス形式の誤解**: JSONを期待しているが、実際はテキスト形式
   - 対処: `response.json()` ではなく `response.body.length` をチェック
3. **テストデータの一意制約衝突**: 固定の `apiKey` を使用して `ClientDevice` を作成
   - 対処: `createTestClientDevice()` で自動生成キーを使用（固定キーを避ける）
4. **認証前提の見落とし**: 管理系エンドポイント（例: `/api/tools/employees`, `/api/tools/items`）でJWTヘッダ未付与
   - 対処: 性能テストでは `createTestUser('ADMIN')` + `createAuthHeader(token)` を利用して `Authorization` ヘッダを明示的に付与

**参考**: フェーズ4第一弾実装時に、`performance.test.ts` で以下のトラブルが発生:
- `GET /api/kiosk/production-schedule/history-progress` が `401 CLIENT_KEY_REQUIRED` → テスト用クライアント作成で解決
- `GET /api/system/metrics` がJSONではなくテキスト → JSONパース依存を除去して解決
- 固定 `apiKey` による一意制約衝突（P2002）→ 自動生成キーへ修正して解決
- フェーズ4第二弾で追加した `/api/tools/employees`・`/api/tools/items` が `401 AUTH_TOKEN_REQUIRED` → JWTヘッダ付与で解決

詳細は [knowledge-base/api.md#kb-258](./../knowledge-base/api.md#kb-258-コード品質改善フェーズ2ratchet-型安全化lint抑制削減契約型拡張) を参照。

### 10. `test:coverage` が `ERR_INVALID_ARG_TYPE` で失敗する（`test-exclude` / `glob` 競合）

> **過去の記録**（現行: `apps/api` の coverage provider は `v8`（`package.json` の `test:coverage` と `vitest.config.ts`）。overrides は root `package.json` ではなく `pnpm-workspace.yaml` にあり、`glob: 10.5.0` / `minimatch: 10.2.3` 等で、`test-exclude` の override はない）

**症状**: ローカルで `pnpm --filter @raspi-system/api test:coverage` を実行すると、`test-exclude` 読み込み時に以下で停止する。

```text
TypeError [ERR_INVALID_ARG_TYPE]: The "original" argument must be of type function.
... test-exclude/index.js
```

**確認事項**:
- root `package.json` の `pnpm.overrides` に `glob` が強制指定されているか
- `apps/api` の coverage provider が `istanbul` 指定になっているか
- `apps/api` で Prisma Client が生成済みか（未生成だと別エラーを誘発）

**対処法（当時の手順）**:
1. `apps/api/package.json` の `test:coverage` を `--coverage.provider=istanbul` 付きで実行
2. root `package.json` の `pnpm.overrides` に `test-exclude>glob: 7.2.3` を維持
3. `pnpm install --no-frozen-lockfile` 後に `pnpm prisma generate` を実行
4. 再度 `pnpm --filter @raspi-system/api test:coverage -- <target>` で確認

**注意**:
- `test-exclude>glob` を外すと同エラーが再発するため、当時は維持が必要とした
- 依存を大きく更新するB2フェーズを実施する場合は、再度この項目の検証を行う

## ログの見方

### 重要な行を探す

1. **エラーメッセージ**: `Error:`, `✖`, `FAIL` を含む行
2. **スタックトレース**: エラーメッセージの直後の行
3. **テストサマリー**: `Test Files:`, `Tests:` を含む行
4. **環境情報**: `DATABASE_URL`, `NODE_ENV` を含む行

### ログの構造

```
Step: <ステップ名>
  → 実行中のコマンド
  → 出力
  → エラー（あれば）
```

## 関連ドキュメント

- [トラブルシューティングナレッジベース](../knowledge-base/ci-cd.md#kb-005-ciテストが失敗する)
- [開発ガイド](./development.md)
- [デプロイメントガイド](./deployment.md)
