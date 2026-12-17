# CSVインポート・エクスポート仕様

## 概要

本システムでは、以下の方法でマスターデータ（従業員・工具・計測機器・吊具・加工機）を一括インポートできます：

1. **USBメモリ経由**: 管理画面からCSVファイルをアップロード（従業員・工具・計測機器・吊具・加工機の5種類に対応）✅ **実機検証完了**
2. **Dropbox経由**: DropboxからCSVファイルをダウンロードしてインポート（手動実行）✅ **実装・検証完了**
3. **Dropbox経由（スケジュール実行）**: 設定したスケジュールに従って自動的にDropboxからCSVを取得してインポート ✅ **実装・検証完了**
4. **Gmail経由（スケジュール実行）**: 設定したスケジュールに従って自動的にGmailからCSVを取得してインポート ✅ **実装完了（2025-12-29）** ⚠️ **スケジュール実行のE2E検証は未完了（手動実行は検証済み）**

**検証状況**:
- ✅ USBメモリ経由: 実機検証完了（従業員・計測機器・吊具のCSVインポートを確認済み）
- ✅ Dropbox経由（手動実行・スケジュール実行）: 実装・検証完了
- ✅ Gmail経由（手動実行）: 実装・検証完了（2026-01-03）
- ⚠️ Gmail経由（スケジュール実行）: 実装完了済みだが、PowerAutomate→Gmail→Pi5→CSVインポートのE2Eフロー全体の実機検証は未完了
  - 実装詳細: [docs/plans/gmail-data-acquisition-execplan.md](../plans/gmail-data-acquisition-execplan.md)
  - 検証手順: [docs/guides/verification-checklist.md#682-gmail経由csv取り込みスケジュール実行の実機検証](./verification-checklist.md#682-gmail経由csv取り込みスケジュール実行の実機検証)

**実装アーキテクチャ**:
- ✅ **CSV Import Scalingプラン完了（2025-12-29）**: CSVインポート機能をレジストリ・ファクトリパターンでモジュール化し、計測機器・吊具のCSVインポートに対応。新しいデータタイプの追加が容易になり、コードの重複を削減。スケジュール設定を`targets`配列形式に拡張し、複数のデータタイプを1つのスケジュールで処理可能に。後方互換性を確保（旧`employeesPath`/`itemsPath`形式もサポート）。Gmail件名パターンを管理コンソールから編集できる機能を実装し、設定ファイル（`backup.json`）に保存されるように変更。
  - プランファイル: `csv_import_scaling_ccfbf0e7.plan.md`（全To-do完了済み。リポジトリには未収録）
  - 詳細: [docs/knowledge-base/api.md#kb-114](../knowledge-base/api.md#kb-114-csvインポート構造改善レジストリファクトリパターン) / [docs/knowledge-base/api.md#kb-115](../knowledge-base/api.md#kb-115-gmail件名パターンの設定ファイル管理)

また、トランザクション履歴をCSV形式でエクスポートできます。

## CSVダッシュボード機能（生産スケジュール表示）

CSVダッシュボード機能により、Gmail経由で取得したCSVファイルをキオスク画面で表示できます。生産スケジュールなどの進捗管理に利用できます。

### 機能概要

- **CSVダッシュボード**: Gmail経由で取得したCSVファイルをデータベースに保存し、キオスク画面で表示
- **完了ボタン**: キオスク画面で完了ボタン（白背景・黒✓、枠色で状態表示）を押すと、`progress`フィールドに「完了」が入り、完了した部品を視覚的に識別可能に
- **グレーアウト表示**: 完了済みアイテム（`progress='完了'`）を`opacity-50 grayscale`で視覚的にグレーアウト
- **トグル機能**: 完了ボタンを押すと`progress`が「完了」→空文字（未完了）にトグル
- **備考欄**: 各行に備考列を表示。鉛筆アイコンを押すと編集モード（インライン入力、物理キーボード想定）。100文字以内・改行不可。拠点ごとに保存。誰でも編集可。「備考あり」ボタンで備考が入っている行のみ表示
- **資源CDフィルタ**: 各資源CDに2つのボタン（全件検索 / 割当済みのみ検索）を提供し、検索登録製番とAND条件で検索可能
- **資源CD優先並び**: 登録製番が1件以上アクティブなとき、検索結果に含まれる資源CDを左側に優先表示（出現有無のみで判定、1件でもヒットした資源CDを左寄せ）。工程カテゴリフィルタの後に適用
- **加工順序割当**: 各アイテムに資源CDごとに独立して加工順序番号（1-10）を割当可能。完了時に自動で詰め替え（例: 1,2,3,4 → 3完了で 4→3）
- **検索状態同期**: 同一location（`ClientDevice.location`）の複数端末間で検索条件を同期（poll + debounce）
- **製造order番号の繰り上がりルール**: 確定済み製番では同一キー（`FSEIBAN + FHINCD + FSIGENCD + FKOJUN`）の最大`ProductNo`のみ有効。`FSEIBAN=********`は在庫用の仮製番なので、異なる`ProductNo`を別注文として保持・表示する。
- **部品納期個数（補助CSV）連携**: 件名 `部品納期個数` のCSVを別ダッシュボードで取得し、`FKOJUN + FSIGENCD + ProductNo` で既存 winner 行に照合して、`plannedQuantity` / `plannedStartDate` / `plannedEndDate` を補助テーブルで管理（`dueDate` とは別意味）。**Gmail 取込と管理画面の手動 `POST .../csv-dashboards/:id/upload`** はともに取込直後に補助同期が走る（経路差の是正: [KB-326](../knowledge-base/KB-326-manual-upload-order-supplement-sync.md)）。**実機回帰**: `scripts/deploy/verify-phase12-real.sh` が **PASS 41 / WARN 0 / FAIL 0** であること（2026-04-03 時点の項目数基準・API応答に `plannedQuantity` を含む grep あり；詳細は `docs/guides/verification-checklist.md` §6.6.16）
- **製番→機種名補完（`FHINMEI_MH_SH`）**: Gmail 件名 **`FHINMEI_MH_SH`** のCSVを専用ダッシュボード（固定ID・seed 参照）で取り込み、列 **`FSEIBAN`** / **`FHINMEI_MH_SH`** を `ProductionScheduleSeibanMachineNameSupplement` に同期する。同期対象は **今回の取り込みrunで追加された行だけ**で、その行群を **`createdAt` / `id` 昇順**に走査し、同一製番は **末尾行が勝ち**。**`POST /kiosk/production-schedule/seiban-machine-names`** は **既存 MH/SH（`fetchSeibanProgressRows`）→ 補完テーブル → どちらも無い場合は `機種名未登録`** の順で解決する。デフォルトの Gmail スケジュール例は `apps/api` の `defaultBackupConfig.csvImports`（**日曜 6:18 JST 相当の cron `18 6 * * 0`・既定は無効**）。運用・前提は [KB-350](../knowledge-base/KB-350-seiban-machine-name-supplement-fhinmei-mh-sh.md)。
- **CustomerSCAW（製番→顧客名）**: Gmail 件名 **`CustomerSCAW`**・列 **`Customer`** / **`FANKENMEI`** /（任意）**`FANKENYMD`**。MH/SH winner 行の **`FHINMEI`** と `FANKENMEI` を正規化照合し、同一機種が複数顧客にまたがる場合は **`FANKENYMD` と補助 `plannedStartDate`（着手日）の近さ**で顧客を選ぶ（同距離は着手日以前の日付を優先し、さらに同率なら CSV 後勝ち）。**着手日**は **製番単位に `plannedStartDate` を集約**した値を用いる（行単位 JOIN だけだと MH 側が null になり近傍が効かない場合がある）。`plannedStartDate` が無い、または有効な `FANKENYMD` が無い行は **CSV 後勝ち**。`ProductionScheduleFseibanCustomerScaw` は **取り込みごとに足していき、既にある製番は残す**（2026-12-15 から。前は取込ソースごと全置換）。生産日程一覧・`responseProfile=leaderboard` とも **トップレベル `customerName`** を返す。固定スケジュール **`csv-import-productionschedule-customer-scaw`**（**日曜 5:31 JST 相当 `31 5 * * 0`・既定 enabled**）。**本番反映**: [deployment.md](../guides/deployment.md)・[KB-361](../knowledge-base/KB-361-customer-scaw-gmail-csv.md)（2026-04-30 近傍拡張 `8d95c2dd`・製番集約・パース拡張 `0ca15b5c`・いずれも Phase12 **PASS 43/0/0**）。
- **日付列・日時字句（PowerAutomate 互換・2026-05-01）**: `CsvDashboardIngestor` の **`occurredAt`** は [`csv-dashboard-datetime-parse.ts`](../../apps/api/src/services/csv-dashboard/csv-dashboard-datetime-parse.ts) の **`parseCsvDashboardDateColumnToUtc`** で解釈。**従来** `YYYY/M/D H:M`（JST とみなし UTC）に加え **`YYYY-MM-DDTHH:mm:ss[.SSS]Z`（ISO8601）** を受理。受理不能時は **現在時刻**へフォールバックし **`[CsvDashboardIngestor]`** へ **warn**（`dashboardId` / `dateColumnName` 付き）。**FKOJUNST_Status** の **`FUPDTEDT`** 最大選定は **`parseFkojunstStatusMailFupdteDt`**（**`MM/DD/YYYY HH:mm:ss`** ＋ 同上 ISO。**日付のみ ISO は拒否**）。運用記録: [deployment.md](../guides/deployment.md) 補足（2026-05-01 PowerAutomate 日時）・[KB-297 §PowerAutomate 日時互換](../knowledge-base/KB-297-kiosk-due-management-workflow.md#powerautomate-csv-datetime-compat-2026-05-01)。
- **`ProductionSchedule_Mishima_Grinding`（三島研削・2026-05-01 確認）**: 固定 `CsvDashboard` ID **`3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01`**。設定の **`dateColumnName`** は **`registeredAt`** だが、**上流 CSV に実日時が無い**（`registeredAt` / `updatedAt` が **無いか全行空**）。この場合 **`occurredAt` は取込時刻フォールバック**となり **warn は想定内**。必須キー・**`FSIGENSHOYORYO`** は手動取込で整合。**2026-05-06 追記**: PowerAutomate 由来で **BOM のみ等の極小添付** → **`CSV_HEADER_MISMATCH`・NON_RETRIABLE・ゴミ箱**は想定内。**同一実行内に正しいメールがあるとき全体失敗にしない**修正は [KB-297 §空BOM・廃棄](../knowledge-base/KB-297-kiosk-due-management-workflow.md#mishima-grinding-empty-csv-bom-nonretriable-2026-05-06)・[PR #259](https://github.com/denkoushi/RaspberryPiSystem_002/pull/259)（**`main` `e47ad84c`**）。**詳細**: [KB-297 §三島研削](../knowledge-base/KB-297-kiosk-due-management-workflow.md#mishima-grinding-csv-no-date-2026-05-01)。
- **削除ルール（生産スケジュールのみ）**:
  - **重複loserの削除**: 確定済み製番では同一4列キーの最大`ProductNo`を残す。仮製番`********`では`ProductNo`もキーに含め、異なる注文を削除しない
  - **1年超過は保存しない**: `max(rowData.updatedAt, occurredAt)` を基準日として、1年を超えた行は取り込み時点で保存しない（UIにも出ない）
  - **日次クリーンアップ**: 取り込み漏れや過去データの残存を収束させるため、日次で「1年超過削除」と「重複loser削除」を実行
  - **影響**: 行削除はカスケード前提のため、当該行に紐づく備考/納期/割当/完了状態も削除される（復旧・履歴保持はしない方針）

### 設定手順

1. **CSVダッシュボードの作成**: 管理コンソール（`/admin/data-boards?type=table`（データボード））でCSVダッシュボードを作成
   - **名前**: ダッシュボード名（例: `ProductionSchedule_Mishima_Grinding`）
   - **Gmail件名パターン**: Gmailの件名パターン（例: `生産日程_三島_研削工程`）
   - **日付列**: CSVの日付列名（例: `date`）
   - **取り込みモード**: 「機械的追加（重複無視）」または「重複除去」
   - **表示期間**: 表示する期間（日数）
   - **テンプレート**: 「テーブル形式」または「カードグリッド形式」

2. **CSVファイルのアップロード**: 管理コンソールからCSVファイルをアップロード、またはGmail経由で自動取得

3. **キオスク画面での表示**: キオスク画面（`/kiosk/production-schedule`）でデータを確認

### 列定義（columnDefinitions）の確認・編集

CSVダッシュボードの列定義は、管理コンソール（`/admin/data-boards?type=table`（データボード））で確認・編集できます。

未点検加工機（当日点検の有無）で使用する場合は、**点検結果CSVダッシュボード**の列定義に最低限以下を揃えてください。

- `equipmentManagementNumber`（候補: `設備管理番号`）
- `inspectionAt`（候補: `点検日時`, `点検日`, `inspectionAt` など）
- `inspectionResult`（候補: `点検結果`）
  - **運用上ほぼ必須**: `点検結果`が空欄（空文字）だと「正常/異常」にカウントされず、サイネージ上は灰色（点検済みに見えない）になり得ます

推奨（サイネージ/管理画面での確認が楽）:

- `machineName`（候補: `加工機名` など）
- `inspector`
- `inspectionItem`
- `inspectionResult`
- `registeredAt`

あわせて `dateColumnName` を `inspectionAt` に設定し、`displayPeriodDays: 1`（当日）で運用します。

**重要**: 内部名（`internalName`）は固定で、CSVヘッダー（日本語など）とは `csvHeaderCandidates` で紐付けます。

**編集可能**:
- 表示名（`displayName`）
- CSVヘッダー候補（`csvHeaderCandidates`、カンマ区切りで入力）
- 必須フラグ（`required`）
- 表示順（↑↓ボタンで並べ替え）

**編集不可（表示のみ）**:
- 内部名（`internalName`）
- データ型（`dataType`）

**安全策**:
- CSVプレビュー解析（ヘッダー照合）で、必須列不足や未知ヘッダーを事前確認できます。

### Gmailスケジュール取り込み（csvDashboards）

CSVダッシュボードのGmail取り込みは、CSVインポートスケジュールの`targets`に`csvDashboards`を追加して実行します。

**ポイント**:
- `target.source`は**CSVダッシュボードID**を指定する（件名パターンはダッシュボード設定を使用）
- Gmail件名は`CsvDashboard.gmailSubjectPattern`から取得するため、スケジュール側で件名を設定する必要はない
- デフォルト設定には`MeasuringInstrumentLoans`向けの無効スケジュールが含まれている（有効化は運用で実施）
- **吊具点検 PowerApps（`slingsInspectionRecord_PowerApps`）**: 固定ダッシュボード ID `c4e8a1b2-3d6f-7890-abcd-ef1234567891`・取込後 **postIngest** で `RiggingInspectionRecord` に投影（dedup: 管理番号 + JST 業務日 + 氏名）。固定スケジュール **`csv-import-rigging-slings-inspection-powerapps`**（cron `0 * * * *`・**既定 enabled: false**）。キオスク吊具持出成功時は API 側で PASS 点検を best-effort 作成。サイネージは `rigging_loan_inspection`（計測機器点検可視化と同デザイン）。**本番（2026-05-22）**: Pi5 **`283b414b`**·Detach **`20260522-131701-20332`**·Phase12 **43/0/0** — [deployment.md §吊具点検](../archive/deployments/2026-05.md#rigging-slings-inspection-gmail-signage-2026-05-22)·[KB-381](../knowledge-base/KB-381-rigging-slings-inspection-gmail-signage.md)。**デプロイ後**: スケジュール有効化・可視化 preset・サイネージ割当は **管理画面で手動**
- **落とし穴**: `CsvDashboard.gmailSubjectPattern` が `NULL` / 空文字だと、スケジュールが有効でも対象メールを検索できず取り込みできません（まずダッシュボード側の件名パターンを設定）。

**設定例**（管理コンソール / CSVインポート）:
1. **プロバイダー**: `gmail`
2. **ターゲット**: `CSVダッシュボード`
3. **CSVダッシュボード**: `MeasuringInstrumentLoans`を選択（選択時にスケジュールIDと名前が自動生成される）
4. **スケジュール**: 例）`0 * * * *`（毎時）

**注意事項**:
- CSVダッシュボードを選択すると、スケジュールIDと名前が自動生成されます（形式: `csv-import-${dashboardName.toLowerCase().replace(/\s+/g, '-')}`）
- Gmailに該当する未読メールがない場合でも、エラーにならず正常に完了します（該当ダッシュボードはスキップされる）
- 管理コンソールのスケジュール設定は **「時刻指定」または「間隔（N分ごと）」** を選択できます（**最小5分**）。間隔指定の場合は `*/N * * * *` のcronに変換されます。
- **システム固定スケジュール行の保存（2026-04-29）**: 固定 ID（例: FKOJUNST / FKOBAINO / 製番→機種名補完）を管理画面から更新するとき、API は [`system-csv-import-schedule-invariants.ts`](../../apps/api/src/services/imports/system-csv-import-schedule-invariants.ts) で **`provider`・`targets`・`replaceExisting` 等をレジストリに整合**し、**cron が文法的に有効でポリシー上許容ならユーザー設定を保持**する（無効・最短間隔違反は既定へ）。本番デプロイ記録は [deployment.md](./deployment.md) 補足（2026-04-29・システム CSV スケジュール）。
- **Gmail csvDashboards スケジュール衝突（2026-06-17）**: 有効な Gmail csvDashboards スケジュールが **同じ分・時・曜日**で重なると、`GmailImportOrchestrator` は先に走ったサイクル実行中に **後続を履歴なしでスキップ**し得る。管理コンソールの CSV 取込タブは **`GET/POST/PUT /api/imports/schedule` の `warnings`** で衝突候補を表示する（判定不能な cron 形状も warning のみ）。**本番既存設定はコードで自動変更しない**。衝突が出た場合は cron をずらす（例: `FHINMEI_MH_SH` を `15 6 * * 0` → `18 6 * * 0` または `20 6 * * 0`）。**デプロイ後の復旧**: 管理コンソールで cron を修正 → **`csv-import-seiban-machine-name-supplement` を手動実行**して未処理 Gmail を再取込。
- **取込スケジュール画面（時刻表、2026-10-01）**: 管理コンソールの取込スケジュールは、24時間の帯と「選んだ1時間」の盤面で全取込を並べて表示する。重なりは画面側で計算する（[`scheduleTimeline.ts`](../../apps/web/src/features/admin/csv-import/scheduleTimeline.ts)）。**赤＝別の Gmail csvDashboards 取込の実行中に発火（スキップされる）**、**橙＝2分以上かかる取込の終了から2分以内**。所要時間は `GET /api/imports/history` の直近10回の最長（実績なしは仮に60秒）。時刻は目印のドラッグ・空き場所のクリック・右欄で変更し、重なりが残る保存は2回押しで確認する。**自動調整**は毎時くり返す取込の「分」だけを動かし、1日1回の取込は動かさない（保存は手動）。API の `warnings` は画面では表示しない。日・月指定を含む cron は盤面に出さず、右欄に cron のまま表示する（有効/無効だけ変更可）。
- **`FKOJUNST_Status` Gmail 取込タイムアウト（2026-06-18）**: advisory lock 修正（KB-391・PR #452）後、完了トランザクション内の **大量 `csvDashboardRow.update`（500件並列 × 多数チャンク）** が Prisma **P2028 / `Transaction already closed`** を起こす。**修正**: 完了 tx 内で advisory lock 取得後、**`UPDATE ... FROM (VALUES ...)` のバッチ更新**で行内容と source 公開を**原子化**（完了前の行更新は行わない）。詳細・本番実機検証（管理画面手動取込 **COMPLETED**）は [KB-391](../knowledge-base/KB-391-gmail-csv-import-reliability.md#admin-console-manual-verification-2026-06-18)。

#### 生産日程 `FKOJUNST` 系と 2CSV 消滅照合（2026-05-17） {#fkojunst-2csv-disappearance-schedule-notes}

消滅差分の **current keys** は **生産日程本体 CSV** と **`FKOJUNST_Status` メール CSV** の **3キー交差**に依存し、**`tB <= tA`**（本体取込完了 `tA` 以前の最新 Status ingest）を満たす **完了済み Status ingest run** が無いと **差分消失だけスキップ**しうる（ingestor: **`2CSV pairing / status snapshot`**）。

- **確認**: **両方の Gmail 取込スケジュールが有効か**・**cron が意図どおりか**は **`config/backup.json` の `csvImports`** と **管理コンソール**で見る。
- **落とし穴**: **ビルトイン [`system-csv-import-schedule-builtin-rows.ts`](../../apps/api/src/services/imports/system-csv-import-schedule-builtin-rows.ts) の `enabled` 初期値だけ**から本番状態を推測しない（**`FKOJUNST_Status` がコード上 `false` でも、現場では有効化**が普通にあり得る）。
- **詳細**: [KB-370 §2CSV 運用](../knowledge-base/KB-370-production-schedule-external-completion-triple-source.md#kb-370-2csv-schedule-operational-pairing)·[deployment §2026-05-17](../archive/deployments/2026-05.md#schedule-csv-disappearance-2csv-intersection-2026-05-17)。

### Production runbook: Gmail CSV dashboard import via SSH and API

**目的**: 管理コンソール（ブラウザ）と同等の **CsvDashboard 定義** と **Gmail 向け CSV インポートスケジュール** を、本番 Pi5 上で **SSH + 管理 API +（必要なら）Prisma** から登録する。今後、別件名・別ダッシュボードで Gmail CSV を増やす場合も、手順の骨格は同じ（**ダッシュボード先行 → スケジュールで `targets[].type = csvDashboards` → 手動実行で疎通**）。

#### いつこの手順を使うか

- ブラウザからの運用が難しいとき（例: 埋め込みブラウザの証明書警告、**Safari** の **JavaScript from Apple Events** / **アクセシビリティ** まわりで UI 操作やファイル選択が止まる、など）。
- **コード上の定数と同一 UUID** の `CsvDashboard` が必要で、管理 UI の「新規作成」だけでは ID が一致しないとき（例: 生産日程の部品納期個数補助は `PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID` = `8f0b8d6e-4b77-4e7e-8d9a-6c8b2f5d1a31`。実体は `apps/api/src/services/production-schedule/constants.ts` と `apps/api/prisma/seed.ts` を正とする）。

#### 前提（安全・秘密）

- **実行者**: Pi5 に SSH できる管理者のみ。**JWT を発行したり `Authorization` ヘッダを扱うコマンドをログに残さない**（手順書にトークンを貼り付けない）。
- **作業ディレクトリ（本番例）**: `/opt/RaspberryPiSystem_002`（デプロイ手順の標準）。本番 API は blue/green の稼働スロットで動くため、`api` コンテナ内の作業は `scripts/server/run-in-active-api.sh <command>` を使う（`docker-compose.server.yml` の `api` は使われない）。
- **DB / JWT**: ホストの Node やローカル Prisma から `DATABASE_URL` のホスト名 **`db`** に届かないことがある。**JWT 発行・Prisma・API への `curl` は原則 `api` コンテナ内**（または同等に DB に到達できる環境）で行う。

#### A. 通常ルート（ブラウザで足りる場合）

1. 本書冒頭の **設定手順** セクションどおり **`/admin/data-boards?type=table`（データボード）** で CsvDashboard（件名 `gmailSubjectPattern`・列定義など）を作成または確認。
2. **`/admin/import`**（CSV取り込み）で **プロバイダー `gmail`**・ターゲット **CSVダッシュボード** を選びスケジュール登録。
3. **手動実行**で疎通。**既存の Gmail スケジュールと同じ「分」に複数本を重ねない**（登録時に衝突警告が返る。`config/backup.json` の `csvImports` で既存 cron の分を確認し、空き分を取る）。

#### B. 固定 ID の CsvDashboard を本番 DB に合わせる（Prisma upsert）

本番 DB に該当行が無い／UI で UUID を指定できない場合、`apps/api/prisma/seed.ts` の **`csvDashboard.upsert` ブロックと同じ内容**を正として、**api コンテナ内**で一度だけ反映する。

1. Pi5 でリポジトリ直下に移動し、コンテナが起動していることを確認する。
2. **api コンテナ内**で `pnpm prisma` または短い `node` スクリプトで `prisma.csvDashboard.upsert` を実行する（`create` / `update` のフィールドは seed の該当ダッシュボードと揃える。列定義・`gmailSubjectPattern`・`dedupKeyColumns` などを省略しない）。
3. 誤った UUID で別名のダッシュボードを増やすと、後続の **同期処理（コードが参照する定数 ID）** と不一致になるので、**必ずコード／seed と同一 ID かどうか**を確認してから進める。

（参照実装: `apps/api/prisma/seed.ts` の `ProductionSchedule_OrderSupplement` ブロック、`apps/api/src/services/production-schedule/constants.ts`。）

#### C. CSV インポートスケジュールを管理 API で登録する

- **一覧**: `GET /api/imports/schedule`（要 ADMIN）
- **新規**: `POST /api/imports/schedule`（要 ADMIN）。同一 `id` が既にあると **409** → **`PUT /api/imports/schedule/:id`** で更新する。
- **新形式ボディ（例・部品納期個数補助の実績）**:
  - `id`: 運用で固定しやすい識別子（例: `csv-import-productionschedule_ordersupplement`）
  - `provider`: `gmail`
  - `targets`: `[{ "type": "csvDashboards", "source": "<CsvDashboard の UUID>" }]`  
    ※ 件名はスケジュール側ではなく **`CsvDashboard.gmailSubjectPattern`** から取得される。
  - `schedule`: cron（例: **`24,39,54 * * * *`** — 既存 Gmail 取り込みと **分刻みが被らない**ようにする）
  - `enabled`: `true`
- **認証**: `Authorization: Bearer <ADMIN JWT>`。JWT は **api コンテナ内**で `jsonwebtoken` と **`JWT_ACCESS_SECRET`（コンテナ環境変数）** を用いて発行する。payload には管理 API が要求する **`role: ADMIN`** を含める（実装は `apps/api/src/lib/auth.ts` を参照）。

保存先は **`config/backup.json` の `csvImports`**（`ImportScheduleAdminService` が `BackupConfigLoader` 経由で更新）。登録後、スケジューラが **reload** される。

<a id="csv-import-schedule-manual-run"></a>

#### D. 手動 1 回実行

- `POST /api/imports/schedule/<scheduleId>/run`
- **注意**: `Content-Type: application/json` を付けず body 空にすると **400** になり得る。`curl` 例: `-H 'Content-Type: application/json' -d '{}'`

<a id="order-supplement-planned-end-date-backfill"></a>

#### D-補. 部品納期個数補助の `plannedEndDate` 再同期（デプロイ後 1 回バックフィル）

**いつ**: API に **`plannedEndDate` パース拡張**や **「CSV で空のときは既存値維持」ポリシー**を反映した直後など、**過去の誤同期で `null` 化した行**を CsvDashboard 上の最新字句で埋め直すとき（Gmail 経由の次回同期を待たずに済ませる）。

**本番（Pi5・`api` コンテナ内）**:

```bash
scripts/server/run-in-active-api.sh node /app/apps/api/dist/scripts/backfill-order-supplement-planned-end-date.js
```

**ローカル**:

```bash
pnpm --filter @raspi-system/api build
pnpm --filter @raspi-system/api backfill:order-supplement-planned-end-date
```

実装は [`apps/api/src/scripts/backfill-order-supplement-planned-end-date.ts`](../../apps/api/src/scripts/backfill-order-supplement-planned-end-date.ts)（既存 `ProductionScheduleOrderSupplementSyncService.syncFromSupplementDashboard()` を 1 回実行）。**CsvDashboard に当該 3 キー行があり、かつ納期列に有効な字句がある**場合のみ DB が更新される。行が無い／列が空の行は、**更新側ポリシーで既存 `null` を維持**しうる。

#### E. 期待挙動・検証

- Gmail 側は **未読**メールが対象。処理成功後、実装どおり **既読化・ゴミ箱移動** 等の後処理が走る（詳細は Gmail 取込サービス実装を参照）。
- **ログ**: `/opt/RaspberryPiSystem_002` で `docker logs --tail 200 "bluegreen-$(python3 scripts/server/resolve-active-backup-api.py logs/deploy/bluegreen/Caddyfile)-1"` を実行し、稼働 API スロットのログで該当スケジュール・取込エラーを確認。
- **DB**: 対象 `CsvDashboard` の行が増えたか、関連テーブル（例: `ProductionScheduleOrderSupplement`）に照合が入ったかを Prisma / SQL で確認。
- **キオスク API**: `GET /api/kiosk/production-schedule` の **`x-client-key` は `ClientDevice.apiKey` の実値**（キオスク端末に割り当てられたキー）。ダミー文字列では 401 になる。

#### F. トラブルシュート（よくあるもの）

| 症状 | 想定原因 | 手がかり |
|------|-----------|-----------|
| ホストで Prisma / JWT を実行すると DB 接続エラー | `db` ホスト名は compose ネットワーク内のみ有効 | **api コンテナ内**で実行 |
| `POST .../run` が 400 | JSON body 未送信 | **`Content-Type: application/json`** と **`{}`** |
| スケジュールは動くがメールが拾えない | `gmailSubjectPattern` 未設定／件名不一致／該当メールが既読 | ダッシュボード設定と Gmail 状態を確認 |
| 補助が付かない（部品納期個数） | CsvDashboard ID がコード定数と不一致 | `constants.ts` の UUID と DB の `CsvDashboard.id` を突き合わせ |
| 補助は取り込まれるが **特定行だけ** 納期・個数が空（`unmatched` が多い） | 補助3キー（`ProductNo+FSIGENCD+FKOJUN`）と **本体 winner 行**が一致しない。典型: 本体の該当論理キーが古い `ProductNo` のまま／補助と資源CDが違う／上流で工順・工程が変わった | [KB-328](../knowledge-base/KB-328-production-schedule-supplement-key-mismatch-investigation.md) |
| 本体生産日程CSVが **FHINCD 等で FAILED**、補助だけ新しい | 本体ヘッダとダッシュボード列定義の不一致。失敗メールは NON_RETRIABLE ならゴミ箱行きで **同時刻に成功・失敗が混在**しうる | 本体 `CsvDashboardIngestRun` の `errorMessage`・KB-328 |
| 手動取込したつもりだが API に届いていない | 管理画面で **プレビュー用**ファイル入力だけ選び、**アップロード（取り込み）用**のファイルが未選択（エラー文言が汎用） | `CsvDashboardsPage.tsx`（二重 `input`）・[KB-328](../knowledge-base/KB-328-production-schedule-supplement-key-mismatch-investigation.md) |
| 補助同期で **`Unique constraint failed`（`csvDashboardRowId`）**／`createMany` が `P2002` | **同一 winner 行 ID** に既に補助行があるが、DB 上の **3キー**（`ProductNo`/`FSIGENCD`/`FKOJUN`）が **補助CSVと不一致**で新規 create に落ちていた（2026-05-06 修正: winner 行に紐づく既存は **update でキー整合**） | [KB-328 §P2002](../knowledge-base/KB-328-production-schedule-supplement-key-mismatch-investigation.md#order-supplement-sync-p2002-csv-dashboard-row-id) |
| 補助同期で `Transaction not found` / 取込は成功するがメールが未読のまま | 旧実装の長いインタラクティブ tx・`upsert` 列と一意制約の衝突（修正後は deleteMany+createMany 系）。同期失敗時は Gmail 後処理に進まない | [KB-324](../knowledge-base/KB-324-gmail-order-supplement-prisma-transaction.md)（原因・対策・本番反映実績） |
| デプロイ後も **`plannedEndDate` が null**（順位ボード納期が `-`） | 過去同期で null 化／**CSV 上も当該行の納期が空**。パース修正や「空は既存維持」だけでは **字句が無い行は埋まらない** | **まず CsvDashboard 行と列**を確認。字句があるなら [**D-補 バックフィル**](#order-supplement-planned-end-date-backfill) または [**D. 手動 1 回実行**](#csv-import-schedule-manual-run)。なお **更新**では **CSV で `plannedEndDate` が空のときは既存値を維持**（意図的に消さない）。**`backfill:…:prod` が無い**ときは API イメージの `dist` ビルドを確認 |

#### レシピ: Gmail自動取得 → CSVダッシュボード → 可視化ダッシュボード → サイネージ

今後、別データでも同様に「GmailのCSV自動取得」から「サイネージの新コンテンツ」まで作る場合は、以下の順序が安全です（最小の動作確認ポイント込み）。

1. **CSVダッシュボードを作る**（`/admin/data-boards?type=table`（データボード））
   - **最低限**: `gmailSubjectPattern`（件名）、`dateColumnName`（当日/期間フィルタに使う日付列）、列定義（`columnDefinitions`）
   - **未点検加工機（点検結果）**の場合は、`dateColumnName=inspectionAt` を推奨（上記「列定義」参照）
2. **CSVインポートスケジュールを作る**（`/admin/import`、CSV取り込み）
   - **プロバイダー**: `gmail`
   - **ターゲット**: `CSVダッシュボード`
   - **source**: CSVダッシュボードID（件名ではない）
3. **手動実行で疎通確認**（`/admin/import` の「実行」）
   - 失敗時は、まず「Gmail設定（OAuth）」と「CSVダッシュボードの `gmailSubjectPattern`」を疑う
4. **可視化ダッシュボードを作る/更新する**（`/admin/data-boards?type=graph`（データボード））
   - `uninspected_machines` は `dataSourceConfig.csvDashboardId` が必須（点検結果CSVダッシュボードID）
   - 管理画面上でCSVダッシュボードIDを **ドロップダウン選択**して設定する（手入力しない）
   - 表示仕様（サイネージ向け）:
     - JST当日のみ対象
     - 1設備管理番号あたり1行
     - `点検結果` は `正常X/異常Y` 形式
     - 稼働中マスターに存在し当日記録なしの設備は `未使用`
5. **サイネージスケジュールに組み込む**（`/admin/signage`）
   - `layout=FULL` か `layout=SPLIT` を選び、`slot.kind=visualization` に可視化ダッシュボードIDを設定する

#### 取得ロジック（現行仕様）

`csvDashboards`（CSVダッシュボード）ターゲットのGmail取得は、現状つぎの仕様です（実装: `apps/api/src/services/backup/storage/gmail-storage.provider.ts` / `apps/api/src/services/backup/gmail-api-client.ts`）。

- **検索条件**:
  - `subject:"<gmailSubjectPattern>"`（`CsvDashboard.gmailSubjectPattern`）
  - `is:unread`（未読のみ）
  - ※送信元制限（`from:`）はGmailプロバイダー設定がある場合のみ
- **取得件数**:
  - `users.messages.list` を1回実行し、**最大N件**（`GMAIL_MAX_MESSAGES_PER_BATCH`、デフォルト30件）のメッセージIDを取得
  - 全件ページングは行わない（検索API呼び出しを抑制）
- **どのメールを取るか**: 検索結果の先頭から最大N通を順次処理
- **どの添付を取るか**: 各メールの **「最初に見つかった添付」**（multipartを再帰探索して最初の `attachmentId` を採用）
- **処理後の扱い（csvDashboards）**:
  - 成功時: 先にゴミ箱へ移動し、その後に既読化する（既読化の失敗は警告のみ）
  - ゴミ箱移動の失敗時: 既読にせず未読のまま残す（次回の未読検索で再試行）
  - 取込失敗時: メールを残す（次回実行で再試行）
  - 受信箱に既読で残ったメール（手で開いたもの、2026-10 以前の移動失敗分）は自動では拾われない。取り込み直すなら未読に戻す

#### 高頻度更新（1時間に10回など）の注意

PowerAutomateが「追加/変更のたびにメール送信」だと、Gmail側に同件名メールが短時間に多数たまり得ます。現行仕様では **1回の実行で最大N通（デフォルト30通）**を処理するため、次が起き得ます。

- **滞留**: 到着頻度が処理能力（N通/実行）を上回ると、未読が徐々にたまる
- **“最新状態”が目的ならOKだが、全イベント追跡は不可**: 本システムは「メールごとのCSVスナップショット取り込み」であり、借用/返却イベントをすべて取り込む設計ではない

**運用上の推奨**（現行仕様のまま精度を上げる）:
- PowerAutomate側で **一定間隔で最新スナップショットを送る**（例: 5分ごと/15分ごと）に変更する
- 本システム側のスケジュールを **送信頻度に合わせて調整**する（過剰に短くしない）
- `GMAIL_MAX_MESSAGES_PER_BATCH` を段階的に調整する（例: 10→20→30）
- 「同件名の未読が溜まる」状況を避ける（失敗原因のCSVは早めに修正）

### APIエンドポイント

**キオスク用エンドポイント**:
- `GET /api/kiosk/production-schedule`: 生産スケジュールデータを取得（各行に`note`（備考）を含む）
  - **クエリパラメータ**:
    - `q`（推奨）: 検索文字列（`ProductNo`または`FSEIBAN`で検索、カンマ区切りでOR検索）
    - `hasNoteOnly`: `true` で備考が入っている行のみ返す
      - 数値のみの場合: `ProductNo`の部分一致検索（`ILIKE`）
      - 8文字の英数字（`*`含む）の場合: `FSEIBAN`の完全一致検索
      - その他: `ProductNo`または`FSEIBAN`の`ILIKE` OR検索
      - カンマ区切りで複数指定可能（例: `q=A,B`でAまたはBにヒットする行を返す）
    - `resourceCds`: 資源CDでフィルタ（カンマ区切り、例: `resourceCds=1,2`）
    - `resourceAssignedOnlyCds`: 割当済みのみフィルタ（カンマ区切り、例: `resourceAssignedOnlyCds=1`）
    - `productNo`（後方互換）: `ProductNo`での検索（`q`パラメータを推奨）
    - `page`: ページ番号（デフォルト: 1）
    - `pageSize`: 1ページあたりの件数（デフォルト: 400、最大: 2000）
  - **検索条件の結合**: `q`（テキスト検索）と`resourceCds`/`resourceAssignedOnlyCds`（資源CDフィルタ）は**AND条件**で結合
  - **動作**: 検索条件がない場合は空の結果を返す（初期表示の負荷軽減）
  - **完了済みも含む**: すべての行を返す（完了済みも含む、グレーアウト表示のため）
  - **加工順序**: 各行に`processingOrder`（割当済み順番番号）を含む
  - **補助予定情報**: `plannedQuantity` / `plannedStartDate` / `plannedEndDate` を含む（件名 `部品納期個数` から照合された場合のみ）
- `PUT /api/kiosk/production-schedule/:rowId/complete`: 完了状態をトグル（完了→未完了、未完了→完了）。完了時は加工順序割当を削除し、同一資源CD内の後続番号を自動で詰める
- `PUT /api/kiosk/production-schedule/:rowId/order`: 加工順序番号を割当/解除（`resourceCd`と`orderNumber`（1-10またはnull）を指定）
- `PUT /api/kiosk/production-schedule/:rowId/note`: 行ごとの備考を保存（`note` 100文字以内・改行不可、拠点ごと）。空文字で削除
- `GET /api/kiosk/production-schedule` のクエリ: `hasNoteOnly=true` で備考が入っている行のみ取得
- `GET /api/kiosk/production-schedule/resources`: 有効行（同一キーで最大`ProductNo`）から取得した資源CD一覧を返す
- `GET /api/kiosk/production-schedule/order-usage`: 指定された資源CDの使用中順番番号を返す（`resourceCds`クエリパラメータでフィルタ可能）
- `GET /api/kiosk/production-schedule/search-state`: 検索状態を取得（location単位）
- `PUT /api/kiosk/production-schedule/search-state`: 検索状態を保存（location単位、`inputQuery`、`activeQueries`、`activeResourceCds`、`activeResourceAssignedOnlyCds`を含む）

**認証**: `x-client-key`ヘッダーが必要（キオスク用認証キー）

**パフォーマンス最適化**:
- DB側でフィルタリング・ソート・ページングを実行（`$queryRaw`を使用）
- `rowData`から必要なフィールドのみを選択（レスポンスサイズの削減）
- 既存の`pg_trgm`インデックスとJSONBインデックスを活用

### CSVフォーマット例

```csv
FHINCD,FSEIBAN,ProductNo,FSIGENCD,FHINMEI,FSIGENSHOYORYO,FKOJUN
製品コード1,製番1,0001,資源コード1,品名1,所要時間1,工順1
製品コード2,製番2,0002,資源コード2,品名2,所要時間2,工順2
```

**バリデーションルール**:
- **ProductNo**: 10桁の数字のみ（例: `1234567890`）
- **FSEIBAN**: 8文字の英数字（例: `ABC12345`）。割当がない場合は`********`（8個のアスタリスク）も許可されます
- バリデーション失敗時は、CSV取り込みがエラーとなり、該当行が取り込まれません

**注意事項**:
- FSEIBANが`********`（8個のアスタリスク）の場合も正常に取り込まれます（割当がない場合の運用に対応）
- バリデーションエラーの詳細は、エラーメッセージに`value`と`length`が含まれます（デバッグ用）
- 確定済み製番で`ProductNo`が繰り上がる場合は最大番号のみ返却します。仮製番`********`の異なる番号はそれぞれ返却します

### 実機検証

実機検証手順は、[CSVダッシュボード可視化機能の実機検証手順](../archive/guides/csv-dashboard-verification.md)を参照してください。

### 関連ドキュメント

- [CSVダッシュボード可視化機能の実機検証手順](../archive/guides/csv-dashboard-verification.md)
- [KB-184: 生産スケジュールキオスクページ実装と完了ボタンのグレーアウト・トグル機能](../knowledge-base/frontend.md#kb-184-生産スケジュールキオスクページ実装と完了ボタンのグレーアウトトグル機能)
- [KB-185: CSVダッシュボードのgmailSubjectPattern設定UI改善](../knowledge-base/api.md#kb-185-csvダッシュボードのgmailsubjectpattern設定ui改善)
- [KB-201: 生産スケジュールCSVダッシュボードの差分ロジック改善とバリデーション追加](../knowledge-base/api.md#kb-201-生産スケジュールcsvダッシュボードの差分ロジック改善とバリデーション追加)（FSEIBANバリデーション修正: `********`を許可）
- [KB-204: CSVインポートスケジュール実行ボタンの競合防止と409エラーハンドリング](../knowledge-base/frontend.md#kb-204-csvインポートスケジュール実行ボタンの競合防止と409エラーハンドリング)
- [KB-205: 生産スケジュール画面のパフォーマンス最適化と検索機能改善（API側）](../knowledge-base/api.md#kb-205-生産スケジュール画面のパフォーマンス最適化と検索機能改善api側)
- [KB-206: 生産スケジュール画面のパフォーマンス最適化と検索機能改善（フロントエンド側）](../knowledge-base/frontend.md#kb-206-生産スケジュール画面のパフォーマンス最適化と検索機能改善フロントエンド側)

## USBメモリ経由のCSVインポート

管理画面からCSVファイルをアップロードしてインポートできます。従業員・工具・計測機器・吊具・加工機の5種類に対応しています。

### インポート手順

1. **管理画面にアクセス**: `https://<Pi5のIP>/admin`
2. **システム →「CSV取り込み」にアクセス**: `https://<Pi5のIP>/admin/import`
3. **CSVファイルを選択**: 各データタイプのフォームからCSVファイルを選択
   - 従業員CSV (`employees.csv`)
   - 工具CSV (`items.csv`)
   - 計測機器CSV (`measuring-instruments.csv`)
   - 吊具CSV (`rigging-gears.csv`)
   - 加工機CSV (`machines.csv`)
4. **オプション設定**: 「既存データをクリアしてから取り込み」にチェックを入れるか選択
5. **取り込み開始**: 「取り込み開始」ボタンをクリック

### 各フォームの特徴

- **個別アップロード**: 各データタイプを個別にアップロード可能
- **独立した設定**: 各フォームで`replaceExisting`を個別に設定可能
- **ファイル名表示**: 選択したファイル名が表示され、確認可能

### APIエンドポイント

**エンドポイント**: `POST /api/imports/master/:type`

**パラメータ**:
- `:type`: データタイプ（`employees`, `items`, `measuring-instruments`, `rigging-gears`, `machines`）

**リクエスト形式**: multipart form data
- `file`: CSVファイル（必須）
- `replaceExisting`: 既存データをクリアするか（`true` / `false`、デフォルト: `false`）

**認証**: 管理者権限（`ADMIN`）が必要

## CSVインポート仕様

### 基本要件

- **文字コード**: UTF-8
- **形式**: CSV（カンマ区切り）
- **ヘッダー行**: 必須（1行目）
- **データ行**: 1行1レコード

### 従業員CSV（employees.csv）

#### 必須項目

| 列名 | 形式 | 説明 | 例 |
|------|------|------|-----|
| `employeeCode` | 数字4桁か、先頭が0でない5桁 | 社員コード（一意、写真番号に対応。派遣・出向者は5桁） | `0001`, `0123`, `99001` |
| `lastName` | 文字列 | 苗字 | `山田` |
| `firstName` | 文字列 | 名前 | `太郎` |

#### 任意項目

| 列名 | 形式 | 説明 | 例 |
|------|------|------|-----|
| `department` | 文字列 | 所属部署 | `製造部` |
| `positionName`（別名: `職位`） | 文字列 | 人事データの職位名。列なしは既存値を保持、空欄は削除 | `主任` |
| `nameKana`（別名: `フリガナ`） | 文字列 | フリガナ。半角カナ・ひらがなは全角カタカナに、姓と名の間は全角スペース1つにそろえる。列なしは既存値を保持、空欄は削除 | `ヤマダ　タロウ` |
| `nfcTagUid` | 文字列 | NFCタグUID（14文字の16進数） | `<nfc-uid>`（実在タグの UID に置き換える） |
| `status` | 文字列 | ステータス（`ACTIVE` / `INACTIVE` / `SUSPENDED`、未指定時は`ACTIVE`） | `ACTIVE` |

**注意**: `displayName`（氏名）は`lastName + firstName`で自動生成されます。CSVには含めません。

#### CSV例

```csv
employeeCode,lastName,firstName,department,nfcTagUid,status
0001,山田,太郎,製造部,<nfc-uid-1>,ACTIVE
0002,佐藤,花子,品質管理部,,ACTIVE
0003,鈴木,一郎,製造部,<nfc-uid-3>,INACTIVE
```

#### バリデーションルール

- `employeeCode`: 数字4桁か、先頭が0でない数字5桁のみ（`/^(?:\d{4}|[1-9]\d{4})$/`）。先頭0の5桁は4桁の番号（例: 開発者番号 9999）と取り違えるため受け付けない
- `lastName`: 1文字以上（必須）
- `firstName`: 1文字以上（必須）
- `nfcTagUid`: 既存の従業員・工具・計測機器・吊具で使用されていないこと
- CSV内で`nfcTagUid`が重複していないこと
- 他のマスターデータCSV間で`nfcTagUid`が重複していないこと

### 工具CSV（items.csv）

#### 必須項目

| 列名 | 形式 | 説明 | 例 |
|------|------|------|-----|
| `itemCode` | TO + 数字4桁 | 管理番号（一意） | `TO0001`, `TO0123` |
| `name` | 文字列 | 工具名 | `ドライバー No.1` |

#### 任意項目

| 列名 | 形式 | 説明 | 例 |
|------|------|------|-----|
| `nfcTagUid` | 文字列 | NFCタグUID（14文字の16進数） | `<nfc-uid>`（実在タグの UID に置き換える） |
| `category` | 文字列 | カテゴリ | `工具` |
| `storageLocation` | 文字列 | 保管場所 | `工具庫A` |
| `status` | 文字列 | ステータス（`AVAILABLE` / `IN_USE` / `MAINTENANCE` / `RETIRED`） | `AVAILABLE` |
| `notes` | 文字列 | 備考 | `定期点検必要` |

#### CSV例

```csv
itemCode,name,nfcTagUid,category,storageLocation,status,notes
TO0001,ドライバー No.1,<nfc-uid-3>,工具,工具庫A,AVAILABLE,
TO0002,レンチセット,,工具,工具庫B,AVAILABLE,定期点検必要
TO0003,ハンマー,<nfc-uid-1>,工具,工具庫A,IN_USE,
```

#### バリデーションルール

- `itemCode`: TO + 数字4桁のみ（`/^TO\d{4}$/`）
- `name`: 1文字以上
- `nfcTagUid`: 既存の従業員・工具で使用されていないこと
- CSV内で`nfcTagUid`が重複していないこと
- 従業員CSVと工具CSV間で`nfcTagUid`が重複していないこと

### 計測機器CSV（measuring-instruments.csv）

#### 必須項目

| 列名 | 形式 | 説明 | 例 |
|------|------|------|-----|
| `managementNumber` | 文字列 | 管理番号（一意） | `MI-001`, `MI-123` |
| `name` | 文字列 | 名称 | `てこ式ダイヤルゲージ` |

#### 任意項目

| 列名 | 形式 | 説明 | 例 |
|------|------|------|-----|
| `storageLocation` | 文字列 | 保管場所 | `工具庫A` |
| `department` | 文字列 | 管理部署 | `品質管理部` |
| `measurementRange` | 文字列 | 測定範囲 | `0-100mm` |
| `calibrationExpiryDate` | 日付（YYYY-MM-DD） | 校正期限 | `2025-12-31` |
| `status` | 文字列 | ステータス（`AVAILABLE` / `IN_USE` / `MAINTENANCE` / `RETIRED`、未指定時は`AVAILABLE`） | `AVAILABLE` |
| `rfidTagUid` | 文字列 | NFCタグUID（14文字の16進数） | `<nfc-uid>`（実在タグの UID に置き換える） |

#### CSV例

```csv
managementNumber,name,storageLocation,department,measurementRange,calibrationExpiryDate,status,rfidTagUid
MI-001,てこ式ダイヤルゲージ,工具庫A,品質管理部,0-100mm,2025-12-31,AVAILABLE,<nfc-uid-1>
MI-002,ノギス,工具庫B,品質管理部,0-150mm,2025-06-30,AVAILABLE,
MI-003,マイクロメータ,工具庫A,品質管理部,0-25mm,2025-09-30,IN_USE,<nfc-uid-3>
```

#### バリデーションルール

- `managementNumber`: 1文字以上（一意）
- `name`: 1文字以上
- `rfidTagUid`: 既存の従業員・工具・計測機器・吊具で使用されていないこと
- CSV内で`rfidTagUid`が重複していないこと
- 他のマスターデータCSV間で`rfidTagUid`が重複していないこと

### 吊具CSV（rigging-gears.csv）

#### 必須項目

| 列名 | 形式 | 説明 | 例 |
|------|------|------|-----|
| `managementNumber` | 文字列 | 管理番号（一意） | `RG-001`, `RG-123` |
| `name` | 文字列 | 名称 | `ワイヤーロープ 10t` |

#### 任意項目

| 列名 | 形式 | 説明 | 例 |
|------|------|------|-----|
| `idNum` | 文字列 | 旧番号（任意、一意） | `101`, `K02A-OLD` |
| `storageLocation` | 文字列 | 保管場所 | `工具庫A` |
| `department` | 文字列 | 管理部署 | `製造部` |
| `startedAt` | 日付（YYYY-MM-DD） | 使用開始日 | `2020-01-01` |
| `usableYears` | 数値 | 使用可能年数 | `10` |
| `maxLoadTon` | 数値 | 定格荷重（t） | `10` |
| `lengthMm` | 数値 | 長さ（mm） | `5000` |
| `widthMm` | 数値 | 幅（mm） | `100` |
| `thicknessMm` | 数値 | 厚さ（mm） | `20` |
| `status` | 文字列 | ステータス（`AVAILABLE` / `IN_USE` / `MAINTENANCE` / `RETIRED`、未指定時は`AVAILABLE`） | `AVAILABLE` |
| `notes` | 文字列 | 備考 | `定期点検必要` |
| `rfidTagUid` | 文字列 | NFCタグUID（14文字の16進数） | `<nfc-uid>`（実在タグの UID に置き換える） |

#### CSV例

```csv
managementNumber,name,idNum,storageLocation,department,startedAt,usableYears,maxLoadTon,lengthMm,widthMm,thicknessMm,status,notes,rfidTagUid
RG-001,ワイヤーロープ 10t,101,工具庫A,製造部,2020-01-01,10,10,5000,100,20,AVAILABLE,,<nfc-uid-1>
RG-002,チェーンブロック 5t,,工具庫B,製造部,2019-06-01,15,5,3000,80,15,AVAILABLE,定期点検必要,
RG-003,スリングベルト 3t,305,工具庫A,製造部,2021-03-15,8,3,2000,50,10,IN_USE,,<nfc-uid-3>
```

#### バリデーションルール

- `managementNumber`: 1文字以上（一意）
- `idNum`: 未指定可。指定時は一意
- `name`: 1文字以上
- `rfidTagUid`: 既存の従業員・工具・計測機器・吊具で使用されていないこと
- CSV内で`rfidTagUid`が重複していないこと
- 他のマスターデータCSV間で`rfidTagUid`が重複していないこと

### 加工機CSV（machines.csv）

#### 必須項目

| 列名 | 形式 | 説明 | 例 |
|------|------|------|-----|
| `equipmentManagementNumber` | 文字列 | 設備管理番号（一意） | `30024`, `AQK002` |
| `name` | 文字列 | 加工機名称 | `HS3A_10P` |

#### 任意項目

| 列名 | 形式 | 説明 | 例 |
|------|------|------|-----|
| `shortName` | 文字列 | 加工機略称 | `HS3A` |
| `classification` | 文字列 | 加工機分類 | `マシニングセンター` |
| `operatingStatus` | 文字列 | 稼働状態 | `稼働中` |
| `ncManual` | 文字列 | NC/汎用区分 | `NC` |
| `maker` | 文字列 | メーカー | `日立` |
| `processClassification` | 文字列 | 工程分類 | `切削` |
| `coolant` | 文字列 | クーラント | `THK_I_ジュラロン` |

#### CSV例

```csv
equipmentManagementNumber,name,shortName,classification,operatingStatus,ncManual,maker,processClassification,coolant
30024,HS3A_10P,HS3A,マシニングセンター,稼働中,横型,日立,切削,
30026,HS3A_6P,HS3A,マシニングセンター,稼働中,横型,日立,切削,
```

#### バリデーションルール

- `equipmentManagementNumber`: 1文字以上（一意）
- `name`: 1文字以上

#### 日本語ヘッダー対応

加工機CSVは日本語ヘッダー（`加工機_名称`, `設備管理番号`など）でも取り込み可能です。

**デフォルト列定義**:
- DBに列定義が登録されていない場合、デフォルトの列定義が自動的に使用されます
- デフォルト列定義では、以下の日本語ヘッダーがサポートされています:
  - `加工機_名称` → `name`
  - `設備管理番号` → `equipmentManagementNumber`
  - `加工機_略称` → `shortName`
  - `加工機分類` → `classification`
  - `稼働状態` → `operatingStatus`
  - `NC_Manual` → `ncManual`
  - `maker` → `maker`
  - `工程分類` → `processClassification`
  - `クーラント` → `coolant`

**列定義の設定**:
- 管理コンソールの「CSV取り込み」→「取り込み設定（列定義・許可・戦略）」で列定義を設定できます
- 列定義を設定する際は、`internalName`が正しい英語キーであることを確認してください（例: `equipmentManagementNumber`, `name`）
- `csvHeaderCandidates`に日本語ヘッダーを追加することで、複数のヘッダー形式に対応できます

## インポート処理の動作

### 通常インポート（`replaceExisting: false`）

- 既存データは削除されません
- `employeeCode` / `itemCode` / `managementNumber`が一致する場合: 既存レコードを更新
- 一致しない場合: 新規レコードを作成

### 全削除してからインポート（`replaceExisting: true`）

- 選択したCSVの種類（従業員・工具・計測機器・吊具・加工機）の既存データを削除してからインポート
- **安全性**: 参照がある個体（貸出記録、点検記録など）は削除されません
  - 従業員: 貸出記録（Loan）が存在する場合は削除されない
  - 工具: 貸出記録（Loan）が存在する場合は削除されない
  - 計測機器: 貸出記録（Loan）または点検記録（InspectionRecord）が存在する場合は削除されない
  - 吊具: 貸出記録（Loan）が存在する場合は削除されない

## エラーメッセージ

### バリデーションエラー

- `社員コードは数字4桁か、先頭が0でない数字5桁である必要があります（例: 0001、99001）`: `employeeCode`の形式が不正
- `苗字は必須です`: `lastName`が空
- `名前は必須です`: `firstName`が空
- `管理番号はTO + 数字4桁である必要があります（例: TO0001）`: `itemCode`の形式が不正
- `名称は必須です`: `name`が空（計測機器・吊具）
- `管理番号は必須です`: `managementNumber`が空（計測機器・吊具）

### 重複エラー

- `nfcTagUid="..."は既にemployeeCode="..."で使用されています。employeeCode="..."では使用できません。`: 既存の従業員が同じ`nfcTagUid`を使用している
- `nfcTagUid="..."は既にitemCode="..."で使用されています。itemCode="..."では使用できません。`: 既存の工具が同じ`nfcTagUid`を使用している
- `CSV内でnfcTagUidが重複しています: ...`: CSV内で同じ`nfcTagUid`が複数回使用されている
- `従業員とアイテムで同じnfcTagUidが使用されています: ...`: 従業員CSVと工具CSV間で`nfcTagUid`が重複している

### 列定義エラー

- `CSVファイルの列構成が設定と一致しません。見つからなかった列: ...`: CSVヘッダーと列定義の候補が一致しない
  - **対処法**: エラーメッセージに表示されている「実際のCSVヘッダー」を確認し、管理コンソールで列定義の候補を追加する
  - **例**: `加工機_名称`が候補に含まれていない場合、列定義の`csvHeaderCandidates`に`加工機_名称`を追加する

### 加工機CSVインポートのトラブルシューティング

**エラー**: `equipmentManagementNumber と name が undefined`

**原因**: DB側の列定義（`master-config-machines`）で`internalName`が壊れている可能性があります。

**確認方法**:
```sql
SELECT id, "columnDefinitions"->0->>'internalName' AS c0, "columnDefinitions"->1->>'internalName' AS c1
FROM "CsvDashboard" WHERE id='master-config-machines';
```

**期待される値**:
- `c0`: `equipmentManagementNumber`
- `c1`: `name`

**壊れている場合の値**:
- `c0`: `設備管理番号`（日本語ヘッダーがそのまま`internalName`になっている）
- `c1`: `加工機_名称`（日本語ヘッダーがそのまま`internalName`になっている）

**修正方法**:
1. 管理コンソールの「CSV取り込み」→「取り込み設定（列定義・許可・戦略）」で列定義を確認・修正
2. または、DB側で直接修正（[KB-253](../knowledge-base/api.md#kb-253-加工機csvインポートのデフォルト列定義とdb設定不整合問題)参照）

**関連KB**: [KB-253: 加工機CSVインポートのデフォルト列定義とDB設定不整合問題](../knowledge-base/api.md#kb-253-加工機csvインポートのデフォルト列定義とdb設定不整合問題)

## CSVエクスポート仕様

### トランザクション履歴エクスポート

履歴画面からCSV形式でトランザクション履歴をエクスポートできます。

#### エクスポート項目

| 列名 | 説明 |
|------|------|
| `日時` | トランザクションの日時 |
| `アクション` | アクション種別（`BORROW` / `RETURN`） |
| `アイテム` | アイテム名（スナップショット優先） |
| `従業員` | 従業員名（スナップショット優先） |
| `端末` | クライアント端末名 |

#### エクスポート方法

1. 管理画面の「履歴」タブにアクセス
2. 必要に応じて日時フィルタを設定
3. 「CSVエクスポート」ボタンをクリック
4. `transactions.csv`がダウンロードされます

## DropboxからのCSVインポート

### 手動実行

管理画面からDropbox経由でCSVをインポートできます。

**APIエンドポイント**: `POST /api/imports/master/from-dropbox`

**リクエスト例**:
```json
{
  "employeesPath": "/backups/csv/employees-20251216.csv",
  "itemsPath": "/backups/csv/items-20251216.csv",
  "replaceExisting": false
}
```

**認証**: 管理者権限（`ADMIN`）が必要

### スケジュール実行

設定ファイル（`backup.json`）でスケジュールを設定すると、自動的にDropboxまたはGmailからCSVを取得してインポートします。

#### 新しいCSV取得スケジュールを作成する際のガイドライン

⚠️ **重要**: 既存のスケジュールと分単位でバッティングしないようにする必要があります。複数のスケジュールが同時刻に発火すると、Gmail APIへのバーストアクセスが発生し、429エラー（レート制限）が連鎖的に発生する可能性があります。

**現在のスケジュール分**（2026-02-16時点）:
- `csv-import-加工機_日常点検結果`: `15,25,35,45,55`分（10分間隔、5分オフセット）
- `csv-import-measuringinstrumentloans`: `18,28,38,48,58`分（10分間隔、8分オフセット）
- `csv-import-productionschedule_mishima_grinding`: `21,31,41,51`分（10分間隔、1分オフセット）

**推奨パターン**:
- **10分間隔の場合**: 既存の分（`15,18,21,25,28,31,35,38,41,45,48,51,55,58`）を避け、空いている分を選択
  - ✅ 例: `0,10,20,30,40,50`（毎時の0分、10分、20分、30分、40分、50分）
  - ✅ 例: `2,12,22,32,42,52`（毎時の2分、12分、22分、32分、42分、52分）
  - ❌ 例: `5,15,25,35,45,55`（既存の`15,25,35,45,55`とバッティングするため不可）
- **5分間隔の場合**: 既存の分を避け、空いている分を選択
  - ❌ 例: `0,5,10,15,20,25,30,35,40,45,50,55`（既存の`15,25,35,45,55`とバッティングするため不可）
  - ❌ 例: `1,6,11,16,21,26,31,36,41,46,51,56`（既存の`21,31,41,51`とバッティングするため不可）
  - ✅ 例: `2,7,12,17,22,27,32,37,42,47,52,57`（既存とバッティングしない）

**確認方法**:
1. 管理コンソールの「CSV取り込み」→「CSVインポートスケジュール」で既存スケジュールの分を確認
2. 新しいスケジュールの分が既存と重複していないことを確認
3. 可能であれば、既存スケジュールの分から最低3分以上離す（例: 既存が`15,25,35,45,55`なら、新規は`18,28,38,48,58`や`0,10,20,30,40,50`）

**設定場所**:
- **管理コンソール**: 「CSV取り込み」→「CSVインポートスケジュール」→「新規作成」または「編集」
- **設定ファイル**: `/opt/RaspberryPiSystem_002/config/backup.json`の`csvImports`配列に追加

**推奨設定**:
- `retryConfig.maxRetries=0`: スケジューラーレベルでのリトライを無効化（GmailStorageProviderの内部リトライは1回のみ）
- `enabled: true`: スケジュールを有効化
- `schedule`: cron形式（例: `"2,12,22,32,42,52 * * * *"`）

**関連KB**: [KB-216: Gmail APIレート制限エラー（429）の対処方法](../knowledge-base/api.md#kb-216-gmail-apiレート制限エラー429の対処方法)

#### Dropbox経由のスケジュール実行

**設定例（新形式）**:
```json
{
  "csvImports": [
    {
      "id": "daily-import",
      "name": "毎日のCSVインポート",
      "provider": "dropbox",
      "schedule": "0 2 * * *",
      "timezone": "Asia/Tokyo",
      "targets": [
        { "type": "employees", "source": "/backups/csv/employees-YYYYMMDD.csv" },
        { "type": "items", "source": "/backups/csv/items-YYYYMMDD.csv" },
        { "type": "measuringInstruments", "source": "/backups/csv/measuring-instruments-YYYYMMDD.csv" },
        { "type": "riggingGears", "source": "/backups/csv/rigging-gears-YYYYMMDD.csv" },
        { "type": "machines", "source": "/backups/csv/machines-YYYYMMDD.csv" }
      ],
      "replaceExisting": false,
      "enabled": true
    }
  ]
}
```

**設定例（旧形式・後方互換）**:
```json
{
  "csvImports": [
    {
      "id": "daily-employees-import",
      "name": "毎日の従業員CSVインポート",
      "schedule": "0 2 * * *",
      "timezone": "Asia/Tokyo",
      "employeesPath": "/backups/csv/employees-YYYYMMDD.csv",
      "itemsPath": "/backups/csv/items-YYYYMMDD.csv",
      "replaceExisting": false,
      "enabled": true
    }
  ]
}
```

**注意**: 旧形式（`employeesPath`/`itemsPath`）もサポートされていますが、新形式（`targets`）の使用を推奨します。

#### Gmail経由のスケジュール実行

GmailからCSVファイルを自動取得してインポートできます。PowerAutomateなどからGmailにCSVファイルを送信し、設定した件名パターンに一致するメールの添付ファイルを自動的にインポートします。

**設定例**:
```json
{
  "csvImports": [
    {
      "id": "gmail-daily-import",
      "name": "Gmail経由の毎日CSVインポート",
      "provider": "gmail",
      "schedule": "0 4 * * 1,2,3",
      "timezone": "Asia/Tokyo",
      "targets": [
        { "type": "employees", "source": "[Pi5 CSV Import] employees" },
        { "type": "items", "source": "[Pi5 CSV Import] items" },
        { "type": "measuringInstruments", "source": "[Pi5 CSV Import] measuring-instruments" },
        { "type": "riggingGears", "source": "[Pi5 CSV Import] rigging-gears" },
        { "type": "machines", "source": "[Pi5 CSV Import] machines" }
      ],
      "replaceExisting": false,
      "enabled": true
    }
  ],
  "csvImportSubjectPatterns": {
    "employees": [
      "[Pi5 CSV Import] employees",
      "[CSV Import] employees",
      "CSV Import - employees",
      "従業員CSVインポート"
    ],
    "items": [
      "[Pi5 CSV Import] items",
      "[CSV Import] items",
      "CSV Import - items",
      "アイテムCSVインポート"
    ],
    "measuringInstruments": [
      "[Pi5 CSV Import] measuring-instruments",
      "[CSV Import] measuring-instruments",
      "CSV Import - measuring-instruments",
      "計測機器CSVインポート"
    ],
    "riggingGears": [
      "[Pi5 CSV Import] rigging-gears",
      "[CSV Import] rigging-gears",
      "CSV Import - rigging-gears",
      "吊具CSVインポート"
    ],
    "machines": [
      "[Pi5 CSV Import] machines",
      "[CSV Import] machines",
      "CSV Import - machines",
      "加工機CSVインポート"
    ]
  }
}
```

**Gmail件名パターンの管理**:
- 管理コンソールの「CSVインポートスケジュール」ページから、Gmail件名パターンを編集できます
- 件名パターンは`backup.json`の`csvImportSubjectPatterns`に保存されます
- Gmailプロバイダーを使用する場合、`targets`の`source`フィールドは件名パターンから選択します

**詳細**: 
- [PowerAutomate → Dropbox → Pi5 CSV統合ガイド](./powerautomate-dropbox-integration.md)
- [Gmail設定ガイド](./gmail-setup-guide.md)

#### スケジュールの手動実行

スケジュールに設定されたインポートを手動で実行できます。管理コンソールの「CSVインポートスケジュール」ページから、各スケジュールの「実行」ボタンをクリックして実行できます。

**APIエンドポイント**: `POST /api/imports/schedule/:id/run`

**動作**:
- 手動実行時は**リトライをスキップ**し、即座に結果を返します
- Gmailプロバイダーの場合、該当メールがない場合は即座にエラーを返します（リトライなし）
- 自動実行（スケジュール実行）の場合は、リトライ機能が有効です（最大3回、指数バックオフ）
- Gmailの認証が失効（`invalid_grant`）している場合は **401で「再認可が必要」** を返します

**注意**: 
- 手動実行は即座に結果を確認したい用途のため、リトライは実行されません
- 自動実行はメールがまだ届いていない可能性があるため、リトライ機能が有効です
- 再認可が必要な場合は、管理コンソールの「Gmail設定」からOAuth認証を実行してください

### インポート履歴

スケジュール実行や手動実行の履歴を確認できます。

**APIエンドポイント**:
- `GET /api/imports/history`: 全履歴取得（フィルタ・ページング対応）
- `GET /api/imports/schedule/:id/history`: 特定スケジュールの履歴取得
- `GET /api/imports/history/failed`: 失敗した履歴のみ取得
- `GET /api/imports/history/:historyId`: 詳細履歴取得

**詳細**: [CSVインポート履歴機能の有効化手順](../archive/guides/csv-import-history-migration.md)

#### 429監視の手順（運用）

Gmail APIの429（rate limit）を早期に検知するため、対象スケジュールの履歴を定期確認します。

1. 管理コンソールの「インポート履歴」で対象スケジュールをフィルタ
2. 以下の兆候が続く場合は設定を見直す
   - `FAILED` が連続し、`errorMessage` に `Gmail API is rate limited; deferred until ...` が出る
   - `COMPLETED` 比率が急落する
3. 対応の優先順
   - `GMAIL_MAX_MESSAGES_PER_BATCH` を下げる（例: 30→20→10）
   - スケジュール間隔を広げる（例: 10分→15分）
   - 失敗し続けるCSVの原因（ヘッダー不一致など）を先に解消する

### CSVインポート後の自動バックアップ（Phase 3）

CSVインポート成功時に自動的にバックアップを実行できます。

**設定例**:
```json
{
  "csvImports": [
    {
      "id": "daily-import",
      "name": "毎日のCSVインポート",
      "provider": "dropbox",
      "schedule": "0 2 * * *",
      "targets": [
        { "type": "employees", "source": "/backups/csv/employees-YYYYMMDD.csv" },
        { "type": "items", "source": "/backups/csv/items-YYYYMMDD.csv" }
      ],
      "enabled": true,
      "autoBackupAfterImport": {
        "enabled": true,
        "targets": ["csv"]
      }
    }
  ]
}
```

**バックアップ対象**:
- `csv`: CSVデータのみ（employees, items, measuringInstruments, riggingGears）
- `database`: データベース全体
- `all`: CSV + データベース

**動作**:
- CSVインポート成功時に自動的にバックアップを実行
- バックアップ失敗時もインポート成功は維持（エラーログのみ記録）
- バックアップ履歴が自動的に記録される

### Dropboxからのバックアップリストア（Phase 3）

Dropboxからバックアップをダウンロードしてリストアできます。

**APIエンドポイント**: `POST /api/backup/restore/from-dropbox`

**リクエスト例**:
```json
{
  "backupPath": "/backups/database/2025-12-16T04-00-00-000Z/database",
  "targetKind": "database",
  "verifyIntegrity": true,
  "expectedSize": 1024000,
  "expectedHash": "sha256-hash-value"
}
```

**パラメータ**:
- `backupPath`: Dropbox上のバックアップファイルパス（必須）
- `targetKind`: リストア対象の種類（`database`, `csv`、オプション）
- `verifyIntegrity`: 整合性検証を実行するか（デフォルト: `true`）
- `expectedSize`: 期待されるファイルサイズ（バイト、オプション）
- `expectedHash`: 期待されるハッシュ値（SHA256、オプション）

**認証**: 管理者権限（`ADMIN`）が必要

**動作**:
- Dropboxからバックアップファイルをダウンロード
- 整合性検証（ファイルサイズ、ハッシュ値、形式）
- データベースまたはCSVのリストアを実行
- リストア履歴が自動的に記録される

### バックアップ・リストア履歴（Phase 3）

バックアップ・リストア実行履歴を確認できます。

**APIエンドポイント**:
- `GET /api/backup/history`: バックアップ履歴一覧取得（フィルタ・ページング対応）
- `GET /api/backup/history/:id`: バックアップ履歴詳細取得

**クエリパラメータ**（`GET /api/backup/history`）:
- `operationType`: `BACKUP` または `RESTORE`
- `targetKind`: バックアップ対象の種類（`database`, `csv`, `file`, `directory`, `image`）
- `status`: `PENDING`, `PROCESSING`, `COMPLETED`, `FAILED`
- `startDate`: 開始日時（ISO 8601形式）
- `endDate`: 終了日時（ISO 8601形式）
- `offset`: オフセット（ページング）
- `limit`: 取得件数（デフォルト: 100）

**レスポンス例**:
```json
{
  "history": [
    {
      "id": "uuid",
      "operationType": "BACKUP",
      "targetKind": "csv",
      "targetSource": "employees",
      "backupPath": "/backups/csv/2025-12-16T04-00-00-000Z/employees.csv",
      "storageProvider": "dropbox",
      "status": "COMPLETED",
      "sizeBytes": 1024,
      "hash": "sha256-hash-value",
      "startedAt": "2025-12-16T04:00:00.000Z",
      "completedAt": "2025-12-16T04:00:05.000Z"
    }
  ],
  "total": 1,
  "offset": 0,
  "limit": 100
}
```

## CSVインポート構造の改善

### レジストリ・ファクトリパターンの導入

CSVインポート機能は、拡張性と保守性を向上させるため、レジストリ・ファクトリパターンを採用しています。

**アーキテクチャ**:
- `CsvImporter`インターフェース: 各データタイプ（従業員・工具・計測機器・吊具）のインポータが実装する共通インターフェース
- `CsvImporterRegistry`: すべてのインポータを管理するレジストリ
- `CsvImporterFactory`: データタイプに応じて適切なインポータを取得するファクトリ

**メリット**:
- 新しいデータタイプの追加が容易（新しいインポータを実装してレジストリに登録するだけ）
- コードの重複を削減（共通ロジックをインターフェースに集約）
- テストが容易（各インポータを独立してテスト可能）

**実装ファイル**:
- `apps/api/src/services/imports/csv-importer.types.ts`: 型定義
- `apps/api/src/services/imports/csv-importer-registry.ts`: レジストリ実装
- `apps/api/src/services/imports/csv-importer-factory.ts`: ファクトリ実装
- `apps/api/src/services/imports/importers/`: 各データタイプのインポータ実装

### 後方互換性

旧形式（`employeesPath`/`itemsPath`）のスケジュール設定も引き続きサポートされています。設定ファイルを読み込む際に、自動的に新形式（`targets`）に変換されます。

## 将来の拡張予定

### マスターデータエクスポート

- 従業員マスタのCSVエクスポート機能
- 工具マスタのCSVエクスポート機能
- 計測機器マスタのCSVエクスポート機能
- 吊具マスタのCSVエクスポート機能

### その他のマスターデータインポート

- 将来のモジュール（ドキュメント管理、物流管理など）用のマスターデータインポート機能
- 新しいデータタイプの追加は、`CsvImporter`インターフェースを実装してレジストリに登録するだけで対応可能

## 実機検証

CSVフォーマット仕様実装の実機検証手順は、[検証チェックリスト](./verification-checklist.md#6-csvフォーマット仕様実装の検証2025-12-31)を参照してください。

## 関連ドキュメント

- [デプロイメントガイド](./deployment.md)
- [PowerAutomate → Dropbox → Pi5 CSV統合ガイド](./powerautomate-dropbox-integration.md)
- [CSVインポート履歴機能の有効化手順](../archive/guides/csv-import-history-migration.md)
- [Dropbox CSV統合機能の現状分析](../analysis/dropbox-csv-integration-status.md)
- [トラブルシューティングナレッジベース](../knowledge-base/database.md#kb-003-p2002エラーnfctaguidの重複が発生する)
- [KB-253: 加工機CSVインポートのデフォルト列定義とDB設定不整合問題](../knowledge-base/api.md#kb-253-加工機csvインポートのデフォルト列定義とdb設定不整合問題)
- [KB-254: 加工機マスタのメンテナンスページ追加（CRUD機能）](../knowledge-base/frontend.md#kb-254-加工機マスタのメンテナンスページ追加crud機能)
- [検証チェックリスト](./verification-checklist.md#6-csvフォーマット仕様実装の検証2025-12-31)
