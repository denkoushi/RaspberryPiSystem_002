---
title: 写真撮影持出機能 - モジュール仕様
tags: [工具管理, 写真撮影, カメラ, 持出機能]
audience: [開発者, アーキテクト]
last-verified: 2026-04-03
related: [../requirements/system-requirements.md, ../../decisions/003-camera-module.md, ./README.md]
category: modules
update-frequency: medium
---

# 写真撮影持出機能 - モジュール仕様

## 概要

写真撮影持出機能は、従業員タグのみスキャンで撮影＋持出を記録する機能です。既存の2タグスキャン機能（FR-004）は維持され、新しい持出方法として追加されます。

## 責務

- **写真撮影**: 従業員タグスキャン時にカメラでItemを撮影
- **持出記録**: 従業員IDと写真を保存（Item情報は保存しない）
- **写真管理**: 写真の保存・配信・自動削除
- **表示名付与**: 元画像（既定）またはサムネイルを JPEG 化したうえで非同期 VLM 推論し、短い工具名を `photoToolDisplayName` に保存
- **人レビュー**: ADMIN/MANAGER が VLM 結果を品質（GOOD/MARGINAL/BAD）と任意の表示名で上書き・記録（`photoToolHuman*` 列）
- **類似候補（任意）**: 人レビュー **GOOD** の貸出のみ、pgvector ギャラリーへ埋め込みを非同期インデックス。管理画面で類似候補を参照表示（確定ラベルは自動変更しない）
- **ギャラリー教師の手動登録（任意）**: 管理画面 **`/admin/photo-gallery-seed`** から **JPEG + 教師ラベル** で `Loan` を1件作成（`photoToolGallerySeed=true`・同日 **`returnedAt`** でキオスク active から除外）。`POST /api/tools/loans/photo-gallery-seed`（ADMIN/MANAGER・multipart）。`PHOTO_TOOL_EMBEDDING_ENABLED=true` のとき `PhotoToolGalleryIndexService` 経由でギャラリーへ通知（詳細は [KB-319](../../knowledge-base/KB-319-photo-loan-vlm-tool-label.md)「`photo-gallery-seed`」節）
- **UI表示**: 持出一覧・返却画面で写真サムネイルを表示。1行目の工具名は **人レビュー > VLM > `撮影mode`**

**実機回帰（2026-03-29）**: デプロイ後に `./scripts/deploy/verify-phase12-real.sh` で **PASS 34/0/0**。その後、Ubuntu 埋め込み `/embed` の **512 次元応答**、Pi5 での **GOOD バックフィル 42 件**、シャドー ON の実機 1 件で **`Photo tool label shadow assist inference completed`**（`currentLabel=assistedLabel=マウス`）を確認した（[KB-319](../../knowledge-base/KB-319-photo-loan-vlm-tool-label.md)）。

**推論基盤フェーズ1（2026-03-30）**: VLM 呼び出しは共通モジュールの **`photo_label` ルート**（`RoutedVisionCompletionAdapter`）経由。設定は **`INFERENCE_PROVIDERS_JSON`** または従来 **`LOCAL_LLM_*`**（[ADR-20260402](../../decisions/ADR-20260402-inference-foundation-phase1.md)）。Pi5 のみ反映後の Phase12 は **PASS 37/0/0**（約 95s）。

**運用知見（2026-03-30、ドキュメント反映）**: 人レビューは **VLM を再学習させない**。`品質=GOOD` は **ギャラリー登録の許可**でもあり、`canonicalLabel` は **`上書き表示名` > VLM 表示名**（詳細は [KB-319](../../knowledge-base/KB-319-photo-loan-vlm-tool-label.md)「運用知見・人レビューとギャラリー」）。類似候補 API の表示閾値とシャドー補助の閾値は **別 env**（前者は広め・後者は厳しめ既定）のため、**候補は正しくてもシャドーが発火しない**ことがある。

## 機能要件（FR-009）

詳細は [システム要件定義](../../requirements/system-requirements.md#fr-009-写真撮影持出機能新規追加) を参照してください。

### 主要機能

1. **従業員タグスキャンで撮影＋持出**
   - 従業員タグスキャンがシャッターを押す役割も兼ねる
   - スキャン前にItemをカメラの前に置く
   - 撮影失敗時は3回までリトライ、それでも失敗したらエラー（写真は必須）

2. **写真の保存・配信**
   - 写真サイズ: 元画像800x600px（JPEG品質80%）、サムネイル150x150px（JPEG品質70%）
   - 保存先: ラズパイ5の1TB SSD（`/opt/RaspberryPiSystem_002/storage/photos/`）
   - サムネイル: Caddyで静的ファイル配信
   - 元画像: API経由で認証制御

3. **写真の自動削除**
   - 保存期間: 撮影から1年。未返却・見本・ギャラリー登録済み・在庫参照ありは残す
   - API の定期処理で毎日 03:50（Asia/Tokyo）に実行。既定は削除しない `report` モード

4. **クライアント端末ごとの初期表示設定**
   - データベース + 管理画面で設定変更可能
   - `ClientDevice`テーブルに`defaultMode`カラムを追加（PHOTO/TAG）

5. **撮影品質の自動検証**
   - フロントエンドで500ms待機＋5フレーム試行（各100ms間隔）を行い、最も明るいフレームを選択
   - **閾値チェックは削除**（2026-02-11、KB-248参照）: 雨天・照明なし環境でも撮影可能にするため、フロントエンド・バックエンドの両方で閾値チェックを削除
   - ストリーム保持によるPi4の負荷問題を回避するため、どんな明るさでも撮影可能にした

6. **非同期 VLM 表示名**
   - 新規の写真持出のみ `Loan.photoToolLabelRequested=true` としてキュー投入
   - Pi5 API の定期ジョブが **Vision 用画像ソース**（既定: 元画像から長辺リサイズした JPEG）を読み、LocalLLM のマルチモーダル推論で**最も目立つ 1 つ**の工具名を短い日本語で取得
   - 取得した表示名は `Loan.photoToolDisplayName` に保存し、**Itemマスタには紐づけない**
   - 推論失敗時はカード表示を従来どおり **`撮影mode`** のままにし、後続ジョブで再試行できるよう claim を解放する

7. **人レビュー（フェーズ1）**
   - 管理画面 **`/admin/photo-loan-label-reviews`**（ルート名 `photo-loan-label-reviews`）から、VLM 済みの写真持出を一覧し、品質と任意の人間表示名を送信する
   - 一覧・送信後の応答には **`photoToolVlmLabelProvenance`**（VLM 表示名が最後に確定した経路）を含める。値は `UNKNOWN`（未確定・マイグレーション既定）/ `FIRST_PASS_VLM`（1 回目 VLM のみ）/ `ASSIST_ACTIVE_CONVERGED`（アクティブ補助でギャラリー収束 `canonical` を本番表示名に直採用した場合）/ `ASSIST_ACTIVE_VLM`（過去互換・2 回目 VLM を本番保存した経路）。管理 UI ではバッジ＋短文で出自を示す（キオスク1行目の優先順位は従来どおり **人 > VLM > `撮影mode`**）
   - `PATCH /api/tools/loans/:loanId/photo-label-review`（ADMIN/MANAGER）で `photoToolHumanQuality` / `photoToolHumanReviewedAt` / `photoToolHumanReviewedByUserId` / 任意で `photoToolHumanDisplayName` を更新
   - **ギャラリー連携**: `photoToolHumanQuality === GOOD` のときのみ `photo_tool_similarity_gallery` を非同期 upsert。`canonicalLabel` は **人の上書き表示名があればそれ**、なければ **VLM の `photoToolDisplayName`**（いずれも欠けると `撮影mode` 系フォールバック。実装は `PhotoToolGalleryIndexService`）。
   - **運用上の推奨**: 正解が判明しているなら **上書き表示名を必ず入れてから `GOOD`** とし、誤 VLM を **上書きなし `GOOD`** で載せない（ノイズ教師の混入防止）。迷う場合は `MARGINAL`/`BAD` でギャラリーから外す判断も可（要件は運用側で固定）。

## データ構造

### Loanテーブルの拡張

（`PhotoToolHumanLabelQuality` は enum: `GOOD` \| `MARGINAL` \| `BAD`。`PhotoToolVlmLabelProvenance` は enum: `UNKNOWN` \| `FIRST_PASS_VLM` \| `ASSIST_ACTIVE_VLM` \| `ASSIST_ACTIVE_CONVERGED`）

```prisma
model Loan {
  // ... 既存のカラム
  photoUrl                String?   // 写真のURL（例: /api/storage/photos/2025/11/20251127_123456_employee-uuid.jpg）
  photoTakenAt            DateTime? // 撮影日時
  photoToolDisplayName    String?   // VLM が付与した表示用工具名（Item 非紐づけ）
  photoToolVlmLabelProvenance PhotoToolVlmLabelProvenance @default(UNKNOWN) // VLM ラベル確定経路（管理レビュー画面の出自表示用）
  photoToolLabelRequested Boolean   @default(false)
  photoToolLabelClaimedAt DateTime? // バッチの claim 時刻（重複実行緩和）
  photoToolHumanDisplayName     String?   // 人レビューで確定した表示名（任意）
  photoToolHumanQuality         PhotoToolHumanLabelQuality? // GOOD | MARGINAL | BAD
  photoToolHumanReviewedAt      DateTime?
  photoToolHumanReviewedByUserId String?
}
```

### ClientDeviceテーブルの拡張

```prisma
model ClientDevice {
  // ... 既存のカラム
  defaultMode  String?   // 'PHOTO' | 'TAG'（デフォルト: 'TAG'）
}
```

## APIエンドポイント

### 写真撮影持出

- `POST /api/tools/loans/photo-borrow` - 従業員タグのみスキャンで撮影＋持出登録
  - **リクエスト**: `{ employeeTagUid: string }`
  - **レスポンス**: `{ loanId: string, employeeId: string, photoUrl: string, photoTakenAt: string }`
  - **エラー**: 撮影失敗時は3回までリトライ、それでも失敗したらエラー

### 写真ラベル・レビュー API（管理者）

- `GET /api/tools/loans/photo-label-reviews` — レビュー待ち一覧（**ADMIN/MANAGER**）。各項目に `photoToolVlmLabelProvenance` を含む。未認証は **401**（`./scripts/deploy/verify-phase12-real.sh` で返却コードをスモーク）
- `PATCH /api/tools/loans/:id/photo-label-review` — 人レビュー送信（**ADMIN/MANAGER**、JWT 必須）。応答に更新後の `photoToolVlmLabelProvenance` を含む
- `GET /api/tools/loans/:id/photo-similar-candidates` — **類似候補（参考表示のみ）**（**ADMIN/MANAGER**）。`PHOTO_TOOL_EMBEDDING_ENABLED=true` かつ埋め込みサービス接続時のみ候補を返し、それ以外は空配列。キオスク・確定ラベルは変更しない。未認証は **401**。
  - **実機スモーク（2026-03-29）**: `./scripts/deploy/verify-phase12-real.sh` が **PASS 34 / WARN 0 / FAIL 0**、上記 GET をトークンなしで叩くと **401**（[KB-319](../../knowledge-base/KB-319-photo-loan-vlm-tool-label.md)）。

### 内部ジョブ（VLM は公開ジョブ API なし）

- 写真持出 VLM ラベル付与は **Pi5 API 内部の定期ジョブ**として実行する
- LocalLLM への接続は既存の `LOCAL_LLM_*` 設定を再利用する
- **任意（シャドー）**: `PHOTO_TOOL_LABEL_ASSIST_SHADOW_ENABLED=true` かつ `PHOTO_TOOL_EMBEDDING_ENABLED=true` のとき、GOOD ギャラリー類似が厳しめ条件を満たすケースだけ **2 回目の VLM 呼び出し**を行いログ比較する。保存される `photoToolDisplayName` は **従来の 1 回目の結果のまま**（[ADR-20260331](../../decisions/ADR-20260331-photo-tool-label-good-assist-shadow.md)）
- **バックフィル**: 埋め込みを後から有効化したとき、既存 GOOD 済み Loan をギャラリーへ再投入する `pnpm backfill:photo-tool-gallery`（本番コンテナは `backfill:photo-tool-gallery:prod`）。手順は [photo-tool-similarity-gallery.md](../../runbooks/photo-tool-similarity-gallery.md)

### 写真配信

- `GET /api/storage/photos/:path` - 元画像の配信（認証必要）
  - **パス**: `/api/storage/photos/YYYY/MM/YYYYMMDD_HHMMSS_{employeeId}.jpg`
  - **認証**: JWTトークンまたはAPIキーが必要

- `GET /storage/thumbnails/:path` - サムネイルの配信
  - **認証**: 登録済み端末のキー（`x-client-key`）またはJWTトークンが必要
  - **パス**: `/storage/thumbnails/YYYY/MM/YYYYMMDD_HHMMSS_{employeeId}_thumb.jpg`
  - **配信**: CaddyがAPIへ転送し、APIが返す

### クライアント端末設定

- `GET /api/tools/clients/:id` - クライアント端末情報取得（`defaultMode`を含む）
- `PUT /api/tools/clients/:id` - クライアント端末設定更新（`defaultMode`を変更可能）

## ディレクトリ構造

```
apps/api/src/
├── routes/tools/
│   ├── loans/
│   │   ├── photo-borrow.ts      # POST /api/tools/loans/photo-borrow
│   │   └── ...
│   ├── storage/
│   │   └── photos.ts            # GET /api/storage/photos/:path
│   └── clients/
│       └── update.ts            # PUT /api/tools/clients/:id（defaultMode更新）
├── services/tools/
│   ├── loans/
│   │   └── photo-loan.service.ts  # 写真撮影持出のビジネスロジック
│   ├── photo-tool-label/          # 写真持出 VLM 表示名のジョブ/リポジトリ/正規化
│   └── clients/
│       └── client.service.ts    # クライアント端末設定のビジネスロジック
├── services/camera/
│   ├── camera.service.ts        # 共通カメラサービス
│   └── drivers/                 # カメラドライバー（ADR 003参照）
├── services/vision/
│   └── llama-server-vision-completion.adapter.ts  # LocalLLM VLM アダプタ
└── lib/
    └── photo-storage.ts         # 写真保存・削除のユーティリティ

apps/web/src/
├── pages/
│   ├── photo-borrow/            # 写真撮影持出画面（新規）
│   │   ├── PhotoBorrowPage.tsx
│   │   └── ...
│   └── tools/
│       └── return/
│           └── ReturnPage.tsx   # 返却画面（写真サムネイル表示を追加）
└── api/
    └── photo-loan.ts            # 写真撮影持出APIクライアント
```

## 実装の詳細

### 写真撮影持出フロー

1. **従業員タグスキャン**
   - NFCエージェントから従業員タグUIDを受信
   - WebSocket経由でフロントエンドに送信

2. **写真撮影**
   - フロントエンドが`POST /api/tools/loans/photo-borrow`を呼び出し
   - APIサーバーがカメラサービスを呼び出して撮影（3回までリトライ）
   - 撮影した画像をリサイズ・サムネイル生成

3. **写真保存**
   - 元画像: `/opt/RaspberryPiSystem_002/storage/photos/YYYY/MM/YYYYMMDD_HHMMSS_{employeeId}.jpg`
   - サムネイル: `/opt/RaspberryPiSystem_002/storage/thumbnails/YYYY/MM/YYYYMMDD_HHMMSS_{employeeId}_thumb.jpg`

4. **持出記録作成**
   - `Loan`テーブルにレコードを作成（`itemId=NULL`, `employeeId=特定した従業員ID`, `photoUrl=写真URL`）
   - 新規行は `photoToolLabelRequested=true` とし、非同期 VLM ラベル対象にする

### 非同期 VLM ラベル付与フロー

1. **定期ジョブ**
   - `PHOTO_TOOL_LABEL_CRON`（既定 `*/5 * * * *`）で起動
   - 1回あたり `PHOTO_TOOL_LABEL_BATCH_SIZE`（既定 3）件までを**直列**処理

2. **対象の取得**
   - `photoToolLabelRequested=true`
   - `photoToolDisplayName IS NULL`
   - `photoToolLabelClaimedAt IS NULL`

3. **推論**
   - `photoUrl` から Vision 用バイト列を読み込む（`PhotoToolVisionImageSourcePort`。**既定**は元画像を長辺 `PHOTO_TOOL_LABEL_VISION_MAX_LONG_EDGE` 程度に縮小した JPEG。`PHOTO_TOOL_LABEL_VISION_SOURCE=thumbnail` のときのみ従来どおりサムネのみ）
   - LocalLLM の OpenAI 互換 `/v1/chat/completions` に `image_url + text` のマルチモーダル payload を送る
   - プロンプトは環境変数 `PHOTO_TOOL_LABEL_USER_PROMPT` があればそれを使用、なければ既定（最も目立つ工具を 1 つ、日本語の短い工具名）

4. **保存と失敗時の扱い**
   - 応答は前後空白・改行除去、最大48文字に正規化して `photoToolDisplayName` に保存
   - 空応答や推論失敗時は表示名を保存せず `photoToolLabelClaimedAt` を解除する
   - 一定時間スタックした claim は `PHOTO_TOOL_LABEL_STALE_MINUTES`（既定 30）超で次回ジョブが解放する

### 表示優先順位

- キオスク持出一覧・サイネージの写真持出カードの1行目は、共有関数 **`resolvePhotoLoanToolDisplayLabel`**（`@raspi-system/shared-types`）に従う
- **優先順**: `photoToolHumanDisplayName`（非空） → `photoToolDisplayName`（VLM） → **`撮影mode`**

### 環境変数

- LocalLLM 共有設定: `LOCAL_LLM_BASE_URL` / `LOCAL_LLM_SHARED_TOKEN` / `LOCAL_LLM_MODEL` / `LOCAL_LLM_TIMEOUT_MS`
- 写真持出 VLM ジョブ設定:
  - `PHOTO_TOOL_LABEL_CRON`
  - `PHOTO_TOOL_LABEL_BATCH_SIZE`
  - `PHOTO_TOOL_LABEL_STALE_MINUTES`
  - `PHOTO_TOOL_LABEL_VISION_SOURCE`（`original` | `thumbnail`、既定 `original`）
  - `PHOTO_TOOL_LABEL_VISION_MAX_LONG_EDGE`（既定 768）
  - `PHOTO_TOOL_LABEL_VISION_JPEG_QUALITY`（既定 85）
  - `PHOTO_TOOL_LABEL_USER_PROMPT`（任意・未設定時はサーバー既定プロンプト）
  - `PHOTO_TOOL_LABEL_FIRST_PASS_STRICT_MODE`（既定 `false`。`true` のとき初見1回目のみ厳しめのサンプリング既定・追加回答ルール・厳格正規化。シャドー2回目は従来 `INFERENCE_PHOTO_LABEL_VISION_*`）
  - `PHOTO_TOOL_LABEL_FIRST_PASS_VISION_MAX_TOKENS`（任意・空は未指定。strict 時未指定なら code 既定 24、非 strict 時は `INFERENCE_PHOTO_LABEL_VISION_MAX_TOKENS`）
  - `PHOTO_TOOL_LABEL_FIRST_PASS_VISION_TEMPERATURE`（任意・空は未指定。strict 時未指定なら code 既定 0.05）

### 写真自動削除フロー

1. **定期実行と設定**
   - API 起動後の `LoanPhotoRetentionScheduler` が毎日 03:50（Asia/Tokyo）に実行する。外部 cron、compose の単発実行、tsx は不要。
   - `LOAN_PHOTO_RETENTION_MODE`: `report`（既定、写真・DB は変更しない）/ `delete` / `disabled`。
   - 本番の Pi5 だけは `infrastructure/ansible/inventory.yml` の `loan_photo_retention_mode` で `delete` にする。数えるだけに戻すには、この値を `report` にして標準の反映をする(環境ファイルは前の値を引き継ぐので、PR の取り消しだけでは戻らない)。消した写真は戻せない。
   - `LOAN_PHOTO_RETENTION_DAYS`: 既定 `365` は暦の1年前の同日時を期限とする（うるう日の前年対応日は2月28日）。別の値を指定した場合はその日数を引く。
   - `LOAN_PHOTO_RETENTION_BATCH_LIMIT`: 1回の削除試行上限、既定 `500`。古い順に処理し、残りは翌日以降に回す。

2. **対象と保護条件**
   - `Loan.photoUrl` があり、`photoTakenAt` が期限より厳密に前、かつ返却済みの貸出だけが対象。ちょうど1年の境界は含めない。
   - 未返却（取消済みも含む）、見本（`photoToolGallerySeed`）、`photo_tool_similarity_gallery` 登録済みは残す。
   - 同じ URL を `InventoryItemPhoto` / `InventoryImportPhoto` が参照している場合も残す。
   - フォルダ名では判定せず、フォルダごとの削除は行わない。在庫写真は永続のマスタデータとして保護する。

3. **削除順序と記録**
   - `reports/loan-photo-retention/latest.json` を file-storage に保存する。全対象一覧（loanId、photoUrl、photoTakenAt）、対象・除外件数、削除・失敗・上限超過の件数を含む。削除前にも保存し、記録に失敗した場合は削除しない。
   - 除外件数は期限切れで写真が残る貸出を母集団とし、理由は重複計上する。取消済み未返却数は未返却数の内数。
   - `delete` は削除直前に保護条件を再確認し、元画像→サムネイルを integrity 付きで削除した後、その Loan の `photoUrl` のみ null にする。貸出記録と `photoTakenAt` は残す。
   - 1件が失敗しても続行し、失敗した貸出の URL は保持する。すでにないファイルも再試行できる。
   - pino には一覧を含めず件数だけを記録する。写真を削除した貸出も、分析では `photoTakenAt` により写真持出として集計する。

### クライアント端末の初期表示設定

1. **データベース設定**
   - `ClientDevice`テーブルの`defaultMode`カラムで設定
   - `PHOTO`: 写真撮影持出画面を初期表示
   - `TAG`: 既存の2タグスキャン画面を初期表示（デフォルト）

2. **管理画面での設定変更**
   - 管理コンソールから各クライアント端末の`defaultMode`を変更可能
   - `PUT /api/tools/clients/:id`エンドポイントを使用

3. **フロントエンドでの初期表示**
   - クライアント端末の`defaultMode`に応じて初期画面を決定
   - `/api/kiosk/config`エンドポイントから`defaultMode`を取得

## カメラ機能のモジュール化

カメラ機能のモジュール化については [ADR 003](../../decisions/003-camera-module.md) を参照してください。

## テスト計画

詳細なテスト計画は [写真撮影持出機能 テスト計画](../../archive/guides/photo-loan-test-plan.md) を参照してください。

## 関連ドキュメント

- [システム要件定義](../../requirements/system-requirements.md): FR-009（写真撮影持出機能）
- [ADR 003: カメラ機能のモジュール化](../../decisions/003-camera-module.md)
- [工具管理モジュール](./README.md): モジュール全体の概要
- [写真撮影持出機能 テスト計画](../../archive/guides/photo-loan-test-plan.md): 詳細なテスト計画
- [検証チェックリスト](../../guides/verification-checklist.md): Validation 9（写真撮影持出）
- [KB-319](../../knowledge-base/KB-319-photo-loan-vlm-tool-label.md): 写真持出 VLM ラベルの運用・実機確認
- [LocalLLM Runbook](../../runbooks/local-llm-tailscale-sidecar.md): LocalLLM 側の疎通確認・運用

## 実装ステータス

- ✅ **実装完了**: 写真撮影持出の基本機能は 2025-11-27 完了、VLM 表示名（初版）は 2026-03-28 に実装完了
- ✅ **実機検証完了**: Raspberry Pi 5 + Raspberry Pi 4での統合動作確認完了（2025-12-01）
- ✅ **VLM 実機確認**: Pi5 本番で `Loan.photoToolDisplayName` への保存を確認済み（詳細は KB-319）
- ✅ **フェーズ1（2026-03-29）**: 人レビュー列・管理 API・Vision 高解像入力・表示統一を本番にデプロイし、DB 列・`health`・未認証 401・Phase12 実機スクリプト **PASS 34/0/0** を確認（KB-319 フェーズ1節）
- ✅ **類似候補ギャラリー / シャドー観測（2026-03-29）**: Ubuntu 埋め込みサービス、Pi5 の `PHOTO_TOOL_EMBEDDING_*` 配線、GOOD バックフィル **42 件**、シャドー補助の実機ログ確認まで完了（KB-319 / Runbook）
- ⏳ **既知の問題**: スキャン重複と黒画像の問題が報告されており、詳細調査・対策計画を作成中
  - 詳細は [キオスク工具スキャン重複＆黒画像対策 ExecPlan](../../plans/tool-management-debug-execplan.md) を参照

