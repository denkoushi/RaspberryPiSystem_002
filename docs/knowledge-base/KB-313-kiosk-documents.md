---
title: KB-313 キオスク要領書（PDF）一覧・Gmail取り込み
tags: [kiosk, pdf, gmail, api, ocr, metadata]
audience: [開発者, 運用者]
last-verified: 2026-04-23
category: knowledge-base
---

# KB-313: キオスク要領書（PDF）一覧・Gmail取り込み

## Context

キオスクに「要領書」タブ（`/kiosk/documents`）を追加し、PDFを一覧・検索・閲覧（1ページ/見開き・拡大）する。取り込み経路は **管理画面からの手動アップロード** と **Gmail 未読メールの PDF または HTML 添付**（HTML は API 内で PDF 化、`backup.json` の `kioskDocumentGmailIngest` ＋ cron）の2系統。

## 主要コンポーネント

- **DB**: `KioskDocument`（`KioskDocumentSource`: `MANUAL` | `GMAIL`）
  - **同一メール内の二重取り込み防止**: `gmailDedupeKey`（`messageId|元添付名` の SHA-256）
  - **添付名ベースの論理文書**: `gmailLogicalKey`（正規化した元添付名、**一意**）。**別メールで同名添付**のとき、Gmail `internalDate` が **より新しい**ものだけが既存行を **上書き**（`id` 維持・PDF/ページ画像差し替え・OCR 候補リセット）。古いメールは `pdfsSkippedOlderMail` / `htmlSkippedOlderMail` 相当でスキップ。
  - **上書き判定用**: `gmailInternalDateMs`（`messages.get` `format=minimal` の `internalDate`）
  - OCR/分類拡張: `ocrStatus`、`extractedText`、候補値（`candidate*`）、確定値（`confirmed*`）、信頼度（`confidence*`）、`displayTitle`
  - 文書番号・要約（2026-03-27）: `candidateDocumentNumber`、`confidenceDocumentNumber`、`confirmedDocumentNumber`、`summaryCandidate1`〜`summaryCandidate3`、`confirmedSummaryText`。OCR/メタデータラベラーは **候補と信頼度のみ** 更新し、**確定文書番号・確定要約は自動では書かない**（管理画面で人手確定）。
  - 履歴: `KioskDocumentMetadataHistory`（変更前後値・更新者・更新時刻）
- **API**（`/api/kiosk-documents`）:
  - `GET` 一覧・`GET :id` 詳細（`pageUrls`）: `x-client-key` または JWT（ADMIN/MANAGER/VIEWER）
  - `POST` 手動アップロード: ADMIN/MANAGER
  - `POST /ingest-gmail`: ADMIN/MANAGER（手動トリガ）
  - `POST /:id/reprocess`: 文書1件の OCR/抽出再処理（ADMIN/MANAGER）
  - `POST /run-nightly-ocr`: 夜間OCR処理の手動実行（ADMIN/MANAGER）
  - `PATCH /:id/metadata`: 確定メタデータ編集（候補は保持）。`confirmedDocumentNumber` / `confirmedSummaryText` を含む。**確定文書番号**は形式 `^[\u4e00-\u9fff][0-9]+-[A-Z0-9]+$`（先頭1文字が漢字、続けて数字、ハイフン、**大文字英数字のみ**の接尾。小文字不可）。不一致は **400**（`KIOSK_DOC_INVALID_DOCUMENT_NUMBER`）。
  - `PATCH /:id`: `enabled` の更新のみ（ADMIN/MANAGER）
  - `DELETE /:id`: ADMIN/MANAGER
- **ページ画像**: `PdfStorage.convertPdfToPages`（要領書は `PdfStorageRenderAdapter` 経由で **キオスク専用 DPI/品質** を指定可）→ `GET /api/storage/pdf-pages/:pdfId/:filename`（JPEG 時は `image/jpeg` を返却）
- **Gmail**: `GmailApiClient.listPdfAttachments` で PDF 列挙、`listHtmlAttachments` で HTML 列挙。HTML は `PlaywrightHtmlToPdfAdapter`（共有 Chromium）で PDF 化のうえ `createFromGmailHtmlAttachment` へ。検索クエリは `buildKioskDocumentGmailSearchQuery`（件名・任意 `from`・`is:unread`）。手動取り込み結果のサマリに **`pdfsImported` / `pdfsUpdated` / `pdfsSkippedDuplicate` / `pdfsSkippedOlderMail`**、**`htmlImported` / `htmlUpdated` / `htmlSkippedDuplicate` / `htmlSkippedOlderMail`** が含まれる（`KioskDocumentGmailIngestionService`）。

### 環境変数（要領書の軽量化・サイネージとの分離）

| 変数 | 役割 | 既定（未設定時） |
|------|------|------------------|
| `KIOSK_DOCUMENT_PDF_DPI` | 要領書 PDF→JPEG の解像度（`pdftoppm -r`） | `180` |
| `KIOSK_DOCUMENT_JPEG_QUALITY` | JPEG 品質（1–100） | `88` |
| `KIOSK_DOCUMENT_OCR_CRON` | 夜間OCRバッチ時刻（JST cron） | `30 2 * * *` |
| `KIOSK_DOCUMENT_OCR_BATCH_SIZE` | 夜間OCRバッチの1回あたり処理件数 | `100` |
| `KIOSK_DOCUMENT_PROCESS_TIMEOUT_MS` | 1文書あたりOCR/抽出タイムアウト | `180000` |
| `KIOSK_DOCUMENT_OCR_LEGACY_STDOUT` | `true` のときのみ、`KIOSK_DOCUMENT_OCR_COMMAND` に PDF を1引数渡し stdout を全文とみなす（独自ラッパー向け） | 未設定（無効） |
| `KIOSK_DOCUMENT_OCR_COMMAND` | 上記レガシーモード時の実行ファイル名またはパス | `ndlocr-lite` |
| `KIOSK_DOCUMENT_NDLOCR_CLI` | 既定の NDLOCR-Lite パイプラインで呼ぶコマンド（`--sourceimg` / `--output` 形式） | `ndlocr-lite` |
| `KIOSK_DOCUMENT_NDLOCR_SCRIPT` | 設定時は `KIOSK_DOCUMENT_NDLOCR_PYTHON` でこの `ocr.py` を実行（git clone 配置向け）。未設定なら `KIOSK_DOCUMENT_NDLOCR_CLI` のみ起動 | 未設定 |
| `KIOSK_DOCUMENT_NDLOCR_PYTHON` | `KIOSK_DOCUMENT_NDLOCR_SCRIPT` 使用時の Python | `python3` |
| `KIOSK_DOCUMENT_OCR_RASTER_DPI` | OCR 用 `pdftoppm -r`（API コンテナに poppler 必須） | `150` |
| `KIOSK_DOCUMENT_OCR_ENGINE_TIMEOUT_MS` | 1ページあたりの NDLOCR / レガシー OCR 子プロセスのタイムアウト（ms） | `180000` |
| `KIOSK_DOCUMENT_OCR_RASTER_TIMEOUT_MS` | `pdftoppm` のタイムアウト（ms） | `120000` |
| `PDF_PAGES_CACHE_CONTROL` | `GET /api/storage/pdf-pages/...` の `Cache-Control`（キオスク・サイネージ共通のページ画像）。未設定時は `public, max-age=86400, stale-while-revalidate=604800` | 未設定（コード既定を使用） |
| `KIOSK_DOCUMENT_HTML_TO_PDF_TIMEOUT_MS` | Gmail HTML 添付の `page.setContent` タイムアウト（ms） | `120000` |
| `KIOSK_DOCUMENT_SUMMARY_INFERENCE_ENABLED` | `true` のとき、OCR 後にテキスト要約推論を試行（失敗時は機械スニペットへフォールバック。DGX を別の用途で使っている間は、抜き書きで済ませず、終わってから処理する） | `false` |
| `INFERENCE_PROVIDERS_JSON` | 推論プロバイダ配列（JSON）。未設定時は `LOCAL_LLM_*` から `id=default` を合成 | 未設定 |
| `INFERENCE_DOCUMENT_SUMMARY_PROVIDER_ID` | 要約推論のプロバイダ id | `default` |
| `INFERENCE_DOCUMENT_SUMMARY_MODEL` | 要約推論のモデル（未指定時はプロバイダの `defaultModel`） | 未設定 |
| `INFERENCE_DOCUMENT_SUMMARY_MAX_TOKENS` / `INFERENCE_DOCUMENT_SUMMARY_INPUT_MAX_CHARS` / `INFERENCE_DOCUMENT_SUMMARY_TEMPERATURE` | 要約推論の上限・入力切り詰め・温度 | `512` / `24000` / `0.2` |

**推論基盤の全体方針**（写真持出 VLM との共用・複数 PC）: [ADR-20260402](../decisions/ADR-20260402-inference-foundation-phase1.md)。

サイネージは従来どおり `SIGNAGE_PDF_DPI`（未設定時 150）を `convertPdfToPages` のデフォルトとして利用する。**要領書だけ** Pi4 向けに軽くしたい場合は上記 2 つを API コンテナに設定する。

**キャッシュ注意**: `pdf-pages/{文書UUID}/` に既に `.jpg` があると **再変換されない**。DPI/品質を変えたあと画質が変わらないときは、当該ディレクトリを削除するか、管理画面で該当文書を削除して再登録する（運用は [kiosk-documents.md runbook](../runbooks/kiosk-documents.md) 参照）。

### ストレージ掃除（孤児ファイル）

DB に無い `pdf-pages` サブディレクトリ（UUID 形式）や `pdfs` 内の未参照 `.pdf` を検出・削除する CLI がある（既定は dry-run）。

- `pnpm --filter @raspi-system/api run cleanup:pdf-orphans`（dry-run）
- `pnpm --filter @raspi-system/api exec tsx src/scripts/cleanup-pdf-storage-orphans.ts --execute`（実削除）

誤削除防止のため、**初回は必ず dry-run で一覧を確認**すること。

## Symptoms / よくある事象

- **Gmail から取り込まれない**: `storage.provider` が `gmail` でない、トークン欠落、`kioskDocumentGmailIngest` が空/無効、件名が一致しない、添付が **PDF / HTML** のいずれでもない、または既読
- **HTML は取り込めないが PDF は取り込める**: API ログ `[PlaywrightHtmlToPdf]`。Chromium 同梱・`KIOSK_DOCUMENT_HTML_TO_PDF_TIMEOUT_MS`。HTML が外部リソースのみの場合オフラインで描画失敗しうる（[kiosk-documents Runbook](../runbooks/kiosk-documents.md)）
- **Pi5 デプロイで git 同期失敗（`unable to unlink` / `pull` 中止）**（旧 Pi5 git 同期経路での事象）: `apps/api/src/services/signage/**` 等が **root 所有**だと `git reset`/`pull` が壊れた（[KB-325](./infrastructure/signage.md#kb-325-split-compact24-loan-cards-pi5-git)）。現行の標準デプロイは Pi5 で git 同期を行わない。手順と復旧は [deployment.md](../guides/deployment.md) と [deploy-status-recovery.md](../runbooks/deploy-status-recovery.md) を正とする。
- **Gmail 同名添付の更新が入らない / `*SkippedOlderMail` ばかり**: **`messages.get` の `internalDate` が取得できない／0**のメールでは **既存 `gmailLogicalKey` 行を上書きしない**（誤上書き防止）。新メール側の取得失敗を疑い、Gmail API ログ・レート制限を確認。**2026-04-08 本番確認**: Pi5 のみ `--limit raspberrypi5`・**Detach Run ID** `20260408-215226-25074`（`failed=0`）・`./scripts/deploy/verify-phase12-real.sh` **PASS 43 / WARN 0 / FAIL 0**（[kiosk-documents Runbook](../runbooks/kiosk-documents.md)）。
- **一覧に出ない**: 管理画面で `enabled=false`、キオスクは有効なもののみ表示
- **要領書画面で Gmail スケジュール一覧が取得失敗（赤字メッセージ）**: JWT 権限（ADMIN/MANAGER）・`GET /api/backup/config` のネットワーク/502。CSV インポートのスケジュール画面とは別 API ではなく **同一バックアップ設定**を参照しているため、`backup.json` 自体は Pi5 上で存在するか [Phase12 の backup.json 確認](../../scripts/deploy/verify-phase12-real.sh) も併用。
- **画像が出ない**: PDF 変換失敗（Pi 上の変換ツール・ストレージパス）、`pageUrls` が空
- **要領書の LLM 要約が載らない／常に機械スニペットのまま**: **既定は推論 OFF**（`KIOSK_DOCUMENT_SUMMARY_INFERENCE_ENABLED` が `true` でない）。ON にしても **`document_summary` ルート**が解決できない（`INFERENCE_PROVIDERS_JSON` 不整合・`LOCAL_LLM_*` 未配線・upstream down）は推論をスキップし機械候補のみ。**意図どおり ON なのに推論しない**ときは API ログの `component: inference`・`useCase: document_summary`・`errorReason` を確認（本文は出ない）。**2026-03-31 追記（本番切り分け。現行: 2026-04-26 に Ubuntu PC は退役し推論先は DGX Spark。トークン整合は [dgx-system-prod-local-llm.md](../runbooks/dgx-system-prod-local-llm.md)）**: `errorReason: upstream_http_403` は **Pi5 の `LOCAL_LLM_SHARED_TOKEN`（`X-LLM-Token`）が Ubuntu 側 `api-token` と不一致**なことが多い（vault / `infrastructure/docker/.env` / コンテナ内 `printenv` で両者を揃える。[KB-318](./infrastructure/ansible-deployment.md#kb-318-pi5-local-llm-via-docker-env)）。`LOCAL_LLM_RUNTIME_MODE=on_demand` 時、起動直後は **`/healthz` や `/v1/models` が 200 でも `/v1/chat/completions` が 503** になりうる。 DGX を別の用途で使っている間は、抜き書きで済ませず、終わってから処理する。
  API 側は **用途ごとのモデルで chat をポーリング**してから推論に入る実装へ更新済み（[ADR-20260403](../decisions/ADR-20260403-on-demand-local-llm-runtime-control.md)・[local-llm-tailscale-sidecar.md](../runbooks/local-llm-tailscale-sidecar.md)）。
- **`INFERENCE_PROVIDERS_JSON` を入れたら警告だけで従来どおり動く**: JSON 構文エラー時は **警告ログのうえ `LOCAL_LLM_*` から合成**（[ADR-20260402](../decisions/ADR-20260402-inference-foundation-phase1.md)）。デプロイ前に `python3 -m json.tool` 等で検証する。
- **抽出が失敗し続ける**: API コンテナに同梱された **NDLOCR-Lite** が見えているか（`which ndlocr-lite` / `ndlocr-lite --help`）。`KIOSK_DOCUMENT_NDLOCR_SCRIPT` を使う場合はパスの存在と Python 実行権限を確認。`pdftotext` だけではスキャン PDF は空になり、OCR 分岐に入る。
- **NDLOCR-Lite 2.x の読み取りモデル（2026-11-25〜）**: 2.0.0 から ONNX モデルが pip パッケージに含まれず、初回実行時に `lab.ndl.go.jp` から取得する作り。API イメージではビルド時に1回実行してモデルを `dist-packages/model/` に置き（権限 0644）、実行時は取得しない。`Could not download model` が出たらこの同梱が消えている。1.1.3 との比較（本番要領書3件・9ページ、150dpi）: 表のページで 1.1.3 が意味の無い文字列を出したところを 2.0.0 は表の中身まで読み、文書番号（産1-…）を拾えたページは 5→7。フッターの人名などは 2.0.0 のほうが読み違いが多い。1ページの時間は Mac(arm64) で約3.0秒→約4.5秒。
- **OCR なのに文字がほぼ空**: 旧実装は `ndlocr-lite <pdf>`（stdout 想定）で **NDLOCR-Lite 実 CLI と不一致**だった。現行は PDF→`pdftoppm`→ページごとに `--sourceimg`/`--output` で `.txt` を収集。独自ラッパーは `KIOSK_DOCUMENT_OCR_LEGACY_STDOUT=true` で従来契約に戻す。
- **拡大（ズーム）が効かない**: 表示モードが **幅いっぱい** のときは仕様で無効。**標準幅** に戻すと拡大 UI が有効になる
- **別文書を選んでもビューアの縦位置が前の文書のまま／ページがずれる**: 文書 ID 切替時に **スクロール位置**と**近傍表示の active インデックス**をリセットしていないと起きうる。`documentKey`（選択 ID）変更で `activeIndex` を 0 に戻す、`selectedId` 変更で `scrollTop = 0`（`useLayoutEffect`）を確認（`useKioskDocumentNearVisibleRows`・`KioskDocumentsViewerPanel`）。
- **一覧で連続選択すると右ペインが縦にガタつく（チャタリング）**: DevTools で同一 ID の `GET /api/kiosk-documents/:id` が **短間隔で複数本**ないか確認。**別機能として意図的に二重 GET を入れたわけではなく**、`prefetchQuery` と `useQuery` の **キャッシュ方針不一致**（既定 `staleTime` で先読み直後に再フェッチ）や **`pointerenter` + `focus` の二重先読み**が重なると起きうる。対策は [ADR-20260327](../decisions/ADR-20260327-kiosk-document-detail-react-query-cache.md)（共有 `kioskDocumentDetailQueryOptions`・キオスク一覧は pointer のみ先読み）。
- **確定文書番号が保存できない（`PATCH /api/kiosk-documents/:id/metadata` が 400）**: `confirmedDocumentNumber` が **`KIOSK_DOCUMENT_NUMBER_PATTERN`**（`apps/api/src/services/kiosk-documents/kiosk-document-number.ts`）に合わない。接尾の英数字は **大文字のみ**（例: `産1-G025AAK` は可、`産1-g025aak` は不可）。OCR 抽出は本文中のパターンに合致した候補のみ。手入力で正規化して再試行。
- **右ペインで一覧・見開き・ズームが見えない（イマーシブ時）**: 仕様。**「表示オプション」右のスライダー型アイコン**にマウスを載せてツールバー帯を展開する。検索ヒット抜粋も同じ折りたたみ内。

## Investigation

1. 管理 `/admin/kiosk-documents` で手動アップロードが成功するか
2. API `GET /api/kiosk-documents`（端末の `x-client-key`）で `documents` が返るか
3. `GET /api/kiosk-documents/:id` で `pageUrls` が非空か
4. Gmail: `backup.json` の `kioskDocumentGmailIngest` と Gmail トークン、API ログ `[KioskDocumentGmailIngestion]`

## 仕様（運用で押さえる点）

- **キオスク URL**: `/kiosk/documents`。画面高さ固定（メニューは全ルート共通の下辺ドック）は [KB-311](./KB-311-kiosk-immersive-header-allowlist.md) の allowlist に含める。
- **認可**: 一覧・詳細は **登録端末の `x-client-key`** または **JWT（ADMIN / MANAGER / VIEWER）**。アップロード・Gmail 取り込み・PATCH/DELETE は **ADMIN / MANAGER**。
- **管理画面（2026-04-08）**: `/admin/kiosk-documents` に **`kioskDocumentGmailIngest` の読み取り専用一覧**（`GET /api/backup/config`）を表示。CSV インポート画面の `csvImports` とは別設定。行の **「IDを手動実行欄に反映」** で既存の Gmail 手動取り込み（`POST /ingest-gmail`）のスケジュール ID 入力を補助。編集は引き続きバックアップ設定経由。
- **キオスク一覧**: `enabled=true` の行のみ（無効化した文書は管理画面では見えるがキオスクでは出ない）。
- **重複・上書き（Gmail）**:
  - **同一メール・同一添付**（同一 `gmailDedupeKey`）の再処理は **スキップ**（`pdfsSkippedDuplicate` / `htmlSkippedDuplicate`）。
  - **別メール・同一添付名**（同一 `gmailLogicalKey`）は **より新しい `internalDate` のメールが勝ち**、既存レコードを更新（`pdfsUpdated` / `htmlUpdated`）。古い方は **スキップ**（`pdfsSkippedOlderMail` / `htmlSkippedOlderMail`）。
  - 添付名の正規化は `normalizeKioskGmailLogicalKey`（NFC・小文字・`\`→`/`）。
  - **手動アップロード**は `gmailLogicalKey` を持たないため、Gmail 論理キーとは別系統。

### フリーワード検索（`q`）

- 一覧 API の `q` は、ルートで `normalizeDocumentText`（NFKC・連続空白の圧縮・小文字化）したあと、**タイトル系・ファイル名・`extractedText`・確定メタ**（管理画面では `includeCandidates=true` のとき **候補メタ**も）に対して **部分一致**でマッチする。**2026-03-27 以降**は OR 条件に **`candidateDocumentNumber` / `confirmedDocumentNumber`**、**`summaryCandidate1`〜`3` / `confirmedSummaryText`** も含む（`buildKioskDocumentSearchOrConditions`）。実装は Prisma の `contains`（PostgreSQL では `ILIKE '%…%'` 相当、大文字小文字は区別しない）。
- **PostgreSQL `simple` 辞書の全文検索（`to_tsvector` / `plainto_tsquery`）は使わない**。日本語の文中の連続文字列にもヒットしやすい代わりに、関連度ランキングはなく **並びは `createdAt` 降順**。
- 検索文字列に含まれる **`%` はリポジトリ側で除去**し、ILIKE のワイルドカードとしての誤動作（意図しない広い一致）を防ぐ。`_` は ILIKE の1文字ワイルドカードとして解釈されうるが、品番などに `_` が含まれるため現状は除去しない（トレードオフは [ADR-20260326](../decisions/ADR-20260326-kiosk-document-free-text-substring-search.md)）。

### キオスクビューア UI（`/kiosk/documents`・2026-03）

- 左ペイン（検索・取込元フィルタ・一覧）は **既定で表示**。**一覧の表示/非表示**はツールバー左の **アイコン**（`aria-label` / `title` あり）で切り替え、ビューア側の表示幅を広げられる。
- 右側（メイン）: **1ページ** / **見開き**（テキストトグル）、**標準幅** / **幅いっぱい**（**アイコン**＋`aria-label`/`title`）、縦スクロール。
- **拡大（ズーム）**は **標準幅** 表示時のみ有効。**幅いっぱい** 時は無効（二重スケールを避ける仕様）。無効時は `%` が `—` になり、説明文は出さない（2026-03-26 以降）。
- **コントラスト（ダーク UI）**: ビューア上部ツールバー等で `Button` の **`ghostOnDark`** variant を使う（従来 `ghost` は `!text-slate-900` 系で **暗背景では文字が見えない**）。ライト専用の `ghost` と分離する。
- **ツールバーとタイトル**: ビューア直下の **重複ファイル名行は廃止**（左一覧と役割が重なるため）。長い文書名は一覧側で確認する。
- **検索ヒット抜粋（2026-03-26）**: 左の検索語が **空でないときだけ**、ツールバー右に **`extractedText` 由来の抜粋**（最大 **3** 箇所、前後約 **60** 文字、`buildKioskDocumentSearchSnippetModel`）。ヒットは `<mark>` で強調。本文が無い・一致なしのときは **「一致する箇所は見つかりませんでした」**。検索語が空のときは **右パネル非表示**（要領書画像の縦スペースを確保）。
  - **一覧 API の `q` との差**: 一覧は `normalizeDocumentText`（NFKC 等）後に DB へ **ILIKE 部分一致**。抜粋はクライアントで **原文に対する大文字小文字無視の部分一致**（正規表現メタ文字はエスケープ）。**通常は一致**するが、表記ゆれでは **一覧に出るのに抜粋が空**、またはその逆が稀に起こりうる。
- **Pi4 スクロール負荷軽減**: `useKioskDocumentNearVisibleRows` がスクロールコンテナを `root` とする `IntersectionObserver` で **近傍のページ行だけ** `<img>` をマウント。`KioskDocumentViewerPageRow` は **プレースホルダ**・`loading="lazy"`・`decoding="async"`。近傍インデックス計算は `kioskDocumentViewerVisibility.ts` の純関数＋ Vitest（`kioskDocumentViewerVisibility.test.ts`）で固定。
- **表示速度・スクロール（2026-03-26 以降）**: 一覧行の **ホバー**で `GET /api/kiosk-documents/:id` を **デバウンス付きでプリフェッチ**（`useKioskDocumentListPrefetch`・React Query `prefetchQuery`）。**2026-03-27 以降**: キオスク一覧は **タッチ時の二重イベント抑止**のため **`onRowFocus` からの先読みは接続しない**（`KioskDocumentsPage`）。`useKioskDocumentDetail` と `prefetchQuery` は **`apps/web/src/api/kioskDocumentDetailQueryOptions.ts`** で **`staleTime`（60s）・`gcTime`（5m）・`queryKey`・`queryFn` を共有**し、先読み直後の不要な再フェッチを抑える（判断は [ADR-20260327](../decisions/ADR-20260327-kiosk-document-detail-react-query-cache.md)）。IO の `activeIndex` 更新は **requestAnimationFrame で 1 フレームに 1 回**に間引き、近傍半径・`rootMargin` は `kioskDocumentViewerScrollPolicy.ts` に集約（Pi で重い場合は定数調整）。ページ画像 `GET /api/storage/pdf-pages/...` は **ETag**（`size-mtimeMs`）と **304**、および **`Cache-Control`**（既定は長めの `public` + `stale-while-revalidate`。上書きは `PDF_PAGES_CACHE_CONTROL`）でブラウザキャッシュを効かせる。
- **スクロール安定化（2026-04-09）**: Pi4 での上下ガタつき対策として、`useKioskDocumentNearVisibleRows` は **その回に変化した entry だけでなく、観測中の全行の交差率**から active row を決めるよう修正し、同率時は現 active を優先して不要な切替を抑える。`KioskDocumentViewerPageRow` のプレースホルダは従来の **`min-h-[40vh]` 固定**をやめ、**実ページ画像と同じ A4 比率**（`1490 / 2108`）で確保して、近傍 `<img>` の mount/unmount 時に行高が大きく跳ねないようにした。検索・選択時の即表示（prefetch・`scrollTop = 0`）は維持。
- **文書切替時のリセット（2026-03-27）**: 別文書を選んだときに前文書の **スクロール位置・近傍インデックス**を持ち越さないよう、`useKioskDocumentNearVisibleRows` の `documentKey` で `activeIndex` を 0 に戻し、`KioskDocumentsViewerPanel` で `selectedId` 変更時に `scrollTop = 0`（`useLayoutEffect`）。
- **左一覧の文書番号・要約（2026-03-27）**: 各行 **上段**は `confirmedDocumentNumber` があればそれを、無ければ従来の表示タイトル系（`displayTitle` / ファイル名など）。**下段**は `confirmedSummaryText`（長い場合は省略）。管理画面 `/admin/kiosk-documents` に **文書番号列・要約列**と、候補から確定へコピーする編集 UI あり。
- **左一覧 要約の全文表示（2026-03-27 追記）**: 下段は `line-clamp-2` のため 2 行で切れる。**マウスオーバーでブラウザ標準ツールチップ**（`title`）に全文を出す。表示文字列は `resolveKioskDocumentSummaryText`（`kioskDocumentListSummary.ts`）で **候補→確定→「本文要約なし」** を一元化（他画面の `truncate` + `title` と同パターン）。
- **右ペイン ツールバー折りたたみ（2026-03-27）**: イマーシブ対象ルート（`usesKioskImmersiveLayout`、[KB-311](./KB-311-kiosk-immersive-header-allowlist.md)）では、ビューア上部の **一覧トグル・1ページ/見開き・幅・ズーム・リセット・検索ヒット抜粋まで含む帯**を既定で折りたたみ、**「表示オプション」行右のスライダー型アイコン**へホバーで展開（`useTimedHoverReveal`・遅延クローズは手動順番下ペインと同じ `TIMED_HOVER_REVEAL_CLOSE_DELAY_MS`）。枠は共通コンポーネント **`HoverRevealCollapsibleToolbar`**（`apps/web/src/components/kiosk/HoverRevealCollapsibleToolbar.tsx`）。`ManualOrderLowerPaneCollapsibleToolbar` は同枠への薄いラッパ（amber スタイル・既存 `aria-label` 維持）。**トレードオフ**: 検索語があるときも抜粋は折りたたみ内のため、ヒット確認前にホットゾーンへ触れる必要がある（現場判断で仕様化済み）。
- **実装分割**: `apps/web/src/features/kiosk/documents/`（`search/kiosk-document-search-snippets.ts`・`KioskDocumentSearchSnippetStrip.tsx`・`kioskDocumentsToolbarIcons.tsx`・`kioskDocumentQueryKeys.ts`・`useKioskDocumentListPrefetch.ts`・`kioskDocumentViewerScrollPolicy.ts`・`kioskDocumentListSummary.ts`）。API 層に **`kioskDocumentDetailQueryOptions.ts`**。ページは `apps/web/src/pages/kiosk/KioskDocumentsPage.tsx`。
- **バーコード／QR スキャン検索（2026-03-29・チューニング 2026-04-23）**: キオスク要領書の検索欄横 **スキャンボタン** でモーダルを開き、**カメラはセッション中のみ ON**（写真持出と同趣旨で Pi 負荷回避）。デコードは **`@zxing/library` を npm バンドル**（Firefox キオスク向けに **`BarcodeDetector` は前提にしない**）。汎用モジュールは `apps/web/src/features/barcode-scan/`（`formatPresets.ts`・`readerOptionPresets.ts`・`zxingVideoReader.ts`・`useBarcodeScanSession.ts`・`BarcodeScanModal.tsx`）。**要領書画面**では `BARCODE_FORMAT_PRESET_ONE_DIMENSIONAL`（主要な一次元形式。QR・DataMatrix 等は除外）のまま、**`BARCODE_READER_OPTIONS_KIOSK_CONSERVATIVE`（`timeBetweenScansMillis` 400 / `timeBetweenDecodingAttempts` 200ms＝`zxingVideoReader` 既定に近い）**で、配膳等より **積極的な 220/120ms** 読取（`KIOSK_DEFAULT`）と **同時多タブ負荷**を避ける（[KB-339](./KB-339-mobile-placement-barcode-survey.md) V24 と合わせて参照）。**成功時**: 読取文字列を **trim** し検索欄へ反映、`search` / `debouncedSearch` を同時更新して **即検索**、直後にモーダルを閉じてカメラ停止。**キャンセル・タイムアウト（30 秒未検出）・起動失敗後の閉じる**: 検索欄は **空にクリア**（スキャン開始前の手入力も含め）。カメラ不可時のユーザー向け表示は **短文のみ**。判断の根拠は [ADR-20260329](../decisions/ADR-20260329-kiosk-document-barcode-scan-zxing.md)。**購買照会（2026-04-22 追記）**: `/kiosk/purchase-order-lookup` は **`BARCODE_FORMAT_PRESET_PURCHASE_ORDER`** と任意 **`stabilityConfig`**（短時間 **同一値2連続**で確定）を指定（[KB-297 §FKOBAINO](./KB-297-kiosk-due-management-workflow.md#fkobaino-purchase-order-lookup-from-gmail-csv-2026-04-20)）。

## 実機検証

- **本番データ（2026-04-08 JST 夜〜09・Gmail HTML・同名・別メール上書き）**: Pi5 **`docker-db-1`**（DB `borrow_return`）と **`docker-api-1`**（`/app/storage/pdf-pages`）で確認。**前提**: `gmailLogicalKey` / `gmailInternalDateMs` マイグレーション済み・API は論理キー upsert 実装版。**手順例**（SSH 後、**秘密情報をログに残さない**こと）:

```bash
docker exec docker-db-1 psql -U postgres -d borrow_return -c \
  "SELECT id, enabled, \"gmailLogicalKey\", \"gmailInternalDateMs\"::text, \"gmailMessageId\", \"updatedAt\" FROM \"KioskDocument\" WHERE title LIKE '%SD000032603%研削%OP-01%' ORDER BY \"updatedAt\" DESC;"
docker exec docker-api-1 ls -la /app/storage/pdf-pages/eecbd587-cdca-45c3-b178-c5073569f0c0/
```

**結果（代表）**:
  - **有効**行: `gmailLogicalKey`=`sd000032603_研削_op-01.html`、`gmailInternalDateMs`=`1775654906000`（**2026-04-08 22:28:26 JST**）、`gmailMessageId` **新メール**（先頭 `19d6d47e…`）、`updatedAt` **2026-04-08 17:30:26 UTC** 前後。
  - **無効**行: `enabled=false`、論理キーなし、旧 `gmailMessageId`（`19d6c661…`）。
  - **1 ページ目 JPEG**: 上記有効行の UUID 配下で mtime **2026-04-08 13:30 UTC** 前後・**1490×2108**（180dpi 相当）。

**解釈**: **別メール・同一添付名**は **`internalDate` が新しい方**が既存 **`id` を維持したまま**更新し、ページ画像が張り替わる。運用の「解像度が上がったように見える」と一致。**参照**: [kiosk-documents Runbook](../runbooks/kiosk-documents.md)、[検証計画](../plans/kiosk-html-gmail-ingest-verification.md)。

- **デプロイ（キオスク バーコード読取チューニング・Web のみ・Pi5 のみ・2026-04-23）**: ブランチ **`feat/kiosk-barcode-reader-tuning`**（代表 **`70cb9e09`**）。`readerOptionPresets`・`BARCODE_FORMAT_PRESET_ONE_DIMENSIONAL_CORE`（他画面用）・`KioskDocumentsPage` は **`BARCODE_READER_OPTIONS_KIOSK_CONSERVATIVE`**。API/DB 契約不変。**手順**: [deployment.md](../guides/deployment.md)・`export RASPI_SERVER_HOST="<Pi5 のユーザー名>@<Pi5 の Tailscale IP>"`・`./scripts/update-all-clients.sh feat/kiosk-barcode-reader-tuning infrastructure/ansible/inventory.yml --limit raspberrypi5 --detach --follow`。**Detach Run ID**: `20260423-211624-9136`（**`failed=0` / `unreachable=0`**）。**Phase12**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **52s**）。**Pi4 Ansible 不要**（キオスク SPA は Pi5 `web` 配信。Pi4 Firefox は同 URL 参照で追随）。**手動（推奨）**: `/kiosk/documents` でスキャンが従来どおり動作し、他タブで配膳等を開いたとき **Pi4 CPU** が上がりすぎないか目視。
- **デプロイ（要領書ビューア・スクロール安定化・Web+CI・Pi5 のみ・2026-04-09）**: ブランチ `fix/kiosk-documents-viewer-scroll-stability`。`useKioskDocumentNearVisibleRows`（観測中の**全行の交差率**から active を決定・stale マップの範囲外除外と `totalRows` クランプ・`setRowElement` unobserve 時に `visibilityRatiosRef` を掃除）・`KioskDocumentViewerPageRow`（**A4 比率**プレースホルダ `1490/2108`）・`kioskDocumentViewerVisibility.ts` / Vitest。CI: `.trivyignore` に **CVE-2026-39883**（Caddy 由来・[ci-troubleshooting](../guides/ci-troubleshooting.md) の Trivy 暫定と同趣旨）。**手順**: [deployment.md](../guides/deployment.md)・`export RASPI_SERVER_HOST="<Pi5 のユーザー名>@<Pi5 の Tailscale IP>"`・`./scripts/update-all-clients.sh fix/kiosk-documents-viewer-scroll-stability infrastructure/ansible/inventory.yml --limit raspberrypi5 --detach --follow`。**Detach Run ID**: `20260409-185355-5342`（**`PLAY RECAP` `failed=0` / `unreachable=0`**・所要 **約 7 分**）。**Phase12**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **120s**・Mac / Tailscale）。**Pi4 Ansible**: 不要（SPA は Pi5 `web` 配信。[deployment.md §Web のみ](../guides/deployment.md) と整合）。**手動（推奨）**: 各 Pi4 Firefox で `/kiosk/documents` を開き、**長い PDF を縦スクロール**して **上下のガタつき・行高の跳ね**が改善しているか目視確認（自動スクリプトは DOM スクロール挙動を検証しない）。
- **デプロイ（要領書 PDF ページ画像配信ルートの保存先整合・API のみ・Pi5 のみ・2026-04-08）**: ブランチ `fix/kiosk-pdf-pages-route-storage-path`。`routes/storage/pdf-pages.ts` が個別に持っていた保存先既定値をやめ、**変換側と同じ `PDF_PAGES_DIR`** を参照するよう修正。**背景**: Pi5 API コンテナでは実際の変換先が **`/app/storage/pdf-pages`** だった一方、配信ルートは **`/opt/RaspberryPiSystem_002/storage/pdf-pages`** を読んでおり、**180 DPI / 88 品質で再生成した JPEG が 404** になっていた。**手順**: [deployment.md](../guides/deployment.md)・`export RASPI_SERVER_HOST="<Pi5 のユーザー名>@<Pi5 の Tailscale IP>"`・`./scripts/update-all-clients.sh fix/kiosk-pdf-pages-route-storage-path infrastructure/ansible/inventory.yml --limit raspberrypi5 --detach --follow`。**Detach Run ID**: `20260408-204640-13669`（**`PLAY RECAP` `failed=0` / `unreachable=0`**）。**Phase12**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**。**実測**: 対象 HTML 要領書 `SD000032603_研削_OP-01` のページ画像 URL が **HTTP 200** に復帰し、取得 JPEG は **`1490 x 2108`**（A4・180dpi 相当）を確認。
- **デプロイ（要領書 PDF→JPEG 既定画質引き上げ・API のみ・Pi5 のみ・2026-04-08）**: ブランチ `feat/kiosk-document-pdf-render-defaults-180dpi`（`resolveKioskDocumentPdfRenderOptions` のコード既定を **180 DPI / JPEG 品質 88**。環境変数未設定時のみ。詳細負荷調整は引き続き `KIOSK_DOCUMENT_*` で上書き可）。**手順**: [deployment.md](../guides/deployment.md)・`export RASPI_SERVER_HOST="<Pi5 のユーザー名>@<Pi5 の Tailscale IP>"`・`./scripts/update-all-clients.sh feat/kiosk-document-pdf-render-defaults-180dpi infrastructure/ansible/inventory.yml --limit raspberrypi5 --detach --follow`。**Detach Run ID**: `20260408-201253-19203`（**`PLAY RECAP` `failed=0` / `unreachable=0`**・所要約 **約 9.5 分**）。**Phase12**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **55s**）。**運用注意**: 既存文書の `pdf-pages/{id}/` に JPEG が残ると **再変換されない**。画質を上げた効果を既存行に反映するには **該当フォルダ削除**または **文書削除→再登録**（本 KB「キャッシュ注意」・Runbook 参照）。Pi4 キオスクへの Ansible デプロイは **不要**（表示は Pi5 API の画像 URL に依存）。
- **デプロイ（要領書 Gmail スケジュール一覧 UI・Web のみ・Pi5 のみ・2026-04-08）**: ブランチ `feat/kiosk-doc-gmail-schedules-list`（コミット例 `35aa97bf`）。`KioskGmailIngestScheduleListSection`・`BackupConfig.kioskDocumentGmailIngest` 型・表示ユーティリティ＋Vitest。API 契約不変。**手順**: [deployment.md](../guides/deployment.md)・`export RASPI_SERVER_HOST="<Pi5 のユーザー名>@<Pi5 の Tailscale IP>"`・`./scripts/update-all-clients.sh feat/kiosk-doc-gmail-schedules-list infrastructure/ansible/inventory.yml --limit raspberrypi5 --detach --follow`。**Ansible ログ**: `ansible-update-20260408-185957-2678`（**`PLAY RECAP` `failed=0` / `unreachable=0`**・所要約 **15 分**強）。**Phase12**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **55s**）。**手動（推奨）**: 管理 `/admin/kiosk-documents` で **「要領書Gmailスケジュール一覧（読み取り）」** が `backup.json` の `kioskDocumentGmailIngest` と一致すること・**ID反映**で手動取り込み欄に入ること。
- **デプロイ（要領書 HTML Gmail 取り込み・API・Pi5 のみ・2026-04-08）**: 運用指示により **HTML 添付を Playwright で PDF 化する API** を **Pi5 だけ**反映（[deployment.md](../guides/deployment.md)・**`--limit raspberrypi5`**・`RASPI_SERVER_HOST`・`--detach --follow`）。**Pi3 / Pi4 への Ansible デプロイは不要**（Pi3 のメモリ制約向け **単独・プレフライト手順**も今回は未使用）。**Ansible サマリ**: `ansible-update-20260408-154206-25754`（**`failed=0` / `unreachable=0`**）。**追従 `main` 例**: `895a1060`。**Phase12**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 42 / WARN 1 / FAIL 0**（**WARN**: auto-tuning ログ件数 0）。**手動 E2E（2026-04-08/09 本番確認済）**: 件名「要領書HTML研削」系・**未読**・HTML 添付および **同一 HTML の別メール再送**で、`gmailLogicalKey` 維持・`gmailMessageId` 更新・`pdf-pages` 再生成を DB/ストレージで確認（本節 **本番データ（2026-04-08 JST 夜〜09）**）。詳細は [kiosk-html-gmail-ingest-verification.md](../plans/kiosk-html-gmail-ingest-verification.md)。
- **デプロイ（推論基盤フェーズ1・API・Pi5 のみ）**: ブランチ `feat/inference-foundation-phase1`（`services/inference`・要領書オプトイン推論・写真ラベル `photo_label` ルート）。[deployment.md](../guides/deployment.md) に従い **`--limit raspberrypi5` のみ**・`RASPI_SERVER_HOST`・`--detach --follow`。Detach Run ID 例: `20260330-171021-10204`。**Phase12（2026-03-30）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 37 / WARN 0 / FAIL 0**（約 95s）。要領書 LLM 要約は既定 OFF のため、本スクリプトは **要領書 API 200 + `documents`** の回帰まで（詳細は [ADR-20260402](../decisions/ADR-20260402-inference-foundation-phase1.md) Verification）。
- **デプロイ（要領書: バーコードスキャン検索・Web のみ）**: ブランチ `feat/kiosk-documents-barcode-scan`（コミット例 `043f3228`）。API 契約不変。`@zxing/library` バンドル・`features/barcode-scan`・`KioskDocumentsPage` / `KioskDocumentsListPanel` の `searchAccessory`。[deployment.md](../guides/deployment.md) に従い **Pi5 → `raspberrypi4` → `raspi4-robodrill01` → `raspi4-fjv60-80` → `raspi4-kensaku-stonebase01`** を **`--limit` 1 台ずつ**・Pi3 除外・`export RASPI_SERVER_HOST=<Pi5 のユーザー名>@<Pi5 の Tailscale IP>`（例）・`--detach --follow`。**Phase12（2026-03-29 実測）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 34 / WARN 0 / FAIL 0**（約 47s）。**残りの実機確認（オペレーター向け）**: Pi4 Firefox で `/kiosk/documents` にてスキャンボタン・カメラ許可・実ラベル読取・一覧絞り込みを目視確認（自動スクリプトではブラウザカメラを使わない）。
- **デプロイ（要領書: ビューアツールバー折りたたみ・左一覧要約 `title`・Web のみ）**: ブランチ `feat/kiosk-documents-hover-toolbar-and-summary-tooltip`（`HoverRevealCollapsibleToolbar`・`kioskDocumentListSummary.ts`・`KioskDocumentsViewerPanel` の `toolbarRevealEnabled`＋`usesKioskImmersiveLayout`）。API 契約不変。[deployment.md](../guides/deployment.md) に従い **Pi5 → `raspberrypi4` → `raspi4-robodrill01` のみ** `--limit` 1 台ずつ・Pi3 除外・`export RASPI_SERVER_HOST=<Pi5 のユーザー名>@<Pi5 の Tailscale IP>`（例）・`--detach --follow`。リモートログ basename 例: `ansible-update-20260327-162247-*`（Pi5）/ `ansible-update-20260327-162734-14602`（raspberrypi4）/ `ansible-update-20260327-163150-32497`（raspi4-robodrill01）。**Phase12**: `./scripts/deploy/verify-phase12-real.sh` で **PASS 29 / WARN 1 / FAIL 0**（約 41s・2026-03-27、Pi3 `signage-lite/timer` が **WARN**・exit 0）。**知見**: Mac に `RASPI_SERVER_HOST` が無いと `update-all-clients.sh` 実行前に `export` が必要。
- **デプロイ（要領書: 文書番号・要約候補3・確定要約・API+Web+DB）**: ブランチ `feat/kiosk-documents-doc-number-summary`（実装例: `kiosk-document-number.ts`・`kiosk-document-summary-candidates.ts`・`kiosk-documents` ルート DTO/`PATCH` 検証・`buildKioskDocumentSearchOrConditions`・`KioskDocumentsAdminPage` / `KioskDocumentsListPanel`）。Prisma `20260327120000_add_kiosk_document_number_summary`。[deployment.md](../guides/deployment.md) に従い **Pi5 → `raspberrypi4` → `raspi4-robodrill01` のみ** `--limit` 1台ずつ・Pi3 除外（要領書対象外のためキオスク Pi4 と Pi5 API のみ更新）。**Phase12**: `./scripts/deploy/verify-phase12-real.sh` で **PASS 30 / WARN 0 / FAIL 0**（約22s・2026-03-27、Pi3 到達時・全ホスト成功）。**知見**: 確定値は運用スナップショット。OCR パイプラインは候補列のみ自動更新。
- **デプロイ（要領書: 文書切替リセット + 詳細クエリキャッシュ共有・チャタリング抑制・Web）**: ブランチ `feat/kiosk-documents-viewer-reset-on-switch`（実装例: `kioskDocumentDetailQueryOptions.ts`・`useKioskDocumentDetail` の `staleTime`/`gcTime`・一覧 `onRowFocus` 先読み削除・ビューア/近傍フックのリセット）。[deployment.md](../guides/deployment.md) に従い **Pi5 → `raspberrypi4` → `raspi4-robodrill01` のみ** `--limit` 1 台ずつ・Pi3 除外。Ansible Detach Run ID 例: `20260327-104657-10125`（Pi5）/ `20260327-105045-23756`（raspberrypi4）/ `20260327-105453-27111`（raspi4-robodrill01）。**Phase12**: `./scripts/deploy/verify-phase12-real.sh` で **PASS 29 / WARN 1 / FAIL 0**（約 38s・2026-03-27、Pi3 `signage-lite/timer` WARN）。**現場 Pi4**: チャタリング解消を運用確認（2026-03-27）。
- **デプロイ（要領書ビューア表示速度・スクロール改善・Web+API）**: ブランチ `feat/kiosk-documents-viewer-perf`（実装 `713af8cd`、追従修正 `0dcb631b`）。一覧の **ホバー/フォーカスで詳細プリフェッチ**、ビューア **IO+rAF**・**近傍バッファ**、`GET /api/storage/pdf-pages/...` の **ETag・304・Cache-Control**（`PDF_PAGES_CACHE_CONTROL` で上書き可）、**If-None-Match の配列値**対応。本番反映は [deployment.md](../guides/deployment.md) に従い **Pi5 → `raspberrypi4` → `raspi4-robodrill01` のみ** `--limit` 1台ずつ・Pi3 は要領書対象外。**`main` マージ**: [PR #46](https://github.com/denkoushi/RaspberryPiSystem_002/pull/46) merge `b5552153`（2026-03-26）。**Phase12（デプロイ反映後・2026-03-26 実測）**: `./scripts/deploy/verify-phase12-real.sh` で **PASS 29 / WARN 1 / FAIL 0**（**約 105s**、Pi3 `signage-lite/timer` が **WARN**・exit 0）。**マージ後再検証（同一スクリプト・2026-03-26）**: **PASS 29 / WARN 1 / FAIL 0**（**約 103s**）。全ホスト到達時は **PASS 30/0/0** が目安。
- **デプロイ（要領書ツールバー改修・検索ヒット抜粋・Web）**: ブランチ `feat/kiosk-documents-toolbar-search-snippets`（コミット例 `931a48f3` の perf 修正含む）を [deployment.md](../guides/deployment.md) に従い **Pi5 → `raspberrypi4` → `raspi4-robodrill01` のみ** `--limit` 1台ずつ・`--detach --follow`・`RASPI_SERVER_HOST=<Pi5 のユーザー名>@<Pi5 の Tailscale IP>`（2026-03-26）。**Pi3 は対象外**。Ansible Detach Run ID 例: `20260326-190104-11317`（Pi5）/ `20260326-190608-6864`（raspberrypi4）/ `20260326-191127-3225`（raspi4-robodrill01）。**Phase12**: `./scripts/deploy/verify-phase12-real.sh` で **PASS 29 / WARN 1 / FAIL 0**（Pi3 が SSH 未到達のとき Pi3 行 **WARN**・全体 exit 0。全ホスト到達時は **PASS 30 / WARN 0 / FAIL 0** が目安）。
- **デプロイ（要領書フリーワード検索・部分一致化）**: ブランチ `docs/phase12-verification-2026-03-26`（API: `contains`/ILIKE 部分一致、`buildKioskDocumentSearchOrConditions`、FTS raw SQL 削除。仕様は [ADR-20260326](../decisions/ADR-20260326-kiosk-document-free-text-substring-search.md)）を [deployment.md](../guides/deployment.md) に従い **Pi5 → `raspberrypi4` → `raspi4-robodrill01` のみ** `--limit` 1台ずつ・`--detach --follow`・`RASPI_SERVER_HOST=<Pi5 のユーザー名>@<Pi5 の Tailscale IP>`（2026-03-26）。**Pi3 は対象外**（要領書対象外のためデプロイ未実施）。Ansible Detach Run ID 例: `20260326-154038-14101`（Pi5）/ `20260326-154739-7415`（raspberrypi4）/ `20260326-155316-6698`（raspi4-robodrill01）。**Phase12**: `./scripts/deploy/verify-phase12-real.sh` で **PASS 30 / WARN 0 / FAIL 0**（実行時間の目安 約100〜110s）。**知見**: 検索は `q` 正規化後にタイトル・ファイル名・`extractedText`・確定/候補メタの OR 部分一致。一覧の並びは `createdAt` 降順。`%` は入力から除去（`escapeLikePattern`）。`_` は ILIKE の1文字ワイルドカードになりうるが品番向けに現状は除去しない（KB「フリーワード検索」節・ADR 参照）。
- **デプロイ（OCR・メタデータ・全文検索）**: ブランチ `feature/kiosk-documents-ocr-metadata-v1` を [deployment.md](../guides/deployment.md) に従い **Pi5 → `raspberrypi4` → `raspi4-robodrill01` を `--limit` で1台ずつ**（2026-03-26）。Prisma `20260326100000_add_kiosk_document_ocr_metadata`。Pi3 は今回のキオスク要領書対象外（リソース制約・専用手順は deployment §Pi3）。
- **Phase12 自動検証（2026-03-26・feature ブランチ直後）**: `./scripts/deploy/verify-phase12-real.sh` を実行。**1回目**は Pi5 経由の Pi3 SSH が `Connection closed` となり **Pi3 行が FAIL**（全体 exit 1）。**数分後に再実行**し **PASS 30 / WARN 0 / FAIL 0** を確認（Pi3 も `signage-lite` / timer が active）。偶発切断時は再実行を優先。スクリプト側は同一メッセージを **WARN** 扱いに寄せる修正済み（`verify-phase12-real.sh`）。
- **`main` 追従デプロイ後の再検証（2026-03-26）**: [deployment.md](../guides/deployment.md) に従い **`main`**（例: HEAD `eb745ee5`）を **Pi5 → `raspberrypi4` → `raspi4-robodrill01` のみ** `--limit` 1台ずつ・`--detach --follow`（Pi3 除外）。Ansible Detach Run ID 例: `20260326-141356-9335` / `20260326-142755-12083` / `20260326-143327-21480`。**Phase12**: 初回実行で **PASS 30 / WARN 0 / FAIL 0**（Pi3 含む全 SSH 成功）。**OCR コンテナ**: Pi5 上で `docker compose ... exec -T api` 経由の `which ndlocr-lite` / `ndlocr-lite --help` が成功。stderr に **ONNX Runtime の GPU device discovery** 警告が出ることがあるが、CPU 推論運用では **無害**。
- **API 追加確認（RoboDrill 端末キー）**: `GET /api/kiosk-documents` に `x-client-key: client-key-raspi4-robodrill01-kiosk1` を付与し、応答 `documents[]` に `ocrStatus`・`candidate*`・`confirmed*`・`extractedText` 等の拡張フィールドが載ることを確認（本セッション・curl + JSON キー一覧）。

- **デプロイ（要領書・ビューア改修）**: ブランチ `feature/kiosk-documents-v1` を [deployment.md](../guides/deployment.md) に従い **Pi5 → `raspberrypi4` → `raspi4-robodrill01` を `--limit` で1台ずつ**（キオスク要領書の対象は Pi5 + Pi4 キオスク。Pi3 サイネージ本体へのデプロイは [deployment.md §Pi3](../guides/deployment.md) の専用手順のみ別途）。
- **一括自動（Phase12）**: `./scripts/deploy/verify-phase12-real.sh`。**`GET /api/kiosk-documents` が 200** かつ JSON に **`"documents"`** があることを検証（要領書 API の回帰）。
- **サマリの目安**: Pi3・各 Pi4 へ Pi5 経由 SSH がすべて通るとき **PASS 30 / WARN 0 / FAIL 0**。Pi3 が offline / SSH 切断（`timed out` / `No route` / `offline` / **`Connection closed`**）のときは Pi3 行が **WARN** となり **PASS 29 / WARN 1** になりうる（全体は exit 0 想定。2026-03-26 より `Connection closed` を WARN に分類）。
- **記録（2026-03-25）**: 初回要領書デプロイ後に **PASS 30 / WARN 0 / FAIL 0** を確認。**ビューア改修**（コントラスト・ツールバー・近傍マウント／lazy、`06239cb1` 相当）を Pi5 → `raspberrypi4` → `raspi4-robodrill01` のみ **`--limit` 1台ずつ**で反映後、Detach Run ID 例: `20260325-214430-20154` / `214839-2765` / `215311-11636`。その後 **再度** `./scripts/deploy/verify-phase12-real.sh` を実行し **PASS 30 / WARN 0 / FAIL 0**（本セッション実測・Pi3 online 時）。
- **API の手動確認例**（Tailscale 主運用・Pi5 の例。キーは inventory の kiosk 用に合わせる）:

```bash
curl -sk -o /dev/null -w "%{http_code}\n" "https://<Pi5 の Tailscale IP>/api/kiosk-documents" \
  -H "x-client-key: client-key-raspberrypi4-kiosk1"
curl -sk "https://<Pi5 の Tailscale IP>/api/kiosk-documents" \
  -H "x-client-key: client-key-raspberrypi4-kiosk1" | head -c 500
```

- **UI（実機/VNC）**: キオスクで **「要領書」タブ** → `/kiosk/documents` で一覧・検索・一覧トグル **アイコン**・1ページ/見開き・標準幅/幅いっぱい **アイコン**・（標準幅時）拡大が使えること。検索語入力時はツールバー右に **ヒット抜粋**（または一致なしメッセージ）が出ること。管理画面 `/admin/kiosk-documents` でアップロードした PDF が一覧に出ること。

## 知見・トラブルシュート（Phase12・SSH・デプロイ）

- **推論まわりのログ確認**: 業務経路は pino で **`component: inference`**（`useCase`・`providerId`・`model`・`latencyMs`・`result` 等。**本文はログに出さない**）。`GET/POST /api/system/local-llm/*` は管理用の既定プロバイダ疎通（[ADR-20260402](../decisions/ADR-20260402-inference-foundation-phase1.md)）。
- **`update-all-clients.sh --limit <単一ホスト>`**: プリフライトの `ansible ping` も **同じ `--limit`** が付く。Pi3 を今回の対象に含めなければ、Pi3 offline でも Pi5→Pi4 の順次デプロイを進められる（Pi3 本体の更新は別途、リソース制約向け手順に従う）。
- **`Pi4 robodrill01 kiosk/status-agent` が FAIL（SSH timeout）**: Mac→Pi5→RoboDrill の **ジャンプ SSH** が一時的にタイムアウトすることがある。Tailscale・現地電源・`tailscale status` を確認し、**数分後に `./scripts/deploy/verify-phase12-real.sh` を再実行**すると PASS に戻る例がある（2026-03-25 に初回 timeout → 再実行で PASS）。
- **Phase12 で `Pi3 signage-lite/timer` が FAIL（`Connection closed`）**: Pi5 経由の Pi3 SSH が途中で切断されると、スクリプトが **FAIL** になることがあった（2026-03-26 実測）。**再実行**で Pi3 が応答すれば **PASS 30** に戻る。`verify-phase12-real.sh` は `Connection closed` を **WARN**（未到達想定）に分類するよう更新済み。Pi3 本体の保守は [deployment.md §Pi3](../guides/deployment.md) に従う。
- **`ndlocr-lite --help` で ONNX GPU discovery WARN**: API コンテナ内実行時、stderr に `GPU device discovery failed` / `/sys/class/drm/...` 参照失敗が出ることがある。**終了コード 0** かつ `which` でパスが取れればヘルスチェックは合格とみなしてよい（CPU 推論前提）。
- **Pi3 が WARN**: スクリプトは Pi3 未到達時 **WARN** にし、全体は FAIL にしない設計。サイネージの専用手順は [deployment.md §Pi3](../guides/deployment.md) および [deploy-status-recovery.md](../runbooks/deploy-status-recovery.md) を参照。
- **Mac ブラウザでキオスク UI を見たい**: 自己署名 HTTPS で `chrome-error` になりやすい。**実機キオスクまたは VNC** で `/kiosk/documents` を確認する（[KB-306](./frontend.md#kb-306-キオスク進捗一覧-製番フィルタドロップダウン端末別保存) と同趣旨）。
- **ツールバーのアイコン／文字が暗背景で見えない**: 要領書ビューアは `ghostOnDark` を使う。`ghost` のままだと意図せず非表示に近い色になる → 当該 `Button` の variant を見直す（`apps/web/src/components/ui/Button.tsx`）。
- **開発時 ESLint `import/order`**: `features/kiosk/documents` 配下でコンポーネント分割すると、**型 import と値 import のブロック順・空行**で `import/order` が落ちうる。`pnpm --filter @raspi-system/web lint` で先に確認する。
- **一覧にヒットするのにツールバー抜粋が空／逆**: 上記 **キオスクビューア UI** 節の「一覧 API の `q` との差」を参照。`extractedText` が未生成（`ocrStatus` が `PENDING` 等）のときも抜粋は出ない。
- **長大な `extractedText` で抜粋生成が重い**: `buildKioskDocumentSearchSnippetModel` は **先頭から最大3マッチまで** `RegExp#exec` で走査し、全マッチ配列は作らない（2026-03-26）。
- **バーコードが読めない／遅い（Pi4 Firefox）**: 照明・距離・ピント・ラベル汚れの影響が大きい。**一次元のみ** preset でも ZXing の連続デコードは負荷があるため、実装は **解像度・デコード間引き**を Pi 向けに調整済み（`zxingVideoReader.ts`・**`readerOptionPresets.ts`**。要領書は **400/200ms**、配膳等は **220/120ms**＋**コア一次元**が既定）。改善の手戻りは **カメラ解像度制約**・**間引き間隔**・必要なら **対象形式の絞り込み**（`formatPresets`）で切り分ける。読取速度の **1 秒以内 SLA** は現場実測で確認すること（ブラウザ・CPU・コード種別で変動）。
- **スキャンを閉じたら検索欄が空になる**: **仕様**（キャンセル・未検出タイムアウト・失敗後の閉じる）。手入力の途中状態はスキャン開始前に退避しない運用。
- **ページ画像の 304 が効かない／常に 200**: ブラウザやプロキシが `If-None-Match` を **複数値・配列**で送る場合がある。API 側は `ifNoneMatchSatisfied` で **文字列と配列の両方**を解釈する（`apps/api/src/routes/storage/pdf-page-http-cache.ts`・2026-03-26）。`curl -I` で `ETag` / `Cache-Control` を確認する。
- **DPI/品質を変えたのに既存要領書の見た目が変わらない**: `PdfStorage.convertPdfToPages` は **`pdf-pages/{文書UUID}/` に `.jpg` が1枚でもあると変換をスキップ**する。**新しい DPI/品質**は **新規変換パス**でのみ効く。既存行へ適用するには **管理 `DELETE` で文書＋画像を消して再登録**、または運用者が **当該 `pdf-pages` サブディレクトリのみ**削除（孤児掃除 CLI・Runbook 参照。誤削除防止のため dry-run 推奨）。
- **ページ画像 URL が 404 なのに `GET /api/kiosk-documents/:id` の `pageUrls` は返る**: まず **配信ルートと変換ルートが同じ保存先を見ているか**を確認する。2026-04-08 の Pi5 実機では、変換先が **`/app/storage/pdf-pages`**、配信ルートが **`/opt/RaspberryPiSystem_002/storage/pdf-pages`** を参照しており不整合だった。恒久対策として、`routes/storage/pdf-pages.ts` は **`lib/pdf-storage.ts` の `PDF_PAGES_DIR` を共用**する形に統一した。切り分けは **(1) 対象 URL の HTTP ステータス**、**(2) コンテナ内の `pdf-pages/{id}` 実在**、**(3) `pdfinfo` と `pdftoppm -r 180` 手動実行結果** の順が速い。
- **Network に詳細 GET が2本／チャタリング**: 上記 Symptoms のとおり **意図的な「二重取得機能」ではない**。`kioskDocumentDetailQueryOptions` の共有とキオスク一覧の **pointer のみ先読み**で切り分け（[ADR-20260327](../decisions/ADR-20260327-kiosk-document-detail-react-query-cache.md)）。
- **スクロール中に上下へ揺れる／行が跳ねる**: `KioskDocumentViewerPageRow` のプレースホルダ高さが実画像と大きくずれていると、近傍 `<img>` の mount/unmount たびに総高さが変わって見える。現行は **A4 比率プレースホルダ**へ修正済み。再発時は `useKioskDocumentNearVisibleRows` の active row 判定が **観測中の全行 ratio** を見ているか、`KIOSK_DOCUMENT_PDF_DPI` / `KIOSK_DOCUMENT_JPEG_QUALITY` が Pi4 に対して過大でないかを確認する。
- **文書番号の大文字固定**: 確定文書番号は **接尾を大文字英数字に限定**（小文字は API バリデーションで拒否）。OCR テキスト由来の候補抽出も同一パターンに合致したものだけが候補になりうる。運用上、紙面が小文字でも確定時に大文字へ寄せる。

## References

- バーコードスキャン（ZXing・Firefox キオスク）: [ADR-20260329](../decisions/ADR-20260329-kiosk-document-barcode-scan-zxing.md)
- 詳細クエリキャッシュ方針: [ADR-20260327](../decisions/ADR-20260327-kiosk-document-detail-react-query-cache.md)
- 検索方式の判断: [ADR-20260326](../decisions/ADR-20260326-kiosk-document-free-text-substring-search.md)
- Runbook: [docs/runbooks/kiosk-documents.md](../runbooks/kiosk-documents.md)
- 実機一括検証: [scripts/deploy/verify-phase12-real.sh](../../scripts/deploy/verify-phase12-real.sh)
- 実装: `apps/api/src/routes/kiosk-documents.ts`, `apps/api/src/services/kiosk-documents/`（`kiosk-document-number.ts`・`kiosk-document-summary-candidates.ts`・検索 `search/build-kiosk-document-search-or.ts`）, `apps/api/src/routes/storage/pdf-pages.ts`, `apps/api/src/routes/storage/pdf-page-http-cache.ts`, `apps/web/src/pages/kiosk/KioskDocumentsPage.tsx`, `apps/web/src/pages/admin/KioskDocumentsAdminPage.tsx`, `apps/web/src/features/kiosk/documents/`, `apps/web/src/features/admin/kiosk-gmail-ingest-schedules/`, `apps/web/src/features/barcode-scan/`
- 孤児掃除 CLI: `apps/api/src/scripts/cleanup-pdf-storage-orphans.ts`（`pnpm --filter @raspi-system/api run cleanup:pdf-orphans`）
- 設定スキーマ: `apps/api/src/services/backup/backup-config.ts`（`kioskDocumentGmailIngest`）
