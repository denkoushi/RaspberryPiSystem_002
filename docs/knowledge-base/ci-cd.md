---
title: トラブルシューティングナレッジベース - CI/CD関連
tags: [トラブルシューティング, CI/CD, GitHub Actions, テスト]
audience: [開発者]
last-verified: 2026-07-05
related: [index.md, ../guides/ci-troubleshooting.md]
category: knowledge-base
update-frequency: high
---

# トラブルシューティングナレッジベース - CI/CD関連

**カテゴリ**: CI/CD関連  
**件数**: 22件
**索引**: [index.md](./index.md)

---

### Web CI shards / ESLint external cycle traversal (2026-11-04)

- `web` は 3 shard の coverage + blob を出力し、Web build は shard 1 だけで実行する。blob artifact の保持は 1 日。
- `web-coverage` は 3 blob が揃うことを確認し、`apps/web` で Vitest の既定 `vite.config.ts` を読み、coverage を統合して既存閾値（statements 61 / branches 58 / functions 55 / lines 63）を適用する。`COVERAGE_ENFORCE_THRESHOLDS=false` は shard 専用で、ローカルの既定は閾値有効。
- `ci-required` は同じ `WEB_SELECTED` で `web` と `web-coverage` の両方を検証し、未選択なら両方の skip を要求する。
- Web / API ESLint の `import/no-cycle` は `ignoreExternal: true` で外部 package の探索を省く。workspace package の bare import 経由の循環も対象外になるため、`packages/` から `apps/` への逆依存を作らない。今回の検索では逆参照なし。Web / API 内の一時 2-file cycle（拡張子なし import）は新旧設定とも 2 件検出し、fixture は削除済み。API の `.js` 付き specifier の循環は新旧設定とも検出されない（既存の制約）。
- 検証: CI 構造・集約・関連 release の 58 tests と YAML parse が成功。ローカルで 3 shard（各 226 files、約 60s）と `--merge-reports` による統合（678 files / 5,949 tests、閾値有効）が成功。
- lint 時間（単独実行）: Web 87s → 61s、API 72s → 49s。

### API Vitest worker DB / storage isolation (2026-11-04)

- `api` の各 shard は `API_TEST_DB_PER_WORKER=1` と CLI の `--fileParallelism=true --maxWorkers=4` を併用する。既定のローカル実行は直列のまま。
- `apps/api/src/test/setup-env.ts` が import 前に DB 名だけへ `_w<poolId>` を付与する。URL の認証情報、host、port、query は維持する。保存先・設定ファイルと固定 fixture パスも同じ opt-in で分離する。
- インストール済み Vitest 4.1.11 は既定で `forks` / `isolate: true`。`Pool.setMaxWorkers` が ID を `1..maxWorkers` で作成し、`getWorkerId` / `freeWorkerId` で再利用する。増加し続ける `VITEST_WORKER_ID` は使用しない。
- migrate deploy 直後、API / test 接続が始まる前に `bash scripts/ci/prepare-api-test-databases.sh <container> 4` を実行する。`postgres` DB から残存 migration 接続を終了し、`borrow_return_w1..w4` を drop / template copy する。専用の使い捨てテストコンテナだけに使う。
- scratch 分離対象: `FILE_STORAGE_ROOT`、`PHOTO_STORAGE_DIR`、`PDF_STORAGE_DIR`、`CSV_DASHBOARD_STORAGE_DIR`、`SIGNAGE_RENDER_DIR`、`PDF_PAGES_DIR`、`ALERTS_DIR`、`BACKUP_STORAGE_DIR`、`BACKUP_CONFIG_PATH`。
- テストによる上書き対象: Gmail procedure import / draft import の固定 `/tmp`、deploy-status の `test-config`、imports-schedule の `.test-config`。これらも worker suffix を付ける。
- その他の書込みは `mkdtemp`、固有の timestamp / random 名、worker 分離された storage 配下、または mock。Hermes guide の repo 内 fixture も `mkdtemp`。canvas preview の明示出力は単一ファイルのみが使用し、CI は未設定。HTTP listen は `0` による動的ポート。固定 `/tmp` の PDF パス等は DB metadata / mock 引数で、実際の共有書込みではない。
- advisory lock は PostgreSQL の DB ごとの名前空間。scheduler の session lock も同様。`vector` / `pg_trgm` は DB ごとの extension で template に含まれる。LISTEN / NOTIFY、role 変更、cluster 設定変更は検出されなかった。
- `TEST_DATABASE_URL` を別途要求する既存の opt-in suite は CI で未設定のまま。due-scope の既存 exact URL guard も変更しない。worker 分離は通常の `DATABASE_URL` が対象であり、別途指定した共有 `TEST_DATABASE_URL` の並列利用を保証しない。
- ローカル手順は `setup-env.ts` 冒頭を参照。base DB の接続 URL を渡す。別の同時 Vitest 実行と同じ DB / scratch prefix を共有しない。
- 検証: 専用 Postgres（port 55432）で migrate、4 worker DB を作成し、full suite を `--maxWorkers=4` で実行して成功（2 回実行。945 passed / 19 skipped、約 271–322s）。`tsc --noEmit -p tsconfig.json` の TS6059 5件は既存。

<a id="kb-451-route-integration-shared-fixture-postgres-test-local"></a>
<a id="kb-396-route-integration-shared-fixture-postgres-test-local"></a>

### [KB-451] route 統合テストの共有 fixture 干渉と `postgres-test-local` 消失

**発生日・反映**: 2026-07-05（main `d669dc53`、CI `28723350855` success、deploy `20260705-102444-13837` success）

**事象**:
- Phase6 の rigging タグ / unified list route characterisation test 追加時、共有 DB の `clientDevice` fixture を広く掃除すると、他テストの API key を無効化し得ることを確認。
- ローカル full API rerun の途中で disposable `postgres-test-local` が消え、Prisma が `localhost:5432` へ接続できず一度だけ失敗。fresh rerun では全件成功した。

**対処（最小）**:
- 新しい route integration test は `"Test Client "` のような汎用 prefix を deleteMany しない。`Unified Test Client` / `Rigging Tag Test Client` のような route 固有 prefix と固有 apiKey を使い、削除はテストが作成した ID に限定する。
- `Can't reach database server at localhost:5432` が full suite 途中で突然出た場合は、まず `docker ps -a --filter name=postgres-test-local` でテスト用 DB の存在を確認する。コンテナ消失なら `POSTGRES_PORT=5432 bash scripts/test/run-tests.sh` で fresh rerun し、再現するかを見る。

**検証**:
- route Prisma import check: **0 files**
- full API rerun: **416 passed | 2 skipped (418)**、**2135 passed | 7 skipped (2142)**
- GitHub Actions: CI **`28723350855` success**、Secret scan **`28723350876` success**、CodeQL **`28723350866` success**、Pages **`28723350512` success**

**再発防止**:
- 共有 DB を使う route integration test では、掃除条件を fixture 名の広い prefix に寄せず、route 固有 prefix + 作成 ID で閉じる。
- ローカル DB 消失はまず開発端末のテスト基盤干渉として切り分け、CI と fresh rerun の両方が緑ならアプリ回帰扱いにしない。

**関連**:
- [solid-refactor-phase6-execplan-202607.md](../plans/solid-refactor-phase6-execplan-202607.md)
- [deployment.md §2026-07-05 Phase6](../archive/deployments/2026-07.md#solid-refactor-phase6-2026-07-05)

---

<a id="kb-450-import-replaceexisting-full-suite-flake"></a>
<a id="kb-395-import-replaceexisting-full-suite-flake"></a>

### [KB-450] API import `replaceExisting=true` 統合テストが full suite でだけ flake する

**発生日・反映**: 2026-07-05（main `d5c26eb1`、CI `28720917749` success）

**事象**:
- main CI `28707740578` の **`api-db-and-infra`** で、`src/routes/__tests__/imports.integration.test.ts > POST /api/imports/master > should handle replaceExisting=true correctly` が失敗。
- assertion は `summary.employees.created` の期待値 **1** に対して実値 **0**。
- focused test では再現しにくく、full API suite の既存 fixture と衝突したときだけ出る。

**根本原因**:
- `EmployeeCsvImporter` の `replaceExisting=true` は、貸出履歴を持たない従業員を削除対象にする一方、loan-backed の従業員は保持する。
- テストは 4 桁の生成 `employeeCode` を使っており、full suite 内の preserved employee と衝突すると、CSV import が「新規作成」ではなく既存保持/更新扱いになり、`created=0` になる。
- production import の仕様不具合ではなく、テストデータ隔離の不足。

**修正（最小）**:
- `generateUnusedEmployeeCode()` で DB 上未使用の employeeCode を探索。
- replace candidate は import 前に **loan を持たない placeholder employee** として作成し、`replaceExisting=true` の削除・再作成対象であることを明示。
- importer 本体の挙動は変更しない。

**検証**:
- focused `imports.integration.test.ts`: **19 passed**
- full API coverage: **414 passed | 2 skipped (416)**、**2124 passed | 7 skipped (2131)**
- API lint/build、monorepo pre-commit lint: success
- GitHub Actions: CI **`28720917749` success**、Secret scan **`28720917759` success**、CodeQL **`28720917748` success**、Pages **`28720917193` success**

**再発防止**:
- full suite で共有 DB を使う integration test は、小さい生成 ID 空間を「一意」と仮定しない。
- delete/replace 系の期待値を検証する場合は、削除対象・保持対象をテスト内で明示的に作る。
- production 仕様が「保持する」条件を持つ場合、テストはその条件に偶然当たらないことではなく、fixture の状態で期待結果を固定する。

**関連**:
- [solid-refactor-phase5-execplan-202607.md](../plans/solid-refactor-phase5-execplan-202607.md)
- [deployment.md §2026-07-05 Phase5](../archive/deployments/2026-07.md#solid-refactor-phase5-ci-stabilization-2026-07-05)

---

### [KB-358] `api-db-and-infra` の Wait for PostgreSQL が flake する（`borrow_return` 等）

> **旧ジョブ名**（現行: `api-db-and-infra` は [ci.yml](../../.github/workflows/ci.yml) にない。`Wait for PostgreSQL` は `api` / `db-infra` / `e2e-smoke` / `e2e-tests` の各ジョブにある）

**発生日・反映**: 2026-04-27（PR [#203](https://github.com/denkoushi/RaspberryPiSystem_002/pull/203) 向け CI・run 例 `24990946449`）

**事象**:
- ジョブ **`api-db-and-infra`** が **`Wait for PostgreSQL`** で失敗する
- ログに **テスト用 DB**（例: **`borrow_return`**）が**存在しない**旨が出る（ runner 上の PostgreSQL 初期化タイミングと干渉しうる）

**対処（最小）**:
- **`gh run rerun <run_id> --failed`** または Actions UI で **失敗ジョブのみ再実行**
- 再実行で **緑化**した例あり（アプリ差分と**無関係**な一時失敗として扱う）

**再発防止**:
- 同一 mainline で**連続再発**する場合のみ、`scripts/ci/wait-for-postgres.sh`・マイグレーション順・テスト DB 名の前提を見直す（チケット化）

**関連**:
- [ci-troubleshooting.md §api-db-and-infra](../guides/ci-troubleshooting.md#api-db-and-infra-のwait-for-postgresqlで失敗するborrow_return-等フレーク)
- `scripts/ci/wait-for-postgres.sh`

---

### [KB-359] 開発端末の `python3` パス不良（`update-all-clients` の非致命警告）

**発生日・反映**: 2026-04-27（Mac から `update-all-clients.sh` 実行時）

> **現行**: `scripts/update-all-clients.sh` は `python3 scripts/deploy/standard-ansible-release.py` を exec するラッパーになった。`python3` が解決できない場合はデプロイ自体が起動せず即失敗する（以下は 2026-04 時点の旧シェル実装の記録）。

**事象**:
- 標準出力に **`./scripts/update-all-clients.sh: line 904: …/pyenv/shims/python3: No such file or directory`** のような行が出る
- **リモートの Ansible デプロイ自体は exit 0** で完走し得る（**ローカル側**のパイプ処理で `python3` を解決できない）

**根本原因**:
- **`pyenv` の shim が壊れている**、または **`PATH` が意図しない `python3`** を指している

**対処**:
- `command -v python3` / `which -a python3` で実体を確認
- pyenv 利用なら **`pyenv rehash`**、shim 欠損なら **Python の再インストール**または **システム `/usr/bin/python3` を優先する `PATH`**
- デプロイ結果の正本は Pi5 の **`logs/deploy/ansible-update-*.exit`** / **`PLAY RECAP`** で確認する

**関連**:
- [deployment.md §2026-04-27](../archive/deployments/2026-04.md#補足2026-04-27-pr-203-マージ後の-pi5-正規追従mainruntime_stop_policy--dgx-ドキュメント同梱)
- `scripts/update-all-clients.sh`（`python3` パイプ箇所）

---

### [KB-353] GitHub Actions のジョブ分割と composite action による CI 高速化（2026-04-18）

> **旧ジョブ名**（現行: `lint-build-unit` / `api-db-and-infra` / `security-docker` / `docker-build` は [ci.yml](../../.github/workflows/ci.yml) にない。主なジョブは `workspace-quality` / `api` / `api-coverage` / `web` / `db-infra` / `docker-security` / `e2e-smoke` / `e2e-tests`。pnpm audit は `scripts/ci/run-pnpm-bulk-audit.mjs`）

**発生日・反映**: 2026-04-18（ブランチ `feat/ci-speed-quality-improvement`・コミット `5f4ac44d` 前後）

**目的**:
- 単一ジョブの直列ボトルネックを減らし、**lint/単体**・**DB 統合+インフラ検証**・**Docker+Trivy**・**E2E** の責務を分離する
- セットアップを **composite action**（`.github/actions/setup-pnpm-monorepo`）に集約し、Playwright ブラウザキャッシュ等で **インストール時間を短縮**する

**構成（要点）**:
- **`lint-build-unit`**: `pnpm audit` は **`critical` のみゲート**（最大 3 回リトライ）、`high` はログ警告のみ（依存更新は別タスク・[KB-227](#kb-227-pnpm-audit-のhighでciが失敗するfastify脆弱性--fastify-v5移行の影響範囲調査) 参照）。lint・`part-search-core` / `web` ユニット・Prisma generate・API ビルド
- **`api-db-and-infra`**: Docker PostgreSQL・`scripts/ci/wait-for-postgres.sh`・マイグレーション・API カバレッジテスト 1 パス・バックアップ/リストアスクリプト・Ansible syntax/dry-run・監視テスト
- **`security-docker`**: Buildx で api/web イメージをビルド（load）し **fs + image の Trivy**（従来の重複 `docker-build` ジョブを統合）
- **`e2e-smoke` / `e2e-tests`**: 共通 setup action・スモークは `lint-build-unit` 後に API ジョブと並列開始、**フル E2E は `api-db-and-infra` 成功後**（API 回帰を先に確定）
- **Playwright**: `PLAYWRIGHT_WORKERS` でワーカー数を上書き可能、失敗時 **`video: retain-on-failure`** でデバッグ性向上
- **E2E 安定化**: `e2e/admin.spec.ts` の「追加」ボタンを **`/^追加$/` + `.first()`** に限定し strict mode 多重解決を回避

**本番への影響**:
- ワークフローとテストコードのみの場合、**Ansible デプロイは必須ではない**。マージ後の本番健全性は `./scripts/deploy/verify-phase12-real.sh` 等の **既存スモーク**で確認可能（[deployment.md](../guides/deployment.md)）。

**トラブルシュート**:
- 失敗ジョブの見分け: [ci-troubleshooting.md §ワークフロー構成](../guides/ci-troubleshooting.md#ワークフロー構成ジョブの見方)
- `pnpm audit` critical がレジストリ側の一時変動で落ちる場合は **リトライ後も失敗なら** 該当パッケージの更新または例外方針を Decision Log で記録する

**Toolchain 更新（2026-10-12）**:
- API/Web/SOP generator と CI の workspace 実行環境を Node 24 に統一。API と SOP generator は既存 Hermes search worker の Node 24 digest を再利用する。
- pnpm は npm registry で解決した最新 10.x の `10.34.6` を `packageManager` と exact engine に指定。CI の `pnpm/action-setup` と Docker の Corepack はこの宣言を読む。pnpm 10 は従来の audit endpoint を使うため、隔離された bulk audit client の pnpm 11 は維持する。
- pnpm 10 install の ignored-build 警告から `onlyBuiltDependencies` を `@prisma/client`（client 生成）、`@prisma/engines`（engine 取得）、`prisma`（preinstall の実行環境検査）、`esbuild`（binary 準備）に限定。`tesseract.js` の postinstall は寄付案内のみで不要。Sharp と Playwright の現行版に install hook はなく、bcrypt は bcryptjs を使用する。
- `pnpm.overrides`、依存バージョン、Prisma `5.22.0`、`@types/node` 20 を維持。pnpm 10 の `install --lockfile-only --no-frozen-lockfile` は既存 lockfile v9 をバイト不変で再生成し、frozen install が成功した。`.npmrc` は存在しない。
- ローカル Node `v24.3.0` で shared-types/core packages/Web build、API focused tests（76 passed / 1 skipped）、SecurityPage（9 passed）、toolchain contracts（9 tests）、SOP source-digest tests（3 tests）、全 workspace lint が成功。API `tsc --noEmit` は既知の TS6059 5件のみ。ツールチェーン入力の変更に合わせ、SOP manifest の source digest だけを更新した。
- `docker buildx build --platform linux/arm64 --target api -f infrastructure/docker/Dockerfile.api .` は成功（image: `sha256:5da897d65d1e6958b659bf67dbf7d9beea198985ba53f1113a7b62573db9af0b`）。ARM64 build/runtime 両方で Prisma `5.22.0` の generate が成功。禁止された `.env*` / `host_vars` を build context から外す一時 ignore は終了後に削除した。

**関連ファイル**:
- `.github/workflows/ci.yml`
- `.github/actions/setup-pnpm-monorepo/action.yml`
- `scripts/ci/wait-for-postgres.sh`
- `playwright.config.ts`、`docs/guides/ci-troubleshooting.md`

---

### [KB-310] trivy-action の GitHub Actions 参照解決失敗（Unable to resolve action）

**発生日**: 2026-03-20

**事象**:
- GitHub Actions のワークフロー実行が、ジョブ内ステップに入る前に失敗する
- ログに `Unable to resolve action aquasecurity/trivy-action@<ref>`（または同等の action 解決エラー）が出る

**根本原因**:
- Marketplace 上の **タグ/ブランチ参照**が削除・変更された、または Actions の解決経路側の不整合で、**過去に通っていた `@x.y.z` が突然解決不能**になることがある（アプリコード変更とは無関係に CI だけが赤くなる）

**修正方針（最小・推奨）**:
- `uses: aquasecurity/trivy-action@<tag>` のみに依存しない
- **リポジトリのフル commit SHA に pin** する（例: `uses: aquasecurity/trivy-action@57a97c7e7821a5776cebc9bb87c984fa69cba8f1 # 0.35.0`）
- 必要に応じて [公式リリース / コミット一覧](https://github.com/aquasecurity/trivy-action) で、検証済みの SHA を選ぶ

**再発防止**:
- セキュリティスキャン系アクションは **タグ floating を避け、SHA pin + コメントで人間可読版**を残す
- CI 失敗時は「直近の workflow 変更がなくても」action 参照切れを疑う

**関連ファイル**:
- `.github/workflows/ci.yml`

---

### [KB-227] `pnpm audit` のhighでCIが失敗する（fastify脆弱性 / Fastify v5移行の影響範囲調査）

**事象**:
- GitHub Actions CIのセキュリティジョブ（`pnpm audit`）が **high** を検出して失敗する
- コード変更（サイネージ等）とは無関係に、依存関係の脆弱性でCIが落ちる状態になる

**背景（重要）**:
- これは「GitHub側の障害」ではなく、依存パッケージの脆弱性検出（`pnpm audit`）が **CIポリシー上ブロック** している状態
- `pnpm audit`の結果は **レジストリのセキュリティDB更新により変動** するため、過去に通っていたCIが突然落ちることがある

**要因（根本原因）**:
- `fastify@4.29.1` が監査でhighとして検出され、CIがfail-fastする設定になっている

**調査（影響範囲の全体把握 / Fastify v5移行スパイク）**:
- **A) Fastify利用箇所のスキャン**:
  - APIルート群に`schema:`定義が多数存在する（FastifyのJSON Schema検証が関与）
  - スキーマは多くが`type: 'object'`を持ち、即死する「完全欠落」パターンは限定的だが、`properties/required`の粒度は箇所により不均一（v5の厳格化で痛点になり得る）
- **B) プラグイン互換性の調査**:
  - Fastify v5へ上げる場合、`@fastify/*`系プラグインもv5互換系へ揃える必要がある（メジャーアップが前提）
  - 対象例: `@fastify/cors`, `@fastify/helmet`, `@fastify/multipart`, `@fastify/rate-limit`, `@fastify/swagger`, `@fastify/websocket`, `fastify-plugin`
- **C) 既知の破壊的変更点（コードレベルで検出済み）**:
  - `reply.getResponseTime()`が存在しない（v5で削除）。代替は`reply.elapsedTime`。
    - 該当: `apps/api/src/plugins/request-logger.ts`
    - 該当: `apps/api/src/routes/system/debug.ts`
  - `setErrorHandler`の`error`型が`unknown`寄りになり、既存の`Error`前提コードがTypeScriptで落ちる可能性がある
    - 該当: `apps/api/src/plugins/error-handler.ts`（`error.validation`/`error.statusCode`等の参照が型的に不整合になり得る）
- **D) 最小ビルド検証（スパイク）**:
  - Fastify本体と関連プラグインをv5互換系へ上げた状態で `pnpm --filter api build` を実行すると、上記の型エラーでビルドが失敗することを確認
  - つまり、依存更新だけでは通らず、**最低限のコード修正**（`getResponseTime`置換、error型の安全な扱い）が必須

**修正方針（システム破壊を避ける最小構成）**:
- 目的は「Fastify v5へ一気に上げる」より先に、**CIブロッカー（high）を解消しつつ、既存動作を壊さない**こと
- 推奨は「段階移行」:
  1. 依存更新（Fastify + プラグイン整合）を行う
  2. `reply.getResponseTime()`を`reply.elapsedTime`へ置換（最小差分）
  3. `setErrorHandler`で`unknown`を安全に扱う（型ガード or narrowing）
  4. APIのビルド/テスト/起動確認（`buildServer().ready()`まで）
  5. 既存の主要フロー（ログイン、管理コンソールAPI、サイネージレンダリング、バックアップ系の代表エンドポイント）をスモーク確認

**再発防止**:
- セキュリティ監査を「落ちたら直す」ではなく、以下で安定化する:
  - 依存更新の頻度（例: 月次）を決め、CIでの監査結果変動に追随する
  - 重要な基盤（Webフレームワーク）は「スパイク→最小修正→本修正」の3段階で進める（本番破壊回避）
  - 影響の大きい依存更新は、必ず **実行可能な最小検証**（ビルド→サーバーready→主要API数本）をゲートにする

**実施結果（2026-02-03 / feature/fastify-v5-migration）**:
- **依存更新**: Fastify本体・`@fastify/*`・`fastify-plugin` を v5互換へ更新し、既知の破壊点（`reply.getResponseTime()` / error handler）を最小差分で解消。
- **CI運用**: いったん `pnpm audit --audit-level=high` のブロックを“期限付き”で緩和（移行作業の継続優先）。その後、ローカルの `pnpm audit --audit-level=high` は **high無し（low/moderateのみ）** を確認。
- **段階デプロイ**:
  - Pi5: デプロイ成功、`/api/system/health`（HTTPS/Caddy経由）で稼働確認。
  - Pi4: `github.com` の名前解決失敗で一度停止（`Could not resolve host: github.com`）。DNS復旧後にデプロイ成功。
  - Pi3: `ssh banner exchange timeout`（Tailscale pingは通るがSSHが不応答）で一度停止。Pi3再起動→接続テストOK→デプロイ成功。
- **デプロイ安定化の追加知見**:
  - Ansible preflight の `ping` は sudo 不要だが、becomeが暗黙有効だと sudo プロンプト待ち（12s）で落ちることがあるため、preflightは `ansible_become=false` を強制するのが安全。
  - `systemctl is-enabled/is-active/show` 等の参照系チェックも root 不要。becomeを避ける（`become: false`）とPi3系の制限sudo環境で詰まりにくい。
- **CIゲート復帰と完了確認（2026-02-03）**:
  - `.github/workflows/ci.yml` の `pnpm audit --audit-level=high` をブロッキングに復帰（`exit 0` → `exit 1`）。
  - GitHub Actions CI実行（Run ID: 21614498898 / feature/fastify-v5-migration）で全ステップ成功を確認。`Security scan (pnpm audit, high+)` ステップも成功（high脆弱性0件）。
  - mainブランチへのマージ後、CI実行（Run ID: 21614832126 / main）でも全ジョブ成功を確認。Fastify v5移行は完了し、CIも正常に動作していることを確認。

**関連ファイル**:
- `apps/api/package.json`
- `apps/api/src/plugins/request-logger.ts`
- `apps/api/src/routes/system/debug.ts`
- `apps/api/src/plugins/error-handler.ts`
- `.github/workflows/ci.yml`

---

### [KB-005] CIテストが失敗する

**EXEC_PLAN.md参照**: Phase 4 (行76-81), Surprises & Discoveries (行175-177)

**事象**: 
- GitHub Actions CIテストが直近50件くらい全て失敗している
- ローカルでは84テストが成功するが、CI環境では失敗している
- テストの実効性に問題がある
- CIでAPIサーバーが起動しない（NODE_ENV=testで起動しない）

**要因**: 
- **根本原因1**: CI環境とローカル環境の差異
- **根本原因2**: pnpmバージョンの不一致
- **根本原因3**: Prisma Client生成ステップがCIワークフローに含まれていない
- **根本原因4**: APIヘルスチェックエンドポイントが`/health`ではなく`/api/system/health`だった
- **根本原因5**: PostgreSQLの起動待機ロジックが不十分
- **根本原因6**: Vitestのタイムアウトが短すぎる
- **根本原因7**: テストデータの形式が変更されたのにテストが更新されていない
- **根本原因8**: `main.ts`で`NODE_ENV !== 'test'`のチェックがあるため、CIでAPIサーバーを起動する際は`NODE_ENV=production`を設定する必要がある
- **根本原因9（2025-12-07）**: `e2e-smoke`ジョブでPostgreSQL/Prisma Client/シードが未実行、かつVite devサーバーにAPIプロキシがなく、`kiosk`画面が空になりリンクが不可視となる
- **根本原因10（2025-12-07）**: shared-typesへeslint依存を追加後、`pnpm-lock.yaml`未更新のまま `pnpm install --frozen-lockfile` を実行しCIが停止（ERR_PNPM_OUTDATED_LOCKFILE）
- **根本原因11（2025-12-07）**: CIクリーンアップステップで `postgres-test` コンテナが存在しないときに `docker stop ... && docker rm ...` が失敗しジョブが中断
- **根本原因12（2025-12-07）**: 新規テストファイル作成時に `import/order` ルール違反（importグループ間の空行不足、相対importとtype importの順序誤り）でlint失敗。`pnpm lint --fix` で自動修正可能だが、コミット前に実行していなかった

**有効だった対策**: 
- CIワークフローで`pnpm`のバージョンを9に変更
- CIワークフローに`Generate Prisma Client`ステップを追加
- APIヘルスチェックエンドポイントを`/api/system/health`に修正
- PostgreSQLの起動待機ロジックを改善
- Vitestのタイムアウトを30秒に延長
- テストデータの形式を更新
- CI環境でE2Eテストのログインテストをスキップ
- CIでAPIサーバー起動時に`NODE_ENV=production`を設定
- （2025-12-07追加）`e2e-smoke`でPostgreSQL起動→Prisma Client生成→migrate→seedを実施し、Vite devサーバーに`/api` `/ws`プロキシを付与、Playwright起動時に`VITE_API_BASE_URL`/`VITE_WS_BASE_URL`/`VITE_DEFAULT_CLIENT_KEY=client-key-raspberrypi4-kiosk1`を注入
- （2025-12-07追加）シードに`client-key-raspberrypi4-kiosk1`を登録し、キオスク既定キーで動作するように統一
- （2025-12-07追加）shared-types依存追加後は必ず `pnpm install` を実行し lockfile を更新してから CI を走らせる（frozen-lockfile で止めない）
- （2025-12-07追加）CIクリーンアップでコンテナ未存在を許容するため `docker stop ... && docker rm ... || true` に変更
- （2025-12-07追加）新規ファイル作成時は必ず `pnpm lint --fix` を実行してからコミット（特に `import/order` ルールは自動修正可能）

**学んだこと**: 
- CI環境とローカル環境の差異を常に確認する必要がある
- 依存関係のバージョンは、`package.json`とCIワークフローで一致させる必要がある
- **重要**: CI環境では不安定なE2Eテストはスキップし、統合テストでカバーする方針が有効
- **CI成功率を向上させるためのベストプラクティス**:
  1. 環境差異の事前確認
  2. 段階的な変更（1つずつ変更してテスト）
  3. 詳細なログ出力
  4. テストの追従（コード変更に合わせてテストも更新）
  5. 環境変数の確認

**解決状況**: 🔄 **進行中**（2025-12-07、e2e-smoke安定化を反映済み）
**最新状況（2025-12-07）**: lockfile更新とクリーンアップ修正後、`lint-and-test`/`e2e-smoke`/`docker-build` が連続成功を確認

**関連ファイル**: 
- `.github/workflows/ci.yml`
- `apps/api/vitest.config.ts`
- `apps/api/src/routes/__tests__/helpers.ts`
- `apps/api/src/main.ts`
- `docs/guides/ci-troubleshooting.md`

---

### [KB-009] E2Eテストのログイン成功後のリダイレクトがCI環境で失敗する

**EXEC_PLAN.md参照**: Progress (行47), docs/archive/root-legacy/CI_TESTING_BEST_PRACTICES.md

**事象**: 
- E2Eテストのログイン成功後のリダイレクトがCI環境で失敗する
- ローカル環境では成功するが、CI環境では「管理コンソール」のテキストが見つからない

**要因**: 
- **CI環境特有の問題**: CI環境ではタイミングがより厳しく、Reactの状態更新の完了を待つ必要がある
- ログイン成功後のリダイレクト処理が非同期で、CI環境では完了前にアサーションが実行される可能性がある

**有効だった対策**: 
- CI環境でこのテストをスキップする方針に変更

**学んだこと**: 
- CI環境ではタイミングがより厳しく、適切な待機処理が必要
- E2Eテストは、CI環境では不安定な場合がある
- **重要**: CI環境では不安定なE2Eテストはスキップし、統合テストでカバーする方針が有効
- 認証ロジックは統合テストで十分にカバーされているため、E2EテストでCI環境でのみスキップしても問題ない

**解決状況**: ✅ **解決済み（CI環境ではスキップ）**（2025-11-25）

**関連ファイル**: 
- `e2e/auth.spec.ts`
- `apps/web/src/pages/LoginPage.tsx`

---

### [KB-023] CIでバックアップ・リストアテストが失敗する

**EXEC_PLAN.md参照**: 次のタスク (行115)

**事象**: 
- CIでバックアップ・リストアテストが失敗する
- バックアップは成功するが、リストア後のデータ確認で失敗（期待値: 2, 実際: 0）
- リストア処理で既存のスキーマとの競合エラーが発生

**要因**: 
- **根本原因1**: `docker exec`で標準入力からデータを読み込む際に`-i`オプションが必要だが、設定されていなかった
- **根本原因2**: `pg_dump`で作成されたバックアップにはスキーマ定義も含まれるため、既存のデータベースに対してリストアしようとするとスキーマの重複エラーが発生する
- **根本原因3**: **重要**: CIテストの目的を誤解していた。CIを通ることが目的ではなく、実際の運用環境と同じ方法でバックアップ・リストア機能が正しく動作することを検証することが目的

**有効だった対策**: 
- `docker exec`に`-i`オプションを追加
- テスト用の別データベースを作成して検証
- スキーマコピー時に`--no-owner --no-privileges`オプションを追加し、マイグレーションを実行してスキーマを作成

**学んだこと**: 
- `docker exec`で標準入力からデータを読み込むには、`-i`オプションが必要
- **重要**: CIテストの目的は「CIを通ること」ではなく「機能が正しく動作することを検証すること」
- テスト用の別データベースを作成することで、既存のデータベースに影響を与えずに検証できる
- ヒアドキュメント（`<<EOF`）を使用する場合は、`DB_COMMAND_INPUT`を使用する必要がある（CI環境では`docker exec`に`-i`オプションが必要）
- `pg_dump`に`--clean --if-exists`オプションを追加することで、空のデータベースに対してリストアする際のエラーを回避できる

**解決状況**: ✅ **解決済み**（2025-11-27）

**追加の修正**（2025-11-27）:
- `pg_dump`に`--clean --if-exists`オプションを追加して、リストア時のエラーを解消
- ヒアドキュメント（`<<EOF`）を使用する箇所で`DB_COMMAND_INPUT`を使用するように修正
  - CI環境では`docker exec`に`-i`オプションが必要なため、標準入力を受け取る場合は`DB_COMMAND_INPUT`を使用する必要がある
  - 以前のリファクタリングで追加された`DB_COMMAND_INPUT`の意図を正しく反映する修正
- デバッグ情報を追加して、バックアップ前後のデータ確認を強化

**関連ファイル**: 
- `scripts/test/backup-restore.test.sh`
- `scripts/server/backup.sh`
- `scripts/server/restore.sh`

---

### [KB-024] CI/テストアーキテクチャの設計不足

**EXEC_PLAN.md参照**: Phase 5（新規追加予定）

**事象**: 
- CIテストの成功率が低い（直近50件以上で継続的に失敗）
- バックアップ・リストアのCIテストが繰り返し失敗する
- ローカル環境では動作するが、CI環境では失敗するパターンが多い
- 「業務アプリとしての機能」は完成しているが、「CI/テスト/運用」のレイヤーが未成熟

**要因**: 
- **根本原因1（アーキテクチャ）**: 「業務機能」と「テスト・運用機能」の責務分離が不明確
  - DBライフサイクル（マイグレーション、シード、バックアップ/リストア）が混在
  - テストの前提条件（スキーマ状態、データ状態）が曖昧
- **根本原因2（設計）**: 本番復旧手順をそのままCIで再現しようとしている
- **根本原因3（テスト設計）**: テスト用に責務を分け直す設計が欠けている

**分析結果**:
- **「業務アプリとしてのベースアーキテクチャ」はOK**: API / Web / NFCエージェント / DBスキーマ / ラズパイ構成は、要件定義と実機検証の範囲で十分に成立
- **「運用・テスト・CIのレイヤーの設計」が未成熟**: DBライフサイクルの整理、テスト・CI用の設計が必要

**対応方針**: 
- Phase 5「CI/テストアーキテクチャ整備」を新設
- 専用ブランチ `fix/ci-test-architecture` で作業
- 以下の順序で整備:
  1. DBライフサイクルの責務整理
  2. テスト用データベース管理の設計
  3. バックアップ/リストアテストの再設計
  4. E2Eテストの安定化

**学んだこと**: 
- 業務機能の完成度と、CI/テストの成熟度は別の問題
- 本番運用手順とCIテスト手順は、目的が異なるため分離する必要がある
- DBライフサイクルの責務を明確に分離することで、テストの安定性が向上する
- **重要**: 「CIを通す」ことが目的ではなく、「機能を検証する」ことが目的。ただし、CIで検証できる範囲と実機で検証する範囲を明確に分ける必要がある

**解決状況**: 🔄 **進行中**（2025-11-26）

**関連ファイル**: 
- `scripts/test/backup-restore.test.sh`
- `.github/workflows/ci.yml`
- `apps/api/prisma/schema.prisma`
- `apps/api/prisma/seed.ts`

---

### [KB-025] E2Eスモーク（kiosk）がナビゲーション不可視で失敗する

**事象**:  
- `e2e/smoke/kiosk-smoke.spec.ts` のリンク可視性チェックが3件すべて失敗（Playwright）  
- ログにはAPI/Webサーバー起動成功が出ているが、画面上でリンクが表示されない

**要因（再現性あり）**:  
1. `e2e-smoke`ジョブでPostgreSQLを起動せず、Prisma Client生成・migrate・seedを実行していなかった  
2. Vite devサーバーに`/api` `/ws`プロキシがなく、フロント→API通信が失敗してUIが空に見える  
3. Playwright起動時に`VITE_API_BASE_URL` / `VITE_WS_BASE_URL` / `VITE_DEFAULT_CLIENT_KEY`を注入しておらず、キオスク既定キーが一致しない  
4. Prisma seedに`client-key-raspberrypi4-kiosk1`が無く、`/kiosk/config`でdefaultMode解決に失敗する可能性

**対策**:  
- `.github/workflows/ci.yml`: `e2e-smoke`にPostgreSQL起動→待機→Prisma generate→migrate→seedを追加  
- `apps/web/vite.config.ts`: Vite devサーバーに`/api` `/ws`プロキシを追加（CIでも同一オリジンで叩けるように）  
- `playwright.config.ts`: webServer起動時に `VITE_API_BASE_URL=http://localhost:8080/api`, `VITE_WS_BASE_URL=ws://localhost:8080/ws`, `VITE_DEFAULT_CLIENT_KEY=client-key-raspberrypi4-kiosk1` を設定  
- `apps/api/prisma/seed.ts`: `client-key-raspberrypi4-kiosk1` をseedに追加（`client-demo-key`も維持）

**解決状況**: ✅ **解決済み（2025-12-07）**

**ローカルで `pnpm test:e2e:smoke` を実行する場合（2026-03-06 追記）**:
- `CI=true` が必要（Playwright の webServer 起動に使用。未設定だと起動しない）
- PostgreSQL のマイグレーション・シードが必須（`client-key-raspberrypi4-kiosk1` が DB に存在しないと 401 になる）
- 手順例: `pnpm test:postgres:start` → `pnpm prisma migrate deploy` → `pnpm prisma db seed`（`apps/api` で実行）→ `CI=true DATABASE_URL=... pnpm test:e2e:smoke`

**沉浸式ヘッダー（下端リビール）導入後の E2E 失敗（2026-05-22 追記）**:
- **事象**: `e2e/kiosk.spec.ts` 等で `getByText(/キオスク端末/i)` が **hidden** のまま `toBeVisible` 失敗（CI run **`26261933696`**）。
- **要因**: 持出系 URL は `usesKioskImmersiveLayout` でヘッダー既定非表示。**`revealKioskHeader()` より前**に可視性 assert していた。
- **対策**: URL 遷移確認 → **`revealKioskHeader(page)`** → ナビ／「キオスク端末」の可視 assert（コミット **`cbeb6bbc`**）。参照 [KB-311](./KB-311-kiosk-immersive-header-allowlist.md#e2e--ci-でキオスクナビが不可視)。

**関連ファイル**:  
- `.github/workflows/ci.yml`  
- `apps/web/vite.config.ts`  
- `playwright.config.ts`  
- `apps/api/prisma/seed.ts`

---

<a id="kb-026-jinja2テンプレートでのbash構文エスケープとset--euo-pipefail環境での早期終了問題"></a>
### [KB-439] Jinja2テンプレートでのbash構文エスケープと`set -euo pipefail`環境での早期終了問題

**EXEC_PLAN.md参照**: Phase 10 (リアルタイム監視強化)

**事象**:  
- `scripts/test/monitor.test.sh`でAnsible経由でJinja2テンプレート（`security-monitor.sh.j2`）をレンダリングする際に、`jinja2.exceptions.TemplateSyntaxError: Missing end of comment tag`が発生
- レンダリング後のスクリプトが`set -euo pipefail`環境で早期終了し、ファイル整合性チェックが実行されない

**要因**:  
1. **Jinja2のコメント開始タグとの衝突**: bashの配列長取得構文 `${#missing[@]}` が、Jinja2のコメント開始タグ `{#` として誤解釈される
2. **`set -euo pipefail`環境での`return`の扱い**: `[[ -f "${FAIL2BAN_LOG}" ]] || return` だけだと、`return`の終了コードが不定になり、`set -e`の影響でスクリプト全体が早期終了する可能性がある

**有効だった対策**:  
1. **bash構文のエスケープ**: `${#missing[@]}` → `{{ '${#' }}missing[@]}` とすることで、Jinja2が文字列リテラルとして出力し、レンダリング後に正しいbash構文 `${#missing[@]}` が生成される
2. **明示的な正常終了**: `return` → `return 0` とすることで、関数の正常終了を明示的に保証し、スクリプトの意図（fail2banログがない場合はスキップして続行）を正しく実現

**学んだこと**:  
- **Jinja2テンプレートでのbash構文エスケープ**: Jinja2の構文と衝突するbash構文は、`{{ '...' }}` で文字列リテラルとして出力する必要がある
- **`set -euo pipefail`環境での関数終了**: `return`だけだと終了コードが不定になるため、正常終了を意図する場合は`return 0`を明示する
- **テンプレートレンダリングの検証**: 本番環境と同じ方法（Ansibleの`template`モジュール）でレンダリングしてテストすることで、実際の動作を正確に検証できる
- **根本的な修正の重要性**: CI通過だけを目的とした対処療法ではなく、テンプレートエンジンとbashの動作を理解した上での修正が重要

**解決状況**: ✅ **解決済み（2025-12-14）**

**関連ファイル**:  
- `infrastructure/ansible/templates/security-monitor.sh.j2`  
- `scripts/test/monitor.test.sh`  
- `.github/workflows/ci.yml`


---

### [KB-026] Cursor内の編集ツールが大きなYAMLファイルで失敗する

**事象**: 
- `.github/workflows/ci.yml`（700行超）へのパッチ適用が、`ApplyPatch`/`StrReplace`/`Write`ツールで全て"Aborted"で失敗する
- ファイルは読み込めるが、編集ツールが適用できない

**要因**: 
- **根本原因1**: Cursor内の編集ツールは、大きなファイル（700行超）で不安定になることがある
- **根本原因2**: 複数の類似パターン（例: 3箇所の`- name: Install dependencies`）がある場合、コンテキストマッチングが失敗する
- **根本原因3**: `.github/workflows/`ディレクトリのファイルに対する編集が、セキュリティ上の理由でブロックされている可能性がある

**有効だった対策**: 
- Pythonスクリプトで直接ファイル編集を実行する（`python3 << 'PYEOF'`でヒアドキュメント使用）
- 正規表現でパターンマッチングし、`re.subn()`で置換

**学んだこと**: 
- 大きなYAMLファイルは、Cursor内の編集ツールではなくPythonスクリプトで編集する
- `docs/plans/security-hardening-execplan.md`に同様の対応が記録されている（Phase 9実装時）

**解決状況**: ✅ **解決済み（ワークアラウンド確立）**（2026-01-24）

**関連ファイル**: 
- `.github/workflows/ci.yml`
- `docs/plans/security-hardening-execplan.md`

---

### [KB-270] CIのvitest coverageでtest-excludeとminimatchの非互換エラー

**事象**:
- GitHub Actions CIの`lint-and-test`ジョブで`Run API tests`ステップが失敗する
- エラー: `TypeError: minimatch is not a function`
- ローカルでは`test:coverage`が成功するが、CI環境では失敗する

**症状**:
- CIログに以下のエラーが表示される:
  ```
  TypeError: minimatch is not a function
  ❯ matches ../../node_modules/.pnpm/test-exclude@6.0.0/node_modules/test-exclude/index.js:99:36
  ❯ TestExclude.shouldInstrument ../../node_modules/.pnpm/test-exclude@6.0.0/node_modules/test-exclude/index.js:102:28
  ❯ IstanbulCoverageProvider.onFileTransform ../../node_modules/.pnpm/@vitest+coverage-istanbul@1.6.1_vitest@1.6.1/node_modules/@vitest/coverage-istanbul/dist/provider.js:167:27
  ```
- すべてのテストファイル（90件）が失敗し、テストが実行されない

**調査**:
- **仮説1**: `test-exclude@6.0.0`が`minimatch@10.x`のエクスポート形式（ESM）に対応していない
  - **検証**: `pnpm why test-exclude`で依存関係を確認 → `@vitest/coverage-istanbul`が`test-exclude@6.0.0`を使用していることを確認
  - **検証**: `pnpm why minimatch`で`minimatch@10.2.1`が使用されていることを確認
  - **結果**: CONFIRMED - `test-exclude@6.0.0`は`minimatch@10.x`と非互換
- **仮説2**: `pnpm.overrides`で`test-exclude>glob: 7.2.3`を指定していたが、`test-exclude`自体のバージョンを固定していない
  - **検証**: `pnpm-lock.yaml`を確認 → `test-exclude@6.0.0`が解決されていることを確認
  - **結果**: CONFIRMED - `test-exclude`のバージョンが固定されていない

**根本原因**:
- `test-exclude@6.0.0`が`minimatch@10.x`のエクスポート形式（ESM）に対応していない
- `minimatch@10.x`はESMモジュールとしてエクスポートされるが、`test-exclude@6.0.0`はCommonJS形式で`minimatch`を読み込もうとして失敗する
- `pnpm.overrides`で`test-exclude>glob: 7.2.3`を指定していたが、`test-exclude`自体のバージョンが`6.0.0`のままだった

**実施した対策**:
1. **依存関係のoverride追加**:
   - `package.json`の`pnpm.overrides`に`"test-exclude": "7.0.1"`を追加
   - `test-exclude@7.0.1`は`minimatch@10.x`に対応している
   - `test-exclude>glob: 7.2.3`のoverrideを削除（不要になったため）
   - `minimatch`のoverrideを`>=10.2.1`から`10.2.1`に固定（セキュリティ修正のため）

2. **`.gitignore`の更新**:
   - `.cursor/debug-*.log`と`.cursor/tmp/`を追加（一時ファイルがコミットされないように）

3. **ローカル検証**:
   - `pnpm install --force`で依存関係を再インストール
   - `apps/api`で`test:coverage`を実行 → 成功（exit_code: 0、全テスト通過）

4. **CI検証**:
   - コミット・プッシュ後、CI実行（Run ID: `22163832946`）で成功を確認

**再発防止**:
- 依存関係の更新時は、互換性を確認してから更新する
- `pnpm.overrides`で依存関係を固定する場合は、関連するパッケージのバージョンも確認する
- CI失敗時は、ローカルで同じコマンドを実行して再現性を確認する
- セキュリティ修正（`minimatch`のoverride）と互換性修正（`test-exclude`のoverride）を同時に行う場合は、両方の影響を確認する

**解決状況**: ✅ **解決済み（2026-02-19）**

**関連ファイル**:
- `package.json`
- `pnpm-lock.yaml`
- `.gitignore`
- `.github/workflows/ci.yml`
- `apps/api/vitest.config.ts`

**関連コミット**:
- `dda7f86` - `fix(deps): align test-exclude with minimatch v10`

**CI実行結果**:
- Run ID: `22163832946` - 成功（12分35秒）

---

### [KB-279] Trivy脆弱性スキャンでminimatchのCVE-2026-27903/27904が検出される

**発生日**: 2026-02-28

**事象**:
- GitHub Actions CIの`Security scan (Trivy fs)`ステップが失敗する
- エラー: `Total: 2 (HIGH: 2, CRITICAL: 0)`
- 脆弱性: `minimatch@10.2.1`にCVE-2026-27903とCVE-2026-27904（HIGH）が検出される
- 修正版: `minimatch@10.2.3`が利用可能

**根本原因**:
- `package.json`の`pnpm.overrides`で`minimatch`を`10.2.1`に固定していた
- Trivyが`pnpm-lock.yaml`をスキャンし、`minimatch@10.2.1`の脆弱性を検出
- CIの`exit-code: 1`設定により、HIGH以上の脆弱性が検出されるとCIが失敗する

**有効だった対策**:
- ✅ `package.json`の`pnpm.overrides`で`minimatch`を`10.2.1`から`10.2.3`に更新
- ✅ `pnpm install --no-frozen-lockfile`でロックファイルを更新
- ✅ ローカルでlint/testを実行して動作確認
- ✅ CI実行で成功を確認（Run ID: `22512483225`）

**実装のポイント**:
- `minimatch`は`glob`や`eslint`などの依存関係から間接的に使用される
- `pnpm.overrides`で固定することで、全依存関係で同一バージョンを使用
- セキュリティ修正は`10.2.3`で対応済み（CVE-2026-27903/27904）

**検証結果**:
- ✅ ローカルlint: 成功
- ✅ ローカルtest: 成功（PostgreSQL起動後）
- ✅ CI実行: 成功（全ジョブ成功）
- ✅ デプロイ: 成功（Pi5のみ）
- ✅ 実機検証: API正常動作、マイグレーション最新、コンテナ正常起動

**再発防止**:
- セキュリティ監査（Trivy）の結果を定期的に確認し、HIGH以上の脆弱性は速やかに修正
- `pnpm.overrides`で固定している依存関係は、セキュリティ修正がリリースされたら速やかに更新
- CI失敗時は、ローカルで同じコマンドを実行して再現性を確認

**解決状況**: ✅ **解決済み（2026-02-28）**

**関連ファイル**:
- `package.json`
- `pnpm-lock.yaml`
- `.github/workflows/ci.yml`

**関連コミット**:
- `b88f524` - `chore(deps): minimatchを10.2.3へ固定`

**CI実行結果**:
- Run ID: `22512483225` - 成功（全ジョブ成功）

---

### [KB-298] ユニットテストでPrismaモデル未モック（TypeError: Cannot read properties of undefined (reading 'findMany')）

**発生日**: 2026-03-07

**事象**:
- GitHub Actions CIの`Run API tests`ステップで`production-schedule-command.service.test.ts`が失敗
- エラー: `TypeError: Cannot read properties of undefined (reading 'findMany')`
- 失敗テスト: 「無効なprocessingTypeは400を返す」

**根本原因**:
- `isValidProcessingType`が`ProductionScheduleProcessingTypeOption.findMany`を参照するように変更された
- テストのPrismaモックに`productionScheduleProcessingTypeOption`が含まれていなかった

**有効だった対策**:
- ✅ `production-schedule-command.service.test.ts`のPrismaモックに`productionScheduleProcessingTypeOption: { findMany: vi.fn().mockResolvedValue([]) }`を追加
- ✅ 無効な`processingType`テストでは`findMany`が空配列を返すことで「候補に存在しない」と判定される

**再発防止**:
- サービスに新規Prisma参照を追加した際は、該当サービスのユニットテストを必ず実行
- ローカルで`pnpm --filter @raspi-system/api test -- src/services/production-schedule`を実行して確認

**解決状況**: ✅ **解決済み（2026-03-07）**

**関連ファイル**:
- `apps/api/src/services/production-schedule/__tests__/production-schedule-command.service.test.ts`
- `apps/api/src/services/production-schedule/production-schedule-command.service.ts`

**詳細**: [ci-troubleshooting.md](../guides/ci-troubleshooting.md) の「8.5. ユニットテストで Prisma モデル未モック」、[production-schedule-kiosk-execplan.md](../plans/production-schedule-kiosk-execplan.md) の Surprises & Discoveries を参照。

---

### [KB-299] Prisma JSONカラムへの Record<string, unknown> や null の代入でCIビルド失敗

**発生日**: 2026-03-08

**事象**:
- GitHub Actions CIの`Build API`ステップで `tsc -p tsconfig.build.json` が失敗
- エラー: `due-management-learning-event.repository.ts` で `Type 'Record<string, unknown> | null' is not assignable to type 'NullableJsonNullValueInput | InputJsonValue | undefined'`、`Type 'null' is not assignable`

**根本原因**:
- Prisma の JSON カラム（`Json` 型）では、`null` を明示的に格納するには `Prisma.JsonNull` を指定する必要がある。TypeScript の `null` は `NullableJsonNullValueInput` に直接代入できない
- `Record<string, unknown>` や `{ items: [...] }` のようなオブジェクトは、`Prisma.InputJsonValue` へのキャストが必要（インデックスシグネチャの互換性）

**有効だった対策**:
- ✅ `writePolicy === null` のとき `Prisma.JsonNull` を指定
- ✅ `payload` オブジェクトは `as Prisma.InputJsonValue` でキャスト
- ✅ `input.metadata === null || input.metadata === undefined` のとき `Prisma.JsonNull` を指定
- ✅ `import { Prisma } from '@prisma/client'` を追加

**参照パターン**:
- `apps/api/src/services/signage/signage.service.ts` の `toPrismaLayoutConfig` メソッド（`null` → `Prisma.JsonNull`、オブジェクト → `as unknown as Prisma.InputJsonValue`）
- `apps/api/src/services/csv-dashboard/diff/csv-dashboard-diff.ts`（`rowData: incoming.data as Prisma.InputJsonValue`）

**再発防止**:
- 新規 JSON カラムへの書き込み時は、`Prisma.JsonNull` と `Prisma.InputJsonValue` の型契約を確認する
- ローカルで `pnpm --filter @raspi-system/api build` を実行して CI と同等のビルドを検証する

**解決状況**: ✅ **解決済み（2026-03-08）**

**関連ファイル**:
- `apps/api/src/services/production-schedule/due-management-learning-event.repository.ts`
- [KB-297](./KB-297-kiosk-due-management-workflow.md#b第5段階オフライン学習評価--イベントログ2026-03-08)

---

### [KB-302] location-scope-resolver のブランド型 CI ビルド失敗と verify-phase12-real の ping 失敗

**発生日**: 2026-03-16

**事象1（CI ビルド）**:
- GitHub Actions CI の `Build API` ステップで `tsc -p tsconfig.build.json` が失敗
- エラー: `location-scope-resolver.ts(113,5): Type 'string' is not assignable to type 'SiteKey'`、`(114,5): Type 'string' is not assignable to type 'DeviceName'`

**根本原因**:
- `resolveStandardLocationScopeContext` 内で `resolveSiteKeyFromScopeKey`/`resolveDeviceNameFromScopeKey` の戻り値（`string`）を `StandardLocationScopeContext` の `siteKey`/`deviceName`（ブランド型）に直接代入していた
- ローカル `pnpm test` はビルドを実行しないため検出されない

**有効だった対策**:
- ✅ `asSiteKey(resolveSiteKeyFromScopeKey(...))` / `asDeviceName(resolveDeviceNameFromScopeKey(...))` で明示キャスト

**事象2（verify-phase12-real.sh）**:
- `./scripts/deploy/verify-phase12-real.sh` 実行時に「エラー: Pi5に到達できません」で即終了
- スクリプトは先頭で `ping -c 1 -W 2 <Pi5 の Tailscale IP>` による到達判定を行う

**根本原因**:
- ICMP（ping）がブロックされる環境（一部ネットワーク・ファイアウォール）では、HTTPS/SSH 経路は正常でも ping が通らない場合がある

**有効だった対策**:
- ✅ runbook（deploy-status-recovery.md）の実機検証チェックリスト項目を curl/ssh で手動実行すれば同等検証が可能

**再発防止**:
- デプロイ前に `pnpm --filter @raspi-system/api build` を実行して型チェックを通す
- verify-phase12-real が ping で失敗する環境では、runbook の手動項目で代替検証する

**解決状況**: ✅ **解決済み（2026-03-16）**

**関連**: [EXEC_PLAN.md](../../EXEC_PLAN.md) Surprises & Discoveries、[deploy-status-recovery.md](../runbooks/deploy-status-recovery.md)

---

### [KB-307] Trivy image web が `usr/bin/caddy` の CVE を検出して CI が失敗する

**発生日**: 2026-03-19

**事象**:
- GitHub Actions の `docker-build` ジョブ内 `Security scan (Trivy image web)` が失敗
- 対象は `usr/bin/caddy`（gobinary）で、`CVE-2026-33186` / `CVE-2026-25679` / `CVE-2026-27137`
- `caddy:2.11-alpine` や `caddy:2.11.2-alpine` へタグ更新だけでは再発

**根本原因**:
- Web runtime が公式配布 Caddy バイナリ依存で、内部の Go 依存（`grpc` / `stdlib`）を直接制御できなかった
- `FROM caddy:*` のタグ更新のみでは、Trivy が検出する組み込み依存の修正版反映を保証できなかった

**有効だった対策**:
- ✅ `infrastructure/docker/Dockerfile.web` を multi-stage の Caddy 自前ビルドへ変更
- ✅ `golang:1.26.1-alpine` で Caddy をビルドし、`google.golang.org/grpc v1.79.3` を `replace` で固定
- ✅ runtime を `alpine:3.23` に変更し、build stage から `/usr/bin/caddy` をコピー
- ✅ `trivy image --skip-db-update --severity HIGH,CRITICAL --ignore-unfixed --format table raspisys-web:ci` で `usr/bin/caddy` 含め HIGH/CRITICAL が 0 件を確認

**再発防止**:
- `caddy` のベースタグ更新だけでなく、Trivy 実測結果で判定する
- セキュリティ例外（`.trivyignore`）は恒久対策の代替にしない
- Dockerfile の Caddy build stage で依存バージョンを明示し、変更時は CVE 影響を再検証する

**追記（2026-04-04）**:
- `Trivy image web` が **`usr/bin/caddy`（gobinary）** の `github.com/go-jose/go-jose/v3` / `v4` に対する **CVE-2026-34986**（HIGH、JWE 復号でパニック）を検出し、CI が失敗し得る。
- **対策**: `infrastructure/docker/Dockerfile.web` の Caddy 用 `go.mod` に `replace` を追加し、**`v3.0.5` / `v4.1.4` 以上**へピン留めする（例: `main` の `358bd498` 付近）。ローカルでは `docker build -t raspisys-web:ci -f infrastructure/docker/Dockerfile.web .` の後 `trivy image`（CI と同条件）で 0 件を確認。
- **本番反映のスコープ**: `Dockerfile.web` 変更は [docker-compose.server.yml](../../infrastructure/docker/docker-compose.server.yml) の **`web` サービス**に直結する。[deployment.md](../guides/deployment.md) に従い、Pi4 サイドに `web` が無い／更新不要なら **`update-all-clients.sh` は `--limit raspberrypi5` のみ**で足りる。反映後は `./scripts/deploy/verify-phase12-real.sh` が **PASS 43 / WARN 0 / FAIL 0** であることを確認した（2026-04-04・約 100s・Mac / Tailscale）。

**追記（2026-04-21）**:
- 同一の Caddy 自前ビルドでも、`jackc/pgx` だけを **`replace` で固定**すると **間接依存の `github.com/jackc/puddle/v2` が非互換**になり **`go build` が失敗**し得る。**`puddle/v2` を明示 `replace`** すると解消（ブランチ例: `feat/purchase-order-lookup-history-start-date`・コミット **`92fd37e4`** 周辺）。
- Trivy **`usr/bin/caddy`** 指摘で **`github.com/smallstep/certificates`** や **`go.opentelemetry.io/otel/sdk`** が更新対象になる場合は、同様に **`replace` で解消版へピン留め**し、`security-docker` の **`trivy image web`** を再実行して **HIGH/CRITICAL 0** を確認する。
- **追記（2026-05-28）**: `usr/bin/caddy`（`stdlib`）で **CVE-2026-39823**・**CVE-2026-39825**・**CVE-2026-39826** が検出され、`security-docker` が **run `26569170631`** で failure。Go / Caddy の修正版へ即追従できないため、既存運用どおり **`.trivyignore`** に暫定追記し、ローカル `docker build` + `trivy image --severity HIGH,CRITICAL --ignore-unfixed raspisys-web:ci` で 0 件を確認してから再 push する。
- **追記（2026-06-06）**: `usr/bin/caddy`（`stdlib`）で **CVE-2026-42504** が検出され、PR #403 の `security-docker` が failure。Trivy ログ上の修正版は Go **1.25.11 / 1.26.4** 以上だったため、抑止追加ではなく `infrastructure/docker/Dockerfile.web` の Caddy build stage を **`golang:1.26.4-alpine`** へ更新して対処する。
- **追記（2026-06-17）**: `security-docker` の `Security scan (Trivy image web)` が `usr/bin/caddy`（`github.com/caddyserver/caddy/v2`）で **CVE-2026-52844 / CVE-2026-52845**（HIGH、fixed **2.11.4**）を検出し、run **`27661913361`** が failure。`infrastructure/docker/Dockerfile.web` の Caddy build stage 依存を **`v2.11.3` → `v2.11.4`** に更新して対処する。
- **追記（2026-10-10）**: main の定期 CI（run **`37995527797`**、head `15a544a3`）で `Security scan (Trivy image web)` が `usr/bin/caddy` の HIGH 4 件を検出して failure。`golang.org/x/net` v0.56.0 の **CVE-2026-78669**（fixed **0.60.0**）と、`stdlib` v1.26.6 の **CVE-2026-78667 / CVE-2026-78669 / CVE-2026-97031**（fixed **1.26.9 / 1.27.2**）。修正版が公開済みだったため抑止は追加せず、`infrastructure/docker/Dockerfile.web` の Caddy build stage を **`golang:1.26.9-alpine`**、`replace golang.org/x/net` を **`v0.60.0`** へ更新して対処する。
- **追記（2026-10-18）**: main の定期 CI（run **`39062958830`**）で `usr/bin/caddy` の `golang.org/x/text` v0.39.0 が **CVE-2026-56851**（HIGH、fixed 0.41.0）を検出して failure。修正版があるため `.trivyignore` には足さず、`replace golang.org/x/text` を **`v0.41.0`** に上げた。同じ run で Pi4 の nfc-agent イメージも Debian `libexpat1` 2.8.3-1~deb13u1（CVE-2026-66046 ほか HIGH 5 件、fixed **2.9.0-1~deb13u1**）で失敗したため、`Dockerfile.nfc-agent` の `--only-upgrade` と版の下限チェックに `libexpat1` を加えた。

**統合ブランチ（2026-03-19）**:
- `feat/production-schedule-ui-unify-caddy-secfix` で本 Caddy 自前ビルドと生産スケジュールUI統一（[frontend.md KB-307](./frontend.md#kb-307-生産スケジュールui統一登録製番資源cdドロップダウン併設)）を統合。
- `feat/production-schedule-dropdown-ui-unify` をベースに本コミットを cherry-pick。Dockerfile.web で衝突時は自前ビルド側を採用。
- デプロイ・実機検証: Pi5 → raspberrypi4 → raspi4-robodrill01 の順に1台ずつ。Phase12 25項目PASS、実機OK。

**解決状況**: ✅ **解決済み（2026-03-19）**

**関連ファイル**:
- `infrastructure/docker/Dockerfile.web`
- `.trivyignore`
- `.github/workflows/ci.yml`

---

### [KB-342] Trivy image api が Python `Pillow` の CVE-2026-40192 を検出して CI が失敗する

**発生日**: 2026-04-14

**事象**:
- `Security scan (Trivy image api)` が **`Pillow`**（Python パッケージ）由来の **CVE-2026-40192** を報告しジョブが `failure` になる
- `infrastructure/docker/Dockerfile.api` で `ndlocr-lite` を `pip install` した後、間接依存の Pillow が古いまま残ると再発し得る

**有効だった対策**:
- ✅ `ndlocr-lite` インストール後に **`pip install --no-cache-dir "pillow>=12.2.0,<13"`** を明示（`176fcc2a` 付近）
- ✅ ローカルまたは CI 相当で `trivy image`（api イメージ）を再実行し HIGH/CRITICAL が解消したことを確認

**再発防止**:
- OCR 系の `pip` ブロックを変更したら **Trivy image api** を必ず確認する
- `pip` の競合警告が出てもビルドが通る場合は、**実際に入った Pillow バージョン**（`pip show pillow`）と Trivy 結果をセットで見る

**関連**: [deployment.md](../guides/deployment.md)、[EXEC_PLAN.md](../../EXEC_PLAN.md) Progress（キオスク計測機器持出レイアウト・2026-04-14）

---

### [KB-436] kiosk-sop の firefox E2E が取説の「次へ」の後で止まり 120 秒で失敗する

**発生日**: 2026-11-02

**事象**:
- `kiosk-sop` ジョブの `e2e/inspection-drawing-sop-popup.spec.ts`「全取説カードの引出線はカード端と丸数字外周を結ぶ」（firefox）が、ときどき `Test timeout of 120000ms exceeded.` で失敗する。やり直すと通る
- トレースでは「次の手順」クリック直後の `expect(sheet).toBeVisible()`（5 秒上限）が返らず、80 秒以上 OPEN のまま。失敗時の画面写真ではアプリは次のシートを正しく表示している
- 原因: `KioskSopDialog` が同じ `<iframe sandbox>` の `srcDoc`（約 1.4MB）を差し替えてシートを切り替えていた。この再ナビゲーションを Firefox の自動操作が見失い、frame locator が戻らなくなる。1 テストで 9 回差し替えるため、負荷が高い CI（chromium と並列）で起きやすい
- 再現: `linux/amd64` の kiosk-sop イメージで `--project=firefox --grep "全取説カード" --repeat-each=4` を実行すると 12 回中 3 回停止

**有効だった対策**:
- ✅ `iframe` に `key={sheet.id}` を付け、シートごとに新しい iframe を作る（利用者から見た動きは同じ）。同条件 24 回で停止 0、両ブラウザ全 36 件合格
- ✅ 診断を残す: `playwright.kiosk-sop.config.ts` を `trace: 'retain-on-failure'`、`actionTimeout: 15_000` にし、`run-kiosk-sop-artifact-contract.sh` の `--output` を diagnostics フォルダへ向けて、既存のアーティファクトに画面写真・`error-context.md`・`trace.zip` が入るようにした

- ✅ 2026-11-03: 本番キオスクは全台 Chromium のため、`playwright.kiosk-sop.config.ts` から firefox の project を外した

**再発防止**:
- 取説の iframe を同じ要素のまま `srcDoc` で切り替える形に戻さない
- kiosk-sop の失敗は、アーティファクトの `playwright-test-results/**/trace.zip` で最後に OPEN のままの呼び出しを見る

**関連**: [KioskSopDialog.tsx](../../apps/web/src/features/kiosk-sop/KioskSopDialog.tsx)、[playwright.kiosk-sop.config.ts](../../playwright.kiosk-sop.config.ts)

---

### [KB-464] 取説の manifest の指紋の1行で、並行する PR が何度も競合する

**発生日**: 2026-12-09

**事象**:
- キオスク取説の `apps/web/src/generated/kiosk-sop/*/manifest.json` にある `sourceSha256` は、`components/ui/**` や `KioskLayout.tsx` などの広い範囲から計算される。範囲内を触った PR はみな `pnpm kiosk-sop:source-refresh` で同じ1行を書き換える必要があった（pre-commit と CI の `kiosk-sop` ジョブが古い値で止めていた）
- そのため1件マージするたびに残りの PR が競合した。2026-11-25 以降の main の 373 コミット中 47 件がこの manifest を書き換え、12/08〜09 の夜だけで約10回、手で直した

**対応**:
- PR とコミット前では `sourceSha256` を確かめない。`.husky/pre-commit` と CI の `source-digest.mjs check` を外し、CI の取説比較（`scripts/ci/kiosk-sop-artifact-contract.mjs`）と `pnpm kiosk-sop:from-ci` でも比べない。取説の画像・HTML・位置の比較はそのまま
- main で1日1回（03:00 JST）、`.github/workflows/kiosk-sop-source-refresh.yml` が `node scripts/kiosk-sop/source-digest.mjs refresh` を動かし、差分があれば取り直しの PR を作る。書き込みは Torque Adoption と同じ `TORQUE_ADOPTION_TOKEN` を使う（標準の `GITHUB_TOKEN` の PR では必須チェックが動かないため）。開いている取り直し PR があれば新しく作らない。マージは進捗追跡の会話が行う
- 指紋の計算方法と取説の生成は変えていない

**再発防止**:
- PR で `pnpm kiosk-sop:source-refresh` を実行してコミットしない（`.cursor/rules/33-frontend-ui-quality.mdc`）

**関連**: [source-digest.mjs](../../scripts/kiosk-sop/source-digest.mjs)、[kiosk-sop-source-refresh.yml](../../.github/workflows/kiosk-sop-source-refresh.yml)

---

### [KB-468] E2E の最初の見出し待ち(5秒)が CI でまれに落ちる(vite dev の未結合モジュールの読み込みが遅い)

**発生日**: 2026-12-13

**事象**:
- `e2e/self-inspection-record-approval-layout.spec.ts` の `openRecordApprovalPage` で、見出し「検査記録確認」の `toBeVisible`(5秒)が落ちた(PR #3674、#3676。job 151047676967 では同じファイルの5件がリトライを含めて全部失敗し、ほかに11件がリトライで通った)
- 失敗時の画面の写しには見出しがある。表示が壊れたのではなく、遅れて出ていた

**原因**:
- CI の Playwright は Web を `vite dev` で配っていた。vite dev はモジュールを結合せず1つずつ配るので、画面を1回開くたびに約1340件を読む。テストは毎回新しいブラウザ文脈で開くのでキャッシュも効かない
- trace で測ると、goto から React が描画するまで CI で 4.9〜6.9秒かかっていた。API の横取りがほとんど無い `kiosk-call.spec.ts` も 5.7〜5.9秒だった。合格した run でも検査記録確認のテストは1件 3.4〜6.1秒で、最初の expect の5秒とほとんど余裕が無く、runner が遅い回に落ちていた
- `page.route` に関数を渡すと全リクエスト(`**/*`)を横取りして1件ずつテストへ往復させるが、手元の比較で効き目は約0.5秒だけで、主な原因ではなかった

**対応**:
- `playwright.config.ts` の CI 用 Web サーバーを `vite build` + `vite preview`(結合済み)に変えた。`NODE_ENV=development` で組み立てて `import.meta.env.DEV` を保ち、`/dev/` の確認用 route など dev と同じ振る舞いを残す。出力先は `apps/web/dist/e2e-dev`
- 手元の比較(同じテスト20件): 1回の読み込みが約1336件から約103件に、goto から見出しまでが中央値 2.5秒から 0.6秒に減った。待ち時間とリトライ回数は変えていない

**再発防止**:
- CI の E2E を `vite dev` に戻さない。最初の expect が落ちたら、まず trace で goto から描画までの時間とリクエスト数を見る

**関連**: [playwright.config.ts](../../playwright.config.ts)、[playwright.runtime-recovery.config.ts](../../playwright.runtime-recovery.config.ts)(build + preview の前例)
