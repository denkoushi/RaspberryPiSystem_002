---

### Gmail CSVダッシュボードの順番待ちと起動時の再試行（2026-12-24）

定期の取込(Gmail の CSV ダッシュボード)は来た順に1件ずつ動かし、待っている同じ ID はまとめる。動いている間に同じ ID が来たら1回分待つ。1日1回の取込は、leader の起動時に当日(JST)の予定を過ぎて完了の履歴が無ければ1回だけやり直す。動いている途中の履歴は、もう片方の API の分かもしれないので開始から60分待って見直す。やり直しても完了しなければ止め、専用の理由を付けて「CSV取込」の知らせに当日のうちに載せる。429 の延期と、手動で対象メールが無かった履歴は回数に数えない。leader を降りたら待ちは捨てる。切削の自動分割の定期の回は取込中に最長2時間待ち、人の操作から始まる優先の分割は待たない。予定が23時台で翌日に起動した場合はやり直さない(1日1回の予定は 06:13〜10:35 JST)。

反映の前に、当日の1日1回の取込がすべて完了しているかを `CsvImportHistory` で見る。完了していない取込は、起動時に自動でやり直される。

### [KB-372] FKOJUNST メール winner 解決の bind 上限と長時間化

**日付**: 2026-05-08

**Context**:

- **`FKOJUNST_Status` メール取込**の **幕 winner 行 ID 解決**が、最初は **巨大 `IN` による bind 上限**、次に **実データ 91,998 件での repeated scan 長時間化**、最後に **外部完了同期の transaction timeout** を順に露呈した

**Fix**:

- **winner 全件 1-pass 読込 + requested key の `Map` フィルタ**へ変更し、外部完了同期の transaction に **`timeout: 60000` / `maxWait: 15000`** を追加。代表 **`ef9e3125`** → **`b144fb40`** → **`b6bb449a`**（ブランチ **`fix/fkojunst-mail-winner-stack-depth`**）

**本番（記録）**:

- **ホスト**: **`raspberrypi5` のみ**（`--limit raspberrypi5`）
- **Detach**: **`20260508-230134-12773`**（**`PLAY RECAP` `ok=134` `changed=4` `failed=0` / `unreachable=0`**）
- **Pi5 本処理確認**: `syncFromStatusMailDashboard()` を直接実行し **37.309s** で完了
- **Phase12**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（**約 141s**）
- **main 再検証（2026-05-09）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 42 / WARN 1 / FAIL 0**（WARN は `auto-tuning schedulerログ確認` 0 件で、`PUT global-rank/auto-generate=200` により代替正常判定）

**詳細**: [KB-372（詳細）](./KB-372-fkojunst-mail-winner-triple-postgres-bind-chunk.md)·[deployment.md §FKOJUNST mail winner チャンク](../archive/deployments/2026-05.md#fkojunst-mail-winner-triple-tuple-in-chunk-2026-05-08)

---

### [KB-373] `FKOJUNST_Status` の `C` が `fkmail` にほぼ載らない（キー空間不一致）

**日付**: 2026-05-09

**要約**: ソース CSV に `C` があっても、**厳密3キー**（`ProductNo` + `FKOTEICD`/`FSIGENCD` + `FKOJUN`）で本体 winner と一致しないため **`ProductionScheduleFkojunstMailStatus` に反映されない**ケースが支配的。**同期バグではなくデータ座標の乖離**が主因。

**調査で確定したポイント**:

- `C` の `FKOJUN` は **`801` 偏重**など、本体 `FKOJUN` 集合と重なりが薄い。
- `FKOTEICD` と本体 `FSIGENCD` は **重複が極小**（調査時 ~0.19% 規模）。
- キオスク選択資源で見える `C`（例: 12 件）は、**時刻違い重複ではなく別レコード**。
- よって「`C` が見えない」際の初手は、コード読む前に **3キー一致件数の確認**。

**運用方針（ADR）**:

- **厳密3キー一致行のみ反映**
- **trim + uppercase 正規化**
- **Status 取込時 / 本体取込時の両方で再計算**
- **`FUPDTEDT` 最新優先（非 `C` による巻き戻し可）**
- **未マッチ `C` は無視**

**方針（製品意思決定）**: [ADR-20260509](../decisions/ADR-20260509-fkojunst-status-completion-matching-policy.md)

**詳細**: [KB-373（詳細）](./KB-373-fkojunst-status-c-key-domain-mismatch.md)・[KB-297 調査補遺](./KB-297-kiosk-due-management-workflow.md#fkojunst-status-c-key-domain-mismatch-2026-05-09)

---

### [KB-371] CSVダッシュボード DEDUP 取込の PostgreSQL バインド上限（`too many bind variables` / 32767）

**日付**: 2026-05-08

**Context**:

- **`ingestMode === DEDUP`** の CSV 取込で、既存行を **`dataHash IN (...)` 一発**で引いていたため、**数万ユニーク hash** で **prepared statement のバインド上限（典型 32767）**を超え、`received 32768` 等で **Prisma `csvDashboardRow.findMany` が失敗**し得た

**Fix**:

- **`findCsvDashboardRowsByDataHashes`**（チャンク分割・重複除去）·[`csv-dashboard-ingestor.ts`](../../apps/api/src/services/csv-dashboard/csv-dashboard-ingestor.ts)·コミット **`f4360e0d`**（**`fix/csv-import-bind-limit-dedup`**）

**本番（記録）**:

- **ホスト**: **`raspberrypi5` のみ**（`--limit raspberrypi5`）
- **Detach**: **`20260508-202603-25493`**（**`PLAY RECAP` `ok=134` `changed=4` `failed=0` / `unreachable=0`**·**`--follow` 約 783s**）
- **Phase12**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（**約 134s**）

**詳細**: [KB-371（詳細）](./KB-371-csv-dashboard-dedup-postgres-bind-limit.md)·[deployment.md §CSV DEDUP バインド上限](../archive/deployments/2026-05.md#csv-dedup-ingest-postgres-bind-limit-2026-05-08)

---

### [KB-364] DGX blue vLLM と私用 ComfyUI の GPU 競合（502・`inference-backend` WARN）

**日付**: 2026-05-03

**Context**:

- 同一 DGX では GPU を共有する。**私用 ComfyUI** と **業務 blue（vLLM）** が同時にフル要件を満たせないことがある

**Symptoms**:

- `/admin/tools/dgx-resource` の **`inference-backend`** が WARN のまま、Pi5 経由 **`GET /v1/models`** が **502**（upstream **`Connection refused`**）、`system-prod-trtllm` に **`ValueError: Free memory on device cuda:0`**

**Investigation / Fix**:

- **CONFIRMED**: `nvidia-smi` / `docker logs` で GPU 占有と即死ログを確認。業務優先なら ComfyUI 停止→`POST /start` 再試行（詳細は [KB-364（詳細）](./KB-364-dgx-blue-vllm-comfyui-gpu-contention.md)）

**参照**: [KB-364（詳細）](./KB-364-dgx-blue-vllm-comfyui-gpu-contention.md)·[dgx-system-prod-local-llm.md](../runbooks/dgx-system-prod-local-llm.md)

---

### [KB-378] DGX Spark private ComfyUI と Mac アクセス（SSH とトンネルの順番）

**日付**: 2026-05-17

**Summary**:

- **`http://127.0.0.1:8188` は転送があるときだけブラウザで開ける**。先に **`ssh -N -L 8188:127.0.0.1:8188`**（環境により **`-i`・tailnet の `100.x`**）。別ターミナルで `curl`/ブラウザ。
- **`ssh -N` が無音で進まないのは仕様**。**`<>` 字面による zsh の `parse error`**、**LAN 実 IP の `Connection refused`** と tailnet の **`timeout`** は別評価。管理コンソール **`private_ok`** と **Mac アクセス経路要件は無関係**。
- **確認**: **`Ctrl+C` でトンネル切断後、ブラウザが開かなくなること**が決定証拠になる。

**参照**: KB-378（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-378-dgx-private-comfyui-mac-ssh-access.md`）·DGXSparkControlPlane `docs/private-history/runbooks/dgx-private-comfyui.md`

---

### [KB-379] DGX Spark private ComfyUI（FLUX.2 Klein 9B 移行・workflow・NVFP4）

**日付**: 2026-05-25（初版 2026-05-17）

**Summary**:

- Ubuntu（RTX 4060）由来 workflow を DGX へ移行。**2026-05-25** に破綻除去（Enhancer 禁止）·**2026-05-31** に **実在モデルと整合した基準線** `0531_flux2_klein_9b_DGXSpark_NEXT_standard_available_models.json`（UNET nvfp4 · CLIP **bf16** · SNOFS 0.35 · 大幅改善）。レガシー `0525_…` は fp8mixed/r64 未配置で **そのまま実行しない**。
- **破綻画像の主因は `Flux2KleinEnhancer`（CONFIRMED）** → Enhancer 除去 workflow で解消。LoRA / ReferenceLatent / 2段サンプラーは正常。
- **速度**: 1248×1824 で NVFP4 **2回目約3分台**（FP8 は約5分台）。`system-prod-trtllm` **約57GB** 占有時は Comfy 優先で一時 `docker stop`。
- Compose 実用フラグ: `--disable-dynamic-vram`・`--reserve-vram 8`・`--disable-pinned-memory`・`--disable-mmap`（`force-recreate` で反映）。

**参照**: KB-379（DGXSparkControlPlane `docs/private-history/knowledge-base/KB-379-dgx-private-comfyui-nvfp4-migration-and-workflow-tuning.md`）·DGXSparkControlPlane `docs/private-history/runbooks/dgx-private-comfyui.md`

---

### [KB-365] DGXリソース Phase3・補助起停・`SET_POLICY.applyWorkloadChanges`

> **過去の記録**（現行: この経路は撤去済み。`POST /api/system/dgx-resource/actions` の type は `RETURN_TO_BUSINESS` / `STOP_BUSINESS_LLM` / `PREVIEW_MODEL_STORAGE_DELETE` / `EXECUTE_MODEL_STORAGE_DELETE` の4種だけで、`SET_POLICY`・`EXECUTE_TARGET_ACTION`・`overview.optionalProbes`・`targets[].capabilities` は API にない）

**日付**: 2026-05-03

**Context**:

- Control Target に **`experiment-lab`** が追加された
- `private-comfyui` と `experiment-lab` は、`DGX_RESOURCE_*_RUNTIME_*` が揃っているときのみ **`EXECUTE_TARGET_ACTION`** で POST 起停
- **`SET_POLICY`** に **`applyWorkloadChanges`** があり、GUI チェックで **ワークロード調停**が走る

**Symptoms / 運用**:

- `overview.optionalProbes` に **`comfyRuntimeControlConfigured`** 等が出る（フッター `probes` 行にも要約）

**本番（記録）**:

- **ホスト**: `raspberrypi5` のみ（`--limit raspberrypi5`）
- **ブランチ / コミット**: **`feat/dgx-resource-policy-orchestration-phase3`** / **`a44b9f78`**
- **Detach**: **`20260503-094340-23537`**（`PLAY RECAP`: **`ok=135` `changed=8` `failed=0` / `unreachable=0`**）
- **Phase12**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**

**詳細**: [KB-365（詳細）](./KB-365-dgx-resource-phase3-workload-orchestration.md)·[KB-366 運用理解](./KB-366-dgx-spark-operational-understanding.md)·[dgx-system-prod-local-llm.md](../runbooks/dgx-system-prod-local-llm.md)（管理コンソール節）·[deployment.md](../guides/deployment.md)（2026-05-03 Phase3 項）

---

### [KB-363] DGX リソース `sparkHost` の既定フォールバック（admin `LOCAL_LLM_BASE_URL` の `/healthz`）

> **過去の記録**（現行: この経路は撤去済み。`POST /api/system/dgx-resource/actions` の type は `RETURN_TO_BUSINESS` / `STOP_BUSINESS_LLM` / `PREVIEW_MODEL_STORAGE_DELETE` / `EXECUTE_MODEL_STORAGE_DELETE` の4種だけで、`overview.sparkHost`・`/healthz` フォールバック・`EXECUTE_TARGET_ACTION` は API にない。`DGX_RESOURCE_SPARK_HOST_STATUS_URL` は Ansible テンプレートが出力するが API コードは読まない）

**日付**: 2026-05-02

**Context**:

- 管理コンソール `/admin/tools/dgx-resource` の `overview.sparkHost` は Pi5 API が HTTP GET で **簡易生存監視**する
- **`DGX_RESOURCE_SPARK_HOST_STATUS_URL` が未設定**でも、Pi5→DGX gateway まで到達しているなら **沈黙（常に unknown）を避ける**必要がある

**Symptoms**:

- `DGX_RESOURCE_SPARK_HOST_STATUS_URL` を置いていない環境で Spark（ホスト）パネルが **`unknown` に見える**/監視できないように見える

**Investigation**:

- **CONFIRMED**: `DGX_RESOURCE_SPARK_HOST_STATUS_URL` が空のとき **admin の `LOCAL_LLM_BASE_URL` に対する `/healthz`** を既定フォールバックとして試行する（[`dgx-resource.service.ts`](../../apps/api/src/services/system/dgx-resource/dgx-resource.service.ts)）
- **CONFIRMED**: ユニットテストでフォールバック成功・`/healthz` 失敗時の `stopped` を固定（[`dgx-resource.service.test.ts`](../../apps/api/src/services/system/dgx-resource/__tests__/dgx-resource.service.test.ts)）
- **CONFIRMED**: Ansible の [`api.env.j2`](../../infrastructure/ansible/templates/api.env.j2) / [`docker.env.j2`](../../infrastructure/ansible/templates/docker.env.j2) で **`DGX_RESOURCE_*` を出力対象に追加**（将来の明示設定を配線しやすくする）

**Fix**:

- 代表コミット: **`6c6888d6`**（`fix(api): restore DGX spark status fallback`）
- PR: [#238](https://github.com/denkoushi/RaspberryPiSystem_002/pull/238)

**本番（記録）**:

- **ホスト**: `raspberrypi5` のみ（`--limit raspberrypi5`）
- **Detach**: **`20260502-203857-20230`**
- **Phase12**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**

**Prevention / Troubleshooting**:

- **`Connection closed by … port 22` が `--detach --follow` に混ざる**: `docker compose` 再起動付近で **一時切断**があり得る。**完了判定は `PLAY RECAP` / `summary.json` を正本**とする（detach 運用の既知パターン）
- **未認証で `GET /api/system/dgx-resource/overview` が 401**: **正常**（管理者セッション必須）。匿名で 200 しない
- **Control Targets / `EXECUTE_TARGET_ACTION`**: 実行可否は `overview.targets[].capabilities`。補助起停・モード自動調停は [KB-365](./KB-365-dgx-resource-phase3-workload-orchestration.md)・[ADR-20260502](../decisions/ADR-20260502-dgx-resource-control-targets.md)・[dgx-system-prod-local-llm.md](../runbooks/dgx-system-prod-local-llm.md) を参照（旧本番のみ gateway 書込だった経緯あり）
- **専用 sidecar を使う運用へ寄せたい**: `DGX_RESOURCE_SPARK_HOST_STATUS_URL` を明示し、ゲートウェイ `/healthz` と意味を分離する（Runbook の ENV 説明を正とする）

**参照**: [KB-363（詳細）](../archive/knowledge-base/KB-363-dgx-resource-spark-status-fallback.md)·[dgx-system-prod-local-llm.md](../runbooks/dgx-system-prod-local-llm.md)·[deployment.md](../guides/deployment.md)

---

### [KB-301] 実績工数CSV手動投入で 413 Payload Too Large になる

**日付**: 2026-03-10

**Context**:
- `POST /api/kiosk/production-schedule/due-management/actual-hours/import` で実績工数CSVを手動投入する際、約 6MB 超の一括送信で `413 Payload Too Large` が返る

**Symptoms**:
- 大容量CSV（例: `data_20210101_20221231.csv` 6.4MB、`data_20230101_20241231.csv` 5.5MB）を一括送信すると 413 エラーになる
- Caddy/リバースプロキシの body size 制限に抵触する可能性が高い

**Investigation**:
- **仮説**: リクエストボディのサイズ制限（Caddy の default は 10MB など環境依存）
- **検証**: 約 25 万文字ごとに分割して順次投入すると成功
- **結果**: **CONFIRMED** - 分割投入で回避可能

**Fix**:
- 約 25 万文字（約 250KB）ごとにチャンク分割して順次 `POST /actual-hours/import` を実行する
- CP932 の CSV は `iconv -f CP932 -t UTF-8` で変換してから投入する
- 実績: 2ファイル（約 12MB 合計）を 48 チャンクで投入し、`totalRawRows: 205766`, `totalCanonicalRows: 146644`, `totalFeatureKeys: 10436` を達成

**Prevention**:
- 大容量CSV（5MB 超）の手動投入時は事前に分割を検討する
- 手順は [actual-hours-canonical-backfill.md](../runbooks/actual-hours-canonical-backfill.md) の「[6. 大容量CSVの手動投入（分割投入）](../runbooks/actual-hours-canonical-backfill.md#6-大容量csvの手動投入分割投入)」を参照

**参照**: [KB-297](../knowledge-base/KB-297-kiosk-due-management-workflow.md#b第7段階実績工数csv連携--全体ランキング連携2026-03-10)、[actual-hours-canonical-backfill.md](../runbooks/actual-hours-canonical-backfill.md)

---

### [KB-296] eventLoop health 評価で起動直後・テスト時に 503/degraded になる

**日付**: 2026-03-06

**Context**:
- `/api/system/health` に eventLoop 観測（`evaluateEventLoopHealth`）を導入した直後、テスト環境で `503 degraded` が返る事象が発生
- health テスト（`health.test.ts`）と performance テスト（`performance.test.ts`）が失敗

**Symptoms**:
- 起動直後や短命テストプロセスで `GET /api/system/health` が `503` または `status: degraded` を返す
- `checks.eventLoop.status` が `error` になる

**Investigation**:
- **仮説**: `monitorEventLoopDelay` / `eventLoopUtilization` は起動直後や短命プロセスではサンプルが不足する
- **検証**: サンプルウィンドウ（`activeMs + idleMs`）が 1000ms 未満、または `p99` / `elu` が `NaN` 等の非有限値になる
- **結果**: **CONFIRMED** - テスト起動直後の health 評価で誤検知が発生

**Fix**:
- `evaluateEventLoopHealth` に warmup ウィンドウ判定を追加（`event-loop-observability.ts`）
  - `sampleWindowMs < 1000` のとき: `{ status: 'ok', message: 'Event loop warmup window (insufficient sample)' }`
  - `!Number.isFinite(p99/elu)` のとき: `{ status: 'ok', message: 'Event loop sample is not finite yet' }`
- これにより起動直後・テスト環境での誤検知を防止。本番で長時間稼働後の `degraded` は実負荷によるものとして扱う

**関連ファイル**:
- `apps/api/src/services/system/event-loop-observability.ts`
- `apps/api/src/routes/system/health.ts`

**参照**: [operation-manual.md](../guides/operation-manual.md)（低レイヤー観測・トラブルシュート 7）、[EXEC_PLAN.md](../../EXEC_PLAN.md)（Surprises & Discoveries）

---

### [KB-271] 生産スケジュールデータ削除ルール（重複loser即時削除・1年超過は保存しない）

**日付**: 2026-02-19

**Context**:
- 生産スケジュールCSVは継続的に取得され、DB上の`CsvDashboardRow`が増え続ける
- ストレージ圧迫解消と、将来の新規機能データ追加に備え、**生産スケジュールのみ**削除ルールを明確化・実装する
- 既存のDEDUP取り込みは「CSVに含まれない過去行を削除しない」ため、運用次第で重複や古い行が残り得る

**前提**:
- 完了状態（`progress`）は別テーブル`ProductionScheduleProgress`で管理済み（`rowData`上書きに影響されない）: [KB-269](#kb-269-生産スケジュールprogress別テーブル化csv取り込み時の上書きリスク回避)
- 行削除はカスケード前提（備考/納期/割当/完了状態などのユーザー操作データも一緒に削除する。復旧・履歴保持はしない）

**削除ルール（仕様）**:
1. **重複loserの削除（即時 + 日次収束）**
   - 同一キー（`FSEIBAN + FHINCD + FSIGENCD + FKOJUN`）で複数行がDBに存在する場合、winnerを1行だけ残し、それ以外（loser）を削除
   - winner判定は既存の表示/集計ロジックと同じ（`ProductNo`数値降順、同値なら`createdAt`降順、同値なら`id`降順）
2. **1年超過は保存しない（取り込み時フィルタ + 日次削除）**
   - 基準日を `max(rowData.updatedAt, occurredAt)` とし、**1年を超えた行は取り込み時点で保存しない**（UIにも出ない）
   - 既にDBに残っている1年超過行は日次ジョブで削除して収束させる

**実装（要点）**:
- 取り込み時フィルタ（production schedule + DEDUPのみ）:
  - `CsvDashboardIngestor`で正規化後に`1年超過行`を除外し、再取り込みで復活しないようにした
- 重複loser即時削除（ベストエフォート）:
  - 取り込み後、今回のCSVに出現した論理キー範囲に限定して重複loserを削除
- 日次クリーンアップ:
  - `CsvImportScheduler`で毎日`02:10`（JST）に「1年超過削除」「重複loser削除」を実行し、取り込み漏れや過去データ残存を収束
  - 1年超過削除の候補取得は `(occurredAt, id)` 順のキーセットで `(csvDashboardId, occurredAt)` index の範囲を進める。以前の `id` 順 + `id > lastId` は主キーindexで全表をたどる計画が選ばれ得て、2026-10-21 夜に最初の findMany が 5.5 時間かかり手動で止めた

**トラブルシューティング**:
- 「古い行が取り込まれない」:
  - 仕様どおり（1年超過は保存しない）。`rowData.updatedAt`または`registeredAt(dateColumnName)`の値を確認
- 「想定より削除が進まない」:
  - `rowData.updatedAt`が存在し、更新日時が新しい場合は保持される（基準日が`updatedAt`優先のため）
  - 日次ジョブのログ（`[CsvImportScheduler] Starting production schedule cleanup`）を確認
- 「備考/納期/割当/完了が消えた」:
  - 行削除はカスケード前提のため仕様どおり（復旧・履歴保持しない方針）

**CI修正（2026-02-19）**:
- **型エラー修正**: `Prisma.JsonValue`型制約を`unknown`に緩和（`NormalizedRowData`との互換性確保）
  - `production-schedule-basis-date.ts`: `rowData: Prisma.JsonValue` → `rowData: unknown`
  - `production-schedule-cleanup.service.ts`: `data: Prisma.JsonValue` → `data: unknown`、`extractLogicalKey`の引数型も`unknown`に変更
- **`Prisma.join`の修正**: `Prisma.join(..., Prisma.sql`, `)` → `Prisma.join(..., ', ')`（文字列リテラルセパレータに変更）
- **三項演算子のif文への変更**: `csv-dashboard-ingestor.ts`で複雑な型推論を避けるため、三項演算子をif文に変更

**デプロイ結果（2026-02-19）**:
- **デプロイ成功**: Pi5でデプロイ成功（runId `20260219-212228-17755`, `state: success`, `exitCode: 0`）
- **デプロイ時のトラブルシューティング**: 未追跡ファイル（`alerts/*.json`）がfail-fastチェックで検出されたため、`git stash push -u`で一時退避してデプロイ実行、デプロイ後に`git stash pop`で復元
- **デプロイ後チェック**: Prismaマイグレーション状態（`Database schema is up to date!`）、APIヘルスチェック（`status: degraded`（メモリ使用量が高いが既存の問題）、`database: ok`）

**実機検証結果（2026-02-19）**:
- **デプロイ実体確認**: Pi5上のブランチ `feat/production-schedule-delete-rules`、コミット `f341c9c` が反映済み
- **日次クリーンアップジョブの登録確認**: APIログで `[CsvImportScheduler] Production schedule cleanup job registered` を確認、スケジュール `schedule: "10 2 * * *"`（毎日02:10 JST）
- **API正常動作確認**: `GET /api/kiosk/production-schedule`（`x-client-key`付き）→ `200`、`total=5378` rows取得成功
- **ヘルスチェック警告**: `GET /api/system/health` → `503` (`status: degraded`)、原因はメモリ使用量が高いこと（既存の問題、今回の実装とは無関係）

**関連ファイル**:
- `apps/api/src/services/production-schedule/retention/production-schedule-basis-date.ts`（基準日計算）
- `apps/api/src/services/production-schedule/retention/production-schedule-cleanup.service.ts`（削除/クリーンアップ）
- `apps/api/src/services/csv-dashboard/csv-dashboard-ingestor.ts`（取り込み時フィルタ + 即時重複削除）
- `apps/api/src/services/imports/csv-import-scheduler.ts`（日次クリーンアップジョブ）
- `docs/guides/csv-import-export.md`（仕様追記）

---



### [KB-258] コード品質改善フェーズ2（Ratchet）: 型安全化・Lint抑制削減・契約型拡張

**日付**: 2026-02-12

**事象**:
- フェーズ1完了後、`apps/api` には本番コードで `any/as any` はほぼ解消済みだったが、`eslint-disable` 依存と境界ヘルパー不足が残存していた
- `packages/shared-types` 側はエラー契約型のみで、成功/一覧系の共通契約が未整備だった

**要因**:
- 既存改善が個別最適で進んだ結果、再利用可能な型ガード群が不足していた
- URL検証・未使用引数・制御文字除去などで、Lint抑制コメントに依存する箇所が点在していた

**有効だった対策**:
- ✅ `apps/api/src/lib/type-guards.ts` を拡張（`getRecord/getNumber/getBoolean/getArray`）
- ✅ `apps/api/.eslintrc.cjs` に `@typescript-eslint/no-explicit-any: error` を明示追加（テストoverrideは維持）
- ✅ `z.any()` を `z.unknown()` に置換（`routes/csv-dashboards/schemas.ts`）
- ✅ 高リスク箇所の `eslint-disable` を削減（`gmail-storage.provider.ts` / `item.ts` / `image-backup.target.ts` / `database-backup.target.ts` / `alerts-config.ts` / `csv-backup.target.ts` / `backup.service.ts`）
- ✅ 共有契約型を非破壊拡張（`ApiSuccessResponse<T>`, `ApiListResponse<T>`）

**トラブルシューティング**:
- `getRecord()` 実装初版で配列をRecordとして許容し、ユニットテストが失敗
- `getRecord()` を「非配列オブジェクトのみ許可」に修正して解消

**検証**:
- **ローカル検証**: `pnpm --filter @raspi-system/shared-types lint` 成功、`pnpm --filter @raspi-system/shared-types build` 成功、`pnpm --filter @raspi-system/api lint` 成功、`pnpm --filter @raspi-system/api build` 成功、`pnpm --filter @raspi-system/api test -- src/lib/__tests__/type-guards.test.ts src/services/backup/__tests__/dropbox-storage-refresh.test.ts src/routes/__tests__/backup.integration.test.ts src/routes/__tests__/imports.integration.test.ts`（38件全件パス）
- **CI実行**: GitHub Actions Run ID `21940221571` 成功（`lint-and-test`, `e2e-smoke`, `docker-build`, `e2e-tests` すべて成功）
- **デプロイ結果**: Pi5でデプロイ成功（runId `20260212-182127-4633`, `failed=0`, 実行時間約5分、ブランチ `feat/code-quality-phase2-ratchet-api-shared-types`）
- **実機検証結果（詳細）**:
  - **デプロイ実体確認**: Pi5上のコミットハッシュ `c4731d2121d2c364f19d8a1a49a09234738c1ca6` がローカルと一致、ブランチ `feat/code-quality-phase2-ratchet-api-shared-types` が反映済み
  - **コンテナ稼働状態**: `api`, `db`, `web` すべて `Up` 状態で正常稼働
  - **ヘルスチェック**: `GET /api/system/health` → `200` (`status: ok`), `GET /api/backup/config/health/internal` → `200` (`{"status":"healthy","issues":[]}`)
  - **DB整合性**: `pnpm prisma migrate status` → `Database schema is up to date!`（32 migrations）、必須テーブル `MeasuringInstrumentLoanEvent` 存在確認 → `true`
  - **業務エンドポイント疎通**: `GET /api/tools/loans/active`（`x-client-key`付き）→ `200`, `GET /api/signage/content` → `200`（コンテンツJSON取得）
  - **認証フロー**: `POST /api/auth/login`（`admin` / 初期パスワード（`apps/api/prisma/seed.js` の値。初回ログイン後に変更））→ `200`（アクセストークン発行成功）、`POST /api/auth/refresh` → `200`（新しいアクセストークン発行成功）
  - **認証付き管理API（読み取り系）**: `GET /api/backup`, `/api/backup/history`, `/api/backup/history/:id`, `/api/backup/config`, `/api/backup/config/templates`, `/api/backup/config/health`, `/api/imports/history`, `/api/imports/history/failed`, `/api/imports/history/:id`, `/api/imports/schedule`, `/api/csv-dashboards`, `/api/auth/role-audit` すべて `200` で正常応答
  - **非認証アクセスの防御確認**: `backup/imports/csv-dashboards` の管理系エンドポイントは未認証で `401` を返却（想定どおり）
  - **ログ健全性**: 直近15分のAPIログで重大障害系（FATAL/Prisma障害）は未検出、検証時の未認証アクセスに起因する `401` ログのみ確認（正常挙動）
  - **運用タイマー**: `security-monitor.timer` → `enabled` / `active`

**関連ファイル**:
- `apps/api/src/lib/type-guards.ts`
- `apps/api/src/lib/__tests__/type-guards.test.ts`
- `apps/api/.eslintrc.cjs`
- `apps/api/src/routes/csv-dashboards/schemas.ts`
- `apps/api/src/services/backup/storage/gmail-storage.provider.ts`
- `apps/api/src/services/imports/importers/item.ts`
- `apps/api/src/services/backup/targets/csv-backup.target.ts`
- `apps/api/src/services/backup/targets/image-backup.target.ts`
- `apps/api/src/services/backup/targets/database-backup.target.ts`
- `apps/api/src/services/alerts/alerts-config.ts`
- `apps/api/src/services/backup/backup.service.ts`
- `packages/shared-types/src/contracts/index.ts`

**解決状況**: ✅ **解決済み**（2026-02-12）
- Ratchet方式で型安全性とLint健全性を強化し、疎結合・再利用性を維持したままフェーズ2を完了

**フェーズ3（テスト主軸: backup/imports + auth/roles）の実装と検証結果**:
- **日付**: 2026-02-12
- **実装内容**:
  - ✅ サービス層ユニットテスト追加（`backup-execution.service.test.ts` でプロバイダー解決・履歴記録・失敗時処理を検証、`csv-import-process.service.test.ts` で空ターゲット・UID重複・正常系・エラー再スローを検証）
  - ✅ 統合テスト拡充（`auth.integration.test.ts` に認可境界テスト追加（`POST /api/auth/refresh` 空refreshTokenで400、`POST /api/auth/users/:id/role` でMANAGERが403、`GET /api/auth/role-audit` でMANAGERが403）、`backup.integration.test.ts` に非ADMINの403テスト追加、`imports.integration.test.ts` に非ADMINの403テスト追加）
  - ✅ テスト共通ヘルパー拡張（`helpers.ts` に `loginAndGetAccessToken` / `expectApiError` を追加して重複削減）
- **トラブルシューティング**:
  - Vitestの `vi.mock` hoisting問題（`ReferenceError: Cannot access 'createFromTargetMock' before initialization`）を `vi.hoisted` で解決（`backup-execution.service.test.ts` / `csv-import-process.service.test.ts`）
- **検証**:
  - **ローカル検証**: `pnpm --filter @raspi-system/api test`（43件全件パス）、`pnpm --filter @raspi-system/api lint`、`pnpm --filter @raspi-system/api build` 成功
  - **CI実行**: GitHub Actions Run ID `21941655302` 成功（`lint-and-test`, `e2e-smoke`, `docker-build`, `e2e-tests` すべて成功）
  - **デプロイ結果**: Pi5でデプロイ成功（runId `20260212-190813-9599`, `failed=0`, 実行時間約6分、ブランチ `feat/code-quality-phase2-ratchet-api-shared-types`）
  - **実機検証結果（詳細）**:
    - **デプロイ実体確認**: Pi5上のコミットハッシュ `88eb0f73` がローカルと一致、ブランチ `feat/code-quality-phase2-ratchet-api-shared-types` が反映済み
    - **コンテナ稼働状態**: `api`, `db`, `web` すべて `Up` 状態で正常稼働
    - **ヘルスチェック**: `GET /api/system/health` → `200` (`status: ok`), `GET /api/backup/config/health` → `200` (`healthy`), `GET /api/backup/config` → `200`（認証あり）
    - **DB整合性**: `pnpm prisma migrate status` → `Database schema is up to date!`（32 migrations）、必須テーブル `MeasuringInstrumentLoanEvent` 存在確認 → `true`
    - **認証・認可境界検証**: `POST /api/auth/login` → `200`（トークン取得成功）、`POST /api/auth/refresh` 空refreshToken → `400`（期待通り）、`GET /api/backup/config` 無認証 → `401`（期待通り）、`POST /api/imports/master` 無認証 → `401`（期待通り）、`GET /api/auth/role-audit` → `200`
    - **業務エンドポイント疎通**: `GET /api/system/deploy-status` → `200`, `GET /api/tools/loans/active`（client-key付き）→ `200`, `GET /api/signage/content` → `200`
    - **UI到達性**: `/admin`, `/kiosk`, `/signage` すべて `200`
    - **Pi4/Pi3サービス状態**: Pi4: `kiosk-browser.service` / `status-agent.timer` → `active`、Pi3: `signage-lite.service` → `active`、`/run/signage/current.jpg` 更新確認済み
    - **ログ健全性**: 直近10分のAPIログで重大障害系未検出、検証時の意図的異常系リクエストに起因する `VALIDATION_ERROR` / `AUTH_TOKEN_REQUIRED` ログのみ確認（正常挙動）
- **関連ファイル（追加）**:
  - `apps/api/src/services/backup/__tests__/backup-execution.service.test.ts`
  - `apps/api/src/services/imports/__tests__/csv-import-process.service.test.ts`
  - `apps/api/src/routes/__tests__/helpers.ts`（`loginAndGetAccessToken`, `expectApiError` 追加）
  - `apps/api/src/routes/__tests__/auth.integration.test.ts`（認可境界テスト追加）
  - `apps/api/src/routes/__tests__/backup.integration.test.ts`（非ADMINの403テスト追加）
  - `apps/api/src/routes/__tests__/imports.integration.test.ts`（非ADMINの403テスト追加）

**フェーズ4第一弾（性能ゲート最優先）の実装と検証結果**:
- **日付**: 2026-02-12
- **実装内容**:
  - ✅ 性能回帰ゲートを強化（`performance.test.ts` を主要APIへ拡張し、閾値を `PERF_RESPONSE_TIME_THRESHOLD_MS` で外部化）
  - ✅ CIに性能テスト専用ステップを追加（`Run API performance tests`、初期閾値 `1800ms`）
  - ✅ 依存境界ルールを追加（`import/no-restricted-paths` に `lib -> routes` / `lib -> services` 禁止）
  - ✅ 未カバー領域のサービス層ユニットテストを追加（`clients` / `production-schedule`）
- **トラブルシューティング**:
  - `GET /api/kiosk/production-schedule/history-progress` が `401 CLIENT_KEY_REQUIRED` となるため、性能テスト内でテスト用クライアントを作成し `x-client-key` を付与して解消
  - `GET /api/system/metrics` がJSONではなくテキスト応答のため、JSONパース依存を除去して解消
  - テストヘルパーの `app.inject` 型制約により `tsc` で型エラーが発生したため、`measureInjectResponse` のリクエスト型を `unknown` に緩和して解消
  - CI初回（Run ID `21943236869`）で固定 `apiKey` による `ClientDevice.apiKey` 一意制約衝突（P2002）が発生し、固定キー利用を廃止して自動生成キーへ修正
- **検証**:
  - **ローカル検証（追加分）**:  
    `pnpm --filter @raspi-system/api test -- src/routes/__tests__/performance.test.ts src/services/clients/__tests__/client-alerts.service.test.ts src/services/clients/__tests__/client-telemetry.service.test.ts src/services/production-schedule/__tests__/production-schedule-query.service.test.ts src/services/production-schedule/__tests__/production-schedule-command.service.test.ts`（19件全件パス）
  - **ローカル検証（品質ゲート）**: `pnpm --filter @raspi-system/api test`（469件中462件パス・7件skip）成功、`pnpm --filter @raspi-system/api lint` 成功、`pnpm --filter @raspi-system/api build` 成功
  - **CI実行**: GitHub Actions Run ID `21943411618` 成功（`lint-and-test`, `e2e-smoke`, `docker-build`, `e2e-tests` すべて成功）
  - **デプロイ結果**: Pi5でデプロイ成功（runId `20260212-200125-1261`, `failed=0`, 実行時間約6分42秒、ブランチ `feat/phase4-performance-gate-and-service-tests`）
  - **実機検証結果**: デプロイ実体確認（コミットハッシュ `753b6b70` 一致・ブランチ反映済み）、コンテナ稼働状態（`api/db/web` すべて正常）、ヘルスチェック（`GET /api/system/health` → `200` (`status: ok`)、`GET /api/system/metrics` → `200`（テキスト形式、期待通り）、`GET /api/backup/config/health` 無認証 → `401`（期待通り））、DB整合性（32マイグレーション適用済み・必須テーブル `MeasuringInstrumentLoanEvent` 存在確認）、ログ健全性（直近5分のAPIログで重大障害系未検出、正常なリクエスト処理を確認）
- **関連ファイル（追加）**:
  - `apps/api/src/routes/__tests__/performance.test.ts`
  - `apps/api/src/routes/__tests__/helpers.ts`（`measureInjectResponse` 追加）
  - `apps/api/.eslintrc.cjs`（`lib -> routes/services` 制限追加）
  - `.github/workflows/ci.yml`（`Run API performance tests` 追加）
  - `apps/api/src/services/clients/__tests__/client-alerts.service.test.ts`
  - `apps/api/src/services/clients/__tests__/client-telemetry.service.test.ts`
  - `apps/api/src/services/production-schedule/__tests__/production-schedule-query.service.test.ts`
  - `apps/api/src/services/production-schedule/__tests__/production-schedule-command.service.test.ts`

**フェーズ4第二弾（サービス層テスト拡張優先）の実装と検証結果**:
- **日付**: 2026-02-12
- **実装内容**:
  - ✅ 第1群（`measuring-instruments` / `rigging`）のサービス層テストを追加
  - ✅ 第2群（`production-schedule` / `csv-dashboard`）の未カバー領域テストを追加
  - ✅ 性能テストを拡張（`/api/tools/employees`、`/api/tools/items`）
- **追加テスト**:
  - `apps/api/src/services/measuring-instruments/__tests__/measuring-instrument.service.test.ts`
  - `apps/api/src/services/measuring-instruments/__tests__/inspection-item.service.test.ts`
  - `apps/api/src/services/rigging/__tests__/rigging-gear.service.test.ts`
  - `apps/api/src/services/rigging/__tests__/rigging-inspection-record.service.test.ts`
  - `apps/api/src/services/production-schedule/__tests__/production-schedule-search-state.service.test.ts`
  - `apps/api/src/services/production-schedule/__tests__/seiban-progress.service.test.ts`
  - `apps/api/src/services/csv-dashboard/__tests__/csv-dashboard-source.service.test.ts`
  - `apps/api/src/services/csv-dashboard/__tests__/csv-dashboard-retention.service.test.ts`
- **トラブルシューティング**:
  - `performance.test.ts` へ追加した `/api/tools/employees` と `/api/tools/items` が初回 `401 AUTH_TOKEN_REQUIRED` で失敗
  - 原因は当該エンドポイントがJWT認証必須であること
  - 対応として `authHeaders` を付与し、`200` 応答で閾値判定できるよう修正
- **検証**:
  - **追加分検証**: 追加した9ファイル対象で31件全件パス
  - **ローカル品質ゲート**: `pnpm --filter @raspi-system/api test` 成功、`pnpm --filter @raspi-system/api lint` 成功、`pnpm --filter @raspi-system/api build` 成功
  - **CI実行**: GitHub Actions Run ID `21945480333` 成功（`lint-and-test`, `e2e-smoke`, `docker-build`, `e2e-tests` すべて成功）
  - **デプロイ結果**: Pi5でデプロイ成功（runId `20260212-211502-30448`, `failed=0`, 実行時間約6分40秒、ブランチ `feat/phase4-performance-gate-and-service-tests`）
  - **実機検証結果**: デプロイ実体確認（コミットハッシュ `f0eb80ef` 一致・ブランチ反映済み）、コンテナ稼働状態（`api/db/web` すべて正常）、ヘルスチェック（`GET /api/system/health` → `200` (`status: ok`)）、DB整合性（32マイグレーション適用済み・必須テーブル `MeasuringInstrumentLoanEvent` 存在確認）、設定ファイル保持確認（`backup.json` が保持されていることを確認）

**フェーズ4第三弾（残サービス層テスト + signage性能テスト）の実装と検証結果**:
- **日付**: 2026-02-12
- **実装内容**:
  - ✅ サービス層テストを追加（`pre-restore-backup.service.test.ts`、`post-backup-cleanup.service.test.ts`、`csv-import-source.service.test.ts`、`alerts-config.test.ts`）
  - ✅ 性能テストを拡張（`/api/signage/content`）
- **トラブルシューティング**:
  - 標準デプロイスクリプトが未commit差分を検知してfail-fast停止
  - `git stash` でドキュメント差分を一時退避し、デプロイ後に復元して解消
- **検証**:
  - **追加分検証**: 追加した5ファイル対象で21件全件パス
  - **ローカル品質ゲート**: `pnpm --filter @raspi-system/api test`（500件中500件パス・7件skip）成功、`pnpm --filter @raspi-system/api lint` 成功、`pnpm --filter @raspi-system/api build` 成功
  - **CI実行**: GitHub Actions Run ID `21946824175` 成功（`lint-and-test`, `e2e-smoke`, `docker-build`, `e2e-tests` すべて成功）
  - **デプロイ結果**: Pi5でデプロイ成功（runId `20260212-214653-31460`, `ok=111`, `changed=4`, `failed=0`、ブランチ `feat/phase4-performance-gate-and-service-tests`）
  - **実機検証結果**: デプロイ実体確認（コミットハッシュ `4bd6d900` 一致・ブランチ反映済み）、コンテナ稼働状態（`api/db/web` すべて正常）、ヘルスチェック（`GET /api/system/health` → `200` (`status: ok`)）、DB整合性（32マイグレーション適用済み）、設定ファイル保持確認（`backup.json` が保持されていることを確認）

**フェーズ4第四弾（依存境界ルール強化 + importsサービス層テスト拡張）の実装と検証結果**:
- **日付**: 2026-02-12
- **実装内容**:
  - ✅ `apps/api/.eslintrc.cjs` の `import/no-restricted-paths` を拡張し、`routes/kiosk -> routes/clients` と `routes/clients -> routes/kiosk` の相互依存を禁止
  - ✅ サービス層テストを追加（`import-history.service.test.ts`、`csv-import-config.service.test.ts`）
- **トラブルシューティング**:
  - 実機確認で `https://raspberrypi.local/api/system/health` が名前解決不可（`curl` exit code 6）になったため、Tailscale IP (`https://<Pi5 の Tailscale IP>/api/system/health`) で疎通確認して解消
  - コンテナ内のマイグレーション確認で `npx` が存在しないため、`docker compose ... exec -T api pnpm prisma migrate status` に切り替えて確認
- **検証**:
  - **追加分検証**: 追加した2ファイル対象で6件全件パス
  - **ローカル品質ゲート**: `pnpm --filter @raspi-system/api test`（513件中506件パス・7件skip）成功、`pnpm --filter @raspi-system/api lint` 成功、`pnpm --filter @raspi-system/api build` 成功
  - **CI実行**: GitHub Actions Run ID `21949019086` 成功（`lint-and-test`, `e2e-smoke`, `docker-build`, `e2e-tests` すべて成功）
  - **デプロイ結果**: Pi5でデプロイ成功（runId `20260212-225612-22558`, `ok=111`, `changed=4`, `failed=0`、ブランチ `feat/phase4-performance-gate-and-service-tests`）
  - **実機検証結果**: デプロイ実体確認（コミットハッシュ `0ee8a9bd` 一致・ブランチ反映済み）、コンテナ稼働状態（`api/db/web` すべて正常）、ヘルスチェック（`GET /api/system/health` → `200` (`status: ok`)）、DB整合性（32マイグレーション適用済み）、設定ファイル保持確認（`backup.json` が保持されていることを確認）

**フェーズ4第五弾（5本実装: alerts/tools/境界/性能並列/coverage可視化）の実装と検証結果**:
- **日付**: 2026-02-13
- **実装内容**:
  - ✅ `alerts` サービス層テスト補完（`slack-sink.test.ts`、`alerts-db-dispatcher.runtime.test.ts` 追加、`alerts-config.test.ts` 拡張）
  - ✅ `tools` サービス層テスト補完（`loan`/`machine` を主軸に `item`/`employee`/`transaction` の複合・異常系を追加）
  - ✅ 依存境界ルール第2段階（`routes/imports -> routes/backup`、`routes/backup -> routes/imports` 禁止）
  - ✅ 性能テスト並列ケース追加（`/api/system/health` 3並列、`/api/signage/content` 2並列）
  - ✅ CIカバレッジ可視化（`apps/api/package.json` に `test:coverage` 追加、`.github/workflows/ci.yml` に `api-coverage` artifact アップロード追加）
- **トラブルシューティング**:
  - ローカル環境（Node v18）で `test:coverage` 実行時に provider 側の互換エラーを確認（`ERR_INVALID_ARG_TYPE`）
  - B対応（api-only / minor-safe）で `coverage-v8` から `coverage-istanbul` へ切替し、`test:coverage` を `--coverage.provider=istanbul` で固定して解消
  - root `pnpm.overrides` の `test-exclude>glob` を外すと同エラーが再発するため、削除トライはロールバックして維持
- **検証**:
  - **追加分検証**:
    - `alerts` 追加分: 14件全件パス
    - `tools` 追加分: 66件全件パス
    - `performance` 追加分: 11件全件パス（並列ケース含む）
  - **ローカル品質ゲート**: `pnpm --filter @raspi-system/api test`（543件中536件パス・7件skip）成功、`pnpm --filter @raspi-system/api lint` 成功、`pnpm --filter @raspi-system/api build` 成功
  - **B対応後確認**: `pnpm --filter @raspi-system/api test:coverage -- src/services/alerts/__tests__/slack-sink.test.ts` 成功（provider固定）、オーバーライド削除時は同コマンドで失敗し再現を確認

---

### [KB-255] `/api/kiosk` と `/api/clients` のルート分割・サービス層抽出（互換維持での実機検証）

**日付**: 2026-02-11

**事象**:
- `apps/api/src/routes/kiosk.ts` と `apps/api/src/routes/clients.ts` が肥大化し、1ファイル内でルーティング・バリデーション・DB処理が混在していた
- 変更容易性と回帰リスクの観点で、APIルート肥大化/DB直結の構造課題が顕在化していた

**要因**:
- 機能追加を同一ルートファイルへ継ぎ足す運用が継続し、責務境界（route/service）が曖昧になっていた
- 共通処理（`x-client-key` 正規化、認可、検索状態更新など）が局所実装され、横展開時に再利用しづらかった

**有効だった対策**:
- ✅ `kiosk` を機能単位に分割（`routes/kiosk/*`, `routes/kiosk/production-schedule/*`）し、`services/production-schedule/*` へDB/業務ロジックを抽出
- ✅ `clients` を `routes/clients/{core,alerts,shared}.ts` と `services/clients/*` に分割し、`routes/index.ts` は集約エントリ経由に統一
- ✅ API契約（パス/レスポンス/認可）を維持したまま、統合テスト・CI・実機APIスモークで互換を確認

**トラブルシューティング**:
- `search-state` 更新確認時に `PUT /api/kiosk/production-schedule/search-state` へ `{ history: [...] }` を送信すると `400 VALIDATION_ERROR`（`state` 必須）になった
- 正しい形式 `{ state: { history: [...] } }` に修正し `200` を確認
- `search-history` は既存どおり `{ history: [...] }` で `200` を確認（エンドポイントごとの契約差異）

**検証**:
- ローカル: `clients` + `kiosk-production-schedule` 統合テスト、`build`、`lint` 成功
- CI: GitHub Actions Run `21905767965`（`lint-and-test` / `e2e-smoke` / `e2e-tests` / `docker-build` すべて成功）
- デプロイ: `update-all-clients.sh` で Pi5限定デプロイ成功（runId: `20260211-220347-19394`, `failed=0`）
- 実機API: `kiosk`/`clients` の主要導線を `200` で確認、未認証/キー欠落ガードは `401` を確認

**関連ファイル**:
- `apps/api/src/routes/kiosk.ts`
- `apps/api/src/routes/kiosk/**/*.ts`
- `apps/api/src/services/production-schedule/*.ts`
- `apps/api/src/routes/clients.ts`
- `apps/api/src/routes/clients/*.ts`
- `apps/api/src/services/clients/*.ts`
- `apps/api/src/routes/__tests__/kiosk-production-schedule.integration.test.ts`

**解決状況**: ✅ **解決済み**（2026-02-11）
- ルート肥大化の主要2領域（`kiosk`/`clients`）で、モジュール化とサービス層分離を完了

---

### [KB-256] 加工機点検状況サイネージの集計一致と2列表示最適化（未点検は終端）

**日付**: 2026-02-12

**事象**:
- サイネージ表示値が、運用確認時に手動SQL集計と一致しないように見えた
- KPIは`49/25/24`でも、一覧表の見え方が「点検済み9/未使用9」に見え、誤集計疑いが出た
- 一覧が読みづらく、49件運用で視認性が不足した

**要因**:
- 有効スケジュール右枠が一時的に`csv_dashboard`を参照し、`uninspected_machines`集計と不一致だった
- 一覧はレンダラー既定で先頭18件のみ表示（KPIは全件集計）だったため、見かけ上の不一致が発生
- レイアウト上、分類列を含む1表表示では文字サイズと一覧密度の両立が難しかった

**有効だった対策**:
- ✅ サイネージ右枠を`visualization`（`uninspected_machines`）へ統一
- ✅ `MachineService.findDailyInspectionSummaries`基準（JST当日・設備管理番号・重複除去）でKPI整合を確認
- ✅ データソースを更新し、`分類`列を削除・`未点検（未使用）`を終端ソート
- ✅ レンダラーを2列表示へ変更し、余白縮小・表示密度向上を実施
- ✅ フォントサイズを拡大（ヘッダー: 11→13px、本文: 10→12px、太字化）し、レイアウト破壊なしで視認性を向上
- ✅ タイトル/文言を「未点検加工機」から「加工機点検状況」へ統一
- ✅ 点検結果セルの背景色を値連動で変更（未使用=現状維持、異常0=青#2563eb、異常1以上=赤#dc2626、文字色=白#ffffff）し、異常有無を視認しやすく改善

**トラブルシューティング**:
- `404`で可視化API検証が失敗した際は、`/api/signage/content`の`layoutConfig.slots`で参照先IDを直接確認
- DBでの当日確認は`rowData.inspectionAt`をJST日付へ変換して検証（`occurredAt`は使わない）
- 画面上の件数違和感は「KPI全件 vs 一覧抜粋」の仕様差を先に確認する
- **点検済みのはずなのにカード/セルが発色しない（灰色に見える）場合**:
  - 典型症状: `used=true` だが `正常0/異常0` となり、背景色の条件（正常>0 / 異常>0）に入らない
  - 原因候補（最優先）: 取り込まれたCSVの`点検結果`（=`inspectionResult`/`rowData['点検結果']`）が **空文字** または「正常/異常」を含まない値になっている
  - 確認手順（最短）:
    - `CsvDashboard.csvFilePath` で最新のraw CSVを特定し、当日レコードの `設備管理番号` と `点検結果` を確認する
    - DB上でも `CsvDashboardRow.rowData->>'点検結果'`（または`inspectionResult`）が空になっていないか確認する
  - 対処: 上流（PowerAutomate / SharePoint / 元Excel等）で`点検結果`を正しい値（例: `正常` / `異常`）で出力する。修正CSVを再取り込みするとサイネージ表示も復旧する

**検証**:
- ローカル: `pnpm test` 成功（`apps/api`: 85 passed / 2 skipped）
- CI:
  - Run `21930870130` 成功（2列表示最適化）
  - Run `21931409637` 成功（フォントサイズ拡大）
  - Run `21968831251` 成功（点検結果セル背景色変更）
- デプロイ:
  - runId `20260212-112355-17139` 成功（2列表示）
  - runId `20260212-114929-25101` 成功（フォント拡大）
  - runId `20260213-092127-19323` 成功（点検結果セル背景色変更、ok=111, changed=4, failed=0）
- 実機: KPI（稼働中49/点検済み25/未点検24）と一覧表示（49件を2列で表示、未点検は終端にソート）が運用意図どおりであることを確認。フォントサイズ拡大により視認性が向上し、レイアウトが崩れないことを確認。点検結果セルの背景色変更により、未使用・異常0・異常1以上の状態が視認しやすくなり、正常に発色することを確認

**関連ファイル**:
- `apps/api/src/services/tools/machine.service.ts`
- `apps/api/src/services/visualization/data-sources/uninspected-machines/uninspected-machines-data-source.ts`
- `apps/api/src/services/visualization/renderers/uninspected-machines/uninspected-machines-renderer.ts`（`resolveInspectionResultCellStyle`関数追加、点検結果列のみ背景色制御）
- `apps/api/src/services/visualization/data-sources/uninspected-machines/__tests__/uninspected-machines-data-source.test.ts`

**解決状況**: ✅ **解決済み**（2026-02-13）
- 2列表示・フォント拡大・点検結果セル背景色変更により、視認性と異常有無の識別性が向上

---

<a id="kb-360-加工機点検状況のkpiをカード配色基準と統一正常異常件数"></a>
### [KB-447] 加工機点検状況のKPIをカード配色基準と統一（正常/異常件数）

**日付**: 2026-04-29

**背景**:
- `inspectedRunningCount` / `uninspectedCount` が **`used`（当日CSV行の有無）**基準だった一方、サイネージカードの青/赤は **`normalCount` / `abnormalCount`** 基準のため、早朝表示でも **KPIとカードが毎日ずれる**ことがあった。
- 画面上のラベルは **「点検済み」「未点検」を据え置き**、意味だけカードと揃える。

**仕様（確定）**:
- **点検済み（KPI）** = `normalCount > 0 || abnormalCount > 0`（カードが青または赤になる条件と一致）。
- **未点検（KPI）** = 上記以外（`未使用`・`正常0/異常0`のグレー相当を含む）。
- **`machines[].used`** は互換のため従来どおり（並び「CSV行あり優先」等）。
- **`GET` 系の未点検一覧**（`findUninspected`）も **KPIの未点検**と同じ条件で抽出し、件数と一覧を一致させる。

**実装**:
- `apps/api/src/services/tools/daily-inspection-kpi.ts` … `isDailyInspectionKpiInspected`
- `apps/api/src/services/tools/machine.service.ts` … `findDailyInspectionSummaries` / `findUninspected`

**検証**:
- `vitest`: `machine.service.test.ts` / `daily-inspection-kpi.test.ts` / `uninspected-machines-data-source.test.ts`（関連スイート）

**本番デプロイ（2026-04-29 追補）**:
- **対象ホスト（最小）**: **`raspberrypi5` のみ**（`--limit raspberrypi5`）。**Pi4/Pi3 個別不要**（可視化 JPEG・`/api/tools/machines/uninspected` は Pi5 `api`）。
- **標準コマンド**: [deployment.md](../guides/deployment.md)・`export RASPI_SERVER_HOST="<Pi5 のユーザー名>@<Pi5 の Tailscale IP>"`・`./scripts/update-all-clients.sh fix/uninspected-kpi-card-alignment infrastructure/ansible/inventory.yml --limit raspberrypi5 --detach --follow`（**`main` 取り込み後は `main` を指定**）。
- **Detach Run ID**（接頭辞 `ansible-update-`）: **`20260429-174518-6203`**（リモート **`*.exit`=`0`**・`PLAY RECAP` **`failed=0` / `unreachable=0`**）。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（所要 **約 148s**・Tailscale）。

**トラブルシューティング（追補）**:
- **Mac 側 `--follow` が `Rebuild/Restart docker compose` 付近で SSH timeout** しても、**デタッチ実行は Pi5 の `nohup` が継続**し得る。完了確認は Pi5 の **`/opt/RaspberryPiSystem_002/logs/deploy/ansible-update-<runId>.exit`**（`0` なら成功）および **`*.status.json`**。

---

### [KB-347] サイネージ可視化の業務日切替（JST 翌9:00・自動表示のみ）

**日付**: 2026-04-16

**背景**:
- 「その日」の集計を **JST 0:00** で切り替えると、早朝に表示すべきは前日分のまま、という現場運用と齟齬が出ることがある。

**仕様（確定）**:
- **自動表示**（可視化データソースで `date` を指定しない／加工機で `findDailyInspectionSummaries` に `date` なし）のときのみ:
  - **JST 0:00〜8:59** の間は、表示ラベルおよび集計窓は **暦日の前日** を業務日とする。
  - **JST 9:00〜** は **暦の当日** を業務日とする。
  - ~~集計窓は半開区間 **`[業務日 JST 09:00, 翌業務日 JST 09:00)`**~~（**2026-04-17 追補**: 下記のとおり **暦日窓 + 前日スナップショット上限**へ変更。旧 9:00〜9:00 窓は早朝のイベントで「前日」表示が崩れるため廃止）。
- **明示的な `date`（YYYY-MM-DD）指定**がある場合は従来どおり **暦日 0:00〜24:00（JST）** の窓（互換維持）。

**追補（2026-04-17・本番反映済み）**:
- **問題**: 業務日ラベルは前日でも、集計が **9:00〜9:00** のままだと **当日 0:00〜9:00 のイベント**が前日カードに混ざる。加工機点検は **点検結果「未使用」** が誤って異常扱いになることがあった。
- **修正**（ブランチ **`feat/signage-snapshot-fix`**・コミット **`e1025de2`**）:
  - **加工機 `findDailyInspectionSummaries`（`date` 未指定）**: `resolveJstSignageBusinessDate` でラベル日を決め、CSV/点検の集計窓は **`resolveTokyoDayRange(そのラベル日)`**（暦日 0:00〜24:00 JST）。
  - **計測機器持出 `today_jst`**: 同じく暦日窓＋**前日ラベル表示中は集計上限を前日 24:00 JST（`snapshotUpperBoundUtc`）**に固定し、当日早朝の持出・返却で前日表示が変わらないようにする。
  - **分類**: 点検結果に **`未使用`** が含まれる場合は **異常に加算しない**（`classifyInspectionResult`）。
- **本番デプロイ**: `raspberrypi5` → `raspberrypi4` → `raspi4-robodrill01` → `raspi4-fjv60-80` → `raspi4-kensaku-stonebase01` → **`raspberrypi3`（最後に単独・プレフライト準拠）**・Detach `20260417-092831-28647` → `20260417-094134-12068` → `20260417-094603-4958` → `20260417-094927-30738` → `20260417-100845-9831` → `20260417-101235-32147`・Phase12 **PASS 43 / WARN 0 / FAIL 0**。
- 画像 API の `Cache-Control` や Web のポーリング間隔は **変更しない**（切替直後は最大数十秒遅れ得る）。

**実装の置き場**:
- 共通: `apps/api/src/services/visualization/data-sources/_shared/data-source-utils.ts`（`resolveJstSignageBusinessDate`, `resolveJstBusinessDayRange9am`）
- 加工機: `apps/api/src/services/tools/machine.service.ts`（`findDailyInspectionSummaries`）
- 計測機器持出可視化: `apps/api/src/services/visualization/data-sources/measuring-instrument-loan-inspection/measuring-instrument-loan-inspection-data-source.ts`

**追補（2026-04-21・計測機器点検可視化の一覧ラベル形式）**:
- **仕様**: レンダラー `measuring_instrument_loan_inspection` の表「計測機器名称一覧」は列名据え置きで、各項目を **`名称 (管理番号)`**（例: `デジタルノギス (AG1001)`）とする。純関数は `formatLoanInspectionInstrumentLabel`（`format-loan-inspection-instrument-label.ts`）。管理番号が空（空白のみ含む）のときは **名称のみ**。
- **デプロイ**: **`raspberrypi5` のみ**で十分（API コンテナに変更が入るため）。キオスク Pi4・サイネージ Pi3 は **本機能手当てでは必須ではない**（画像は Pi5 API が生成）。
- **本番**: ブランチ **`feat/measuring-instrument-inspection-display-label`**・代表 **`1c3d5e9b`**・Detach **`20260421-143351-15107`**・Phase12 **PASS 43 / WARN 0 / FAIL 0**。
- **トラブルシュート**: 表示文字が長くなり、JPEG カード内で **省略記号が早く出る**場合は、解像度・フォント・トークン分割の調整を別タスクで検討。

**追補（2026-04-21・計測機器点検可視化と取消済み `Loan`）**:
- **仕様**: `measuring_instrument_loan_inspection` の集計で、NFC ミラーされた `MeasuringInstrumentLoanEvent.raw.loanId` が **`Loan.id` かつ `Loan.cancelledAt` あり**のとき、その `持ち出し` は **返却イベントが無くても**「貸出中」に含めない（`loadCancelledLoanIdSet`・`extractLoanIdFromEventRaw`）。
- **Gmail CSV**: `loanId` が無い行は **`返却` イベントの取り込み**で管理番号ペアを従来どおり解消（変更なし）。
- **本番**: ブランチ **`feat/measuring-instrument-inspection-exclude-cancelled-loans`**・代表 **`41c981b3`**・**`raspberrypi5` のみ**・Detach **`20260421-175831-4238`**・Phase12 **PASS 43 / WARN 0 / FAIL 0**（約 **134s**）。
- **トラブルシュート**: 取消後も一覧に残る場合は **`raw.loanId` 欠落**（古いイベント・CSV のみ）を疑う。キオスク **`Loan.cancel`** は **`MeasuringInstrumentLoanEvent` に `返却` を書かない**ため、本追補まで NFC 紐付き取消が点検可視化に残り得た。

**追補（2026-04-22・計測機器点検可視化 カード密度・表示順）**:
- **仕様**: レンダラー `measuring_instrument_loan_inspection` で画像上の表題行を **1行（タイトル＋日付）**に統合し、カード本体の描画高を拡大。行の並びは `sortRowsForDisplay`（`row-priority.ts`）：**貸出中がありを上**、同帯は **貸出件数の降順**、同数は **従業員氏名の昇順**。グリッドは **4列固定**、カード高は内容に応じて **可変**（`card-layout.ts`）。1ページ（想定 1080p キャンバス）に収まらない場合は **警告テキスト**を同画像内に描画。機名トークンは `instrument-name-text.ts`（長い名称の折り返しと省略）で整形。
- **本番**: ブランチ **`feat/mi-inspection-card-density-optimization`**・代表 **`7bbf1077`**・**`raspberrypi5` のみ**・Detach **`20260422-113105-23315`**・Phase12 **PASS 43 / WARN 0 / FAIL 0**（約 **25s**）。
- **トラブルシュート**: 行数が多いと **1画面に収まらない**のは想定内（警告で明示）。Pi4 キオスク・**Pi3 サイネージ**への追加デプロイは **本変更の必須条件ではない**（JPEG は Pi5 API が生成。Pi3 は **リソース僅少のため専用手順**があり、**今回の API のみ差分では対象外**とした）。

**追補（2026-04-23・計測機器点検可視化 カード本文・`計測機器明細`）**:
- **仕様**: `MeasuringInstrumentLoanInspectionDataSource` は **`計測機器明細`** 列（JSON 配列。空・無効エントリは **除外**）を出す。`row-instrument-entries.ts` は **JSON 優先**、無い場合は **`計測機器名称一覧`** の従来トークン。`layout-mi-instrument-body.ts` で **貸出中**は **管理番号 1 行目→名称 2 行目**、**行間をベース比 1.5 倍**（返却行は 1 行・将来のグレーアウト等は型分岐で拡張可能）。`measuring-instrument-loan-inspection-renderer.ts` は **行ごと**に `font` / `fill`。
- **本番**: ブランチ **`feature/mi-inspection-signage-body-typography`**・代表 **`6a6b190b`**・**`raspberrypi5` のみ**（**Pi3 は対象外**）・Detach **`20260423-184152-15152`**・Phase12 **PASS 43 / WARN 0 / FAIL 0**（約 **78s**）。
- **知見**: `apps/api` 変更のため **Docker 再ビルド**。デプロイ前の **未追跡ファイル**は [KB-200](./infrastructure/ansible-deployment.md#kb-200-デプロイ標準手順のfail-fastチェック追加とデタッチ実行ログ追尾機能) どおり **fail-fast** し得る。
- **トラブルシュート**: Pi4 キオスク・Pi3 サイネージへの追加デプロイは **本差分の必須条件ではない**（前項「カード密度」と同趣旨）。Pi3 だけ当てる場合は **専用節**（[deployment.md の Pi3 節](../archive/deployments/legacy-operator-guide-through-2026-07.md#ラズパイ3サイネージの更新)）に従い **`--limit raspberrypi3` 単体**。

**追補（2026-04-23・計測機器点検可視化 返却グレーアウト・`返却件数` 列）**:
- **仕様**: 業務日窓と `snapshotUpperBoundUtc` 内の **持出し**について、**従業員（borrower 正規化名）×管理番号** ごとに **最新の1件**（`eventAt` 降順で先に現れる＝最も遅い持出し）の状態を採用。最新持出しが **返却時刻以降に閉じている**（`最新返却 >= 持出し eventAt`）場合、当該機器は **返却**として扱い、`計測機器明細` JSON に **`kind: "returned"`**、カード本文は **1 行**・`tone: muted`（`measuring-instrument-loan-inspection-renderer` の `resolveBodyFill`）。**貸出中**は従来どおり 2 行（管理番号→名称、1.5 倍）が先。本文行の整列は **`row-instrument-entries` の `normalizeEntryOrder`（active 前・returned 後）**。
- **列**: **`貸出中計測機器数`** = 未返却のみ。 **`返却件数`** = 上記定義の返却済み件数。`計測機器名称一覧` は活貸＋返却のラベル列挙。カード右上ラベルは **「貸出中 {n} ・ 返却 {m}」**。
- **拡張**: `mi-instrument-presentation.ts` に **kind → 本文フォント倍率** を集約（`layout-mi-instrument-body` は参照）。将来の別状態は `PRESENTATION_BY_KIND` へ行を足す方針。
- **本番反映**: ブランチ **`feature/mi-inspection-returned-grayout`**・代表 **`68b6a03b`** を **`raspberrypi5` のみ**へデプロイ。Detach **`20260423-194726-14100`**・**`PLAY RECAP failed=0` / `unreachable=0`**・`./scripts/deploy/verify-phase12-real.sh` **PASS 43 / WARN 0 / FAIL 0**（約 **103s**）。
- **知見**: 今回の差分は **Pi5 API が生成する JPEG** に閉じるため、**Pi4 / Pi3 の追加デプロイは必須ではない**。Pi5 `/api/system/health` はデプロイ直後に **memory high** で `degraded` を返し得るが、**`database: ok`** と Phase12 合格を併せて判断する。
- **トラブルシュート**: Pi5 のデプロイ前チェックで **`apps/api/src` の root 所有ファイル**が残っていると Git 同期で詰まり得る。標準手順どおり **`sudo chown -R <Pi5 のユーザー名>:<Pi5 のユーザー名> /opt/RaspberryPiSystem_002/apps/api/src`** を先に実行してから `update-all-clients.sh ... --limit raspberrypi5 --detach --follow` を流す。

**追補（2026-04-24・計測機器点検可視化 T4 帯 混色比の単一化）**:
- **仕様**: 貸出ありカード帯（T4）は **`color-mix(in srgb, status-warning 22%, status-info-container)`** 相当。SVG では `mixHex` で同じ比を使う。混色比は **`MI_LOAN_ACTIVE_BAND_WARNING_MIX`**（`mi-instrument-card-metrics.ts`）に集約し、palette・`design-preview`・テストで共有する（比率変更は 1 箇所の更新で追随）。
- **本番反映**: ブランチ **`main`**・代表 **`85936fbe`** を **`raspberrypi5` のみ**へデプロイ。**Detach `20260424-124333-16207`**・**`failed=0` / `unreachable=0`**・`./scripts/deploy/verify-phase12-real.sh` **PASS 43 / WARN 0 / FAIL 0**（約 **143s**）。
- **知見**: Pi4 / Pi3 の追加デプロイは **本差分の必須条件ではない**（JPEG は Pi5 API）。`design-preview` のテンプレ内コメントは **バッククォート付き識別子**に注意（ESLint パースエラー回避）。

**検証**:
- `apps/api` Vitest: `data-source-jst-business-day.test.ts`, `machine.service.test.ts`, `measuring-instrument-loan-inspection-data-source.test.ts` ほか

**本番反映（2026-04-16）**:
- ブランチ **`feat/signage-business-day-cutover-9am`**・実装コミット **`08d32806`**（以降 `main` マージで追随）。
- **デプロイ**: `raspberrypi5` → `raspberrypi4` → `raspi4-robodrill01` → `raspi4-fjv60-80` → `raspi4-kensaku-stonebase01` を **`--limit` 1 台ずつ**・**`--detach --follow`**・**Pi3 は対象外**（Pi5 API で可視化データを生成するためサーバー側反映が必須）。
- **Detach Run ID**（ログ接頭辞 `ansible-update-`）: `20260416-184654-21455` → `20260416-185919-27958` → `20260416-190415-11118` → `20260416-190813-13486` → `20260416-191625-26120`、各 **`failed=0` / `unreachable=0`**。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **59s**）。
- **トラブルシュート**: 直列実行でも、**前ホストのデプロイが Mac 側で完全終了する前**に次を起動すると **`logs/.update-all-clients.local.lock`** で `Another update-all-clients.sh process is already running`（exit 3）→ **前ジョブの終了を待つ**か、シェルで **`cmd1 && cmd2 && …`** と連鎖する。運用記録は [deployment.md](../guides/deployment.md) 冒頭（2026-04-16）。

**解決状況**: ✅ **実装済み**・✅ **本番反映済み**（2026-04-23・Pi5 単体デプロイ完了）

---

### [KB-355] 加工機パレット可視化（キオスク・管理・可視化ボード・2026-04-22）

**日付**: 2026-04-22

**概要**:
- キオスクで加工機別のパレット載せ／おろし等を記録し、管理コンソールで機種イラスト（`PalletMachineIllustration`）を差し替え、サイネージの可視化プリセットではデータソース `pallet_visualization_board` とレンダラー `pallet_board` で同じ契約を表示する。

**本番デプロイ**:
- ブランチ **`feat/pallet-visualization`**・代表 **`8ea52d09`**。
- **順序**: `raspberrypi5` → `raspberrypi4` → `raspi4-robodrill01` → `raspi4-fjv60-80` → `raspi4-kensaku-stonebase01` → **`raspberrypi3`**（各 **`--limit` 単体**・**`--detach --follow`**・Pi3 は **他ホストと並列に起動しない**）。
- **Detach Run ID**（接頭辞 `ansible-update-`）: `20260422-135405-32716` → `20260422-140303-10184` → `20260422-140726-29698` → `20260422-141044-15315` → `20260422-141446-12382` → `20260422-141809-5836`。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**。
- **HTTP スモーク**: `GET https://<Pi5 の Tailscale IP>/kiosk/pallet-visualization`・`…/admin/pallet-machine-illustrations` → **各 200**（認証前でも SPA エントリとして 200 になる構成）。

**追補デプロイ（2026-04-22・UI/配信/ウェッジ）**:
- ブランチ **`feat/pallet-visualization-ui-fixes`**・代表 **`d3c2f7b5`**（イラスト **公開 GET**・キオスク **左独立スクロール**・**パレット番号視認性**・**キーボードウェッジ**・API/Web 回帰テスト）。
- **順序**: 上記と同じ **6 台直列**（Pi3 は **`--limit raspberrypi3` のみ**・[deployment.md の Pi3 節](../archive/deployments/legacy-operator-guide-through-2026-07.md#ラズパイ3サイネージの更新)）。
- **Detach Run ID**: `20260422-150051-25397` → `20260422-152055-3569` → `20260422-152512-6215` → `20260422-152824-13591` → `20260422-153204-7953` → `20260422-153534-30166`。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **30s**）。

**追補（2026-04-22・沉浸式レイアウト・左 aside スクロール）**:
- ブランチ **`fix/pallet-visualization-immersive-scroll`**・ポリシー **`33d4092f`**・Playwright E2E **`019bc752`**（`e2e/pallet-viz-aside-scroll.spec.ts`）。
- **本番**: **`raspberrypi5` のみ**（キオスク SPA は Pi5 `web` 配信のため）・**Detach Run ID**: **`20260422-161223-27548`**（**`failed=0` / `unreachable=0` / exit `0`**）。**Pi4 個別デプロイ**: 不要（Pi5 更新でキオスクが新バンドルを取得）。
- **根因**: `/kiosk/pallet-visualization` が **`usesKioskImmersiveLayout` allowlist** に無く、非沉浸式 `KioskLayout` のまま **左ペインの独立 `overflow-y` が効かず**、ウィンドウ全体が縦スクロールしていた。
- **対策**: `kioskImmersiveLayoutPolicy.ts` に **`/kiosk/pallet-visualization` プレフィックス**を追加（**`kioskImmersiveLayoutPolicy.test.ts` 必須**）。**関連**: [KB-311](./KB-311-kiosk-immersive-header-allowlist.md)。

**追補（2026-04-22・キオスク パレット可視化 UI コンポーネント分割）**:
- ブランチ **`feat/kiosk-pallet-visualization-ui`**・代表 **`029ecc16`**（`KioskPalletVisualizationPage` を `pallet-visualization/*` feature module へ分割し、a11y 周辺を整理）。
- **本番**: **Pi5 → Pi4 x4 → Pi3** の順次反映（各 `--limit` 単体・Pi3 は最後に `raspberrypi3` のみ）。**Detach Run ID**（接頭辞 `ansible-update-`）: `20260422-172813-2568` → `20260422-173734-20394` → `20260422-174658-25070` → `20260422-175728-9680` → `20260422-180809-22370` → `20260422-181644-9337`。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（最終一巡 約 **148s**）。
- **関連**: `/kiosk/pallet-visualization` の沉浸式 allowlist は [KB-311](./KB-311-kiosk-immersive-header-allowlist.md) も参照。

**追補（2026-04-22・`pallet-machine-illustrations` ストレージ永続化 / Pi5 `api`）**:
- ブランチ **`fix/pallet-machine-illustrations-volume`**・代表 **`937684fd`**（compose bind + Ansible ホスト `0755` ディレクトリ + Mac override）。
- **本番**: **`raspberrypi5` のみ**・`export RASPI_SERVER_HOST="<Pi5 のユーザー名>@<Pi5 の Tailscale IP>"`・`./scripts/update-all-clients.sh fix/pallet-machine-illustrations-volume infrastructure/ansible/inventory.yml --limit raspberrypi5 --detach --follow`。**Detach Run ID**（接頭辞 `ansible-update-`）: **`20260422-185725-32599`**（**`failed=0` / `unreachable=0` / exit `0`**）。
- **根因**: `api` コンテナ内の `…/pallet-machine-illustrations` に **host bind 無し**で書いていたため、`Rebuild/Restart docker compose services` 相当の再作成で **実ファイルが消えた**（DB 参照は残る）→ デプロイのたびに **404**。
- **対策**: `docker-compose.server.yml` の `pallet-machine-illustrations-storage`（`type: none` + `device: /opt/RaspberryPiSystem_002/storage/pallet-machine-illustrations`）を `api` に付与。ローカル Mac は `docker-compose.mac-local.override.yml` で同パスをプロジェクト下に bind。計測機器ジャンル画像（[KB-343](./infrastructure/ansible-deployment.md#kb-343-measuring-instrument-genre-image-persistence)）と同系。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（本記録時 **約 74s**）。

**追補（2026-04-22・持出左ペイン パレット併設・Web のみ・Pi3 除外）**:
- ブランチ **`feat/kiosk-borrow-left-pane-pallet-embed`**・代表 **`d189a971`**（`PalletVizEmbeddedPanel`・`usePalletVisualizationController`・`KioskBorrowPage` / `KioskPhotoBorrowPage` 左列・`PalletVizActionRow` の **`canClearPallet`**）。
- **順序**: **`raspberrypi5` → `raspberrypi4` → `raspi4-robodrill01` → `raspi4-fjv60-80` → `raspi4-kensaku-stonebase01`**（各 **`--limit` 単体**・**`--detach --follow`**）。**Pi3**: 今回 **未デプロイ**（`/kiosk/tag`・`/kiosk/photo` は Pi4 キオスク向け）。
- **Detach Run ID**（接頭辞 `ansible-update-`）: `20260422-195055-26766` → `20260422-195523-3733` → `20260422-200022-22643` → `20260422-200451-21847` → `20260422-201046-31258`。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **65s**）。
- **HTTP スモーク**: `GET https://<Pi5 の Tailscale IP>/kiosk/tag`・`…/kiosk/photo`・`…/kiosk/pallet-visualization` → **各 200**。
- **仕様**: 専用ページ `/kiosk/pallet-visualization` は据え置き。タグ持出・写真持出の **左ペイン余白**に **同一 API 契約**のパレット操作 UI を埋め込み（番号選択・**追加/上書/選択削除/全削除**（`copy.ts`）・スキャン部品一覧・ローカルストレージの選択機種 CD 共有）。狭い列向け **`PalletVizPalletNumberGrid` variant `compact`**。操作行の 1 行レイアウト・暗背景視認性は下記「操作行 UX」追補。
- **トラブルシュート**: 多段デプロイの **ローカルロック**（exit 3）は [deployment.md の運用メモ](../guides/deployment.md) どおり **前ジョブ完了待ち**。

**追補（2026-04-22・持出左ペイン パレット操作行 UX・Web のみ・Pi3 除外）**:
- ブランチ **`feat/kiosk-pallet-embed-action-row-layout`**・代表 **`825a2f8d`**（`PalletVizActionRow`・`density`・`Button` **`ghostOnDark`**・`copy.ts`・`PalletVizEmbeddedPanel` イラスト高さ・[design preview](../design-previews/kiosk-borrow-left-pallet-embed-preview.html)）。
- **順序**: **`raspberrypi5` → `raspberrypi4` → `raspi4-robodrill01` → `raspi4-fjv60-80` → `raspi4-kensaku-stonebase01`**（各 **`--limit` 単体**・**`--detach --follow`**）。**Detach Run ID**（接頭辞 `ansible-update-`）: `20260422-212321-19726` → `20260422-212908-2306` → `20260422-213420-32381` → `20260422-213836-18696` → `20260422-214244-25414`。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **111s**）。**HTTP スモーク**: `GET https://<Pi5 の Tailscale IP>/kiosk/tag`・`…/kiosk/photo`・`…/kiosk/pallet-visualization` → **各 200**。
- **仕様**: `palletVizCopy.actions` で **追加/上書/選択削除/全削除**。`PalletVizActionRow` に **`density?: 'default' | 'compact'`**（**`PalletVizEmbeddedPanel` のみ `compact`**・4 列 1 行・`min-h-10`・`truncate`）。3・4 番は **`variant="ghostOnDark"`**（暗背景で `ghost` が **`!text-slate-900`** のため見えない問題の回避）、全削除は **赤系**の上書き `className`。埋め込みイラストは **`h-32`**。専用 `/kiosk/pallet-visualization` は `density` 省略（default）で **後段ボタンの視認性修正のみ共有**。
- **知見**: **Pi5 のみ** `Rebuild/Restart docker compose services`（**`web` 再ビルド**）。
- **トラブルシュート**: 操作行が暗パネル上で読めないときは **`ghost` のままになっていないか**確認（→ **`ghostOnDark`**）。**直列デプロイ**で **前 `--detach --follow` 未完了**に次を起動すると **Mac ローカルロック** exit 3。

**追補（2026-04-23・Pi4 `barcode-agent`・CDC ACM シリアル・本番 Pi5→StoneBase01）**:
- ブランチ **`feat/pallet-serial-barcode-agent`**・実装代表 **`9aa12436`** + **`Dockerfile.api` `lxml` 明示** **`53fcc704`**（Trivy **`CVE-2026-41066`** 回避）。
- **順序**: **`raspberrypi5` → `raspi4-kensaku-stonebase01`**（各 **`--limit` 単体**・**`--detach --follow`**）。**Detach Run ID**（接頭辞 `ansible-update-`）: **`20260423-091833-30823`** → **`20260423-093852-25734`**。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **29s**）。
- **仕様**: USB リーダーが **HID キーボードではなく CDC ACM**（例: `/dev/ttyACM0`）のとき、既存 **`useKeyboardWedgeScan` だけではスキャンを拾えない**。Pi4 常駐 **`clients/barcode-agent`**（FastAPI・`GET /api/agent/status`・`WebSocket /stream`・ペイロード **`{ type: 'barcodeScan', text, eventId?, timestamp? }`**）を **`docker-compose.client.yml` の `profiles: [barcode]`** で起動し、キオスク Firefox は **`useSerialBarcodeStream`**（既定 **`VITE_BARCODE_AGENT_WS_URL=ws://localhost:7072/stream`**）で **`usePalletVisualizationController` の `applyBarcode` に合流**（カメラモーダル・送信中と同じ **`barcodeInputActive`** で **HID と併用可**）。
- **Ansible / inventory**: **`barcode_agent_enabled`**・**`barcode_agent_serial_device`**・**`barcode_agent_serial_baud`**・**`barcode_agent_rest_port`**。本記録時点では **`raspi4-kensaku-stonebase01` のみ** `barcode_agent_enabled: true`。
- **トラブルシュート**: デバイスパス・ボーレート・コンテナ未起動は Pi4 で **`docker compose -f infrastructure/docker/docker-compose.client.yml --profile barcode ps`** と **`curl -s http://127.0.0.1:7072/api/agent/status`**。Ansible は **`up -d --build barcode-agent`** でイメージ更新。**`eventId`** はフロントの **sessionStorage 去重**と併用。

**追補（2026-04-24・配膳スマホ パレット可視化 カード単体スクロール・Web のみ・Pi5 のみ）**:
- ブランチ **`feat/mobile-pallet-viz-scroll-layout`**・代表 **`c6a7e655`**（レイアウト）+ **`b292a5db`**（E2E: `e2e/mobile-pallet-viz-scroll-investigation.spec.ts` の CDP タッチはカード上のみ等）。
- **本番デプロイ（実績）**: **`raspberrypi5` のみ**・`export RASPI_SERVER_HOST="<Pi5 のユーザー名>@<Pi5 の Tailscale IP>"`・`./scripts/update-all-clients.sh feat/mobile-pallet-viz-scroll-layout infrastructure/ansible/inventory.yml --limit raspberrypi5 --detach --follow`。**Detach Run ID**（`ansible-update-`）: **`20260424-093828-22068`**（**`failed=0` / `unreachable=0` / exit `0`**）。**Pi3 不要**（本画面は Pi5 `web` の `/kiosk/...`）。
- **仕様**: テンキー・操作行 **固定**・部品カード **`PalletVizItemList` ルートのみ**縦スクロール（flex 親を `flex flex-col min-h-0 flex-1` で接続）。**API/DB 変更なし**。モバイルで **誤ったスクロール伝播**を抑えるため **`touch-action: pan-y`**・親チェーンの **`wheel` / `touchmove`（`passive: false`）** を併用（[KB-339 §V25](./KB-339-mobile-placement-barcode-survey.md#v25-mobile-pallet-viz-card-only-scroll-2026-04-24)）。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **61s**）。**HTTP スモーク**: `GET https://<Pi5 の Tailscale IP>/kiosk/mobile-placement/pallet-viz` → **200**（`curl -k`）。**手動**: カード複数で **一覧だけ**フリックスクロール。
- **到達性**: 実行環境によっては Pi5 **SSH タイムアウト**の例あり→ **Tailscale 到達可な端末**でデプロイ（[deployment.md](../guides/deployment.md) §2026-04-24）。
- **ナレッジ**: [KB-339 §V25](./KB-339-mobile-placement-barcode-survey.md#v25-mobile-pallet-viz-card-only-scroll-2026-04-24）。

**追補（2026-04-25・部品カード UI・Web のみ・Pi5 のみ）**:
- ブランチ **`feat/pallet-viz-item-card-solid-local`**・代表 **`c986162c`**（`PalletVizItemCard`・`palletVizItemCardTokens`・`palletVizListItem`・`palletVizItemCardFormatters`・`PalletVizItemList` 薄化・**外寸非表示**）。
- **本番**: **`raspberrypi5` のみ**・`export RASPI_SERVER_HOST="<Pi5 のユーザー名>@<Pi5 の Tailscale IP>"`・`./scripts/update-all-clients.sh feat/pallet-viz-item-card-solid-local infrastructure/ansible/inventory.yml --limit raspberrypi5 --detach --follow`。**Detach Run ID**（`ansible-update-`）: **`20260425-094225-8483`**（**`failed=0` / `unreachable=0` / exit `0`**）。
- **仕様**: 専用 `/kiosk/pallet-visualization`・配膳スマホ `/kiosk/mobile-placement/pallet-viz`・**持出左ペイン**（`PalletVizEmbeddedPanel`）の **`PalletVizItemList`** が同カード。静的プレビュー整合は [pallet-viz-card-layout-preview.html](../design-previews/pallet-viz-card-layout-preview.html)。**`outsideDimensionsDisplay`** は **表示しない**（データは温存）。機種名が無いとき行1 中央は **空**（[KB-339 §V27](./KB-339-mobile-placement-barcode-survey.md#v27-pallet-viz-item-card-ui-2026-04-25)）。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **134s**）。
- **トラブルシュート**: 未追跡 `docs/design-previews/...` で **デプロイ fail-fast**（[KB-200](./infrastructure/ansible-deployment.md#kb-200-デプロイ標準手順のfail-fastチェック追加とデタッチ実行ログ追尾機能)）→ **commit** か **`git stash push -u`**。見た目が古い → **スーパーリロード**。

**追補（2026-04-28・パレット可視化ボード サイネJPEG ティール系レイアウト·API のみ·Pi5 のみ）**:
- ブランチ **`feature/pallet-board-teal-svg-v2`**・代表 **`354f927a`**（`pallet-board-appearance.ts`・`pallet-board-single-layout.ts`・`pallet-board-multi-layout.ts`・**`secondaryItem`** と **`pallet-visualization-board-data-source`** の **`displayOrder` ソート後 2件**）。
- **本番**: **`raspberrypi5` のみ**・Detach **`ansible-update-20260428-093626-27554`**（**`failed=0` / `unreachable=0` / exit `0`**）・標準コマンドは [deployment.md（2026-04-28・ティールJPEG）](../guides/deployment.md) 項。
- **仕様**: ティール配色の **表面/サイドバー/枠線**。スロットは **空（破線・プレースホルダ）**／**単品**／**2品横並び**（中央 **破線縦分割**・本記録時点の **ティール初版**）。**追補（同梱 `feature/pallet-board-signage-density-v3`）** では **サイネJPEGの2品表現を縦2段＋横破線**へ置換（下記 **v3 追補**）。既定 **列数 4**（`PALLET_SIGNAGE_GRID_COLS`）。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**。**手動**: 管理 **`/admin/signage/preview`** で **パレット可視化** JPEG のレイアウト確認。
- **トラブルシュート**: 二品が出ない → 当該パレットの **`items`** が **複数なく**、または **`displayOrder`** で先頭のみ、の可能性（データ側）。JPEG が古い → 端末 **キャッシュ/ポーリング**（`modules/signage/README.md`）。

**追補（2026-04-28・パレット可視化ボード サイネJPEG v3（プレビュー準拠密着）·API のみ·Pi5 のみ）**:
- ブランチ **`feature/pallet-board-signage-density-v3`**・代表 **`4b325c01`**（`renderDenseItemBlock`・**縦デュアル＋横破線**・`metaPlainTeal` / `metaSeparatorMuted`・`visualization.types`・Vitest）＋ **`7e300e74`**（静プレビュー [`pallet-board-teal-dual-vertical-preview.html`](../design-previews/pallet-board-teal-dual-vertical-preview.html)）。
- **本番**: **`raspberrypi5` のみ**・Detach **`ansible-update-20260428-103644-15464`**（**`failed=0` / `unreachable=0` / exit `0`**・所要約 **539s**）・標準コマンドは [deployment.md 補足（v3）](../guides/deployment.md) 冒頭項。
- **仕様（サイネJPEG）**: **FHIN と品名を同一行**（右 `text-anchor="end"`）・**メタ一行**（製番プレーン・着手日バッジ・個数プレーン）。**2品**は **横2カラムではなく縦段**（キオスク `PalletViz*` のカードUIとは **別レンダラ**）。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **31s**）。**手動**: 管理 **`/admin/signage/preview`**。
- **知見（テスト）**: 旧 **「末尾4 `<text x=` 同一」** は同一行のため不適切 → **構造ベース**へ（`pallet-board-single-layout.test.ts`）。
- **トラブルシュート**: 未コミット/未追跡で **`update-all-clients.sh` fail-fast**（[KB-200](./infrastructure/ansible-deployment.md#kb-200-デプロイ標準手順のfail-fastチェック追加とデタッチ実行ログ追尾機能)）。

**追補（2026-04-28・パレット可視化サイネJPEG v3 追随修正·`287c959e`/`main`·API のみ·Pi5 のみ）**:
- **本番**: **`raspberrypi5` のみ**・Detach **`ansible-update-20260428-114616-12424`**（**`failed=0` / `unreachable=0` / exit `0`**・所要約 **564s**）。**標準**: [deployment.md 補足（287c959e）](../guides/deployment.md) と同じ **`update-all-clients.sh main … --limit raspberrypi5`**。
- **仕様差分**: 機種名ヒント行のロジック整理。**`ellipsizeDenseHintLine`** は **`ellipsizeToMaxChars` の結果のみ採用**（二重省略記号の回避）。デュアル帯 **`renderOccupiedDual`** は **`slotTypo(innerH)` と `splitY`** を単一算出に統一（水平破線の Y に参照欠落しないようにする）。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **28s**）。
- **知見**: v3 機能本体は先行デプロイ済み。**`main`** に追随修正が入ったあとでも、JPEG は Pi5 **`api`** のため **追加で Pi5 へ `main` をデプロイ**して初めて本番に反映される。

**追補（2026-04-28・サイネJPEG 静的プレビュー整合・`feat/pallet-board-signage-preview-parity`·`158ae8fe`·API のみ·Pi5 のみ）**:
- **本番**: **`raspberrypi5` のみ**・Detach **`ansible-update-20260428-125721-24544`**（**`failed=0` / `unreachable=0` / exit `0`**・所要約 **620s**）・標準コマンドは [deployment.md 補足（preview parity）](../guides/deployment.md) 項。**PR**: [#208](https://github.com/denkoushi/RaspberryPiSystem_002/pull/208)。
- **仕様**: **`DENSE_FHINC_FHINMEI_FONT_PX`**（FHIN／品名行 **14px**）・**デュアル帯仕切り** **`DUAL_STRIP_SEP_STROKE_WIDTH` / `5 4` / `stroke-linecap`**。静的プレビュー HTML と **並べて確認**すると差分が追いやすい。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **27s**）。
- **トラブルシュート**: メタ製番とヒント機種は別行のため、**サイズのみ**変更してもレイアウト破綻しにくいが、**JPEG が古い**ときはキャッシュ再起動または更新間隔（[modules/signage/README.md](../modules/signage/README.md)）。

**追補（2026-04-25・パレット可視化ボード サイネージ JPEG レンダラー・API のみ・Pi5 のみ）**:
- ブランチ **`feat/pallet-board-jpeg-illustration-and-text-clip`**・代表 **`d01eb79c`**（`PalletBoardRenderer`・`pallet-board-single-layout.ts`・`pallet-board-illustration-data-uri.ts`・`pallet-card-thumbnail-data-uri.ts`・`pallet-board-svg-text.ts`・`apps/api` `build` の **assets コピー**）。
- **本番**: **`raspberrypi5` のみ**・`export RASPI_SERVER_HOST="<Pi5 のユーザー名>@<Pi5 の Tailscale IP>"`・`./scripts/update-all-clients.sh feat/pallet-board-jpeg-illustration-and-text-clip infrastructure/ansible/inventory.yml --limit raspberrypi5 --detach --follow`。**Detach Run ID**（`ansible-update-`）: **`20260425-121049-5082`**（**`failed=0` / `unreachable=0` / exit `0`**）。**Pi3 不要**（`current-image` は Pi5 API の JPEG を取得するだけ・[deployment.md 冒頭](../guides/deployment.md) 同補足）。
- **仕様**: シングルマシン領域で、**左ペイン**は `illustrationUrl` 解決成功時 **`<image>`**（`preserveAspectRatio="xMidYMid meet"`）・未登録/失敗時は従来の **「機械イラスト」** テキスト。各スロット左は **同梱 PNG**（`assets/pallet-card-thumbnail.png`）を data URI 化して表示、**読み込み失敗**時は **線画 `palletBoardFixtureInnerSvg`**。全スロット **`clipPath`** 内にカード地・サムネ・**`<text>`** を収め、長文は **概算文字数＋`…`**（`pallet-board-svg-text.ts`）。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（本セッション **約 58s**）。**手動目視（残）**: 管理 **`/admin/signage/preview`** で当該スケジュールの **1 台専用レイアウト**（パレット可視化）を確認（イラスト・サムネ・長い FHIN/機種名の省略）。
- **トラブルシュート**: 左イラストが常にプレースホルダのまま → `illustrationUrl` 欠如、または `readIllustration` 失敗（**未マウント再作成で実ファイル喪失**した場合は **再アップロード**（上記 **「追補（2026-04-22・`pallet-machine-illustrations` ストレージ永続化 / Pi5 `api`）」**）と同系）。**固定サムネが出ない** → `getPalletCardThumbnailDataUri()` が **`dist/.../pallet-board/assets` を解決**できていない（`build` の **assets コピー**要確認）。隣と文字が重なる → **本変更前**の SVG を疑い、**`d01eb79c` 以降の `api` イメージ**か確認。

**追補（2026-04-25・パレット可視化ボード スロット幾何・下段4明細 全幅・API のみ・Pi5 のみ）**:
- ブランチ **`feat/pallet-board-slot-geometry-and-fullwidth-details`**・代表 **`b67476da`**（`computePalletSlotCardLayout`・`pallet-board-slot-card-layout.ts`・`pallet-board-single-layout.ts`・Vitest）。
- **本番**: **`raspberrypi5` のみ**・`export RASPI_SERVER_HOST="<Pi5 のユーザー名>@<Pi5 の Tailscale IP>"`・`./scripts/update-all-clients.sh feat/pallet-board-slot-geometry-and-fullwidth-details infrastructure/ansible/inventory.yml --limit raspberrypi5 --detach --follow`。**Detach Run ID**（`ansible-update-`）: **`20260425-133302-18334`**（**`failed=0` / `unreachable=0` / exit `0`**）。**Pi3 不要**（JPEG は Pi5 `api`）。
- **仕様**: カード内の **機種1行**は従来どおり右ペイン基準の `bodyX`／`machineBaselineY`。**下段4明細**（製番・品番・品名・着手日）は **`fullWidthX`** 起点で **カード内全幅**に配置し、長文は **`maxFullWidthChars` 相当の `ellipsize`**。幾何は **`pallet-board-slot-card-layout.ts`** に集約し、`renderSlot` は純粋関数の出力を `<text>` に流し込むだけに薄い。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **59s**）。**手動目視（推奨）**: 管理 **`/admin/signage/preview`** で **パレット可視化**・1台専用レイアウトの **下段4行の左揃え全幅**。
- **知見（テスト）**: フィクスチャ SVG に **ネストした `</g>`** があるため、スロット全体を `<g>…</g>` で切り出すと **先に誤マッチ**し得る。下段4行の **`x` 位置の回帰**は **出力 SVG 末尾4つの `<text x="…">`** で検証（単一1スロット想定。`pallet-board-single-layout.test.ts`）。
- **トラブルシュート**: デプロイ前 **未追跡ファイル**は [KB-200](./infrastructure/ansible-deployment.md#kb-200-デプロイ標準手順のfail-fastチェック追加とデタッチ実行ログ追尾機能) どおり **commit** か **`git stash push -u`**。

**追補（2026-04-23・スマホ配膳 パレット可視化・機種別 `palletCount`・Pi5→Pi4×4→Pi3）**:
- ブランチ **`feat/mobile-pallet-viz-machine-pallet-count`**・代表 **`17c39259`**（Prisma `PalletMachineIllustration.palletCount`・`PATCH /api/tools/pallet-visualization/machines/:machineCd/pallet-count`・`KioskMobilePalletVisualizationPage`・`pallet-board-renderer` 可変段数 等）。
- **順序**: **`raspberrypi5` → `raspberrypi4` → `raspi4-robodrill01` → `raspi4-fjv60-80` → `raspi4-kensaku-stonebase01` → `raspberrypi3`**（各 **`--limit` 単体**・**`--detach --follow`**）。**Detach Run ID**（接頭辞 `ansible-update-`）: **`20260423-113519-6942`** → **`20260423-114540-21117`** → **`20260423-115005-11668`** → **`20260423-115332-29019`** → **`20260423-115720-25646`** → **`20260423-120114-31885`**。Pi3 初回は post_tasks の **`Start signage services after lightdm restore`** で **`signage-lite-update.timer`** 起動が **`Could not find the requested service`** となり **`failed=1`**；**`20260423-120929-13353`** に **再デプロイ**（**`--limit raspberrypi3` のみ**）し **`failed=0`**（**`signage-lite.service is active`**）。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **26s**）。**HTTP スモーク**: `GET https://<Pi5 の Tailscale IP>/kiosk/mobile-placement/pallet-viz`・`…/kiosk/pallet-visualization`・`…/admin/pallet-machine-illustrations` → **各 200**。
- **仕様**: 管理で **加工機ごとの `palletCount`（1..60、未設定行は API 既定 10）** を保持。スマホ **`/kiosk/mobile-placement/pallet-viz`**: 加工機セレクト・0-9 テンキー（**1 回→1 桁、2 回→2 桁**）→**カメラスキャン**で `addBarcodeToPallet`。キオスク専用ページ・埋め込みは **動的 `palletCount`** で番号グリッド。サイネージ **`pallet_board`** は **パレット行を `m.pallets.length` 分**描画。
- **トラブルシュート（Pi3）**: **`signage-lite-update.timer` 起動**で **unit 未登録**相当が出た場合、**同じ** `--limit raspberrypi3` **を再実行**（本記録では収束）。併せて [deployment.md の運用メモ（2026-04-23 先頭）](../guides/deployment.md) を参照。

**追補（2026-04-23・配膳スマホ パレット可視化 Web モジュール分割・Pi5→Pi4×4・Pi3 除外）**:
- ブランチ **`feat/mobile-pallet-viz-solid`**・代表 **`25cdbe9b`**（`apps/web/src/features/kiosk/pallet-visualization/*` の分割・`design-previews/kiosk-mobile-pallet-viz.html`・API/DB 変更なし）。
- **順序**: **`raspberrypi5` → `raspberrypi4` → `raspi4-robodrill01` → `raspi4-fjv60-80` → `raspi4-kensaku-stonebase01`**（各 **`--limit` 単体**・**`--detach --follow`**）。**Detach Run ID**（接頭辞 `ansible-update-`）: **`20260423-130413-22550`** → **`20260423-130834-5856`** → **`20260423-131244-3832`** → **`20260423-131556-13627`** → **`20260423-132037-22553`**。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **23s**）。**HTTP スモーク**: `GET https://<Pi5 の Tailscale IP>/kiosk/mobile-placement/pallet-viz`・`…/kiosk/pallet-visualization` → **各 200**。
- **仕様**: テンキー桁の純関数（`pushPalletTenkeyDigit`）+ Vitest、`useKioskMobilePalletDigitBuffer`（`resetKey: selectedMachineCd`）、注文スキャン適用（`applyMobilePalletOrderScan`）、`PalletVizBarcodeGlyph` / `palletVizMobileTenkeyTokens` / `PalletVizMobileTenkeyPad` 等。**ページ**は薄く保ち、テンキー操作でローカルエラーを消す処理は **`setLocalError(null)` を各ハンドラにインライン**（`useCallback` で包んだ `clearErrorAnd(() => …)` をやめ、将来の exhaustive-deps 迷子を避ける）。
- **トラブルシュート**: 挙動不変のリファクタだが、**配膳スマホ**で `/kiosk/mobile-placement/pallet-viz` を開き **加工機選択→テンキー→スキャン**の目視を推奨。デプロイ直列は [deployment.md](../guides/deployment.md) 冒頭どおり **Mac ロック**に注意。

**追補（2026-04-23・配膳スマホ パレット可視化 カード・テンキー即時同期・表示項目拡張・Pi5→Pi4×4→Pi3）**:
- ブランチ **`feat/mobile-pallet-viz-card-and-tenkey`**・代表 **`faa6e6db`**（`pallet-visualization-display-fields`・`pallet-visualization-query.service.ts`・`pallet-visualization-board-data-source`・`resolvePalletNoFromTenkeyDigitsImmediate`・`palletVizListItemMapping`・`usePalletTenkeyNavBusy`・`KioskMobilePalletVisualizationPage` / `PalletVizItemList` 等）。
- **順序**: **`raspberrypi5` → `raspberrypi4` → `raspi4-robodrill01` → `raspi4-fjv60-80` → `raspi4-kensaku-stonebase01` → `raspberrypi3`**（各 **`--limit` 単体**・**`--detach --follow`**・Pi3 は **他ホストと並列起動しない**・[deployment.md の Pi3 節](../archive/deployments/legacy-operator-guide-through-2026-07.md#ラズパイ3サイネージの更新)）。**Detach Run ID**（接頭辞 `ansible-update-`）: **`20260423-140752-20500`** → **`20260423-141809-14243`** → **`20260423-142223-32575`** → **`20260423-142535-28478`** → **`20260423-143027-7377`** → **`20260423-143404-3250`**。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **25s**）。**HTTP スモーク**: `GET https://<Pi5 の Tailscale IP>/kiosk/mobile-placement/pallet-viz`・`…/kiosk/pallet-visualization` → **各 200**（**`curl` は自己署名のため `curl -k`**）。
- **仕様**: 可視化ボード item に **正規化済み機種名（`machineNameDisplay`）**・**着手日**・**個数**・**外寸**を追加。`scheduleSnapshot` を拡張し、**既存 CSV 行は `csvDashboardRowId` からフォールバック**。配膳スマホは **テンキー確定で `palletNo` を即同期**（1〜99・純関数化）、リスト行マッピングを **`palletVizListItemMapping`** に集約。UI は **カード高さ固定**・**製番ラベル整理**・**パレット番号は数字のみ**。
- **知見**: Pi5 で **`api`/`web` コンテナ再ビルド**（差分検知時）。Pi4 は **Git 同期 + `kiosk-browser` 再起動**。Pi3 は本記録で **ヘルス収集時に `signage-lite` が一時 `exit-code`** でも **post_tasks 後 `signage-lite.service is active`**。
- **トラブルシュート**: 直列デプロイで **前ジョブの Mac 終了前**に次を起動すると **ローカルロック** exit 3。Pi3 の **`unreachable=1`** や長時間 **`exit-code` のみ**は [deployment.md](../guides/deployment.md)・[deploy-status-recovery.md](../runbooks/deploy-status-recovery.md)。

**追補（2026-04-23・キオスク／配膳スマホ バーコード読取チューニング・Web のみ・Pi5 のみ）**:
- ブランチ **`feat/kiosk-barcode-reader-tuning`**・代表 **`70cb9e09`**（`apps/web/src/features/barcode-scan/readerOptionPresets.ts`・`BARCODE_FORMAT_PRESET_ONE_DIMENSIONAL_CORE`・各 `BarcodeScanModal`・`KioskDocumentsPage` は **保守的 400/200ms**）。
- **本番**: **`raspberrypi5` のみ**・`export RASPI_SERVER_HOST="<Pi5 のユーザー名>@<Pi5 の Tailscale IP>"`・`./scripts/update-all-clients.sh feat/kiosk-barcode-reader-tuning infrastructure/ansible/inventory.yml --limit raspberrypi5 --detach --follow`。**Detach Run ID**（接頭辞 `ansible-update-`）: **`20260423-211624-9136`**（**`failed=0` / `unreachable=0` / exit `0`**）。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **52s**・Mac / Tailscale）。
- **仕様**: 配膳 `/kiosk/mobile-placement`・パレット可視化（キオスク／スマホ）・部品測定は **一次元コア形式 + 220/120ms**。要領書 `/kiosk/documents` は **全一次元形式のまま**、デコード間隔は **400/200ms**（負荷配慮）。購買照会は **`PURCHASE_ORDER` プリセット + 短時間2連続一致**（[KB-297 §FKOBAINO](./KB-297-kiosk-due-management-workflow.md#fkobaino-purchase-order-lookup-from-gmail-csv-2026-04-20)）を継続。
- **トラブルシュート**: 形式を広げるとデコード負荷が上がる。遅延改善と Pi4 同時負荷は **要領書＝保守的間引き**、業務スキャン＝**コア形式 + やや積極的間引き**で切り分ける（[KB-313](./KB-313-kiosk-documents.md)・[KB-339](./KB-339-mobile-placement-barcode-survey.md) V24）。
- **実機（Android・2026-04-24 追記）**: **購買照会**（`/kiosk/purchase-order-lookup`・**注番**）と **配膳**（`/kiosk/mobile-placement`・**製造order**）の **一次元スキャン**で、場内確認として **体感速度の改善**を記録（`readerOptionPresets`・`PURCHASE_ORDER` / `ONE_DIMENSIONAL_CORE` の狙いと一致。詳細 [KB-297 §FKOBAINO](./KB-297-kiosk-due-management-workflow.md#fkobaino-purchase-order-lookup-from-gmail-csv-2026-04-20)・[KB-339 V24](./KB-339-mobile-placement-barcode-survey.md#v24-barcode-reader-tuning-2026-04-23)）。

**追補（2026-04-23・管理コンソール サイネージスケジュール 可視化選択・Pi5 のみ）**:
- ブランチ **`main`**・代表 **`8e72335e`**（`SignageSchedulesPage.tsx`・`VisualizationDashboardGroupedSelect`・`Link` 誘導）。
- **本番**: **`raspberrypi5` のみ**（管理 SPA は Pi5 `web`）・`export RASPI_SERVER_HOST="<Pi5 のユーザー名>@<Pi5 の Tailscale IP>"`・`./scripts/update-all-clients.sh main infrastructure/ansible/inventory.yml --limit raspberrypi5 --detach --follow`。**Detach Run ID**（接頭辞 `ansible-update-`）: **`20260423-173454-25250`**（**`failed=0` / `unreachable=0` / exit `0`**）。
- **後追い実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（約 **114s**・Tailscale）。
- **仕様**: 可視化ダッシュボード一覧 API は **無効行も含めて取得**し、セレクトでは **`（無効）`** を付与。`<optgroup label="パレット可視化">` は **`dataSourceType === pallet_visualization_board`** のみ。パレット系が **0 件**のとき **`/admin/visualization-dashboards` へ誘導**（**`isListPending` / `isListError` のときはバナー非表示**でチラつき回避）。
- **トラブルシュート**: 「パレット可視化がドロップダウンに無い」は **DB に `pallet_visualization_board` ダッシュボードが無い**ことが多い（管理の **パレット可視化プリセット**で作成）。Mac 側 **未追跡ファイル**でデプロイ fail-fast する場合は **`git stash push -u`**（[KB-200](./infrastructure/ansible-deployment.md#kb-200-デプロイ標準手順のfail-fastチェック追加とデタッチ実行ログ追尾機能)）。

**仕様（追補）**:
- **`GET /api/storage/pallet-machine-illustrations/*`**: `<img src>` 互換のため **認証なし**（ファイル名 UUID 前提・ストレージ層でパストラバーサル拒否）。ルートは **`request.params['*']`** でファイル名を解決。
- **キオスク `/kiosk/pallet-visualization`**: **`usesKioskImmersiveLayout` が true であること**（`h-dvh` 系シェル）が **左 `aside` 独立スクロールの前提**。左 `aside` と部品リストの **overflow 分離**・パレット番号 **10 列**・数字 **拡大**。**`useKeyboardWedgeScan`**: capture フェーズの `keydown`、**Enter** または **アイドル**で確定、**キー間隔が長い入力はバッファ破棄**（人手タイプの誤スキャン抑止）。**CDC ACM シリアル**は Pi4 **`barcode-agent`** + **`useSerialBarcodeStream`**（上記「追補（2026-04-23）」）。カメラモーダル表示中・送信中は **非アクティブ**。

**知見**:
- **Pi5 初回**のみ `apps/api` / Web 変更検知により **Docker 再ビルド**が走る。Pi4 は Git 同期とキオスクサービス再起動が中心。Pi3 はメモリ確保のため **プレフライトで GUI/サイネージ停止**が入る；ヘルスログ上は一時 **`signage-lite` exit-code** が出ても、playbook 完了時点で **`signage-lite.service is active`** なら運用上は収束扱い（長時間のみ exit-code が続く場合は [deploy-status-recovery.md](../runbooks/deploy-status-recovery.md)）。

**トラブルシュート**:
- **DB**: Pi5 の API コンテナで `pnpm prisma migrate status` が **未適用**なら、`20260422140000_pallet_visualization` が残っていないか確認。
- **イラスト MIME**: アップロードが **`ApiError`** になる場合は `PalletMachineIllustrationStorage.assertMime` の許可タイプに合わせる。
- **イラストが表示されない**: ブラウザが **`Authorization` を付けられない**経路（`<img>`・サイネージ JPEG URL）では **公開 GET が必須**。404 のときは Pi5 上の **`/opt/RaspberryPiSystem_002/storage/pallet-machine-illustrations`（`api` bind 前提）** と URL のファイル名一致を確認。**デプロイ後に消えた**場合は、上記永続化追補以前に **未マウントのまま**コンテナ再作成され実ファイルが失われている可能性（**再アップロード**で復旧）。
- **ウェッジが反応しない**: `INPUT` / `TEXTAREA` フォーカス中は無視。**最小文字数未満**は確定しない。スキャナが **Enter を送らない**場合は **アイドル確定**に依存。**シリアル(CDC ACM) リーダー**は **ウェッジでは拾えない** → **`barcode-agent` / `useSerialBarcodeStream`**（上記 2026-04-23 追補）を確認。
- **デプロイロック**: 複数ホストを **1 台ずつ**にしても、**前の `--detach --follow` が Mac 側で終わる前**に次を起動すると **ローカルロック**（exit 3）→ 前ジョブ完了待ちまたは `cmd1 && cmd2`。
- **左ペインだけスクロールしない（ページ全体が動く）**: **`usesKioskImmersiveLayout(pathname)`** が false のまま。`/kiosk/pallet-visualization` は **`kioskImmersiveLayoutPolicy`** の **`startsWith` 登録**と Vitest を確認（上記「追補・沉浸式」節）。

**主な実装置き場**:
- API: `apps/api/src/services/pallet-visualization/*`、`routes/kiosk/pallet-visualization.ts`、`routes/tools/pallet-visualization.ts`、ストレージ `pallet-machine-illustrations`。
- 可視化: `apps/api/src/services/visualization/data-sources/pallet-visualization-board/`、`renderers/pallet-board/`。
- Web: `apps/web/src/features/kiosk/kioskImmersiveLayoutPolicy.ts`、`apps/web/src/layouts/KioskLayout.tsx`、`apps/web/src/pages/kiosk/KioskPalletVisualizationPage.tsx`、`apps/web/src/pages/kiosk/KioskMobilePalletVisualizationPage.tsx`、`apps/web/src/pages/kiosk/KioskBorrowPage.tsx`、`apps/web/src/pages/kiosk/KioskPhotoBorrowPage.tsx`、`apps/web/src/pages/kiosk/MobilePlacementPage.tsx`、`apps/web/src/features/kiosk/pallet-visualization/`（`PalletVizItemCard`・`PalletVizItemList`・`PalletVizEmbeddedPanel`・`usePalletVisualizationController` 等）、`pages/admin/PalletMachineIllustrationsPage.tsx`。

**解決状況**: ✅ **本番反映済み**（2026-04-22・上記および **追補デプロイ**）

---

### [KB-257] backup/importsルート分割と実行ロジックのサービス層移設

**日付**: 2026-02-12

**事象**:
- `apps/api/src/routes/backup.ts`（約2000行）と`apps/api/src/routes/imports.ts`（約1400行）が肥大化し、1ファイル内でルーティング・バリデーション・DB処理・ビジネスロジックが混在していた
- 変更容易性と回帰リスクの観点で、APIルート肥大化/責務境界不明確の構造課題が顕在化していた
- 実行前後の処理（pre-restore、post-backup cleanup）がルート層に残り、サービス層への依存方向が逆転していた

**要因**:
- 機能追加を同一ルートファイルへ継ぎ足す運用が継続し、責務境界（route/service）が曖昧になっていた
- 実行ロジックがルート層に残り、`services -> routes`の正しい依存方向が維持できていなかった
- 共通処理（プロバイダー解決、多重実行、クリーンアップ）が局所実装され、横展開時に再利用しづらかった

**有効だった対策**:
- ✅ `backup.ts`を9分割（`history.ts`/`config-read.ts`/`config-write.ts`/`oauth.ts`/`purge.ts`/`restore-dropbox.ts`/`restore.ts`/`storage-maintenance.ts`/`execution.ts`）し、機能単位で責務を明確化
- ✅ `imports.ts`を3分割（`master.ts`/`schedule.ts`/`history.ts`）し、履歴/スケジュール/master実行の境界を明確化
- ✅ 実行ロジックをサービス層へ移設（`backup-execution.service.ts`/`pre-restore-backup.service.ts`/`post-backup-cleanup.service.ts`）し、依存方向を是正
- ✅ `backup.ts`/`imports.ts`本体は集約登録レイヤへ簡素化（各モジュールの`register*Routes`を呼び出すだけ）
- ✅ API契約（パス/レスポンス/認可）を維持したまま、統合テスト・CI・実機APIスモークで互換を確認

**トラブルシューティング**:
- lintエラー6件を修正:
  - `restore.ts`: 未使用import（`BackupConfig`）を削除
  - `history.ts`: `any`型キャストを型ガード（`isImportStatus`）に置換（2箇所）
  - `schedule.ts`: `(request as any).id`を`request.id`に置換（2箇所）
- 修正後、`pnpm --filter @raspi-system/api lint`成功

**検証**:
- ローカル: `backup/imports`統合テスト75件全件パス、`build`、`lint`成功
- CI: GitHub Actions Run `21935302228`（`lint-and-test` / `e2e-smoke` / `e2e-tests` / `docker-build` すべて成功）
- デプロイ: `update-all-clients.sh`でPi5限定デプロイ成功（runId: `20260212-155938-10971`, `failed=0`, 実行時間約7分）
- 実機API: `backup/imports`系エンドポイントが正しく登録されていることを確認（404なし、401/400は期待どおり）、APIヘルスチェック200、Dockerコンテナ正常稼働、DB整合性確認（32マイグレーション適用済み）

**関連ファイル**:
- `apps/api/src/routes/backup.ts`（集約レイヤへ簡素化）
- `apps/api/src/routes/backup/*.ts`（9分割モジュール）
- `apps/api/src/routes/imports.ts`（集約レイヤへ簡素化）
- `apps/api/src/routes/imports/*.ts`（3分割モジュール）
- `apps/api/src/services/backup/backup-execution.service.ts`
- `apps/api/src/services/backup/pre-restore-backup.service.ts`
- `apps/api/src/services/backup/post-backup-cleanup.service.ts`
- `apps/api/src/routes/__tests__/backup.integration.test.ts`
- `apps/api/src/routes/__tests__/imports.integration.test.ts`

**解決状況**: ✅ **解決済み**（2026-02-12）
- ルート肥大化の主要2領域（`backup`/`imports`）で、モジュール化とサービス層分離を完了
- 今後の機能追加時に影響範囲を局所化し、保守性と拡張性を維持しやすくなった

---

title: トラブルシューティングナレッジベース - API関連
tags: [トラブルシューティング, API, レート制限, 認証]
audience: [開発者]
last-verified: 2026-02-06
related: [index.md, ../guides/ci-troubleshooting.md]
category: knowledge-base
update-frequency: medium
---

# トラブルシューティングナレッジベース - API関連

**カテゴリ**: API関連  
**件数**: 44件  
**索引**: [index.md](./index.md)

---

### [KB-001] 429エラー（レート制限エラー）が発生する

**EXEC_PLAN.md参照**: Phase 1 (行56-63), Surprises & Discoveries (行126-132, 136-138)

**事象**: 
- ダッシュボード・履歴ページで429エラーが発生
- レート制限を無効化（max=100000）しても解決しない
- `config: { rateLimit: false }`が機能していない

**要因**: 
- **根本原因**: レート制限プラグインが3箇所で重複登録されていた
  1. `apps/api/src/app.ts` (22行目)
  2. `apps/api/src/routes/index.ts` (20行目) - `/api`サブルーター
  3. `apps/api/src/routes/tools/index.ts` (19行目) - `/tools`サブルーター
- この重複登録により、レート制限の設定が競合し、429エラーが発生していた

**有効だった対策**: 
- ✅ **解決済み**（2025-11-25）: レート制限プラグインを完全に削除。実環境で最新のコードをビルド・デプロイ（`docker compose up -d --force-recreate --build api`）することで429エラーが解消された。
- **重要**: `docker compose restart`では新しいイメージが使われないため、`--force-recreate`オプションを使用してコンテナを再作成する必要がある

**学んだこと**: 
- **重要**: プラグインの重複登録は予期しない動作を引き起こす。1箇所のみで登録することを徹底する
- `docker compose restart`では新しいイメージが使われない。コードを変更したら、必ず`--force-recreate`オプションを使用してコンテナを再作成する必要がある

**解決状況**: ✅ **解決済み**（2025-11-25）

**関連ファイル**: 
- `apps/api/src/plugins/rate-limit.ts`
- `apps/api/src/routes/index.ts`
- `apps/api/src/app.ts`

---

### [KB-002] 404エラーが発生する

**EXEC_PLAN.md参照**: Phase 1 (行56-63), Surprises & Discoveries (行139-141, 148-153)

**事象**: 
- ダッシュボード・履歴ページで404エラーが発生
- `/api/tools/employees`や`/api/tools/items`が404を返す

**要因**: 
- **根本原因**: Caddyのリバースプロキシ設定が正しくない
- `/api/*`パスが正しくAPIサーバーに転送されていない

**有効だった対策**: 
- ✅ **解決済み**（2025-11-25）: Caddyfileの設定を修正し、`/api/*`パスが正しくAPIサーバーに転送されるようにした

**学んだこと**: 
- Caddyのリバースプロキシ設定は、パスの保持が重要
- `/api/*`パスを正しく転送するには、`reverse_proxy @api api:8080`の設定が必要

**解決状況**: ✅ **解決済み**（2025-11-25）

**関連ファイル**: 
- `infrastructure/docker/Caddyfile`
- `infrastructure/docker/docker-compose.server.yml`

---

### [KB-007] ログインが失敗する

**EXEC_PLAN.md参照**: Surprises & Discoveries

**事象**: 
- キオスクでログインできない
- APIサーバーに接続できない

**要因**: 
- `VITE_API_BASE_URL`の設定が不適切
- CORS設定の問題

**有効だった対策**: 
- ✅ **解決済み**（2025-11-25）: `VITE_API_BASE_URL`を相対パス（`/api`）に設定し、Caddyのリバースプロキシ経由で接続するように変更

**学んだこと**: 
- CORSエラーを避けるには、相対パスを使用してリバースプロキシ経由で接続する
- IPアドレスが変わっても、相対パスを使用することで問題を回避できる

**解決状況**: ✅ **解決済み**（2025-11-25）

**関連ファイル**: 
- `infrastructure/docker/Dockerfile.web`
- `infrastructure/docker/docker-compose.server.yml`

---

### [KB-008] 履歴の精度が低い

**EXEC_PLAN.md参照**: Surprises & Discoveries (行163-164)

**事象**: 
- 履歴画面でマスタデータが編集されると、過去の履歴の値が変わる
- CSVエクスポートでも同様の問題が発生

**要因**: 
- 履歴データがマスタデータを参照しているため、マスタデータが変更されると履歴も変わる
- スナップショット機能が実装されていない

**有効だった対策**: 
- ✅ **解決済み**（2025-11-20）: BORROW/RETURN登録時にアイテム/従業員のスナップショットを`Transaction.details`に保存し、履歴表示・CSVでスナップショットを優先するように変更

**学んだこと**: 
- 履歴データは、マスタデータの変更に影響されないようにスナップショットを保存する必要がある

**解決状況**: ✅ **解決済み**（2025-11-20）

**関連ファイル**: 
- `apps/api/src/routes/borrow.ts`
- `apps/api/src/routes/return.ts`
- `apps/web/src/pages/admin/HistoryPage.tsx`

---

### [KB-010] client-key未設定で401エラーが発生する

**EXEC_PLAN.md参照**: Surprises & Discoveries (行154-156)

**事象**: 
- キオスクから`/loans/active`を呼ぶと401エラーが発生
- リクエストヘッダーに`x-client-key`が無い

**要因**: 
- キオスクUIで`x-client-key`が設定されていない
- デフォルトの`client-key`が設定されていない

**有効だった対策**: 
- ✅ **解決済み**（2025-11-20）: KioskBorrow/Returnのデフォルト`client-demo-key`を設定し、`useActiveLoans`/借用・返却のMutationに確実にキーを渡すように修正

**学んだこと**: 
- クライアントキーは、キオスクUIで確実に設定する必要がある
- デフォルト値を設定することで、設定漏れを防ぐことができる

**解決状況**: ✅ **解決済み**（2025-11-20）

**関連ファイル**: 
- `apps/web/src/features/kiosk/KioskBorrow.tsx`
- `apps/web/src/features/kiosk/KioskReturn.tsx`
- `apps/web/src/hooks/useActiveLoans.ts`

---

### [KB-011] 同じアイテムが未返却のまま再借用できない

**EXEC_PLAN.md参照**: Surprises & Discoveries (行159-160)

**事象**: 
- 同じアイテムが未返却のまま再借用するとAPIが400で「貸出中」と返す

**要因**: 
- これは仕様として実装されている

**有効だった対策**: 
- ✅ **解決済み**（2025-11-20）: 仕様として明示し、返却してから再借用する運用を明示

**学んだこと**: 
- 仕様として実装されている機能は、明示的にドキュメント化する必要がある

**解決状況**: ✅ **解決済み**（2025-11-20）

**関連ファイル**: 
- `apps/api/src/routes/borrow.ts`

---

### [KB-012] 管理UIの履歴画面に日付フィルタ/CSVエクスポートがない

**EXEC_PLAN.md参照**: Surprises & Discoveries (行163-164)

**事象**: 
- 管理UIの履歴画面に日付フィルタ/CSVエクスポートがなく、確認が手作業になっていた

**要因**: 
- 機能が実装されていない

**有効だった対策**: 
- ✅ **解決済み**（2025-11-20）: 履歴画面に日付フィルタとCSVエクスポートを実装

**学んだこと**: 
- 履歴画面には、日付フィルタとCSVエクスポート機能が必要

**解決状況**: ✅ **解決済み**（2025-11-20）

**関連ファイル**: 
- `apps/web/src/pages/admin/HistoryPage.tsx`

---

### [KB-017] fastify-swaggerが存在しない

**EXEC_PLAN.md参照**: Surprises & Discoveries (行127-128)

**事象**: 
- `fastify-swagger@^8`が存在せず`@fastify/swagger`に名称変更されていた

**要因**: 
- パッケージ名が変更されていた

**有効だった対策**: 
- ✅ **解決済み**（2025-11-18）: `@fastify/swagger`に変更

**学んだこと**: 
- パッケージ名が変更される場合があるため、最新のドキュメントを確認する必要がある

**解決状況**: ✅ **解決済み**（2025-11-18）

**関連ファイル**: 
- `apps/api/package.json`

---

### [KB-044] PDFアップロード時のmultipart処理エラー（part is not async iterable）

**EXEC_PLAN.md参照**: Progress (2025-11-28)

**事象**: 
- デジタルサイネージ機能でPDFをアップロードしようとすると、500エラーが発生
- エラーメッセージ: "part is not async iterable"
- APIログに`TypeError: part is not async iterable`が記録される

**要因**: 
- `@fastify/multipart`の`part`オブジェクトを直接イテレートしようとしていた
- `part`は`async iterable`ではなく、`part.file`が`async iterable`である
- `imports.ts`では正しく`part.file`を使用していたが、`pdfs.ts`では`part`を直接使用していた

**試行した対策**: 
- [試行1] `part`を直接イテレート → **失敗**（`part is not async iterable`エラー）
- [試行2] `imports.ts`の実装を参考に`part.file`を使用するように修正 → **成功**

**有効だった対策**: 
- ✅ **解決済み**（2025-11-28）: 
  1. `MultipartFile`型をインポート
  2. `readFile`関数の引数を`MultipartFile`型に変更
  3. `for await (const chunk of part.file)`を使用してファイルを読み込む
  4. `part`を`MultipartFile`として型アサーション

**学んだこと**: 
- **既存コードの参照**: 同じライブラリを使用している既存のコード（`imports.ts`）を参考にする
- **型定義の確認**: `@fastify/multipart`の型定義を確認することで、正しい使い方を理解できる
- **エラーメッセージの解釈**: "is not async iterable"というエラーは、イテレート可能なプロパティを探すヒントになる

**解決状況**: ✅ **解決済み**（2025-11-28）

**関連ファイル**: 
- `apps/api/src/routes/signage/pdfs.ts`
- `apps/api/src/routes/imports.ts`

---

### [KB-045] サイネージが常に工具表示になる問題（タイムゾーン問題）

**EXEC_PLAN.md参照**: Phase 8 / Surprises & Discoveries (行621)

**事象**: 
- サイネージのスケジュール設定でPDFや分割表示を選択しても、常に工具管理データ（TOOLS）が表示される
- スケジュールの時間帯（09:00-23:00）に設定しても、PDFが表示されない

**要因**: 
- `SignageService.getContent()` がサーバーのタイムゾーン（UTC）で現在時刻を取得していた
- スケジュールの時間判定（`currentTime < schedule.startTime || currentTime >= schedule.endTime`）がUTC基準で行われていたため、日本時間（JST）のスケジュールと一致しなかった
- 結果として、すべてのスケジュールが時間外と判定され、デフォルトの工具表示にフォールバックしていた

**試行した対策**: 
- [試行1] スケジュールの時間判定ロジックを確認 → **問題なし**（ロジック自体は正しい）
- [試行2] `getCurrentTimeInfo()` メソッドを追加し、`SIGNAGE_TIMEZONE` 環境変数でタイムゾーンを設定可能にし、デフォルトで `Asia/Tokyo` を使用するように変更 → **成功**

**有効だった対策**: 
- ✅ **解決済み**（2025-11-29）:
  1. `SignageService` に `getCurrentTimeInfo()` メソッドを追加
  2. `Intl.DateTimeFormat` を使用して、指定されたタイムゾーン（デフォルト: `Asia/Tokyo`）で現在時刻を取得
  3. 環境変数 `SIGNAGE_TIMEZONE` でタイムゾーンを設定可能に（未設定時は `Asia/Tokyo` を使用）
  4. スケジュール判定時に、タイムゾーンを考慮した現在時刻を使用

**学んだこと**: 
- **タイムゾーンの重要性**: サーバーがUTCで動作している場合、時刻ベースの判定にはタイムゾーン変換が必要
- **環境変数による設定**: デフォルト値を設定しつつ、環境変数で上書き可能にすることで柔軟性を確保
- **Intl.DateTimeFormat**: JavaScript標準のAPIを使用することで、タイムゾーン変換を簡単に実装できる

**解決状況**: ✅ **解決済み**（2025-11-29）

**関連ファイル**: 
- `apps/api/src/services/signage/signage.service.ts`

---

### [KB-051] サイネージのPDFスライドショーが切り替わらない

**EXEC_PLAN.md参照**: Phase 8 / Surprises & Discoveries (行660付近)

**事象**: 
- 分割表示やPDF単体表示でスライドショーを設定しても、常に同じページが描画される
- 管理画面の再レンダリングを行っても1ページ目のまま変化しない

**要因**: 
- `SignageRenderer` がページ番号を「UNIX秒 ÷ slideInterval」で計算しており、レンダリング間隔（30秒）とslideInterval（10秒）が共通の倍数だった場合に常に同じ値になる
- レンダリング毎に状態を保持していなかったため、前回どのページを描画したかを判定できなかった

**有効だった対策**: 
- ✅ **解決済み**（2025-11-30）:
  1. PDFごとに `lastIndex` / `lastRenderedAt` を保持する状態マップを導入
  2. スライド間隔に応じて必ず最低1ページ進むように補正し、ページ数を超過したらループするロジックに変更
  3. デバッグ用のINFOログを追加し、`nextIndex` が周期的に変化することを可視化

**学んだこと**: 
- スライドショーのページ番号は「時間 × 周期」のみで計算すると周期が一致した際に停止する
- レンダリングジョブとは別に、表示状態を保持することで周期のズレを吸収できる

**関連ファイル**: 
- `apps/api/src/services/signage/signage.renderer.ts`

---

### [KB-052] sharpのcompositeエラー（Image to composite must have same dimensions or smaller）

**EXEC_PLAN.md参照**: Phase 8 / Surprises & Discoveries (行662付近)

**事象**: 
- サイネージレンダラの分割表示で `Error: Image to composite must have same dimensions or smaller` が連続発生し、自動レンダリングが停止する
- `current.jpg` が更新されず、軽量クライアント側には古い画像のまま表示され続ける

**要因**: 
- 工具サムネイルを拡大した際、SVG→JPEG変換後のバッファが想定より大きくなり、`sharp().composite()` へ合成する前にリサイズしていなかった
- 背景キャンバスより大きい画像を合成しようとすると sharp が例外を投げる

**有効だった対策**: 
- ✅ **解決済み**（2025-11-30）:
  1. SVGをJPEG化した直後に `resize(targetWidth, targetHeight, { fit: 'fill' })` を適用し、合成先と同寸に揃える
  2. メッセージ表示 (`renderMessage`) も同様にリサイズして寸法差異をなくす
  3. レンダリングログでエラー内容を監視し、検知後に即座に修正を適用

**学んだこと**: 
- `sharp().composite()` へ渡す画像は、合成先より大きくできないため、SVGベースのレンダリングでは必ず最終寸法へリサイズしてから合成する
- レンダリングジョブが失敗すると `current.jpg` が更新されず、軽量クライアントにも影響するため監視ログが重要

**関連ファイル**: 
- `apps/api/src/services/signage/signage.renderer.ts`

---

### [KB-047] 履歴画面のサムネイル拡大表示で401エラーが発生する問題

**EXEC_PLAN.md参照**: Phase 8 / Surprises & Discoveries (行621)

**事象**: 
- 管理画面の履歴タブで、サムネイル画像をクリックして拡大表示しようとすると401エラーが発生する
- エラーメッセージ: `Request failed with status code 401`
- 写真API (`/api/storage/photos/...`) へのリクエストが認証エラーで失敗する

**要因**: 
- 写真API (`apps/api/src/routes/storage/photos.ts`) が、`x-client-key` ヘッダーが存在する場合に即座に認証を試みていた
- 管理画面のブラウザは常に `x-client-key: client-demo-key` を送信しているが、このキーがデータベースに存在しない場合、即座に401エラーを返していた
- JWTトークンによる認証にフォールバックする前にエラーを返していた

**試行した対策**: 
- [試行1] 管理画面で再ログインしてJWTトークンを更新 → **失敗**（問題は認証ロジック側にあった）
- [試行2] 写真APIの認証ロジックを修正し、`x-client-key` が無効な場合はJWT認証にフォールバックするように変更 → **成功**

**有効だった対策**: 
- ✅ **解決済み**（2025-11-29）:
  1. `apps/api/src/routes/storage/photos.ts` の認証ロジックを修正
  2. `x-client-key` が提供されている場合、まずその有効性を確認
  3. `x-client-key` が無効または存在しない場合は、JWT認証 (`canView`) にフォールバック
  4. これにより、管理画面からのリクエストはJWTトークンで認証され、正常に動作するようになった

**学んだこと**: 
- **認証の優先順位**: `x-client-key` とJWTトークンの両方が存在する場合、適切なフォールバックロジックが必要
- **クライアントキーの検証**: `x-client-key` が存在しても無効な場合は、JWT認証にフォールバックすることで柔軟性を確保
- **管理画面とキオスクの違い**: 管理画面はJWT認証、キオスクはclient-key認証という使い分けを明確にする

**解決状況**: ✅ **解決済み**（2025-11-29）

**関連ファイル**: 
- `apps/api/src/routes/storage/photos.ts`

---

### [KB-046] サイネージで工具管理がダミーデータのみ表示される問題

**EXEC_PLAN.md参照**: Phase 8 / Surprises & Discoveries (行621)

**事象**: 
- サイネージの工具管理データ表示で、NFCリーダーでスキャンしたアイテムが表示されない
- 常にダミーデータ（`Item.status === 'AVAILABLE'` のツール）のみが表示される

**要因**: 
- `SignageService.getToolsData()` が `Item.status === 'AVAILABLE'` のツールのみを取得していた
- 実際に貸出中のツール（`Loan` テーブルで `returnedAt` と `cancelledAt` が `null`）が表示されていなかった

**試行した対策**: 
- [試行1] `getToolsData()` のロジックを確認 → **問題発見**（AVAILABLEのみを取得していた）
- [試行2] `Loan` テーブルから現在貸出中のツールを取得し、それに紐付くアイテム情報を表示するように変更 → **成功**

**有効だった対策**: 
- ✅ **解決済み**（2025-11-29）:
  1. `getToolsData()` を修正し、まず `Loan` テーブルから現在貸出中のツール（`returnedAt` と `cancelledAt` が `null`）を取得
  2. 各貸出データに紐付くアイテム情報（`itemCode`, `name`）と最新のサムネイル（`photoUrl` から生成）を取得
  3. 貸出中のツールが1件もない場合のみ、従来通り `Item.status === 'AVAILABLE'` のツール一覧を表示

**学んだこと**: 
- **データ取得の優先順位**: 実際に使用中のデータを優先表示することで、より実用的な情報を提供できる
- **Loanテーブルの活用**: 貸出履歴から現在の状態を取得することで、リアルタイムな情報を表示できる

**解決状況**: ✅ **解決済み**（2025-11-29）

**関連ファイル**: 
- `apps/api/src/services/signage/signage.service.ts`

---

### [KB-054] サイネージ工具表示で日本語が文字化けする問題

**EXEC_PLAN.md参照**: Phase 8 / Surprises & Discoveries (行655付近)

**事象**: 
- サイネージの工具表示で、従業員名や工具名が文字化けして表示される（例: `è²¸åºä¸ã®å·¥å·`）
- APIレスポンスでは正しく日本語が返されているが、レンダリングされた画像では文字化けしている
- ハッシュ値のような文字列（例: `5c47b881`）が表示される

**要因**: 
- Dockerコンテナ内に日本語フォントがインストールされていない
- `sharp` がSVGをJPEGに変換する際、日本語フォントが存在しないため、フォールバックフォントで文字化けが発生していた
- `Dockerfile.api` に日本語フォントパッケージ（`fonts-noto-cjk`）が含まれていなかった

**試行した対策**: 
- [試行1] APIレスポンスの文字エンコーディングを確認 → **問題なし**（UTF-8で正しく返されている）
- [試行2] SVGのフォント指定を確認 → **問題なし**（`font-family="sans-serif"` は正しい）
- [試行3] Dockerコンテナ内でフォントを確認 → **問題発見**（日本語フォントがインストールされていない）
- [試行4] `Dockerfile.api` に `fonts-noto-cjk` を追加 → **成功**

**有効だった対策**: 
- ✅ **解決済み**（2025-11-30）:
  1. `infrastructure/docker/Dockerfile.api` の `apt-get install` コマンドに `fonts-noto-cjk` を追加
  2. これにより、コンテナ内に日本語フォント（Noto CJK）がインストールされ、SVGレンダリング時に正しく日本語が表示されるようになった

**学んだこと**: 
- **Dockerコンテナでのフォント**: 日本語を表示する場合は、明示的に日本語フォントパッケージをインストールする必要がある
- **フォントの確認方法**: `docker exec` でコンテナ内に入り、`fc-list | grep -i japanese` などでフォントの存在を確認できる
- **Noto CJKフォント**: Googleが提供するオープンソースのCJK（中国語・日本語・韓国語）フォントで、Docker環境でも広く使用されている

**解決状況**: ✅ **解決済み**（2025-11-30）

**関連ファイル**: 
- `infrastructure/docker/Dockerfile.api`

---

### [KB-055] サイネージPDFがトリミングされて表示される

**EXEC_PLAN.md参照**: Phase 8 / Surprises & Discoveries (行665付近)

**事象**: 
- サイネージのPDF表示で上下左右が切れてしまい、オリジナルPDFの一部が映らない
- 特に縦横比が16:9以外のPDFで顕著に発生

**要因**: 
- `renderPdfImage` および分割表示のPDF部分で `sharp().resize()` を `fit: 'cover'` にしていたため、1920x1080に収める過程でトリミングされていた
- 背景を埋める処理がなく、余白を追加できなかった

**試行した対策**: 
- [試行1] 変換時のDPI変更 → **効果なし**（縦横比は変わらない）
- [試行2] `fit: 'contain'` + 背景色を指定 → **成功**

**有効だった対策**: 
- ✅ **解決済み**（2025-11-30）:
  1. PDF描画を `fit: 'contain'` に変更し、背景色にサイネージ背景（`#0f172a`）を指定
  2. 分割表示のPDF側も同様に修正し、縦横比を維持したままレターボックス表示にした

**学んだこと**: 
- 固定解像度に異なる縦横比の画像をはめ込む場合は `contain` を使い、背景色で余白を埋めると安全
- `cover` は一見フィットして見えるが、情報の欠落を招く

**関連ファイル**: 
- `apps/api/src/services/signage/signage.renderer.ts`

---

### [KB-094] サイネージ左ペインで計測機器と工具を視覚的に識別できない

**事象**: 
- Pi3サイネージの工具データ左ペインで、計測機器の持出アイテムと工具を視覚的に区別できない
- 計測機器の管理番号が表示されず、識別しにくい

**要因**: 
- `signage.service.ts` の `getToolsData()` で `measuringInstrument` をincludeしておらず、計測機器情報が取得できていなかった
- `signage.renderer.ts` の `buildToolCardGrid()` で計測機器と工具を区別する処理がなかった

**有効だった対策**: 
- ✅ **解決済み**（2025-12-11）:
  1. **バックエンド**: `signage.service.ts` の `getToolsData()` で `measuringInstrument` をincludeし、`isInstrument` / `managementNumber` フィールドを追加
  2. **レンダラー**: `signage.renderer.ts` の `buildToolCardGrid()` で計測機器判定を追加し、藍系背景（`rgba(49,46,129,0.6)`）とストローク（`rgba(99,102,241,0.5)`）で表示
  3. **表示形式**: 計測機器は管理番号を上段（藍色・小さめ）、名称を下段（白・標準）に2行表示
  4. **フロントエンド**: `SignageDisplayPage.tsx` の `ToolCard` でも同様の識別表示を実装

**学んだこと**: 
- サイネージは「サーバー側レンダリング（静止画出力）」アーキテクチャのため、フロントエンドのReactコンポーネント変更だけでなく、レンダラー（`signage.renderer.ts`）の変更も必要
- 計測機器と工具を混在表示する場合は、色・レイアウトで視覚的に識別できるようにすることが重要

**関連ファイル**: 
- `apps/api/src/services/signage/signage.service.ts`
- `apps/api/src/services/signage/signage.renderer.ts`
- `apps/web/src/pages/signage/SignageDisplayPage.tsx`

---

### [KB-114] CSVインポート構造改善（レジストリ・ファクトリパターン）

**日付**: 2025-01-XX

**事象**: 
- CSVインポート機能が従業員・工具のみに対応しており、計測機器・吊具のCSVインポートができなかった
- 新しいデータタイプを追加する際に、複数箇所のコード修正が必要で拡張性が低かった

**要因**: 
- CSVインポートロジックが各データタイプごとに個別に実装されており、コードの重複があった
- `importEmployees`と`importItems`関数が`routes/imports.ts`に直接実装されており、新しいデータタイプを追加する際に、ルート、スケジューラ、バリデーションなど複数箇所の修正が必要だった

**有効だった対策**: 
- ✅ **解決済み**（2025-01-XX）: レジストリ・ファクトリパターンを導入し、CSVインポート機能をモジュール化
  1. **インターフェース定義**: `CsvImporter`インターフェースを定義し、`parse`と`import`メソッドを定義
  2. **レジストリ実装**: `CsvImporterRegistry`でインポータを管理し、データタイプに応じて適切なインポータを取得
  3. **ファクトリ実装**: `CsvImporterFactory`でデータタイプに応じて適切なインポータを取得
  4. **インポータ実装**: 各データタイプ（従業員・工具・計測機器・吊具）のインポータを個別ファイルに実装
  5. **スケジュール設定の拡張**: `targets`配列形式に拡張し、複数のデータタイプを1つのスケジュールで処理可能に
  6. **後方互換性**: 旧`employeesPath`/`itemsPath`形式もサポート（`BackupConfigLoader`で自動変換）

**学んだこと**: 
- レジストリ・ファクトリパターンにより、新しいデータタイプの追加が容易になる（新しいインポータを実装してレジストリに登録するだけ）
- コードの重複を削減し、保守性が向上する
- 各インポータを独立してテストできるため、テストが容易になる
- 後方互換性を確保することで、既存の設定ファイルを壊さずに移行できる
- `replaceExisting=true`時の安全性を確保するため、参照がある個体（貸出記録、点検記録など）は削除しない仕様を実装

**解決状況**: ✅ **解決済み**（2025-01-XX）

**関連ファイル**: 
- `apps/api/src/services/imports/csv-importer.types.ts`
- `apps/api/src/services/imports/csv-importer-registry.ts`
- `apps/api/src/services/imports/csv-importer-factory.ts`
- `apps/api/src/services/imports/importers/employee.ts`
- `apps/api/src/services/imports/importers/item.ts`
- `apps/api/src/services/imports/importers/measuring-instrument.ts`
- `apps/api/src/services/imports/importers/rigging-gear.ts`
- `apps/api/src/services/imports/index.ts`
- `apps/api/src/services/backup/backup-config.loader.ts`
- `apps/api/src/routes/imports.ts`
- `apps/api/src/services/imports/csv-import-scheduler.ts`

---

### [KB-115] Gmail件名パターンの設定ファイル管理

**日付**: 2025-01-XX

**事象**: 
- Gmail経由のCSVインポートで使用する件名パターンがコードにハードコードされており、変更するにはコード修正が必要だった
- ユーザーが管理コンソールから件名パターンを編集できない

**要因**: 
- Gmail件名パターンが`GMAIL_SUBJECT_PATTERNS`定数としてコードに定義されていた
- 設定ファイル（`backup.json`）に件名パターンを保存する仕組みがなかった

**有効だった対策**: 
- ✅ **解決済み**（2025-01-XX）: 設定ファイル（`backup.json`）に件名パターンを保存する仕組みを実装
  1. **スキーマ拡張**: `BackupConfig`スキーマに`csvImportSubjectPatterns`フィールドを追加
  2. **デフォルト値**: 既存の`GMAIL_SUBJECT_PATTERNS`をデフォルト値として設定
  3. **管理コンソール連携**: CSVインポートスケジュールページから件名パターンを編集できるように実装
  4. **API連携**: `PUT /api/backup/config`エンドポイントで件名パターンを更新できるように実装

**学んだこと**: 
- 設定可能な値はコードにハードコードせず、設定ファイルに保存することで柔軟性が向上する
- デフォルト値を設定することで、既存の動作を維持しながら新機能を追加できる
- 管理コンソールから設定を編集できるようにすることで、ユーザビリティが向上する

**解決状況**: ✅ **解決済み**（2025-01-XX）

**関連ファイル**: 
- `apps/api/src/services/backup/backup-config.ts`
- `apps/web/src/pages/admin/CsvImportSchedulePage.tsx`
- `apps/web/src/api/backup.ts`

---

### [KB-116] CSVインポート手動実行時のリトライスキップ機能

**日付**: 2025-12-30

**事象**: 
- CSVインポートスケジュールの手動実行時に、Gmailに該当メールがない場合、リトライ（最大3回、指数バックオフ）が実行され、最大約7分（60秒+120秒+240秒）待機する必要があった
- 手動実行は即座に結果を確認したいが、リトライ待機によりUIが「実行中...」のまま長時間続いていた
- ユーザーが「ずっと待機状態が続くのか？」と不安に感じていた

**要因**: 
- 手動実行と自動実行（スケジュール実行）で同じリトライロジックを使用していた
- 手動実行は即座に結果を確認したい用途であり、リトライは不要だった
- 自動実行はメールがまだ届いていない可能性があるため、リトライが必要だった

**有効だった対策**: 
- ✅ **解決済み**（2025-12-30）: 手動実行時はリトライをスキップするように変更
  1. **`executeImport`メソッドに`skipRetry`パラメータを追加**: デフォルトは`false`（自動実行は従来通りリトライあり）
  2. **`runImport`メソッド（手動実行）で`skipRetry: true`を指定**: リトライをスキップして即座に実行
  3. **自動実行（スケジュール実行）は従来通り**: リトライあり（最大3回、指数バックオフ）

**実装のポイント**:
```typescript
/**
 * CSVインポートを実行（リトライ機能付き）
 * @param skipRetry 手動実行の場合はtrueを指定してリトライをスキップ
 */
private async executeImport(
  config: BackupConfig,
  importSchedule: NonNullable<BackupConfig['csvImports']>[0],
  skipRetry = false
): Promise<ImportSummary> {
  // プロバイダーを決定
  const provider = importSchedule.provider || config.storage.provider;
  
  // 手動実行の場合はリトライをスキップして直接実行
  if (skipRetry) {
    return await this.executeImportAttempt(config, importSchedule, provider);
  }

  // 自動実行の場合はリトライロジックで実行
  // ... リトライロジック ...
}

// 手動実行
async runImport(importId: string): Promise<void> {
  // ...
  // 手動実行の場合はリトライをスキップ
  const summary = await this.executeImport(config, importSchedule, true);
  // ...
}
```

**学んだこと**: 
- 手動実行と自動実行では要件が異なるため、適切に分岐する必要がある
- 手動実行は即座に結果を確認したい用途であり、リトライは不要
- 自動実行はメールがまだ届いていない可能性があるため、リトライが必要
- UIの待機時間を短縮することで、ユーザー体験が向上する

**解決状況**: ✅ **解決済み**（2025-12-30）

**関連ファイル**: 
- `apps/api/src/services/imports/csv-import-scheduler.ts`

---

### [KB-117] CSVインポートAPIの単一データタイプ対応エンドポイント追加

**日付**: 2025-12-31

**事象**: 
- USBメモリ経由のCSVインポート機能が、従業員・工具のみに対応しており、計測機器・吊具のCSVインポートがUIから実行できなかった
- 既存の`POST /api/imports/master`エンドポイントは複数のCSVファイル（`employeesFile`, `itemsFile`）を同時にアップロードする形式で、計測機器・吊具の個別アップロードに対応していなかった
- 検証のためには、各データタイプを個別にアップロードできるUIが必要だった

**要因**: 
- 既存の`POST /api/imports/master`エンドポイントは、複数のCSVファイルを同時にアップロードする形式（`employeesFile`, `itemsFile`）で設計されていた
- 計測機器・吊具のCSVインポートは、APIレベルでは実装済みだったが、UIから実行するエンドポイントがなかった
- 各データタイプを個別にアップロードできるエンドポイントが必要だった

**有効だった対策**: 
- ✅ **解決済み**（2025-12-31）: 単一データタイプ対応のエンドポイントを追加
  1. **新エンドポイント追加**: `POST /api/imports/master/:type`を追加
     - `:type`パラメータでデータタイプを指定（`employees`, `items`, `measuring-instruments`, `rigging-gears`）
     - 単一のCSVファイル（`file`）をmultipart form dataでアップロード
     - `replaceExisting`パラメータで既存データのクリアを制御
  2. **既存エンドポイントとの統合**: `processCsvImportFromTargets`関数を使用して、既存のインポートロジックを再利用
  3. **バリデーション**: `:type`パラメータが有効なデータタイプかどうかを検証
  4. **URL形式の変換**: kebab-case（`measuring-instruments`）をcamelCase（`measuringInstruments`）に変換して内部処理

**実装のポイント**:
```typescript
// 新エンドポイント: POST /api/imports/master/:type
app.post('/imports/master/:type', {
  preHandler: [mustBeAdmin],
  config: { rateLimit: { max: 10, timeWindow: '1 minute' } }
}, async (request, reply) => {
  const { type } = request.params;
  
  // データタイプのバリデーション
  const validTypes = ['employees', 'items', 'measuring-instruments', 'rigging-gears'];
  if (!validTypes.includes(type)) {
    return reply.code(400).send({ error: `Invalid type: ${type}` });
  }
  
  // multipart form dataからファイルを取得
  const data = await request.file();
  if (!data) {
    return reply.code(400).send({ error: 'No file provided' });
  }
  
  // kebab-caseをcamelCaseに変換
  const camelCaseType = type === 'measuring-instruments' ? 'measuringInstruments' 
    : type === 'rigging-gears' ? 'riggingGears' 
    : type;
  
  // 既存のインポートロジックを再利用
  const target: CsvImportTarget = {
    type: camelCaseType as CsvImportType,
    source: data.filename || 'uploaded.csv'
  };
  
  const result = await processCsvImportFromTargets(
    [target],
    data.buffer,
    replaceExisting
  );
  
  return reply.send(result);
});
```

**学んだこと**: 
- 既存のインポートロジックを再利用することで、コードの重複を避けられる
- URL形式（kebab-case）と内部形式（camelCase）の変換を明確にすることで、APIの一貫性を保てる
- 単一データタイプ対応のエンドポイントを追加することで、UIの柔軟性が向上する
- 既存の`processCsvImportFromTargets`関数を活用することで、実装の一貫性を保てる

**解決状況**: ✅ **解決済み**（2025-12-31）

**関連ファイル**: 
- `apps/api/src/routes/imports.ts`
- `apps/api/src/services/imports/csv-importer-factory.ts`
- `apps/api/src/services/imports/importers/measuring-instrument.ts`
- `apps/api/src/services/imports/importers/rigging-gear.ts`

---

### [KB-118] 計測機器UID編集時の複数タグ問題の修正

**日付**: 2025-01-XX

**事象**: 
- 計測機器のUIDを手動編集しても、保存後に変更が反映されないように見える
- UIでは`editingTags[0]`（先頭のタグ）を表示するため、複数のタグが紐づいている場合、古いUIDが表示され続ける

**要因**: 
- **根本原因**: 1つの計測機器に複数の`MeasuringInstrumentTag`が紐づいていた
- APIの`update`メソッドが新しいタグを追加するだけで、既存タグを削除していなかった
- UIは`editingTags[0]`を表示するため、更新後も古いUIDが表示され続ける

**有効だった対策**: 
- ✅ **解決済み**（2025-01-XX）: `MeasuringInstrumentService.update`メソッドで、`rfidTagUid`が提供された場合は、既存タグをすべて削除してから新しいタグを1つ作成するように修正
- これにより、1つの計測機器には常に最大1つのタグのみが紐づくようになり、UIの表示と一致する

**実装のポイント**:
```typescript
if (rfidTagUid !== undefined) {
  if (tagUid) {
    // 既存タグをすべて削除してから新しいタグを1つ作成
    await tx.measuringInstrumentTag.deleteMany({ where: { measuringInstrumentId: id } });
    await tx.measuringInstrumentTag.create({
      data: { measuringInstrumentId: id, rfidTagUid: tagUid }
    });
  } else {
    // 空文字指定ならタグを削除
    await tx.measuringInstrumentTag.deleteMany({ where: { measuringInstrumentId: id } });
  }
}
```

**学んだこと**: 
- 1対多の関係でUIが1つの値のみを表示する場合、データベース側でも1対1の関係を保つ必要がある
- 更新時に既存レコードを削除してから新しいレコードを作成することで、データの正規化を保つことができる
- デバッグモードでランタイム証拠を収集することで、根本原因を正確に特定できる

**解決状況**: ✅ **解決済み**（2025-01-XX）

**関連ファイル**: 
- `apps/api/src/services/measuring-instruments/measuring-instrument.service.ts`

---

### [KB-121] 部署一覧取得エンドポイント追加とPrisma where句の重複プロパティエラー修正

**日付**: 2025-01-XX

**事象**: 
- 計測機器管理画面に`department`フィールドの表示・編集機能を追加するため、部署候補を取得するエンドポイントが必要だった
- CIでTypeScriptビルドエラーが発生: `src/routes/tools/departments.ts(21,11): error TS1117: An object literal cannot have multiple properties with the same name.`

**要因**: 
- **根本原因**: Prismaの`where`句で`department`オブジェクトに`not`プロパティが2回指定されていた
  ```typescript
  where: {
    department: {
      not: null,
      not: ''  // 重複エラー
    }
  }
  ```
- TypeScriptでは同じオブジェクトリテラル内に同じプロパティ名を複数持つことができない

**有効だった対策**: 
- ✅ **解決済み**（2025-01-XX）: `AND`条件を使用して`null`と空文字の両方を除外するように修正
  ```typescript
  where: {
    AND: [
      { department: { not: null } },
      { department: { not: '' } }
    ]
  }
  ```

**実装のポイント**:
- `/api/tools/departments`エンドポイントを追加
- 従業員マスターの`department`フィールドから重複を除いた部署一覧を返す
- `null`と空文字を除外し、重複を除去してソートした配列を返す

**学んだこと**: 
- Prismaの`where`句で複数の条件を指定する場合は`AND`条件を使用する
- TypeScriptのオブジェクトリテラルでは同じプロパティ名を複数持つことができない
- CIでのビルドエラーは、ローカルのlintチェックでは検出されない場合がある（TypeScriptの型チェックは`pnpm build`で実行される）

**解決状況**: ✅ **解決済み**（2025-01-XX）

**関連ファイル**: 
- `apps/api/src/routes/tools/departments.ts`
- `apps/api/src/routes/tools/index.ts`

---

### [KB-123] Gmail経由CSV取り込み（手動実行）の実機検証完了

**日付**: 2026-01-03

**事象**: 
- Gmail経由でのCSVファイル自動取り込み（スケジュール実行）機能の実装は完了していたが、実機検証が未実施だった
- PowerAutomateからの自動送信設定前に、手動実行での動作確認が必要だった

**検証内容**: 
- 手動実行（`POST /api/imports/schedule/verify-run-001/run`）でGmailからのCSV取得とインポート処理を検証
- 検証対象: 吊具CSV（`rigging_tools.csv`, 363バイト）
- Gmail検索クエリ: `subject:"吊具CSVインポート" is:unread`

**検証結果**: 
- ✅ **すべて正常に動作**（2026-01-03）:
  1. **Gmail検索・取得処理**: 
     - Gmail検索クエリが正常に動作し、メッセージを検出（messageId: `19b82b531643e99d`）
     - 添付ファイルのダウンロード成功（`rigging_tools.csv`, 363バイト）
     - メールのアーカイブ処理成功（処理済みメールとしてマーク）
  2. **CSVインポート処理**: 
     - CSVインポート処理が完了（`riggingGears: processed=2, created=2, updated=0`）
     - データベースに2件の吊具データが正しく保存されていることを確認
  3. **エラーチェック**: 
     - APIログにGmail CSVインポート処理関連のエラーなし
     - 認証トークン関連のエラーは想定内（クライアントアプリからの認証エラー）

**実装のポイント**:
- `GmailStorageProvider`が仕様通りに動作:
  1. Gmail検索クエリの構築（件名パターンと未読メール条件）
  2. 添付ファイルの取得（最初のメールから添付ファイルを取得）
  3. メールのアーカイブ（処理済みメールとしてアーカイブ）
  4. CSVインポート処理（データタイプに応じたインポート処理）
  5. エラーハンドリング（認証エラー時の自動リフレッシュ機能）

**学んだこと**: 
- 手動実行ではインポート履歴（`ImportJob`テーブル）にレコードが作成されない（スケジュール実行時のみ作成される仕様）
- Gmail OAuth認証が正常に動作し、アクセストークンの自動リフレッシュも機能している
- PowerAutomate設定後、スケジュール実行でのE2E検証が必要

**解決状況**: ✅ **実機検証完了**（2026-01-03）

**関連ファイル**: 
- `apps/api/src/services/backup/storage/gmail-storage.provider.ts`
- `apps/api/src/services/backup/gmail-api-client.ts`
- `apps/api/src/services/imports/csv-importer-factory.ts`
- `docs/guides/verification-checklist.md#682-gmail経由csv取り込みスケジュール実行の実機検証`

---

### [KB-124] キオスクSlackサポート機能の実装と実機検証完了

**日付**: 2026-01-03

**事象**: 
- キオスクUIから管理者への問い合わせ機能が必要だった
- ユーザーがキオスク端末で問題に遭遇した際に、管理者に直接連絡できる仕組みがなかった

**実装内容**: 
- ✅ **実装完了**（2026-01-03）:
  1. **APIエンドポイント**: `POST /api/kiosk/support`を追加
     - `x-client-key`ヘッダーによる認証
     - レート制限（1分に3件まで、端末単位）
     - メッセージのバリデーション（Zodスキーマ）
     - ClientLogへの記録（`[SUPPORT]`プレフィックス付き）
  2. **Slack通知サービス**: `sendSlackNotification`関数を実装
     - Slack Incoming Webhookを使用
     - 環境変数`SLACK_KIOSK_SUPPORT_WEBHOOK_URL`からWebhook URLを取得
     - 5秒タイムアウト処理
     - エラー時もユーザー体験を優先（エラーを再スローしない）
  3. **フロントエンドUI**: 
     - キオスクレイアウトのヘッダーに「お問い合わせ」ボタンを追加
     - `KioskSupportModal`コンポーネントを作成
     - 「よくある困りごと」の選択機能
     - 詳細メッセージの入力機能（最大500文字）
  4. **環境変数設定**: `docker-compose.server.yml`に`SLACK_KIOSK_SUPPORT_WEBHOOK_URL`を追加

**実機検証結果**: 
- ✅ **すべて正常に動作**（2026-01-03）:
  1. **UI動作**: 
     - ヘッダーの「お問い合わせ」ボタンが表示され、クリックでモーダルが開く
     - 「よくある困りごと」の選択が機能
     - メッセージ送信後、モーダルが閉じる
  2. **Slack通知**: 
     - `#general`チャンネルに通知が正常に届く
     - 通知内容: クライアントID、端末名、場所、画面、メッセージ、Request IDが含まれる
  3. **ClientLog記録**: 
     - データベースに`[SUPPORT]`プレフィックス付きで記録される
     - `kind: 'kiosk-support'`として分類される
     - コンテキスト情報（page、userMessage、clientName、location）が保存される
  4. **APIログ**: 
     - エラーなし、正常に処理（ステータスコード200、レスポンス時間77.77ms）
     - SlackWebhookの送信成功ログが記録される

**実装のポイント**:
- **セキュリティ**: 
  - Webhook URLをログに出力しない（sanitizedUrlを使用）
  - クライアントキーによる認証
  - レート制限による不正利用防止
- **ユーザー体験**: 
  - Slack通知失敗時もAPIは200を返す（エラーはログに記録）
  - モーダルは送信後自動で閉じる
  - 「よくある困りごと」で素早く選択可能
- **エラーハンドリング**: 
  - タイムアウト処理（5秒）
  - ネットワークエラー時の適切なログ記録
  - Webhook URL未設定時は警告ログのみ（通知はスキップ）

**学んだこと**: 
- Slack Incoming Webhookはシンプルで実装が容易
- 環境変数による設定管理が重要（`.env`ファイルに保存）
- ユーザー体験を優先し、エラー時も静かに失敗する設計が適切
- レート制限は端末単位（`x-client-key`）で適用することで、複数端末からの同時送信に対応

**解決状況**: ✅ **実装・実機検証完了**（2026-01-03）

**関連ファイル**: 
- `apps/api/src/routes/kiosk.ts`
- `apps/api/src/services/notifications/slack-webhook.ts`
- `apps/web/src/components/kiosk/KioskSupportModal.tsx`
- `apps/web/src/layouts/KioskLayout.tsx`
- `infrastructure/docker/docker-compose.server.yml`
- `docs/guides/verification-checklist.md#69-キオスクサポート機能slack通知`
- `docs/guides/slack-webhook-setup.md`

---

### [KB-125] キオスク専用従業員リスト取得エンドポイント追加

**日付**: 2026-01-03

**事象**:
- キオスクUIのお問い合わせフォームで、送信者を社員名簿から選択する機能を実装する必要があった
- 既存の`/api/tools/employees`エンドポイントはJWT認証が必要で、キオスク画面から`x-client-key`のみではアクセスできない
- E2Eテストで`/api/tools/employees`へのリクエストが401エラー（認証トークンが必要）を返していた

**要因**:
- **根本原因**: `/api/tools/employees`エンドポイントは`authorizeRoles('ADMIN', 'MANAGER', 'VIEWER')`を使用しており、JWT認証が必要
- キオスク画面からは`x-client-key`のみでアクセスするため、認証エラーが発生していた

**有効だった対策**:
- ✅ **解決済み**（2026-01-03）: キオスク専用の従業員リスト取得エンドポイント`GET /api/kiosk/employees`を追加
  - `x-client-key`認証のみでアクセス可能
  - クライアントデバイスの存在確認を認証として使用
  - アクティブな従業員のみを取得（基本情報のみ: `id`, `displayName`, `department`）
  - セキュリティを考慮し、機密情報（`employeeCode`, `contact`など）は返さない

**実装のポイント**:
```typescript
// apps/api/src/routes/kiosk.ts
app.get('/kiosk/employees', { config: { rateLimit: false } }, async (request) => {
  const rawClientKey = request.headers['x-client-key'];
  const clientKey = normalizeClientKey(rawClientKey);
  
  if (!clientKey) {
    throw new ApiError(401, 'クライアントキーが必要です', undefined, 'CLIENT_KEY_REQUIRED');
  }

  // クライアントデバイスの存在確認（認証として使用）
  const clientDevice = await prisma.clientDevice.findUnique({
    where: { apiKey: clientKey }
  });

  if (!clientDevice) {
    throw new ApiError(401, '無効なクライアントキーです', undefined, 'INVALID_CLIENT_KEY');
  }

  // アクティブな従業員のみを取得（基本情報のみ）
  const employees = await prisma.employee.findMany({
    where: {
      status: 'ACTIVE'
    },
    select: {
      id: true,
      displayName: true,
      department: true
    },
    orderBy: {
      displayName: 'asc'
    }
  });

  return { employees };
});
```

**学んだこと**:
- キオスク画面からアクセスするエンドポイントは、`x-client-key`認証のみでアクセス可能にする必要がある
- セキュリティを考慮し、必要最小限の情報のみを返す（機密情報は除外）
- 既存のエンドポイントを変更するのではなく、専用のエンドポイントを追加することで、既存機能への影響を避けられる

**解決状況**: ✅ **解決済み**（2026-01-03）

**関連ファイル**:
- `apps/api/src/routes/kiosk.ts`
- `apps/web/src/api/client.ts`
- `apps/web/src/api/hooks.ts`
- `apps/web/src/components/kiosk/KioskSupportModal.tsx`

---

### [KB-126] キオスクUIで自端末の温度表示機能追加

**EXEC_PLAN.md参照**: 温度表示ロジックの調査と実装（2026-01-03）

**事象**: 
- Pi4のキオスクUIで管理コンソールと同じ温度（Pi5の温度）が表示されていた
- ユーザー要望: キオスクUIで自端末（Pi4）の温度を表示したい

**要因**: 
- `KioskLayout.tsx`で`useSystemInfo()`を使用しており、`GET /api/system/system-info`がPi5の温度を返していた
- `x-client-key`と`status-agent`の`clientId`が紐づいていなかった

**有効だった対策**: 
- ✅ **解決済み**（2026-01-03）:
  1. `ClientDevice.statusClientId`フィールドを追加し、`x-client-key`と`status-agent`の`clientId`を紐づけ
  2. `POST /api/clients/status`で`status-agent`が送信する際に`ClientDevice.statusClientId`を更新
  3. `GET /api/kiosk/config`エンドポイントを拡張し、`ClientDevice.statusClientId`から`ClientStatus`を取得して`clientStatus`を返却
  4. `KioskLayout.tsx`で`kioskConfig?.clientStatus`を使用して自端末の温度を表示
  5. 実機検証完了（Pi4のキオスクUIで自端末の温度が正しく表示されることを確認）

**学んだこと**:
- `x-client-key`と`status-agent`の`clientId`を紐づけることで、キオスクUIから自端末の`ClientStatus`を取得できる
- `ClientDevice.statusClientId`フィールドを追加することで、`x-client-key`から該当端末の`ClientStatus`を特定できる
- 既存の`GET /api/kiosk/config`エンドポイントを拡張することで、新規エンドポイントを追加せずに機能を実装できる

**解決状況**: ✅ **解決済み**（2026-01-03）

**関連ファイル**:
- `apps/api/src/routes/kiosk.ts`
- `apps/api/src/routes/clients.ts`
- `apps/api/prisma/schema.prisma`
- `apps/web/src/layouts/KioskLayout.tsx`
- `apps/web/src/api/client.ts`
- `apps/web/src/api/hooks.ts`
- `docs/investigation/temperature-display-investigation.md`

---

### [KB-131] APIコンテナがSLACK_KIOSK_SUPPORT_WEBHOOK_URL環境変数の空文字で再起動ループする問題

**日付**: 2026-01-04

**事象**:
- APIコンテナ（`docker-api-1`）が再起動を繰り返し、正常に起動しない
- `docker logs docker-api-1`で確認すると、Zodバリデーションエラーが発生している
- エラーメッセージ: `ZodError: [{"validation":"url","code":"invalid_string","message":"Invalid url","path":["SLACK_KIOSK_SUPPORT_WEBHOOK_URL"]}]`

**要因**:
- **根本原因**: `docker-compose.server.yml`で`SLACK_KIOSK_SUPPORT_WEBHOOK_URL: ${SLACK_KIOSK_SUPPORT_WEBHOOK_URL:-}`と設定されており、環境変数が未設定の場合でも**空文字が環境変数として注入**される
- `apps/api/src/config/env.ts`で`SLACK_KIOSK_SUPPORT_WEBHOOK_URL: z.string().url().optional()`と定義されているが、Zodの`optional()`は`undefined`を許可するが**空文字は許可しない**ため、バリデーションエラーが発生していた
- 環境変数が空文字の場合、`z.string().url()`が空文字をURLとして検証しようとして失敗し、プロセスが起動時にクラッシュして再起動ループに陥っていた

**有効だった対策**:
- ✅ **解決済み**（2026-01-04）: `apps/api/src/config/env.ts`で`z.preprocess`を使用して、空文字を`undefined`に変換してからURL検証するように修正
  ```typescript
  // NOTE:
  // docker-compose.server.yml では `${SLACK_KIOSK_SUPPORT_WEBHOOK_URL:-}` により
  // 未設定時でも空文字が注入されるため、空文字は undefined として扱う。
  SLACK_KIOSK_SUPPORT_WEBHOOK_URL: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().url().optional()
  )
  ```
- これにより、環境変数が未設定または空文字の場合、`undefined`として扱われ、`optional()`により検証がスキップされる

**実機検証結果**:
- ✅ **すべて正常に動作**（2026-01-04）:
  1. **APIコンテナ**: `docker-api-1`が正常に起動し、再起動ループが停止
  2. **ヘルスチェック**: `https://<Pi5 の Tailscale IP>/api/system/health`がHTTP 200を返す
  3. **サイネージ画像**: `https://<Pi5 の Tailscale IP>/api/signage/current-image`が正常に取得できる（約419KB）
  4. **ストレージメンテナンス**: `storage-maintenance.timer`が有効化され、次回実行予定が設定されている

**学んだこと**:
- Docker Composeの`${VAR:-}`構文は、環境変数が未設定の場合でも**空文字を注入**するため、Zodの`optional()`だけでは対応できない
- `z.preprocess`を使用して、空文字を`undefined`に変換してから検証することで、環境変数の未設定と空文字を区別できる
- 環境変数のバリデーションでは、空文字と`undefined`の違いを考慮する必要がある
- APIコンテナの再起動ループは、起動時のバリデーションエラーが原因であることが多い
- `docker-compose.server.yml`で`${VAR:-}`構文を使用する場合、空文字が注入されることを考慮してバリデーションロジックを設計する必要がある

**解決状況**: ✅ **解決済み**（2026-01-04）

**関連ファイル**:
- `apps/api/src/config/env.ts`（環境変数のバリデーション）
- `infrastructure/docker/docker-compose.server.yml`（環境変数の設定）

**推奨対策**:
- 環境変数が`optional`の場合、`z.preprocess`で空文字を`undefined`に変換してから検証する
- Docker Composeの`${VAR:-}`構文を使用する場合、空文字が注入されることを考慮する
- 起動時のバリデーションエラーは、コンテナの再起動ループを引き起こすため、早期に発見・修正する
- 環境変数のバリデーションでは、`z.string().url().optional()`ではなく、`z.preprocess`で空文字を`undefined`に変換してから検証するパターンを推奨

---

### [KB-132] WebRTCシグナリングルートのダブルプレフィックス問題

**EXEC_PLAN.md参照**: feat/webrtc-voice-call実装（2026-01-04〜05）

**事象**: 
- WebRTCシグナリングエンドポイント`/api/webrtc/signaling`にアクセスすると`Route GET:/api/webrtc/webrtc/signaling not found`エラーが発生
- クライアント側で即座に「WebSocket connection error」ダイアログが表示

**要因**: 
- `apps/api/src/routes/webrtc/index.ts`で`prefix: '/webrtc'`を設定
- `apps/api/src/routes/webrtc/signaling.ts`で`/webrtc/signaling`と定義
- 結果として`/webrtc/webrtc/signaling`のダブルプレフィックスが発生

**有効だった対策**: 
- ✅ **解決済み**（2026-01-05）: `signaling.ts`のルート定義を`/webrtc/signaling`から`/signaling`に変更
- プレフィックスが親ルーターで設定されている場合、子ルートではプレフィックスを含めない

**学んだこと**:
- Fastifyのサブルーター（`fastify.register`）でprefixを設定する場合、子ルートはプレフィックスを重複して含めない
- APIログの`Route GET:/xxx not found`メッセージから、実際にルーティングされたパスを確認できる
- `curl`でエンドポイントを直接テストしてルーティングを確認することが有効

**解決状況**: ✅ **解決済み**（2026-01-05）

**関連ファイル**:
- `apps/api/src/routes/webrtc/index.ts`
- `apps/api/src/routes/webrtc/signaling.ts`

---

### [KB-133] @fastify/websocketのconnection.socketがundefinedになる問題

**EXEC_PLAN.md参照**: feat/webrtc-voice-call実装（2026-01-04〜05）

**事象**: 
- WebSocket接続時に`TypeError: Cannot read properties of undefined (reading 'on')`が発生
- APIログで接続試行は確認できるが、即座にエラーで切断
- クライアント側で連続的に「WebSocket connection error」アラートが表示

**要因**: 
- `@fastify/websocket`のバージョンや環境によって、コールバック引数の形状が異なる
- 一部の環境では`connection.socket`が存在せず、`connection`自体がWebSocketオブジェクト
- 型定義と実際の動作が一致しない場合がある

**有効だった対策**: 
- ✅ **解決済み**（2026-01-05）: WebSocketオブジェクト取得を堅牢化
```typescript
const maybeSocket = (connection as unknown as { socket?: unknown }).socket ?? connection;
const socket = maybeSocket as unknown as WebSocketLike;
```
- `socket.on`、`socket.send`、`socket.close`メソッドの存在確認を追加
- 存在しない場合は早期リターン

**学んだこと**:
- `@fastify/websocket`の`connection`引数は環境によって形状が異なる可能性がある
- 型定義に頼らず、実際のオブジェクト形状をログで確認することが重要
- 防御的コーディング（メソッド存在確認）でライブラリの動作差分を吸収する

**解決状況**: ✅ **解決済み**（2026-01-05）

**関連ファイル**:
- `apps/api/src/routes/webrtc/signaling.ts`
- `apps/api/src/routes/webrtc/types.ts`（`WebSocketLike`インターフェース）

---

### [KB-134] WebSocket接続の5分タイムアウト問題とkeepalive対策

**EXEC_PLAN.md参照**: feat/webrtc-voice-call実装（2026-01-04〜05）

**事象**: 
- WebRTC通話が約5分（319〜331秒）で自動的に切断される
- WebSocket `onclose`イベントで`code: 1006`（異常終了）が記録される
- RTCPeerConnection自体は正常に接続・維持されている

**要因**: 
- ネットワーク機器（ルーター、プロキシ、ロードバランサー等）がアイドル状態のWebSocket接続をタイムアウトで切断
- 一般的なネットワーク機器のアイドルタイムアウトは5分程度

**有効だった対策**: 
- ✅ **解決済み**（2026-01-05）: WebSocket keepalive機能を実装
- **クライアント側**（`useWebRTCSignaling.ts`）: 30秒ごとに`{ type: 'ping', timestamp: Date.now() }`を送信
- **サーバー側**（`signaling.ts`）: `ping`受信時に`{ type: 'pong', timestamp: ... }`を返送
- `SignalingMessage`型に`ping`と`pong`を追加

**実装詳細**:
```typescript
// クライアント側: 30秒間隔でping送信
keepaliveIntervalRef.current = window.setInterval(() => {
  if (socketRef.current?.readyState === WebSocket.OPEN) {
    socketRef.current.send(JSON.stringify({ type: 'ping', timestamp: Date.now() }));
  }
}, 30000);

// サーバー側: pingを受信したらpongを返送
if (data.type === 'ping') {
  socket.send(JSON.stringify({ type: 'pong', timestamp: data.payload?.timestamp || Date.now() }));
  return;
}
```

**学んだこと**:
- WebSocket接続はネットワーク機器によってアイドルタイムアウトで切断される可能性がある
- 30秒間隔のkeepaliveで5分タイムアウトを回避できる
- `code: 1006`はネットワークレベルの異常終了を示す（アプリケーションエラーではない）
- keepaliveはPing Pong両方向で実装し、通信パスの健全性を確認する

**解決状況**: ✅ **解決済み**（2026-01-05）

**関連ファイル**:
- `apps/web/src/features/webrtc/hooks/useWebRTCSignaling.ts`
- `apps/api/src/routes/webrtc/signaling.ts`
- `apps/web/src/features/webrtc/types.ts`
- `apps/api/src/routes/webrtc/types.ts`

---

### [KB-185] CSVダッシュボードのgmailSubjectPattern設定UI改善

**実装日時**: 2026-01-XX

**事象**: 
- CSVダッシュボードのGmail件名パターン（`gmailSubjectPattern`）を管理コンソールから設定できない
- CSVインポートスケジュールでCSVダッシュボードを選択する際、Gmail件名パターンを個別に設定する必要がある

**要因**: 
- `CsvDashboard`モデルに`gmailSubjectPattern`フィールドは追加されていたが、管理コンソールUIに設定フィールドがなかった
- `CsvDashboardsPage.tsx`に`gmailSubjectPattern`の入力フィールドが実装されていなかった

**実施した対策**: 
- ✅ **管理コンソールUIに設定フィールド追加**: `CsvDashboardsPage.tsx`に「Gmail件名パターン」入力フィールドを追加
- ✅ **APIスキーマ更新**: `csvDashboardCreateSchema`と`csvDashboardUpdateSchema`に`gmailSubjectPattern`を追加
- ✅ **型定義更新**: `CsvDashboardCreateInput`と`CsvDashboardUpdateInput`に`gmailSubjectPattern`を追加
- ✅ **CSVインポートスケジューラー修正**: `CsvImportScheduler`でCSVダッシュボードの`gmailSubjectPattern`を取得するように修正
- ✅ **取り込み責務の集約**: CSVダッシュボードの取得・取り込みは`CsvDashboardImportService`に集約し、スケジューラーの責務を薄く維持

**実装の詳細**:
1. **管理コンソールUI**: `apps/web/src/pages/admin/CsvDashboardsPage.tsx`を修正
   - `gmailSubjectPattern`状態変数を追加
   - 「Gmail件名パターン」入力フィールドを追加
   - `updateCsvDashboard`のペイロードに`gmailSubjectPattern`を含める
2. **APIスキーマ**: `apps/api/src/routes/csv-dashboards/schemas.ts`を修正
   - `csvDashboardCreateSchema`と`csvDashboardUpdateSchema`に`gmailSubjectPattern: z.string().optional().nullable()`を追加
3. **型定義**: `apps/api/src/services/csv-dashboard/csv-dashboard.types.ts`を修正
   - `CsvDashboardCreateInput`と`CsvDashboardUpdateInput`に`gmailSubjectPattern?: string | null;`を追加
4. **CSVインポートスケジューラー**: `apps/api/src/services/imports/csv-import-scheduler.ts`を修正
   - CSVダッシュボードの`gmailSubjectPattern`を`dashboard.gmailSubjectPattern`から取得
5. **CSVダッシュボード取り込み**: `apps/api/src/services/csv-dashboard/csv-dashboard-import.service.ts`に取得〜保存〜取り込みを集約

**学んだこと**:
1. **設定の一元管理**: CSVダッシュボードごとにGmail件名パターンを設定することで、スケジュール設定を簡素化
2. **UIとAPIの整合性**: フロントエンドの型定義（`client.ts`）とバックエンドの型定義（`csv-dashboard.types.ts`）を同期する必要がある
3. **スキーマバリデーション**: Zodスキーマで`optional().nullable()`を使用することで、`null`と`undefined`の両方に対応可能
4. **責務の分離**: CSVダッシュボード取り込みは専用サービスに集約し、スケジューラーの責務を薄く保つ

**解決状況**: ✅ **実装完了・CI成功・実機検証完了**（2026-01-XX）

**実機検証結果**: ✅ **正常動作**（2026-01-XX）
- 管理コンソールでCSVダッシュボードの「Gmail件名パターン」を設定できることを確認
- 設定した`gmailSubjectPattern`がCSVインポートスケジューラーで使用されることを確認

**関連ファイル**:
- `apps/web/src/pages/admin/CsvDashboardsPage.tsx`（UI修正）
- `apps/api/src/routes/csv-dashboards/schemas.ts`（スキーマ更新）
- `apps/api/src/services/csv-dashboard/csv-dashboard.types.ts`（型定義更新）
- `apps/api/src/services/imports/csv-import-scheduler.ts`（スケジューラー修正）
- `apps/api/src/services/csv-dashboard/csv-dashboard-import.service.ts`（取り込み集約）
- `apps/web/src/api/client.ts`（型定義更新）

---

### [KB-186] CsvImportSubjectPatternモデル追加による設計統一（マスターデータインポートの件名パターンDB化）

**作成日時**: 2026-01-XX

**事象**: 
- マスターデータ（従業員・工具・計測機器・吊具）のGmail件名パターンが`backup.json`に保存されており、DBと設定ファイルの二重管理になっている
- CSVダッシュボードの`gmailSubjectPattern`はDBに保存されているが、マスターデータの件名パターンは`backup.json`に保存されている

**要因**: 
- マスターデータのGmail件名パターンが`backup.json`の`csvImportSubjectPatterns`に保存されていた
- CSVダッシュボードの`gmailSubjectPattern`はDBに保存されているため、設計が統一されていない

**実施した対策（完了）**: 
- ✅ **CsvImportSubjectPatternモデル追加**: Prismaスキーマに`CsvImportSubjectPattern`モデルを追加（`schema.prisma:578-591`）
- ✅ **seed.tsにデフォルトデータ追加**: `backup.json`からDBへ移行するためのデフォルトデータを`seed.ts`に追加
- ✅ **件名候補の分離**: `CsvImportSourceService` + `CsvImportSubjectPatternProvider` を導入し、件名候補生成を専用サービスへ分離
- ✅ **スケジューラー統合**: `CsvImportExecutionService` 経由でDBパターンを解決し、`target.source`はフォールバックとして追加
- ✅ **キャッシュでスケール対応**: 1回の実行内で`importType`単位に候補パターンをキャッシュしてDB往復を削減
- ✅ **取得元の詳細隔離**: Gmail特有のエラー処理は`CsvImportSourceService`内に閉じ込め、スケジューラーは取得元非依存に

**実装の詳細**:
1. **Prismaスキーマ**: `apps/api/prisma/schema.prisma`に`CsvImportSubjectPattern`モデルを追加
   ```prisma
   model CsvImportSubjectPattern {
     id          String   @id @default(uuid())
     importType  String   // インポートタイプ（employees, items, measuringInstruments, riggingGears）
     pattern     String   // Gmail件名パターン
     priority    Int      @default(0) // 優先順位（数値が小さいほど優先）
     enabled     Boolean  @default(true)
     createdAt   DateTime @default(now())
     updatedAt   DateTime @updatedAt

     @@unique([importType, pattern])
     @@index([importType])
     @@index([importType, enabled])
     @@index([priority])
   }
   ```
2. **seed.ts更新**: `apps/api/prisma/seed.ts`にデフォルトデータを追加
   - `backup.json`の`csvImportSubjectPatterns`からDBへ移行するためのデフォルトデータ
3. **取得サービスの導入**: `apps/api/src/services/imports/csv-import-source.service.ts`
   - DBの候補 + 旧`target.source`を候補に統合し、順に取得
4. **スケジューラー統合**: `apps/api/src/services/imports/csv-import-execution.service.ts`
   - `CsvImportSourceService`を使用して取得、`CsvImportScheduler`は薄いオーケストレーターへ
5. **互換性維持**: `backup-config.ts`の`csvImportSubjectPatterns`はdeprecateとして残置

**トラブルシューティング**:
- **Gmailで一致しない**: `CsvImportSubjectPattern`が`enabled: true`で登録されているか、件名が候補と一致しているかを確認
- **旧設定の影響**: `target.source`はフォールバックとして候補に追加されるため、意図しない一致があればスケジュールの`target.source`を見直す
- **候補が空になる**: DB側の`CsvImportSubjectPattern`が空の場合でも、`target.source`が空文字だと候補が生成されない

**解決状況**: ✅ **実装完了（DB化・スケジューラー統合・互換性維持）**

**関連ファイル**:
- ✅ `apps/api/prisma/schema.prisma`（`CsvImportSubjectPattern`モデル追加済み）
- ✅ `apps/api/prisma/seed.ts`（デフォルトデータ追加済み）
- ✅ `apps/api/src/services/imports/csv-import-source.service.ts`（候補生成と取得の分離）
- ✅ `apps/api/src/services/imports/csv-import-subject-pattern.provider.ts`（DBアクセス抽象化）
- ✅ `apps/api/src/services/imports/csv-import-execution.service.ts`（スケジューラー統合）
- ✅ `apps/api/src/services/imports/csv-import-scheduler.ts`（オーケストレーター化）
- ✅ `apps/api/src/services/backup/backup-config.ts`（`csvImportSubjectPatterns`は互換性のため残置）

**参照**: `docs/plans/production-schedule-kiosk-execplan.md`の「実装順序4: 設計統一（残タスク）」を参照

---

### [KB-187] CSVインポートスケジュール作成時のID自動生成とNoMatchingMessageErrorハンドリング改善

**実装日時**: 2026-01-20

**事象**: 
- CSVインポートスケジュール作成時に、`csvDashboards`タイプを選択してもIDが自動入力されず、手動入力が必要だった
- Gmailに該当する未読メールがない場合、`NoMatchingMessageError`が発生し、500エラーになっていた
- アラート生成スクリプト（`generate-alert.sh`）が括弧を含むメッセージでシェル実行エラーを起こしていた

**要因**: 
- CSVダッシュボード選択時にスケジュールIDと名前の自動生成ロジックが実装されていなかった
- `CsvDashboardImportService.ingestTargets`で`NoMatchingMessageError`を捕捉せず、上位に伝播していた
- `ImportAlertService`が`exec(string)`でシェル実行しており、括弧や改行を含む文字列でエスケープが破綻していた

**実施した対策**: 
- ✅ **ID自動生成機能追加**: `CsvImportSchedulePage.tsx`でCSVダッシュボード選択時にスケジュールIDと名前を自動生成（形式: `csv-import-${dashboardName.toLowerCase().replace(/\s+/g, '-')}`）
- ✅ **NoMatchingMessageErrorハンドリング**: `CsvDashboardImportService.ingestTargets`で`NoMatchingMessageError`を捕捉し、該当ダッシュボードをスキップして処理を継続
- ✅ **アラート生成の改善**: `ImportAlertService`を`execFile`に変更し、引数配列として渡すことでシェルエスケープ問題を回避

**実装の詳細**:
1. **フロントエンド（ID自動生成）**: `apps/web/src/pages/admin/CsvImportSchedulePage.tsx`
   - CSVダッシュボード選択時の`onChange`で、選択されたダッシュボード名からIDと名前を自動生成
   - 編集時は既存IDを変更しない（新規作成時のみ自動生成）
   - IDフィールドにプレースホルダーを追加し、自動生成であることを明示

2. **バックエンド（NoMatchingMessageErrorハンドリング）**: `apps/api/src/services/csv-dashboard/csv-dashboard-import.service.ts`
   - `downloadCsv`呼び出しを`try-catch`で囲み、`NoMatchingMessageError`を捕捉
   - エラー時はログに記録し、該当ダッシュボードをスキップして次のダッシュボード処理を継続
   - 空の結果（`{}`）を返すことで、スケジューラー側でエラーにならないようにする

3. **アラート生成の改善**: `apps/api/src/services/imports/import-alert.service.ts`
   - `exec(string)`から`execFile`に変更し、引数配列として渡すことでシェルエスケープ問題を回避
   - 括弧や改行を含むメッセージでも安全に実行可能

**トラブルシューティング**:
- **Gmailで一致しない**: メールがない場合は正常にスキップされ、エラーにならない。メール送信後に再実行すれば取り込まれる
- **IDが自動生成されない**: ブラウザのキャッシュをクリアし、ページを再読み込みする
- **アラート生成エラー**: `execFile`への変更により、括弧や改行を含むメッセージでも正常に動作する

**運用メモ**:
- CSVダッシュボードの列定義（`columnDefinitions`）は管理コンソール（`/admin/csv-dashboards`）で確認・編集可能
- 変更可能なのは表示名/CSVヘッダー候補/必須フラグ/表示順のみ（`internalName`と`dataType`は表示のみ）
- CSVプレビュー解析でヘッダー照合を行い、必須列不足や未知ヘッダーを事前確認する

**学んだこと**:
1. **UIの自動化**: ユーザー入力の手間を減らすため、選択に基づく自動生成は有効
2. **エラーハンドリングの粒度**: メールがないことは「エラー」ではなく「スキップ可能な状態」として扱うことで、UXが向上
3. **シェル実行の安全性**: `exec(string)`はシェルエスケープが複雑になるため、`execFile`で引数配列を渡す方が安全

**解決状況**: ✅ **実装完了・CI成功・実機検証完了**（2026-01-20）

**実機検証結果**: ✅ **正常動作**（2026-01-20）
- CSVダッシュボード選択時にIDと名前が自動生成されることを確認
- Gmailに該当メールがない場合でも、エラーではなく正常に完了することを確認
- アラート生成が正常に動作することを確認

**関連ファイル**:
- `apps/web/src/pages/admin/CsvImportSchedulePage.tsx`（ID自動生成）
- `apps/api/src/services/csv-dashboard/csv-dashboard-import.service.ts`（NoMatchingMessageErrorハンドリング）
- `apps/api/src/services/imports/import-alert.service.ts`（アラート生成改善）

---

### [KB-188] CSVインポート実行エンドポイントでのApiError statusCode尊重

**EXEC_PLAN.md参照**: production-schedule-kiosk-execplan.md (2026-01-21)

**事象**: 
- CSVインポート実行時に列不一致エラーが発生すると、ブラウザコンソールに500 Internal Server Errorが記録される
- UIには適切なエラーメッセージが表示されるが、HTTPステータスコードが500（サーバー側の問題）になっている
- 列不一致はクライアント側の問題（CSVファイルの列構成が設定と一致しない）なので、400 Bad Requestが適切

**要因**: 
- `apps/api/src/routes/imports.ts`の`POST /imports/schedule/:id/run`エンドポイントで、`ApiError`の`statusCode`を無視して常に500に変換していた
- `error instanceof ApiError`のチェックがなく、`ApiError`の`statusCode`（例: 400）が無視されていた

**有効だった対策**: 
- ✅ **解決済み**（2026-01-21）: `ApiError`の場合は`statusCode`を尊重して再スローするように修正
- `error instanceof ApiError`のチェックを最初に行い、`ApiError`の場合はその`statusCode`を尊重して再スロー
- それ以外の`Error`の場合のみ、500に変換

**実装詳細**:
```typescript
// apps/api/src/routes/imports.ts
} catch (error) {
  request.log.error({ err: error, scheduleId: id }, '[CSV Import Schedule] Manual import failed');
  
  // ApiErrorの場合はstatusCodeを尊重して再スロー
  if (error instanceof ApiError) {
    throw error;
  }
  
  if (error instanceof Error) {
    // スケジュールが見つからないエラーの場合のみ404
    if (
      error.message.includes('スケジュールが見つかりません') ||
      error.message.toLowerCase().includes('schedule not found')
    ) {
      throw new ApiError(404, `スケジュールが見つかりません: ${id}`);
    }
    throw new ApiError(500, `インポート実行に失敗しました: ${error.message}`);
  }
  throw new ApiError(500, 'インポート実行に失敗しました');
}
```

**トラブルシューティング**:
- **500エラーが続く**: ブラウザのキャッシュをクリアし、ページを再読み込みする。デプロイが完了しているか確認する
- **400エラーが表示される**: これは正常な動作。CSVファイルの列構成を確認し、管理コンソールで列定義の候補を追加する

**学んだこと**:
1. **エラーハンドリングの階層**: `ApiError`の`statusCode`を尊重することで、適切なHTTPステータスコードを返せる
2. **エラーの分類**: クライアント側の問題（400）とサーバー側の問題（500）を適切に区別することで、デバッグが容易になる
3. **ブラウザコンソールのエラー**: 400エラーは正常なエラーハンドリングの結果。UIに適切なメッセージが表示されていれば問題ない

**解決状況**: ✅ **実装完了・CI成功・実機検証完了**（2026-01-21）

**実機検証結果**: ✅ **正常動作**（2026-01-21）
- CSVインポート実行時に列不一致エラーが発生すると、ブラウザコンソールに400 Bad Requestが記録されることを確認
- UIには適切なエラーメッセージ（「見つからなかった列: 管理番号」「候補: managementNumber, 管理番号」「対応: CSVヘッダー行を確認し...」）が表示されることを確認

**関連ファイル**:
- `apps/api/src/routes/imports.ts`（エラーハンドリング修正）
- `apps/api/src/services/csv-dashboard/csv-dashboard-ingestor.ts`（CSV_HEADER_MISMATCHエラー生成）
- `apps/api/src/services/imports/csv-import-scheduler.ts`（アラートメッセージ改善）

---

### [KB-189] Gmailに同件名メールが溜まる場合のCSVダッシュボード取り込み仕様（どの添付を取るか）

**EXEC_PLAN.md参照**: production-schedule-kiosk-execplan.md（実装順序3 / MeasuringInstrumentLoans）

**事象**:
- PowerAutomateが「アイテム追加/変更のたびにメール送信」すると、Gmailに同件名のメールが短時間に多数たまる
- CSVインポートの手動実行/スケジュール実行で、期待したCSV（最新/特定の添付）ではなく別のメール添付が取り込まれるように見える
- 取り込みが「列構成不一致」になったり、逆に「一部しか更新されない」ように見える

**要因（現行仕様）**:
- CSVダッシュボード（`csvDashboards`）のGmail取得は「未読」検索でヒットした中から、**先頭1通の最初の添付**のみを取得する実装になっている
  - 検索クエリ: `subject:"<CsvDashboard.gmailSubjectPattern>" is:unread`（送信元制限 `from:` は設定がある場合のみ）
  - 取得件数: Gmail API `users.messages.list` で最大10件（`maxResults: 10`）
  - 対象メール: 検索結果の先頭（`messageIds[0]`）
  - 対象添付: multipartを再帰探索して最初に見つかった添付（`attachmentId`）
- 処理後は「アーカイブ（INBOXラベル削除）」のみで、未読フラグは維持される

**実装箇所（根拠）**:
- `apps/api/src/services/backup/storage/gmail-storage.provider.ts`
  - `buildSearchQuery()` が `is:unread` を付与
  - `downloadWithMetadata()` が `messageIds[0]` の添付を取得し、`archiveMessage()` を呼ぶ
- `apps/api/src/services/backup/gmail-api-client.ts`
  - `searchMessages()` が `maxResults: 10` で一覧を取得
  - `getFirstAttachment()` が最初に見つかった添付を採用

**対策（運用）**:
1. **PowerAutomateを“イベント毎”ではなく“スナップショット定期送信”に変更**（例: 5分/15分ごとに最新CSVを1通送る）
2. **本システム側のスケジュール頻度を上げる**（送信頻度と整合させる）
   - ✅ **実装完了**（2026-01-23）: 管理コンソール「CSVインポートスケジュール」で **「間隔（N分ごと）」** を選択可能（最小5分）
   - 例: 10分ごと → `*/10 * * * *` が保存される
   - 詳細は [KB-191](#kb-191-csvインポートスケジュールの間隔設定機能実装10分ごと等の細かい頻度設定) を参照
3. **同件名の未読を溜めない運用**（取り込ませたいメールを未読1通に揃える）
4. **列定義の不一致を避ける**: 取り込み前に管理コンソールの「CSVプレビュー（ヘッダー照合）」で確認し、必要なら列定義の候補を追加/調整する

**学んだこと**:
- 本システムのCSVダッシュボード取り込みは「メール（CSVスナップショット）単位」であり、借用/返却の全イベントを逐次追跡する設計ではない
- 高頻度更新が必要なら、上流（PowerAutomate）で集約し、下流（本システム）は一定間隔で最新状態を取り込むのが安全

**解決状況**: ✅ **仕様把握・運用指針を整理・実装完了**（2026-01-23）

---

### [KB-190] Gmail OAuthのinvalid_grantでCSV取り込みが500になる

**日付**: 2026-01-22

**事象**:
- 管理コンソール「Gmail設定 > トークン更新」で500が返る
- CSVインポート手動実行で `Failed to search messages: invalid_grant` が出て500になる

**要因**:
- Gmail OAuthのrefresh tokenが無効化されていた（`invalid_grant`）
- 失効時の例外が500に変換され、再認可が必要な状態であることがUIから分からなかった
- Gmailのrefresh失敗時にlocalへフォールバックする挙動があり、正常に見えるが取り込みが無反映になる可能性があった

**有効だった対策**:
- ✅ `invalid_grant` を **再認可必須**として分類し、`401`で明示的に返す
- ✅ Gmail経由の取り込みは **silent fallback を抑止**し、運用に再認可が必要であることを通知
- ✅ 管理コンソールのエラーメッセージを「再認可が必要」へ寄せる

**学んだこと**:
- 個人Gmailでは `invalid_grant` は自動復旧できないため、再認可導線が必須
- エラーは500ではなく運用判断できるHTTPステータス（401/400）で返すべき

**解決状況**: ✅ **実装完了・運用導線整理**（2026-01-22）

**関連ファイル**:
- `apps/api/src/services/backup/gmail-oauth.service.ts`
- `apps/api/src/routes/gmail/oauth.ts`
- `apps/api/src/routes/imports.ts`
- `apps/api/src/services/backup/storage-provider-factory.ts`
- `apps/web/src/pages/admin/GmailConfigPage.tsx`
- `apps/web/src/pages/admin/CsvImportSchedulePage.tsx`

---

### [KB-191] CSVインポートスケジュールの間隔設定機能実装（10分ごと等の細かい頻度設定）

**日付**: 2026-01-23

**事象**:
- CSVインポートスケジュールが1日1回（曜日+時刻）のみで、10分ごとなどの細かい頻度設定ができなかった
- PowerAutomateからGmail経由でCSVが送信されるタイミングが不定なため、Raspberry Pi側で頻度を上げて取得したいが、UIから設定できなかった
- バックエンドは`node-cron`を使用し、cron形式（例: `"*/10 * * * *"` = 10分ごと）に対応済みだったが、UIが対応していなかった

**要因**:
- UIが「時刻指定」モード（`"0 2 * * 1"` = 毎週月曜2時）のみで、間隔指定（`"*/10 * * * *"` = 10分ごと）に対応していなかった
- cron形式の解析・生成ロジックがUIに実装されていなかった
- 既存のcronスケジュールをUIで編集する際に、複雑な形式（編集不可）とシンプルな形式（編集可能）を区別する仕組みがなかった

**有効だった対策**:
- ✅ **UIに「間隔（N分ごと）」モードを追加**（2026-01-23）:
  1. **スケジュールモードの追加**: `ScheduleMode`型（`'timeOfDay' | 'intervalMinutes' | 'custom'`）を追加
  2. **UIモード選択**: 「時刻指定」と「間隔指定」のボタンで切り替え可能に
  3. **間隔プリセット**: 5分、10分、15分、30分、60分のプリセットを提供
  4. **cron解析機能**: 既存のcronスケジュールを解析し、UIで編集可能かどうかを判定
  5. **cron生成機能**: UIの入力（時刻+曜日、または間隔+曜日）からcron文字列を生成

- ✅ **最小5分間隔の制限を多層防御で実装**:
  1. **UI側**: `MIN_INTERVAL_MINUTES = 5`を定数化し、間隔入力時にバリデーション
  2. **API側**: Zodスキーマの`.superRefine`でcron形式と最小間隔を検証（`node-cron`の`validate`を使用）
  3. **スケジューラー側**: `CsvImportScheduler.start()`で間隔を抽出し、5分未満の場合は警告ログを出力してスキップ（`backup.json`を手動編集した場合の防御）

- ✅ **既存cronの解析・表示機能を実装**:
  1. **cron解析ユーティリティ**: `csv-import-schedule-utils.ts`に`parseCronSchedule`関数を実装
  2. **編集可能性の判定**: シンプルな形式（時刻指定、間隔指定）は編集可能、それ以外は`custom`として表示
  3. **人間可読形式の表示**: `formatScheduleForDisplay`関数でcron文字列を日本語で表示（例: `"*/10 * * * 1,3"` → `"毎週月、水の10分ごと"`）

**実装の詳細**:
1. **UI実装**: `apps/web/src/pages/admin/CsvImportSchedulePage.tsx`
   - `scheduleMode`、`intervalMinutes`、`scheduleEditable`状態を追加
   - モード選択ボタン、間隔入力（プリセット+手動入力）、編集不可警告を実装

2. **cron解析ユーティリティ**: `apps/web/src/pages/admin/csv-import-schedule-utils.ts`（新規作成）
   - `parseCronSchedule`: cron文字列を解析し、モード・時刻・間隔・曜日・編集可能性を返す
   - `formatIntervalCronSchedule`: 間隔+曜日からcron文字列を生成
   - `formatScheduleForDisplay`: cron文字列を人間可読形式に変換

3. **API実装**: `apps/api/src/routes/imports.ts`
   - `MIN_CSV_IMPORT_INTERVAL_MINUTES = 5`を定義
   - `extractIntervalMinutes`関数でcron文字列から間隔を抽出
   - Zodスキーマの`.superRefine`でcron形式と最小間隔を検証

4. **スケジューラー実装**: `apps/api/src/services/imports/csv-import-scheduler.ts`
   - `minIntervalMinutes = 5`を定義
   - `extractIntervalMinutes`関数で間隔を抽出
   - 5分未満の場合は警告ログを出力してスキップ

5. **テスト実装**:
   - UIユニットテスト: `apps/web/src/pages/admin/__tests__/csv-import-schedule-utils.test.ts`（新規作成）
   - API統合テスト: `apps/api/src/routes/__tests__/imports-schedule.integration.test.ts`に最小間隔検証を追加

**トラブルシューティング**:
1. **JSDocコメントの`*/`がesbuildで誤解釈される問題**:
   - 症状: `ERROR: Unexpected "*"`が発生
   - 原因: JSDocコメント内の`*/5`が`*/`として解釈され、コメント終了と誤認
   - 対策: `*/5`を`* /5`（スペース追加）に変更

2. **テストの期待値タイポ**:
   - 症状: `expected '毎週月、水の10分ごと' to be '毎週月、火の10分ごと'`
   - 原因: テストケースの期待値が誤り（`1,3`は月・水だが、期待値が月・火）
   - 対策: 期待値を正しい値に修正

3. **ESLint import/orderエラー**:
   - 症状: `git commit`時にESLintエラーが発生
   - 原因: import文のグループ間に空行がなかった
   - 対策: import文のグループ間に空行を追加

**学んだこと**:
- cron形式の解析・生成ロジックは複雑だが、ユーティリティ関数として分離することで保守性が向上する
- 制約（最小間隔5分）はUI/API/スケジューラーの3層で実装することで、手動編集やバグによる回避を防げる（多層防御）
- 既存のcronスケジュールを編集可能かどうかを判定するロジックは、ユーザー体験を大きく改善する
- JSDocコメント内の`*/`はesbuildで誤解釈される可能性があるため、スペースを追加するか、別の表現を使用する

**解決状況**: ✅ **実装完了・実機検証完了**（2026-01-23）

**関連ファイル**:
- `apps/web/src/pages/admin/CsvImportSchedulePage.tsx`（UI実装）
- `apps/web/src/pages/admin/csv-import-schedule-utils.ts`（cron解析ユーティリティ）
- `apps/web/src/pages/admin/__tests__/csv-import-schedule-utils.test.ts`（UIユニットテスト）
- `apps/api/src/routes/imports.ts`（API実装）
- `apps/api/src/services/imports/csv-import-scheduler.ts`（スケジューラー実装）
- `apps/api/src/routes/__tests__/imports-schedule.integration.test.ts`（API統合テスト）
- `docs/guides/csv-import-export.md`（ドキュメント更新）
- `docs/knowledge-base/api.md`（KB-189更新）

---

### [KB-201] 生産スケジュールCSVダッシュボードの差分ロジック改善とバリデーション追加

**実装日時**: 2026-01-26

**事象**: 
- 生産スケジュールCSVダッシュボードの差分ロジックが、完了状態のレコードをスキップしていた
- PowerAppsと管理コンソールの両方で完了/未完了の切り替えが可能なため、タイミングによっては完了済みレコードが未完了に戻される可能性がある
- CSV取り込み時に`ProductNo`と`FSEIBAN`のバリデーションがなく、不正なデータが取り込まれる可能性がある
- CSVインポートスケジュール作成時に409エラーが発生するが、スケジュール一覧に表示されない

**要因**: 
- **差分ロジック**: `computeCsvDashboardDedupDiff`関数で、完了状態（`progress='完了'`）のレコードをスキップしていた
- **バリデーション**: CSV取り込み時に`ProductNo`と`FSEIBAN`の形式チェックが実装されていなかった
- **UI改善**: 409エラー発生時にスケジュール一覧を更新していなかった

**有効だった対策**: 
- ✅ **差分ロジック改善（2026-01-26）**:
  1. `computeCsvDashboardDedupDiff`関数で`updatedAt`を優先的に使用（`occurredAt`はフォールバック）
  2. 完了状態のスキップロジックを削除し、`updatedAt`の新旧のみで判定
  3. `parseJstDate`関数を追加し、JST形式（`YYYY/MM/DD HH:mm`）の日付文字列をUTC `Date`オブジェクトに変換
  4. テストを更新し、新しいロジックの動作を確認
- ✅ **バリデーション追加（2026-01-26）**:
  1. `CsvDashboardIngestor`に`validateProductionScheduleRow`メソッドを追加
  2. `ProductNo`: 10桁の数字のみ（正規表現: `^[0-9]{10}$`）
  3. `FSEIBAN`: 8文字の英数字（正規表現: `^[A-Za-z0-9]{8}$`）
  4. バリデーション失敗時は`ApiError`（400 Bad Request）をスロー
- ✅ **FSEIBANバリデーション修正（2026-01-27）**:
  1. `FSEIBAN`バリデーションを修正し、割当がない場合の`********`（8個のアスタリスク）を明示的に許可
  2. 正規表現を3つのパターンに分離:
     - `^[A-Za-z0-9]{8}$`: 英数字8桁
     - `^\*{8}$`: アスタリスク8個（`********`）
     - `^[A-Za-z0-9*]{8}$`: 英数字とアスタリスクの混合8桁
  3. エラーメッセージに`value`と`length`を追加し、デバッグを容易に
- ✅ **UI改善（2026-01-26）**:
  1. `CsvImportSchedulePage.tsx`で409エラー発生時に`refetch()`を呼び出し、スケジュール一覧を更新
  2. `validationError`メッセージを表示してユーザーに既存スケジュールの存在を通知
- ✅ **製造order番号繰り上がりルール追加（2026-02-10）**:
  1. 重複単位を`FSEIBAN + FHINCD + FSIGENCD + FKOJUN`に定義
  2. 同一キーで`ProductNo`が複数ある場合は、数値が大きい行のみを有効とする
  3. 取り込み時（`CsvDashboardIngestor`）と表示時（`/kiosk/production-schedule`、`SeibanProgressService`）の両方で適用

**実装の詳細**:
```typescript
// csv-dashboard-diff.ts
function parseJstDate(dateStr: string | undefined): Date | null {
  if (!dateStr) return null;
  // JST形式: "YYYY/MM/DD HH:mm"
  const match = dateStr.match(/^(\d{4})\/(\d{2})\/(\d{2})\s+(\d{2}):(\d{2})$/);
  if (!match) return null;
  const [, year, month, day, hour, minute] = match;
  // JST (UTC+9) として解釈し、UTCに変換
  return new Date(Date.UTC(
    parseInt(year, 10),
    parseInt(month, 10) - 1,
    parseInt(day, 10),
    parseInt(hour, 10) - 9, // JSTからUTCへ
    parseInt(minute, 10)
  ));
}

function resolveUpdatedAt(rowData: Record<string, unknown>): Date {
  const updatedAt = parseJstDate(rowData.updatedAt as string | undefined);
  if (updatedAt) return updatedAt;
  // フォールバック: occurredAt
  return new Date(rowData.occurredAt as string);
}

// 差分判定: updatedAtが新しい方を優先
const incomingUpdatedAt = resolveUpdatedAt(incomingRow.rowData);
const existingUpdatedAt = resolveUpdatedAt(existingRow.rowData);
if (incomingUpdatedAt.getTime() <= existingUpdatedAt.getTime()) {
  // 既存レコードの方が新しいか同じ → スキップ
  return { skip: true };
}
```

```typescript
// csv-dashboard-ingestor.ts
const PRODUCTION_SCHEDULE_DASHBOARD_ID = '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01';

private validateProductionScheduleRow(rowData: Record<string, unknown>): void {
  if (this.dashboardId !== PRODUCTION_SCHEDULE_DASHBOARD_ID) return;
  
  const productNo = rowData.ProductNo as string | undefined;
  if (productNo && !/^\d{10}$/.test(productNo)) {
    throw new ApiError(400, `ProductNoは10桁の数字である必要があります（行: ${rowIndex}）`);
  }
  
  const seiban = String(rowData.FSEIBAN ?? '').trim();
  // 割当がない場合は*のみの8桁も許可（例: ********）
  // 英数字8桁、または*のみの8桁を許可
  const isValidSeiban = /^[A-Za-z0-9]{8}$/.test(seiban) || /^\*{8}$/.test(seiban) || /^[A-Za-z0-9*]{8}$/.test(seiban);
  if (!isValidSeiban || seiban.length !== 8) {
    throw new ApiError(
      400,
      `FSEIBANは英数字8桁である必要があります（割当がない場合は*のみの8桁も可）（行: ${rowIndex} / value: ${seiban} / length: ${seiban.length}）`
    );
  }
}
```

**学んだこと**:
- **差分ロジック**: 完了状態でも最新の`updatedAt`を持つレコードを優先することで、PowerAppsと管理コンソールの両方での編集に対応できる
- **バリデーション**: CSV取り込み時にデータ形式をチェックすることで、不正なデータの取り込みを防止できる
- **UI改善**: 409エラー発生時にスケジュール一覧を更新することで、ユーザーに既存スケジュールの存在を通知できる
- **日付パース**: JST形式の日付文字列をUTC `Date`オブジェクトに変換する際は、タイムゾーンオフセット（+9時間）を考慮する必要がある
- **FSEIBANバリデーション**: 割当がない場合の`********`（8個のアスタリスク）を明示的に許可することで、実際の運用ケースに対応できる。エラーメッセージに`value`と`length`を含めることで、デバッグが容易になる
- **製造order番号繰り上がり対応**: 表示時だけでなく取り込み時にも同ルールを適用することで、DB保存データと表示結果の整合性を維持できる
- **ProductNoの数値比較**: 文字列比較ではなく数値比較を使用することで、`'0003'`と`'0009'`のようなゼロパディングされた文字列でも正しく比較できる（`compareProductNo`関数で`parseInt`を使用）
- **SQL正規表現パターン**: PostgreSQLの正規表現では`\d`ではなく`[0-9]`を使用することで、エスケープの問題を回避できる（`'^\\\\d+$'`ではなく`'^[0-9]+$'`）
- **型定義の明示**: TypeScriptの型推論が不十分な場合、明示的な型定義を追加することでコンパイルエラーを回避できる（`ingestRows`の型定義）

**解決状況**: ✅ **実装完了・実機検証完了**（2026-01-26、2026-01-27 FSEIBANバリデーション修正、2026-02-10 製造order番号繰り上がりルール追加）

**実機検証結果**: ✅ **すべて正常動作**（2026-01-26、2026-01-27 FSEIBANバリデーション修正後も正常動作、2026-02-10 製造order番号繰り上がりルール実装後も正常動作）
- 差分ロジックが`updatedAt`を優先的に使用し、完了状態でも最新レコードを採用することを確認
- バリデーションが正常に動作し、不正なデータの取り込みを防止することを確認
- CSVインポートスケジュール作成時の409エラーで、スケジュール一覧が更新されることを確認
- **FSEIBANバリデーション修正後（2026-01-27）**: `********`（8個のアスタリスク）が正常に取り込まれることを確認（Gmail経由CSV取り込み成功）
- **製造order番号繰り上がりルール実装後（2026-02-10）**: 同一キー（`FSEIBAN + FHINCD + FSIGENCD + FKOJUN`）で`ProductNo`が複数ある場合、数字が大きい方のみが表示されることを確認（実機検証完了、重複除去機能が正常動作）

**トラブルシューティング**:
- **テスト失敗（ProductNo比較）**: 統合テストで`ProductNo: '0003'`と`ProductNo: '0009'`を比較した際、`'0009'`が返されるべきなのに`'0003'`が返された
  - **原因**: `max-product-no-resolver.ts`で文字列比較（`>`）を使用していたため、数値として正しく比較されていなかった
  - **対策**: `compareProductNo`関数を追加し、`parseInt`で数値に変換してから比較するように修正
- **SQL正規表現エラー**: `buildMaxProductNoWinnerCondition`のSQLで正規表現パターン`'^\\\\d+$'`が正しく動作しなかった
  - **原因**: PostgreSQLの正規表現エスケープの問題
  - **対策**: `'^[0-9]+$'`に変更し、エスケープの問題を回避
- **TypeScriptビルドエラー**: `csv-dashboard-ingestor.ts`で`ingestRows`の`hash`プロパティにアクセスしようとするとコンパイルエラーが発生
  - **原因**: TypeScriptの型推論が不十分で、`dashboard.ingestMode === 'DEDUP'`の分岐で`hash`プロパティが存在することが推論されなかった
  - **対策**: `ingestRows`に明示的な型定義を追加（`Array<{ data: NormalizedRowData; occurredAt: Date; hash?: string }>`）

**関連ファイル**:
- `apps/api/src/services/csv-dashboard/diff/csv-dashboard-diff.ts`（差分ロジック改善）
- `apps/api/src/services/csv-dashboard/diff/__tests__/csv-dashboard-diff.test.ts`（テスト更新）
- `apps/api/src/services/csv-dashboard/csv-dashboard-ingestor.ts`（バリデーション追加）
- `apps/api/src/services/production-schedule/row-resolver/`（製造order番号繰り上がり対応ロジック）
- `apps/api/src/routes/kiosk.ts`（有効行フィルタ適用）
- `apps/api/src/services/production-schedule/seiban-progress.service.ts`（集計時の有効行フィルタ適用）
- `apps/web/src/pages/admin/CsvImportSchedulePage.tsx`（UI改善）

---

### [KB-135] キオスク通話候補取得用APIエンドポイント追加

**EXEC_PLAN.md参照**: feat/webrtc-voice-call実装（2026-01-04〜05）

**事象**: 
- キオスク画面で通話可能な端末一覧を表示しようとすると401 Unauthorizedエラー
- 既存の`/api/clients`と`/api/clients/status`は管理者認証が必要

**要因**: 
- キオスクからはJWT認証ではなく`x-client-key`認証のみでアクセス
- 管理者向けAPIエンドポイントをキオスクから直接呼び出そうとしていた

**有効だった対策**: 
- ✅ **解決済み**（2026-01-05）: キオスク専用の通話候補取得エンドポイントを追加
- `GET /api/kiosk/call/targets`: `x-client-key`認証で通話可能なクライアント一覧を返す
- 自分自身を除外、staleなクライアントを除外
- **通話IDは`ClientDevice.id`（UUID）に統一**
- `ClientStatus`は補助情報（hostname/IP）として利用

**実装詳細**:
```typescript
// apps/api/src/routes/kiosk.ts
app.get('/kiosk/call/targets', async (request, reply) => {
  const clientKey = await allowClientKey(request);
  const selfDevice = await prisma.clientDevice.findUnique({ where: { apiKey: clientKey } });
  const devices = await prisma.clientDevice.findMany({ orderBy: { name: 'asc' } });
  // 通話IDは ClientDevice.id を返す
  // stale 判定は ClientDevice.lastSeenAt を優先
  // ClientStatus は補助情報として付与
});
```

**学んだこと**:
- キオスク向けAPIは`x-client-key`認証で設計する
- 既存の管理者向けAPIを流用せず、キオスク専用のエンドポイントを作成する
- 自端末を除外するロジックを含めることで、不正な自己発信を防止
- `stale`フラグは`ClientDevice.lastSeenAt`を基準にし、ブラウザ起動時の疎通も反映できる

**解決状況**: ✅ **解決済み**（2026-01-05）

**関連ファイル**:
- `apps/api/src/routes/kiosk.ts`
- `apps/web/src/api/client.ts`（`getKioskCallTargets`関数）
- `apps/web/src/api/hooks.ts`（`useKioskCallTargets`フック）

---

### [KB-206] クライアント表示名を status-agent が上書きする問題

**日付**: 2026-02-09

**事象**:
- 管理コンソールでクライアント端末名を変更しても、しばらくすると元に戻る
- ビデオ通話の着信名（`callerName`）や発信先一覧で表示名が安定しない

**要因**:
- `POST /api/clients/status` が `ClientDevice.name = metrics.hostname` で毎回更新していた
- `POST /api/clients/heartbeat` も `name` を更新可能で、手動編集と競合していた（**2026-04-21 本番反映**: 心拍は **登録済みキーのみ**・新規台帳は **`POST /api/clients`（管理者）** に分離。全台デプロイ実績・Phase12 は [deployment.md](../guides/deployment.md) 補足 2026-04-21 / `EXEC_PLAN.md` Progress を参照）
- 一方で機械名は `ClientStatus.hostname` にすでに保持されており、`ClientDevice.name` と役割が混在していた

**有効だった対策**:
- ✅ **解決済み**（2026-02-09）:
  1. `ClientDevice.name` を「表示名（手動編集）」として定義
  2. `POST /api/clients/status` は `update` で `name` を更新せず、`statusClientId` と `lastSeenAt` のみ更新
  3. `POST /api/clients/heartbeat` は `update` で `name` を更新せず、`location` と `lastSeenAt` のみ更新（**追記**: 後続変更で **`x-client-key` 必須**・未登録キーは 404。新規台帳登録は **`POST /api/clients`（管理者）** に分離）
  4. `PUT /api/clients/:id` で `name` を更新可能に拡張
  5. 機械名は `ClientStatus.hostname` を参照する運用に統一
- ✅ **実機検証完了**（2026-02-10）:
  - 管理画面で名前フィールドを編集可能であることを確認
  - 名前変更後、他の端末（Pi4/Pi3）でも反映されることを確認
  - ビデオ通話画面、履歴画面、Slack通知など、すべての機能が正常に動作することを確認

**学んだこと**:
- 表示名（運用者が編集）と機械名（端末が自己申告）は同一フィールドに載せない方が安全
- `ClientDevice`（台帳）と `ClientStatus`（テレメトリ）の責務分離により、通話UIや履歴表示の安定性が上がる
- 既存データ互換を守るには、`create` 時だけ初期値として hostname を使い、`update` では上書きしない方針が有効
- 名前変更は即座に反映されなくても問題ない（最大60秒の遅延は許容範囲）。システム全体の正常動作が最優先
- Transactionはリレーションで取得するため、名前変更後も正しく参照される（スナップショットではない）

**関連ファイル**:
- `apps/api/src/routes/clients.ts`
- `apps/api/src/routes/webrtc/signaling.ts`
- `apps/api/src/routes/kiosk.ts`
- `apps/web/src/pages/admin/ClientsPage.tsx`
- `apps/api/src/routes/__tests__/clients.integration.test.ts`

---

### 機器台帳（#3744）のネットワーク機器

- 機械（`NetworkDevice`）に役割や手入力の型番を持たせ、電波（`NetworkRadio`）は BSSID ごとに記録する。端末の接続先は `ClientInventory.radioBssid` で参照する。
- 帯の表記を除いた SSID が同じで、BSSID の中央4バイトが一致し、先頭の差が0か8、末尾の差が8未満なら同じ機械の候補とする。
- 初めて見た電波は候補が1台のときだけ自動で付ける。手動で割り当てたときも、同じ条件でその1台だけに一致する未割当の電波をまとめる。
- 移行時は役割のある機械を候補にし、手入力を残す。週次サマリーには「台帳に載せる」が入で役割がある機械だけを載せる。
- 旧APIとの併用中は古い列と外部キーを残す。電波がなくなった旧行は一覧と台帳から隠し、後続の PR で古い列と旧行を削除する。

### [KB-205] 生産スケジュール画面のパフォーマンス最適化と検索機能改善（API側）

**実装日時**: 2026-01-26

**事象**: 
- 生産スケジュール画面で3000件のデータを表示する際、Pi4で初期表示に8秒、アイテム完了操作に23秒かかる問題が発生
- 検索機能が「動作していない」と報告された
- ユーザーの使い方は「検索窓で製番を入力→検索→履歴から選択」であり、最初は何も表示せず、検索したものだけ表示すれば事足りる

**要因**: 
- **API側**: クライアント側で全データを取得してからフィルタリング・ソート・ページングを行っていたため、3000件すべてを取得する必要があった
- **検索機能**: `productNo`パラメータのみで、`FSEIBAN`（製番）での検索ができなかった
- **初期表示**: 検索条件がない場合でも全データを取得していた

**有効だった対策**: 
- ✅ **API最適化（2026-01-26）**:
  1. **`q`パラメータ追加**: `ProductNo`と`FSEIBAN`の統合検索パラメータを追加
  2. **検索ロジックの改善**: 
     - 数値のみの場合: `ProductNo`の部分一致検索（`ILIKE`）
     - 8文字の英数字（`*`含む）の場合: `FSEIBAN`の完全一致検索
     - その他: `ProductNo`または`FSEIBAN`の`ILIKE` OR検索
  3. **SQLクエリの最適化**: 
     - `$queryRaw`を使用してDB側でフィルタリング・ソート・ページングを実行
     - `rowData`から必要なフィールドのみを選択（`jsonb_build_object`で最小限のデータのみ返却）
     - ソート順の最適化（FSEIBAN → ProductNo → FKOJUN（数値） → FHINCD）
  4. **デフォルト`pageSize`変更**: 2000から400に変更（初期表示の負荷軽減）
  5. **インデックス活用**: 既存の`pg_trgm`インデックスとJSONBインデックスを活用
- ✅ **カンマ区切りOR検索対応（2026-01-27）**:
  1. **`q`パラメータの拡張**: カンマ区切りで複数の検索条件を受け取れるように拡張（最大長100→200）
  2. **トークン解析**: `q`をカンマ区切りで分割し、各トークンをtrim・空除去・重複除去・最大8件に制限
  3. **OR検索実装**: 各トークンに対して既存ヒューリスティック（数値→ProductNo ILIKE / 8桁→FSEIBAN = / その他→OR ILIKE）を適用し、トークン間はOR条件で結合
  4. **統合テスト追加**: `q=A,B`のOR検索で両方ヒットすること、トークンのtrim/空要素除去が効くことを確認

**実装の詳細**:
```typescript
// apps/api/src/routes/kiosk.ts
const productionScheduleQuerySchema = z.object({
  productNo: z.string().min(1).max(100).optional(),
  q: z.string().min(1).max(200).optional(), // 新規追加（2026-01-27: カンマ区切りOR検索対応で200に拡張）
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(2000).optional(),
});

// カンマ区切りOR検索対応（2026-01-27）
const rawQueryText = (query.q ?? query.productNo)?.trim() ?? '';
const rawTokens = rawQueryText
  .split(',')
  .map((token) => token.trim())
  .filter((token) => token.length > 0);
const uniqueTokens = Array.from(new Set(rawTokens)).slice(0, 8);

const queryConditions: Prisma.Sql[] = [];
for (const token of uniqueTokens) {
  const isNumeric = /^\d+$/.test(token);
  const isFseiban = /^[A-Za-z0-9*]{8}$/.test(token);
  const likeValue = `%${token}%`;
  if (isNumeric) {
    queryConditions.push(Prisma.sql`("rowData"->>'ProductNo') ILIKE ${likeValue}`);
  } else if (isFseiban) {
    queryConditions.push(Prisma.sql`("rowData"->>'FSEIBAN') = ${token}`);
  } else {
    queryConditions.push(
      Prisma.sql`(("rowData"->>'ProductNo') ILIKE ${likeValue} OR ("rowData"->>'FSEIBAN') ILIKE ${likeValue})`
    );
  }
}

// OR条件で結合
const queryWhere =
  queryConditions.length > 0
    ? Prisma.sql`AND (${Prisma.join(queryConditions, ' OR ')})`
    : Prisma.empty;

// 必要なフィールドのみを選択
const rows = await prisma.$queryRaw<Array<{ id: string; occurredAt: Date; rowData: Prisma.JsonValue }>>`
  SELECT
    id,
    "occurredAt",
    jsonb_build_object(
      'ProductNo', "rowData"->>'ProductNo',
      'FSEIBAN', "rowData"->>'FSEIBAN',
      'FHINCD', "rowData"->>'FHINCD',
      'FHINMEI', "rowData"->>'FHINMEI',
      'FSIGENCD', "rowData"->>'FSIGENCD',
      'FSIGENSHOYORYO', "rowData"->>'FSIGENSHOYORYO',
      'FKOJUN', "rowData"->>'FKOJUN',
      'progress', "rowData"->>'progress'
    ) AS "rowData"
  FROM "CsvDashboardRow"
  WHERE ${baseWhere} ${queryWhere}
  ORDER BY
    ("rowData"->>'FSEIBAN') ASC,
    ("rowData"->>'ProductNo') ASC,
    (CASE
      WHEN ("rowData"->>'FKOJUN') ~ '^\\d+$' THEN (("rowData"->>'FKOJUN'))::int
      ELSE NULL
    END) ASC,
    ("rowData"->>'FHINCD') ASC
  LIMIT ${pageSize} OFFSET ${offset}
`;
```

**トラブルシューティング**:
1. **CIエラー**: `Prisma.join`で`Prisma.sql`OR``を使用していたが、型エラーが発生
   - 原因: `Prisma.join`のセパレータは文字列リテラルである必要がある
   - 対策: `Prisma.sql`OR``を`' OR '`（文字列リテラル）に変更

**学んだこと**:
- **DB側での処理**: フィルタリング・ソート・ページングをDB側で実行することで、ネットワーク転送量とクライアント側の処理負荷を大幅に削減できる
- **検索ロジックの最適化**: 入力形式（数値/8文字英数字/その他）に応じて適切な検索方法を選択することで、検索精度とパフォーマンスを両立できる
- **レスポンスサイズの最適化**: `rowData`から必要なフィールドのみを選択することで、ネットワーク転送量を削減できる
- **インデックスの活用**: 既存の`pg_trgm`インデックスとJSONBインデックスを活用することで、検索パフォーマンスを向上できる

**解決状況**: ✅ **実装完了・CI成功・デプロイ成功・実機検証完了**（2026-01-27）
- 2026-01-26: 基本実装完了・CI成功・Mac実機検証完了
- 2026-01-27: カンマ区切りOR検索対応追加・CI成功・デプロイ成功・実機検証完了（Mac・Pi4）

**実機検証結果**: ✅ **Mac・Pi4で正常動作**（2026-01-27）
- 検索機能が正常に動作することを確認（ProductNo部分一致、FSEIBAN完全一致、その他OR検索）
- カンマ区切りOR検索が正常に動作することを確認（`q=A,B`で両方ヒット）
- 初期表示が即座に「検索してください。」と表示されることを確認（API呼び出しなし）
- 検索結果が正しく表示されることを確認

**課題解決（2026-01-28）**:
- **全部表示→登録製番のみ表示**: 初期表示で全データを表示するロジックを削除し、登録製番（検索条件）がある場合のみ表示するように変更したところ、Pi4での動作が軽快になった
- **資源CD単独検索の無効化**: 資源CD単独では検索されないように変更（登録製番単独・AND検索は維持）。資源CD単独だと対象アイテムが多すぎてPi4で動作が緩慢になる問題を解決

**実機検証結果（2026-01-28）**: ✅ **Pi4で正常動作確認**
- 資源CD単独では検索されないことを実機で確認（検索結果が空になる）
- 登録製番単独での検索が正常に動作することを確認
- 登録製番と資源CDのAND検索が正常に動作することを確認
- Pi4での動作速度が改善され、軽快に動作することを確認

**関連ファイル**:
- `apps/api/src/routes/kiosk.ts`（`q`パラメータ追加、検索ロジック改善、SQLクエリ最適化、カンマ区切りOR検索対応、資源CD単独検索の無効化）
- `apps/api/src/routes/__tests__/kiosk-production-schedule.integration.test.ts`（`q`パラメータのテスト追加、OR検索のテスト追加、資源CD単独検索の無効化テスト追加）
- `apps/web/src/pages/kiosk/ProductionSchedulePage.tsx`（初期表示の改善、資源CD単独検索の無効化）

---

### [KB-208] 生産スケジュールAPI拡張（資源CDフィルタ・加工順序割当・検索状態同期・AND検索）

**実装日時**: 2026-01-27

**事象**: 
- 実機検証で、検索登録製番と資源CDを併用する検索機能がOR条件になっていたが、AND条件にしたい要望
- 資源CDごとに加工順序番号（1-10）を割当し、完了時に自動で詰め替える機能が必要
- 複数のPi4端末で同じ検索条件を同期したい要望

**要因**: 
- 検索条件の結合ロジックがOR条件（`queryConditions`を`OR`で結合）になっていた
- 加工順序番号の管理が`rowData`に埋め込まれていなかった（正規化されていなかった）
- 検索状態の同期機能が実装されていなかった

**有効だった対策**: 
- ✅ **検索条件のAND結合（2026-01-27）**:
  1. **条件の分離**: テキスト検索条件（`textConditions`）と資源CD条件（`resourceConditions`）を分離
  2. **AND結合**: 両方が存在する場合は`AND`で結合（`textConditions AND resourceConditions`）
  3. **資源CD条件内はOR**: `resourceCds`と`resourceAssignedOnlyCds`は資源CD条件内でOR結合
  4. **統合テスト更新**: テストケースをAND条件に合わせて更新（`q=A&resourceAssignedOnlyCds=1`で`['0000']`のみヒット）
- ✅ **加工順序割当機能（2026-01-27）**:
  1. **新規テーブル追加**: `ProductionScheduleOrderAssignment`テーブルを追加（`csvDashboardRowId` + `location` + `resourceCd` + `orderNumber`）
  2. **一意制約**: `@@unique([csvDashboardId, location, resourceCd, orderNumber])`で同一資源CD内での重複を防止
  3. **完了時の自動詰め替え**: 完了時に割当を削除し、同一資源CD内の後続番号を`orderNumber - 1`で更新（単一SQL update）
  4. **APIエンドポイント追加**: `PUT /kiosk/production-schedule/:rowId/order`で割当/解除、`GET /kiosk/production-schedule/order-usage`で使用中番号取得
- ✅ **検索状態同期機能（2026-01-27）**:
  1. **新規テーブル追加**: `KioskProductionScheduleSearchState`テーブルを追加（`csvDashboardId` + `location` + `state`（JSON））
  2. **location単位の同期**: `ClientDevice.location`をキーとして、同一locationの端末間で検索条件を共有
  3. **APIエンドポイント追加**: `GET /kiosk/production-schedule/search-state`、`PUT /kiosk/production-schedule/search-state`
  4. **フロントエンド同期**: 起動時に取得、debounce（400ms）で更新、poll（2-5秒）で他端末更新を反映

**実装の詳細**:
```typescript
// apps/api/src/routes/kiosk.ts
// 検索条件のAND結合
const textConditions: Prisma.Sql[] = [];
// ... テキスト検索条件を構築

const resourceConditions: Prisma.Sql[] = [];
if (resourceCds.length > 0) {
  resourceConditions.push(Prisma.sql`("rowData"->>'FSIGENCD') IN (...)`);
}
if (assignedOnlyCds.length > 0) {
  resourceConditions.push(Prisma.sql`id IN (SELECT ...)`);
}

const textWhere = textConditions.length > 0 ? Prisma.sql`(${Prisma.join(textConditions, ' OR ')})` : Prisma.empty;
const resourceWhere = resourceConditions.length > 0 ? Prisma.sql`(${Prisma.join(resourceConditions, ' OR ')})` : Prisma.empty;
const queryWhere =
  textConditions.length > 0 && resourceConditions.length > 0
    ? Prisma.sql`AND ${textWhere} AND ${resourceWhere}`
    : textConditions.length > 0
      ? Prisma.sql`AND ${textWhere}`
      : resourceConditions.length > 0
        ? Prisma.sql`AND ${resourceWhere}`
        : Prisma.empty;

// 加工順序の取得（サブクエリ）
SELECT
  ...,
  (
    SELECT "orderNumber"
    FROM "ProductionScheduleOrderAssignment"
    WHERE "csvDashboardRowId" = "CsvDashboardRow"."id"
      AND "location" = ${locationKey}
    LIMIT 1
  ) AS "processingOrder"
FROM "CsvDashboardRow"
WHERE ...

// 完了時の自動詰め替え（トランザクション）
await prisma.$transaction(async (tx) => {
  await tx.csvDashboardRow.update({ ... });
  if (currentAssignment) {
    await tx.productionScheduleOrderAssignment.delete({ ... });
    await tx.productionScheduleOrderAssignment.updateMany({
      where: {
        csvDashboardId: DASHBOARD_ID,
        location: locationKey,
        resourceCd: currentAssignment.resourceCd,
        orderNumber: { gt: currentAssignment.orderNumber },
      },
      data: { orderNumber: { decrement: 1 } },
    });
  }
});
```

**学んだこと**:
- **検索条件の結合ロジック**: テキスト検索と資源CDフィルタはAND結合、資源CD条件内はOR結合という2層構造を明確に分離することで、意図通りの動作を実現できる
- **正規化の重要性**: 加工順序番号を`rowData`に埋め込まず、独立したテーブルで管理することで、競合を防ぎ、スケーラビリティを向上できる
- **自動詰め替えの実装**: 単一SQL update（`orderNumber - 1`）で後続番号を一括更新することで、トランザクション内で効率的に処理できる
- **location単位の同期**: `ClientDevice.location`をキーとして、同一locationの端末間で検索条件を共有することで、現場での運用を支援できる

**解決状況**: ✅ **解決済み**（2026-01-27）

**実機検証**:
- ✅ Macで動作確認完了
- ✅ Pi4で動作確認完了
- ✅ 検索登録製番と資源CDのAND検索が正常に動作することを確認
- ✅ 加工順序番号の割当・解除・自動詰め替えが正常に動作することを確認
- ✅ 検索状態の同期が正常に動作することを確認（複数端末間での同期）

**関連ファイル**:
- `apps/api/prisma/schema.prisma`（`ProductionScheduleOrderAssignment`、`KioskProductionScheduleSearchState`モデル追加）
- `apps/api/prisma/migrations/20260127122147_add_production_schedule_ordering/migration.sql`（マイグレーション）
- `apps/api/src/routes/kiosk.ts`（資源CDフィルタ、加工順序割当、検索状態同期、AND検索実装）
- `apps/api/src/routes/__tests__/kiosk-production-schedule.integration.test.ts`（統合テスト追加）
- `apps/web/src/features/kiosk/productionSchedule/resourceColors.ts`（新規: 資源CD色管理ユーティリティ）

---

**拡張機能: 工程カテゴリフィルタ（2026-02-26）**:

**事象**: 
- 生産スケジュールの資源CDを「研削工程」と「切削工程」に分類し、工程カテゴリボタンでフィルタできる機能を実装
- 実機検証で、工程カテゴリボタンと登録製番を組み合わせた際に、工程カテゴリ以外のアイテムが表示される問題が発生

**要因**: 
- `resourceCategory`パラメータは`buildResourceConditions`内で`resourceCds`と`assignedOnlyCds`に適用されていたが、これらの配列が空の場合、条件が生成されずメインクエリに反映されなかった
- 工程カテゴリボタン単独では検索しない仕様のため、登録製番や資源CDの割当と組み合わせた際にのみフィルタが適用される必要があったが、実装が不完全だった

**有効だった対策**: 
- ✅ **resourceCategoryを独立したSQL条件として常に適用（2026-02-26）**:
  1. **`buildResourceCategoryCondition`関数の追加**: `resourceCategory`に基づいて独立したSQL条件を生成する関数を追加
  2. **研削工程の資源CD定義**: `packages/shared-types/src/common/production-schedule-resource-category.ts`に研削工程の資源CD（`305`, `581`, `582`, `583`, `584`, `585`, `586`, `587`, `588`, `589`）を定義
  3. **SQL条件の生成**: `resourceCategory === 'grinding'`の場合は`FSIGENCD IN (研削工程の資源CD)`、`resourceCategory === 'cutting'`の場合は`FSIGENCD NOT IN (研削工程の資源CD)`を生成
  4. **メインクエリへの統合**: `buildQueryWhere`関数で`resourceCategoryCondition`を無条件に`queryWhere`に追加し、`resourceCds`や`assignedOnlyCds`が空でもフィルタが適用されるように修正
  5. **統合テスト追加**: 
     - `applies resourceCategory with q filter (grinding only)`: 工程カテゴリと検索クエリを組み合わせた際に正しくフィルタされることを確認
     - `does not search when only resourceCategory is specified (without q/assignedOnly)`: 工程カテゴリボタン単独では検索されないことを確認

**実装の詳細**:
```typescript
// packages/shared-types/src/common/production-schedule-resource-category.ts
export const PRODUCTION_SCHEDULE_GRINDING_RESOURCE_CDS = [
  '305', '581', '582', '583', '584', '585', '586', '587', '588', '589'
] as const;

// apps/api/src/services/production-schedule/production-schedule-query.service.ts
const buildResourceCategoryCondition = (
  resourceCategory: ProductionScheduleResourceCategory | undefined
): Prisma.Sql => {
  if (!resourceCategory) {
    return Prisma.empty;
  }
  const grindingCds = PRODUCTION_SCHEDULE_GRINDING_RESOURCE_CDS.map((cd) => Prisma.sql`${cd}`);
  if (resourceCategory === 'grinding') {
    return Prisma.sql`AND ("CsvDashboardRow"."rowData"->>'FSIGENCD') IN (${Prisma.join(grindingCds, ',')})`;
  }
  return Prisma.sql`AND ("CsvDashboardRow"."rowData"->>'FSIGENCD') NOT IN (${Prisma.join(grindingCds, ',')})`;
};

const buildQueryWhere = (params: {
  textConditions: Prisma.Sql[];
  resourceConditions: Prisma.Sql[];
  resourceCategoryCondition: Prisma.Sql; // 追加
  hasNoteOnly: boolean;
  hasDueDateOnly: boolean;
  locationKey: string;
}): Prisma.Sql => {
  const { textConditions, resourceConditions, resourceCategoryCondition, hasNoteOnly, hasDueDateOnly, locationKey } = params;
  // ... 既存のロジック ...
  queryWhere = Prisma.sql`${queryWhere} ${resourceCategoryCondition}`; // 無条件に追加
  // ... 残りのロジック ...
};
```

**学んだこと**:
- **フィルタ条件の独立性**: 複数のフィルタ条件がある場合、各条件を独立したSQL条件として生成し、メインクエリに無条件で追加することで、他の条件の有無に関わらず確実に適用できる
- **仕様の明確化**: 「工程カテゴリボタン単独では検索しないが、他の検索条件と組み合わせた際には必ずフィルタが適用される」という仕様を明確にし、実装とテストで検証することが重要
- **共有型定義の活用**: フロントエンドとバックエンドで共通の定義（研削工程の資源CD）を使用することで、一貫性を保ち、保守性を向上できる

**解決状況**: ✅ **解決済み**（2026-02-26）

**実機検証**:
- ✅ 工程カテゴリボタンと登録製番を組み合わせた際に、正しくフィルタされることを確認
- ✅ 工程カテゴリボタン単独では検索されないことを確認（パフォーマンス考慮）
- ✅ 資源CDの割当と工程カテゴリを組み合わせた際に、正しくフィルタされることを確認

**関連ファイル**:
- `packages/shared-types/src/common/production-schedule-resource-category.ts`（新規: 工程カテゴリ定義とユーティリティ関数）
- `apps/api/src/services/production-schedule/production-schedule-query.service.ts`（`buildResourceCategoryCondition`関数追加、`buildQueryWhere`関数修正）
- `apps/api/src/routes/kiosk/production-schedule/shared.ts`（`resourceCategory`パラメータ追加）
- `apps/api/src/routes/__tests__/kiosk-production-schedule.integration.test.ts`（統合テスト追加）
- `apps/web/src/pages/kiosk/ProductionSchedulePage.tsx`（工程カテゴリボタン追加、UIフィルタリング実装）
- `apps/web/src/components/kiosk/ProductionScheduleToolbar.tsx`（工程カテゴリボタン追加）

---

**追加修正: 工程カテゴリ単独のAPI側ガード追加（2026-02-26）**:

**事象**: 
- 実機検証で、工程カテゴリボタン単独でAPIを直接呼び出すと5730件が返却されることが判明
- フロントエンド側では工程カテゴリボタン単独ではAPIを呼ばない実装になっているため、UI上は問題ないが、API側の仕様として「工程カテゴリ単独では検索しない」というガードが未実装だった

**要因**: 
- 既存のガード（`textConditions.length === 0 && resourceCds.length > 0 && assignedOnlyCds.length === 0`）は資源CD単独のみを対象としており、`resourceCategory`単独の場合はガードが適用されなかった
- 将来的にフロントエンドの実装変更や他クライアントからの呼び出しで、意図しない大量データ取得が発生する可能性があった

**有効だった対策**: 
- ✅ **工程カテゴリ単独のAPI側ガード追加（2026-02-26）**:
  1. **ガード条件の拡張**: 既存の資源CD単独ガードを拡張し、`resourceCategory`も含めて判定
  2. **判定ロジック**: `登録製番なし` かつ `割当なし` で、`resourceCds` または `resourceCategory` がある場合は0件を返す
  3. **影響範囲の明確化**: 以下の組み合わせが0件を返すように修正
     - 工程カテゴリ単独（`resourceCategory`のみ）
     - 資源CD単独（`resourceCds`のみ）
     - 工程カテゴリ + 資源CD（`resourceCategory` + `resourceCds`）
  4. **既存機能の維持**: 以下の組み合わせは従来通り検索可能
     - 工程カテゴリ + 登録製番（`resourceCategory` + `q`）
     - 工程カテゴリ + 資源CDの割当（`resourceCategory` + `assignedOnlyCds`）

**実装の詳細**:
```typescript
// apps/api/src/services/production-schedule/production-schedule-query.service.ts
// 登録製番なし かつ 割当なし の場合は検索しない。
// - 資源CD単独（resourceCds）
// - 工程カテゴリ単独（resourceCategory）
// - 資源CD + 工程カテゴリ（resourceCds + resourceCategory）
// はいずれも0件を返す。
// 割当のみは対象が少ないため単独検索を許可する。
const hasOnlyResourceFilters =
  textConditions.length === 0 &&
  assignedOnlyCds.length === 0 &&
  (resourceCds.length > 0 || resourceCategory !== undefined);

if (hasOnlyResourceFilters) {
  return {
    page,
    pageSize,
    total: 0,
    rows: []
  };
}
```

**学んだこと**:
- **防御的プログラミング**: フロントエンド側で制御していても、API側でも仕様を強制することで、将来の実装変更や他クライアントからの呼び出しに対する安全性を確保できる
- **仕様の明確化**: 「工程カテゴリボタン単独では検索しない」という仕様をAPI側でも強制することで、仕様と実装の一貫性を保つことができる
- **ガード条件の拡張**: 既存のガード条件を拡張する際は、影響範囲を明確にし、既存機能が壊れないことを確認することが重要

**解決状況**: ✅ **解決済み**（2026-02-26）

**実機検証**:
- ✅ 工程カテゴリ単独（grinding）でAPIを呼び出した場合、0件が返却されることを確認
- ✅ 工程カテゴリ単独（cutting）でAPIを呼び出した場合、0件が返却されることを確認
- ✅ 工程カテゴリ + 登録製番の組み合わせは従来通り検索可能であることを確認（実機検証で該当データがない場合は0件だが、ロジックは正常動作）

**関連ファイル**:
- `apps/api/src/services/production-schedule/production-schedule-query.service.ts`（ガード条件の拡張）

---

### [KB-209] 生産スケジュール検索状態の全キオスク間共有化

**実装日時**: 2026-01-28

**事象**: 
- 複数のキオスク端末で、検索登録した製番を各キオスク間で共有したい要望
- 現在はlocation単位で検索状態が同期されているが、全キオスク間で共有したい

**要因**: 
- KB-208で実装した検索状態同期機能は`ClientDevice.location`をキーとしており、location単位での同期に限定されていた
- 全キオスク間で共有するには、locationに依存しない共有キーが必要

**有効だった対策**: 
- ✅ **検索状態の共有化（2026-01-28）**:
  1. **共有キーの導入**: `SHARED_SEARCH_STATE_LOCATION = 'shared'`定数を追加し、検索状態の保存先を共有キーに統一
  2. **フォールバック機能**: 初回取得時は共有状態を優先し、存在しない場合は端末別状態（`locationKey`）をフォールバックで読み込む（後方互換性維持）
  3. **APIエンドポイントの変更**: 
     - `GET /kiosk/production-schedule/search-state`: 共有状態を優先取得、存在しない場合は端末別状態をフォールバック
     - `PUT /kiosk/production-schedule/search-state`: 共有キー（`'shared'`）で保存
  4. **統合テスト更新**: 2台のクライアント（異なるlocation）間で検索状態が共有されることを検証

**実装の詳細**:
```typescript
// apps/api/src/routes/kiosk.ts
const SHARED_SEARCH_STATE_LOCATION = 'shared';

// GET: 共有状態を優先、フォールバックで端末別状態
app.get('/kiosk/production-schedule/search-state', async (request) => {
  const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
  const locationKey = resolveLocationKey(clientDevice);
  
  // 共有状態を優先取得
  const sharedState = await prisma.kioskProductionScheduleSearchState.findUnique({
    where: {
      csvDashboardId_location: {
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        location: SHARED_SEARCH_STATE_LOCATION,
      },
    },
  });
  if (sharedState) {
    return { state: sharedState.state ?? null, updatedAt: sharedState.updatedAt ?? null };
  }

  // フォールバック: 端末別状態
  const fallbackState = await prisma.kioskProductionScheduleSearchState.findUnique({
    where: {
      csvDashboardId_location: {
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        location: locationKey,
      },
    },
  });
  return { state: fallbackState?.state ?? null, updatedAt: fallbackState?.updatedAt ?? null };
});

// PUT: 共有キーで保存
app.put('/kiosk/production-schedule/search-state', async (request) => {
  const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
  const body = productionScheduleSearchStateBodySchema.parse(request.body);
  
  const state = await prisma.kioskProductionScheduleSearchState.upsert({
    where: {
      csvDashboardId_location: {
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        location: SHARED_SEARCH_STATE_LOCATION, // 共有キーで保存
      },
    },
    update: { state: body.state as Prisma.InputJsonValue },
    create: {
      csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
      location: SHARED_SEARCH_STATE_LOCATION, // 共有キーで作成
      state: body.state as Prisma.InputJsonValue,
    },
  });
  return { state: state.state, updatedAt: state.updatedAt };
});
```

**学んだこと**:
- **後方互換性の維持**: 既存の端末別状態をフォールバックで読み込むことで、既存データを失うことなく移行できる
- **共有キーの設計**: locationに依存しない共有キー（`'shared'`）を使用することで、全キオスク間で検索状態を共有できる
- **API側の変更のみ**: フロントエンドの同期ロジック（poll/debounce）は変更不要で、API側の変更のみで機能拡張できる

**追加変更（2026-01-28）**:
- **資源CD単独検索の無効化**: 資源CD単独では検索されないように変更（登録製番単独・AND検索は維持）。資源CD単独だと対象アイテムが多すぎてPi4で動作が緩慢になる問題を解決
- **検索条件の必須化**: 登録製番（`q`パラメータ）が必須となり、資源CDのみでは検索されない

**解決状況**: ✅ **解決済み**（2026-01-28）

**実機検証**:
- ✅ ローカルテスト完了（統合テスト成功）
- ✅ GitHub Actions CI成功
- ✅ デプロイ成功（Pi5/Pi4/Pi3）
- ✅ 実機検証完了（2026-01-28）:
  - 複数キオスク間での検索状態共有が正常に動作することを確認
  - 資源CD単独検索の無効化が正常に動作することを確認（検索結果が空になる）
  - 登録製番単独・AND検索が正常に動作することを確認
  - Pi4での動作速度が改善され、軽快に動作することを確認

**関連ファイル**:
- `apps/api/src/routes/kiosk.ts`（共有キー導入、フォールバック機能実装）
- `apps/api/src/routes/__tests__/kiosk-production-schedule.integration.test.ts`（共有動作の検証テスト追加）
- `docs/plans/production-schedule-kiosk-execplan.md`（進捗追記）

**関連KB**:
- [KB-208](./api.md#kb-208-生産スケジュールapi拡張資源cdフィルタ加工順序割当検索状態同期and検索): 検索状態同期機能の初期実装（location単位）
- [KB-210](./api.md#kb-210-生産スケジュール検索登録製番の端末間共有ができなくなっていた問題の修正): 検索状態共有機能の回帰修正

---

### [KB-210] 生産スケジュール検索登録製番の端末間共有ができなくなっていた問題の修正

**実装日時**: 2026-01-28

**事象**: 
- 検索登録された製番が端末間で共有できなくなっていた
- 以前のフェーズでは端末間で共有されていたが、現在は共有されない状態になっていた

**要因**: 
- KB-209で実装された検索状態共有機能（`search-state`エンドポイント使用）が、その後`search-history`エンドポイント + ローカル状態管理に変更されていた
- フロントエンド（`ProductionSchedulePage.tsx`）が`useKioskProductionScheduleSearchHistory`を使用し、コメントに「検索実行は端末ローカルで管理」と記載されていた
- `search-history`エンドポイントは端末別（`locationKey`）で保存するため、端末間で共有されない
- `activeQueries`（登録製番）が共有対象に含まれていなかった

**調査結果**:
- git履歴を確認: `6f44e48 fix: share search history only by location` などで変更が行われていた
- 以前のフェーズでは`search-state`エンドポイント（共有キー`'shared'`）を使用していた
- ドキュメント（`docs/plans/production-schedule-kiosk-execplan.md`）に以前の共有実装の記録が残っていた

**有効だった対策**: 
- ✅ **仕様確定（2026-01-28）**: 共有対象を**history（登録製番リスト）のみ**に限定。押下状態・資源フィルタは端末ローカルで管理。ローカルでの履歴削除は`hiddenHistory`（localStorage）で管理し、共有される`history`には影響しない。
- ✅ **API側の修正（2026-01-28）**:
  1. `search-state`のGET/PUTで**historyのみ**を保存・返却（`state: { history }`に統一）
  2. 「割当済み資源CD」は製番未入力でも単独検索可とするよう検索ロジックを調整（資源CD単独は従来どおり不可、割当済み資源CD単独は許可）
  3. デバッグログコード・未使用変数の削除
- ✅ **フロントエンドの修正（2026-01-28）**:
  1. `useKioskProductionScheduleSearchHistory` → `useKioskProductionScheduleSearchState` に変更し、`search-state`でhistoryを端末間同期
  2. ローカルでの履歴削除は`hiddenHistory`（`useLocalStorage(SEARCH_HISTORY_HIDDEN_KEY)`）で管理し、表示時は`history`から`hiddenHistory`に含まれるものを除外
  3. デバッグログコードを削除

**実装の詳細**:
- **API** (`apps/api/src/routes/kiosk.ts`): GET `/kiosk/production-schedule/search-state` は `{ state: { history }, updatedAt }` のみ返却。PUT は `body.state.history` のみ受け取り、既存stateの`history`とマージして保存。検索APIは製番なしで`resourceAssignedOnlyCds`のみ指定された場合は単独検索を許可（`textConditions.length === 0`かつ`assignedOnlyCds.length > 0`の場合は早期returnしない）。
- **フロント** (`apps/web/src/pages/kiosk/ProductionSchedulePage.tsx`): `useKioskProductionScheduleSearchState`で共有historyを取得・更新。表示用の履歴は`history`のうち`hiddenHistory`に含まれないもの。ローカル削除時は`setHiddenHistory`で当該製番を`hiddenHistory`に追加するのみで、`search-state`のPUTは呼ばない。

**学んだこと**:
- **git履歴の重要性**: 以前の実装を確認することで、回帰の原因を特定できる
- **ドキュメントの重要性**: ExecPlanに以前の実装記録が残っていたため、原因特定が容易だった
- **エンドポイントの使い分け**: `search-history`は端末別、`search-state`は共有用（history専用）として設計
- **共有範囲の限定**: 登録製番（history）のみ端末間共有し、押下状態・資源フィルタ・ローカル削除は端末ローカルにすることで、意図しない上書きを防ぐ
- **最小変更の原則**: 既存の`search-state`エンドポイント（共有キー`'shared'`）をそのまま使用し、保存・返却をhistoryのみに統一することで最小変更で対応

**解決状況**: ✅ **解決済み**（2026-01-28）

**実機検証**:
- ✅ ローカルテスト完了（統合テスト成功）
- ✅ GitHub Actions CI成功（全ジョブ成功）
- ✅ デプロイ成功（Pi5）
- ✅ 実機検証完了（2026-01-28）:
  - 端末Aで製番を検索登録 → 数秒以内に端末Bに反映されることを確認
  - `GET /api/kiosk/production-schedule/search-state`で`state.history`のみが返り端末間で共有されることを確認
  - 割当済み資源CDのみで検索可能であることを確認
  - ローカルでの履歴削除が他端末の表示に影響しないことを確認

**関連ファイル**:
- `apps/web/src/pages/kiosk/ProductionSchedulePage.tsx`（`search-state`でhistory同期、`hiddenHistory`でローカル削除管理）
- `apps/api/src/routes/kiosk.ts`（search-stateはhistory専用、割当済み資源CD単独検索許可）
- `apps/api/src/routes/__tests__/kiosk-production-schedule.integration.test.ts`（統合テストで共有動作を検証）

**関連KB**:
- [KB-209](./api.md#kb-209-生産スケジュール検索状態の全キオスク間共有化): 検索状態共有機能の初期実装（共有キー導入）
- [KB-208](./api.md#kb-208-生産スケジュールapi拡張資源cdフィルタ加工順序割当検索状態同期and検索): 検索状態同期機能の初期実装（location単位）

---

### [KB-211] 生産スケジュール検索登録製番の削除・追加が巻き戻る競合問題（CAS導入）

**実装日時**: 2026-02-03

**事象**:
- 登録製番の削除がすぐ復活する
- 追加が反映されない、または揺れる

**要因**:
- `search-state` が **全量PUT** で保存され、**競合制御がない**ため、複数端末/複数タブの更新が **last-write-wins** で巻き戻る
- サイネージは shared state を読んで描画するため、shared が揺れると表示も安定しない

**対策**:
- ✅ **ETag/If-Match（楽観ロック）必須化**:
  - `GET /kiosk/production-schedule/search-state` の `ETag` を **If-Match** として `PUT` に必須で送る
  - 一致しない更新は **409 Conflict** で拒否し、最新state/updatedAt/etagを返却
- ✅ **フロントは自動再試行**:
  - 409時に最新stateへ操作（add/remove）を再適用して再PUT

**実装の詳細**:
- **API** (`apps/api/src/routes/kiosk.ts`)
  - `GET /kiosk/production-schedule/search-state` が `ETag` を返却
  - `PUT /kiosk/production-schedule/search-state` は `If-Match` 必須化、CAS更新、409で最新stateを返却
- **フロント** (`apps/web/src/pages/kiosk/ProductionSchedulePage.tsx`)
  - 追加/削除を操作単位でCAS更新
  - 409時は最新を取得して再適用
- **APIテスト** (`apps/api/src/routes/__tests__/kiosk-production-schedule.integration.test.ts`)
  - If-Match必須・409競合の再現テスト

**実機検証の注意**:
- デプロイ後は **Pi4の `kiosk-browser.service` を再起動**して旧JSを排除
- Macブラウザは **古いタブを閉じて再読込**

**実機検証結果（2026-02-03）**:
- ✅ **登録製番同期**: 正常動作（複数端末間で同期が取れている）
- ✅ **登録操作**: 正常動作（追加が即座に反映され、巻き戻らない）
- ✅ **削除操作**: 正常動作（削除が即座に反映され、復活しない）
- ✅ **サイネージ反映**: 正常動作（生産スケジュールコンテンツへの反映が正常）

**解決状況**: ✅ **解決済み**（2026-02-03）

---

### [KB-212] 生産スケジュール行ごとの備考欄追加機能

**実装日時**: 2026-01-29

**事象**: 
- 生産スケジュールの各行に現場リーダーが備考を記入できる機能が必要
- 備考はlocation単位で管理し、同一locationの端末間で共有される必要がある

**要因**: 
- 生産スケジュールの各行に備考を記入する機能が実装されていなかった
- 現場での作業指示や注意事項を記録する手段がなかった

**有効だった対策**: 
- ✅ **備考欄追加機能（2026-01-29）**:
  1. **新規テーブル追加**: `ProductionScheduleRowNote`テーブルを追加（`csvDashboardRowId` + `location` + `note`（100文字以内））
  2. **一意制約**: `@@unique([csvDashboardRowId, location])`で同一行・同一locationでの重複を防止
  3. **APIエンドポイント追加**: `PUT /kiosk/production-schedule/:rowId/note`で備考の保存・削除
  4. **バリデーション**: 100文字以内・改行不可の制限を実装
  5. **フロントエンド実装**: `ProductionSchedulePage.tsx`に備考編集機能を追加（インライン編集、Enter/Escapeキー対応）

**実装の詳細**:
```typescript
// apps/api/src/routes/kiosk.ts
// 備考の保存・削除
app.put('/kiosk/production-schedule/:rowId/note', async (request) => {
  const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
  const locationKey = resolveLocationKey(clientDevice);
  const params = productionScheduleNoteParamsSchema.parse(request.params);
  const body = productionScheduleNoteBodySchema.parse(request.body);

  const note = body.note.slice(0, 100).trim();
  if (note.length === 0) {
    // 空文字の場合は削除
    await prisma.productionScheduleRowNote.deleteMany({
      where: {
        csvDashboardRowId: row.id,
        location: locationKey,
      },
    });
    return { success: true, note: null };
  }
  
  // upsertで保存
  await prisma.productionScheduleRowNote.upsert({
    where: {
      csvDashboardRowId_location: {
        csvDashboardRowId: row.id,
        location: locationKey,
      },
    },
    create: {
      csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
      csvDashboardRowId: row.id,
      location: locationKey,
      note,
    },
    update: { note },
  });
  return { success: true, note };
});
```

```typescript
// apps/web/src/pages/kiosk/ProductionSchedulePage.tsx
const NOTE_MAX_LENGTH = 100;

const startNoteEdit = (rowId: string, currentNote: string | null) => {
  setEditingNoteRowId(rowId);
  setEditingNoteValue(currentNote ?? '');
};

const saveNote = (rowId: string) => {
  const value = editingNoteValue.replace(/\r?\n/g, '').trim().slice(0, NOTE_MAX_LENGTH);
  noteMutation.mutate(
    { rowId, note: value || null },
    {
      onSuccess: () => {
        cancelNoteEdit();
        scheduleQuery.refetch();
      },
    }
  );
};
```

**学んだこと**:
- **location単位の管理**: 備考はlocation単位で管理することで、同一locationの端末間で共有され、異なるlocation間では独立して管理できる
- **インライン編集**: テーブル内で直接編集できるUIを実装することで、操作性が向上する
- **改行削除**: フロントエンド側で改行を削除することで、100文字以内の制限と改行不可の制限を両立できる
- **空文字の扱い**: 空文字の場合は削除することで、備考をクリアする操作を直感的に実現できる

**解決状況**: ✅ **解決済み**（2026-01-29）

**実機検証**:
- ✅ 統合テスト成功（備考の保存・削除・取得が正常に動作）
- ✅ GitHub Actions CI成功
- ✅ デプロイ成功（Pi5/Pi4/Pi3）
- ✅ 実機検証完了（2026-01-29）:
  - 備考の保存・削除が正常に動作することを確認
  - 100文字以内の制限が正常に動作することを確認
  - 改行が削除されることを確認
  - location単位で管理されることを確認
  - インライン編集が正常に動作することを確認（Enter/Escapeキー対応）

**関連ファイル**:
- `apps/api/prisma/schema.prisma`（`ProductionScheduleRowNote`モデル追加）
- `apps/api/prisma/migrations/20260129120000_add_production_schedule_row_note/migration.sql`（マイグレーション）
- `apps/api/src/routes/kiosk.ts`（備考保存・削除エンドポイント実装）
- `apps/api/src/routes/__tests__/kiosk-production-schedule.integration.test.ts`（統合テスト追加）
- `apps/web/src/pages/kiosk/ProductionSchedulePage.tsx`（備考編集UI実装）
- `apps/web/src/api/hooks.ts`（`useUpdateKioskProductionScheduleNote`フック追加）

**関連KB**:
- [KB-208](./api.md#kb-208-生産スケジュールapi拡張資源cdフィルタ加工順序割当検索状態同期and検索): 生産スケジュール機能の拡張（資源CDフィルタ・加工順序割当・検索状態同期）

---

### [KB-215] Gmail OAuthリフレッシュトークンの7日間制限問題（未検証アプリ）

**日付**: 2026-01-29

**事象**:
- Gmail OAuth認証が約1週間で切れてしまい、手動で再認証が必要になる
- 管理コンソール → Gmail設定 → OAuth認証を手動で実行すれば使えるようになるが、運用負荷が高い

**要因**:
- Google Cloud Consoleでアプリが「**本番モード（Production）**」だが「**未検証**」状態だった
- Googleの仕様により、**未検証のアプリ**（機密性の高いスコープを使用）はリフレッシュトークンが**7日間で期限切れ**になる
- 検証済みのアプリはリフレッシュトークンが**無期限**（6ヶ月間未使用で失効）
- 当初「テストモード vs 本番モード」が原因と推測したが、実際は「**検証済み vs 未検証**」が問題だった

**仕様（Googleの制限）**:
| アプリの状態 | リフレッシュトークン有効期間 |
|---|---|
| 未検証（テストモードまたは本番モード） | **7日間** |
| 検証済み（本番モード） | **無期限**（6ヶ月間未使用で失効） |

**解決策（検証を完了する手順）**:
1. **Google Cloud Console** → **Google Auth Platform** → **ブランディング** にアクセス
2. 以下の情報を入力:
   - **アプリケーションのホームページ**: `https://denkoushi.github.io/RaspberryPiSystem_002/`
   - **プライバシーポリシーリンク**: `https://denkoushi.github.io/RaspberryPiSystem_002/privacy-policy.html`
   - **承認済みドメイン**: `denkoushi.github.io` を追加
3. 「保存」をクリック
4. **検証センター** → 「**問題は修正した**」または「**検出された問題は正しくないと思う**」を選択して検証をリクエスト
5. Googleの審査を待つ（数日〜数週間）

**GitHub Pages用ファイル（作成済み）**:
- `docs/index.html`: アプリケーションのホームページ（プライバシーポリシーへのリンク含む）
- `docs/privacy-policy.html`: プライバシーポリシーページ

**GitHub Pagesの公開元（2026-10-01変更）**:
- 公開元は `gh-pages` ブランチのルート（**Settings** → **Pages** → **Source**: `gh-pages` / `/ (root)`）。`main` の `/docs` フォルダは公開元ではない
- `gh-pages` は `index.html`、`privacy-policy.html`、`.nojekyll` だけを持つ独立ブランチで、Pagesで公開されるのはこの2ページだけ
- 変更理由: 2026-01頃から2026-10-01まで `main` の `/docs` 全体がPagesで公開され、Jekyllが変換したKBやAPI文書も閲覧できる状態だった。公開範囲をOAuth審査に必要な2ページへ絞った
- この2つのURLは、Gmail連携アプリと「DGXSparkControlPlane Backup」アプリのGoogle OAuth設定（ホームページ、プライバシーポリシー、承認済みドメイン `denkoushi.github.io`）で使用中のため、URLとファイル名を変えない
- 注意: リポジトリ自体は公開のため、`docs/` 配下はGitHub上では引き続き閲覧できる。Pagesの公開元変更は文書を非公開にするものではない

**2ページを変更する手順**:

原稿は `main` の `docs/index.html` と `docs/privacy-policy.html` とする。`main` を直しただけでは公開ページは変わらないため、`main` へのマージ後に `gh-pages` へ複写する。`gh-pages` へのpushは公開内容の変更なので、明示承認を得てから行う。

```bash
git fetch origin main gh-pages
git switch --detach origin/gh-pages
git show origin/main:docs/index.html > index.html
git show origin/main:docs/privacy-policy.html > privacy-policy.html
git add index.html privacy-policy.html
git commit -m "docs: sync OAuth pages from main"
git push origin HEAD:gh-pages
```

- 未コミット変更のない作業ツリーで実行する。`gh-pages` へ上記以外のファイルを追加しない
- 反映後、`/` と `/privacy-policy.html` が200を返し、それ以外（例: `/INDEX.html`）が404を返すことを確認する

**検証リクエスト時の注意点**:
- 「ウェブサイトが登録されていません」エラー: GitHub Pagesのドメイン所有権確認が求められる場合がある
- **対処法1**: 「検出された問題は正しくないと思う」を選択し、GitHub Pagesを使用していることを説明
- **対処法2**: Google Search Consoleでドメイン所有権を確認（HTMLメタタグを`index.html`に追加）

**現在の状況**: 🔄 **検証リクエスト中**（2026-01-29）
- プライバシーポリシーページとホームページを作成・公開済み
- Google Cloud Consoleでブランディング情報を入力・保存済み
- 検証センターで「検出された問題は正しくないと思う」を選択してリクエスト済み
- Googleの審査待ち

**検証完了後の手順**:
1. 検証が完了したら、管理コンソール → Gmail設定 → 「**OAuth認証**」を1回実行
2. 以後は自動リフレッシュで運用可能（手動再認証不要）

**学んだこと**:
- Google OAuthの7日間制限は「テストモード」だけでなく「未検証アプリ」にも適用される
- 自分だけが使うアプリでも、機密性の高いスコープ（`gmail.readonly`, `gmail.modify`）を使用する場合は検証が必要
- GitHub Pagesで簡易的なプライバシーポリシーページを公開することで検証要件を満たせる

**関連ファイル**:
- `docs/index.html`（GitHub Pages用ホームページの原稿。公開されるのは `gh-pages` の複写）
- `docs/privacy-policy.html`（GitHub Pages用プライバシーポリシーの原稿。公開されるのは `gh-pages` の複写）
- `apps/api/src/services/backup/gmail-oauth.service.ts`（Gmail OAuth実装）
- `apps/api/src/routes/gmail/oauth.ts`（Gmail OAuthルート）

**関連KB**:
- [KB-190](./api.md#kb-190-gmail-oauthのinvalid_grantでcsv取り込みが500になる): Gmail OAuthのinvalid_grantエラー対応（再認可導線の整備）
- [KB-123](./api.md#kb-123-gmail経由csv取り込み手動実行の実機検証完了): Gmail経由CSV取り込みの初期実装
- [KB-229](./api.md#kb-229-gmail認証切れ時のslack通知機能追加): Gmail認証切れ時のSlack通知機能追加
- [KB-230](./api.md#kb-230-gmail認証切れの実機調査と回復): Gmail認証切れの実機調査と回復

---

### [KB-229] Gmail認証切れ時のSlack通知機能追加

**日付**: 2026-02-06

**Context**:
- CSVインポート定期実行時にGmail認証切れが発生しても、管理者に通知されず、CSV取り込みが失敗し続けていた
- 手動実行時はエラーメッセージが返るが、定期実行時はログに記録されるのみで、運用者が気づきにくかった

**Symptoms**:
- CSVインポートスケジュールの実行履歴で連続失敗が発生
- エラーメッセージ: `"Gmailの再認可が必要です（invalid_grant）"`
- Gmailの受信ボックスに未読メールが蓄積（CSV取り込みが失敗している）

**Investigation**:
- CSVインポート履歴（`/api/imports/schedule/csv-import-measuringinstrumentloans/history`）を確認
- 最後の10回のスケジュール実行がすべて`FAILED`状態
- エラーメッセージはすべて`"Gmailの再認可が必要です（invalid_grant）"`
- Gmail OAuth設定（`/api/gmail/config`）で`accessToken`と`refreshToken`が`False`を確認
- 最後の成功実行は`2026-02-05T12:00:00Z`（21:00 JST）で、その後すべて失敗

**Root cause**:
- Gmail OAuth認証トークン（accessToken/refreshToken）が期限切れまたは無効化されていた
- 定期実行時のエラーがSlackに通知されていなかったため、運用者が気づくのが遅れた

**Fix**:
- CSVインポートスケジューラー（`CsvImportScheduler`）にGmail認証切れ検知機能を追加
- 定期実行時（`isManual: false`）に`GmailReauthRequiredError`または`invalid_grant`エラーを検知
- 検知時にAlerts Platform経由でSlack通知を送信
- アラートタイプ: `gmail-oauth-expired`
- ルーティング: `ops`チャンネル（`#rps-ops`）
- メッセージ: 「Gmail認証が切れています。管理コンソールの「OAuth認証」を実行してください。」
- 重複抑制: fingerprintベースのdedupeで連続通知を抑制（1回のみ通知）
- 手動実行時は通知しない（定期実行のみ）

**Prevention**:
- 定期実行時のGmail認証切れを自動検知し、Slack通知で運用者に即座に通知
- dedupeにより、同じエラーが連続発生しても1回のみ通知され、運用ノイズを削減
- アラート生成の失敗はログに記録するが、インポート処理を中断しない（エラー処理の堅牢性）

**実装ファイル**:
- `apps/api/src/services/imports/csv-import-scheduler.ts`: Gmail認証切れ検知とアラート生成ロジック
- `apps/api/src/services/alerts/alerts-config.ts`: `gmail-oauth-expired`のルーティング設定
- `apps/api/src/services/imports/__tests__/csv-import-scheduler.test.ts`: テストコード追加

**関連KB**:
- [KB-190](./api.md#kb-190-gmail-oauthのinvalid_grantでcsv取り込みが500になる): Gmail OAuthのinvalid_grantエラー対応（再認可導線の整備）
- [KB-215](./api.md#kb-215-gmail-oauthリフレッシュトークンの7日間制限問題未検証アプリ): Gmail OAuthリフレッシュトークンの7日間制限問題
- [KB-230](./api.md#kb-230-gmail認証切れの実機調査と回復): Gmail認証切れの実機調査と回復

**解決状況**: ✅ **実装完了・デプロイ完了**（2026-02-06）

---

### [KB-230] Gmail認証切れの実機調査と回復

**日付**: 2026-02-06

**Context**:
- Pi3のサイネージ右ペイン（計測機器持出返却）が更新されていない
- Gmailの受信ボックスにメールが残っており、CSV取り込みが失敗している可能性

**Symptoms**:
- サイネージ右ペイン（計測機器持出返却）に最新データが表示されない
- Gmailの受信ボックスに未読メールが蓄積
- CSVインポートスケジュールの実行履歴で連続失敗が発生
- エラーメッセージ: `"Gmailの再認可が必要です（invalid_grant）"`

**Investigation**:
1. **CSVインポート履歴の確認**:
   - `/api/imports/schedule/csv-import-measuringinstrumentloans/history`を確認
   - 最後の10回のスケジュール実行がすべて`FAILED`状態
   - エラーメッセージはすべて`"Gmailの再認可が必要です（invalid_grant）"`

2. **Gmail OAuth設定の確認**:
   - `/api/gmail/config`を確認
   - `accessToken`: `False`
   - `refreshToken`: `False`
   - `clientId`: `True`
   - `clientSecret`: `True`

3. **最後の成功実行時刻の確認**:
   - 最後の成功実行: `2026-02-05T12:00:00Z`（21:00 JST）
   - その後、すべての実行が失敗

4. **今日の貸出イベント数の確認**:
   - `/api/measuring-instruments/loan-events/today-borrowed`: 0件
   - CSV取り込みが失敗しているため、データが更新されていない

**Root cause**:
- Gmail OAuth認証トークン（accessToken/refreshToken）が期限切れまたは無効化されていた
- KB-215で説明されている7日間制限問題により、リフレッシュトークンが無効化された可能性

**Fix**:
- 管理コンソール → Gmail設定 → 「OAuth認証」を実行してGmailの再認可を実施
- 再認可後、手動実行でCSV取り込みをテスト
- 手動実行で189行が正常に追加されることを確認
- ただし、今日の貸出イベント数は0件（CSVの日付が今日の日付ではないため）

**Prevention**:
- KB-229で実装したSlack通知機能により、今後はGmail認証切れを自動検知して通知
- 定期実行時に認証切れが発生した場合、`#rps-ops`チャンネルにSlack通知が送信される
- dedupeにより、連続通知を抑制し、運用ノイズを削減

**学んだこと**:
- Gmail認証切れは定期的に発生する可能性があるため、自動検知と通知機能が重要
- 手動実行時はエラーメッセージが返るが、定期実行時はログに記録されるのみで気づきにくい
- Slack通知により、運用者が即座に問題を把握できるようになった

**関連KB**:
- [KB-190](./api.md#kb-190-gmail-oauthのinvalid_grantでcsv取り込みが500になる): Gmail OAuthのinvalid_grantエラー対応（再認可導線の整備）
- [KB-215](./api.md#kb-215-gmail-oauthリフレッシュトークンの7日間制限問題未検証アプリ): Gmail OAuthリフレッシュトークンの7日間制限問題
- [KB-229](./api.md#kb-229-gmail認証切れ時のslack通知機能追加): Gmail認証切れ時のSlack通知機能追加

**解決状況**: ✅ **調査完了・回復完了**（2026-02-06）

---

### [KB-231] 生産スケジュール登録製番上限の拡張（8件→20件）とサイネージアイテム高さの最適化

**日付**: 2026-02-06

**Context**:
- 生産スケジュールの登録製番上限が8件に制限されており、より多くの製番を登録・表示したい要望があった
- サイネージに20件を表示する場合、現在のカード高さでは画面に収まらないため、カード高さを最適化する必要があった

**Symptoms**:
- キオスクの生産スケジュール画面で、登録製番が8件を超えると追加できない
- APIのバリデーションで`max(8)`が設定されており、9件目以降が拒否される
- サイネージに20件を表示する場合、カードが大きすぎて画面に収まらない

**Investigation**:
1. **API側の制限確認**:
   - `apps/api/src/routes/kiosk.ts`のZodスキーマで`activeQueries`と`history`が`max(8)`に設定されている
   - `normalizeSearchHistory`関数で`slice(0, 8)`が実行されている
2. **フロントエンド側の制限確認**:
   - `apps/web/src/pages/kiosk/ProductionSchedulePage.tsx`の`normalizeHistoryList`と`toggleHistoryQuery`で`slice(0, 8)`が実行されている
3. **サイネージ側の制限確認**:
   - `apps/api/src/services/visualization/data-sources/production-schedule/production-schedule-data-source.ts`の`normalizeHistory`で`slice(0, 8)`が実行されている
   - `apps/api/src/services/visualization/renderers/progress-list/progress-list-renderer.ts`の`minCardHeight`が`210 * scale`に設定されており、20件表示には大きすぎる
4. **初回実装の問題**:
   - 最初はサイネージ側（データソースとレンダラー）のみを変更したが、キオスクUI側の制限が残っていた
   - APIのバリデーションとフロントエンドの正規化ロジックが8件のままだったため、キオスクで20件登録できなかった

**Root cause**:
- 登録製番上限が複数箇所（APIバリデーション、API正規化、フロントエンド正規化、サイネージデータソース）に分散しており、一部のみを変更しても全体が機能しなかった
- サイネージのカード高さが20件表示に適していなかった

**Fix**:
1. **API側の変更**:
   - `apps/api/src/routes/kiosk.ts`のZodスキーマで`activeQueries`と`history`を`max(20)`に変更
   - `normalizeSearchHistory`関数で`slice(0, 20)`に変更
2. **フロントエンド側の変更**:
   - `apps/web/src/pages/kiosk/ProductionSchedulePage.tsx`の`normalizeHistoryList`と`toggleHistoryQuery`で`slice(0, 20)`に変更
3. **サイネージ側の変更**:
   - `apps/api/src/services/visualization/data-sources/production-schedule/production-schedule-data-source.ts`の`normalizeHistory`で`slice(0, 20)`に変更（既に実施済み）
   - `apps/api/src/services/visualization/renderers/progress-list/progress-list-renderer.ts`の`minCardHeight`を`105 * scale`（210の半分）に変更
   - カードスケールの基準値も`130 * scale`（260の半分）に変更
4. **テスト追加**:
   - `apps/api/src/services/visualization/__tests__/progress-list-renderer.test.ts`に20件表示のテストケースを追加
   - `apps/api/src/services/visualization/data-sources/production-schedule/__tests__/production-schedule-data-source.test.ts`に20件制限のテストケースを追加

**Prevention**:
- 制限値が複数箇所に分散している場合は、すべての箇所を同時に更新する必要があることを認識
- サイネージのカード高さは表示件数に応じて調整可能にする設計を維持
- テストで上限値の動作を検証し、変更漏れを防止

**実装ファイル**:
- `apps/api/src/routes/kiosk.ts`: Zodスキーマと`normalizeSearchHistory`関数の上限変更
- `apps/web/src/pages/kiosk/ProductionSchedulePage.tsx`: フロントエンド側の上限変更
- `apps/api/src/services/visualization/data-sources/production-schedule/production-schedule-data-source.ts`: サイネージデータソースの上限変更（既に実施済み）
- `apps/api/src/services/visualization/renderers/progress-list/progress-list-renderer.ts`: サイネージレンダラーのカード高さ最適化
- `apps/api/src/services/visualization/__tests__/progress-list-renderer.test.ts`: 20件表示のテスト追加
- `apps/api/src/services/visualization/data-sources/production-schedule/__tests__/production-schedule-data-source.test.ts`: 20件制限のテスト追加

**関連KB**:
- [KB-208](./api.md#kb-208-生産スケジュールapi拡張資源cdフィルタ加工順序割当検索状態同期and検索): 生産スケジュールAPI拡張（資源CDフィルタ・加工順序割当・検索状態同期・AND検索）
- [KB-209](./api.md#kb-209-生産スケジュール検索状態の全キオスク間共有化): 生産スケジュール検索状態の全キオスク間共有化
- [KB-210](./api.md#kb-210-生産スケジュール検索登録製番の端末間共有ができなくなっていた問題の修正): 生産スケジュール検索登録製番の端末間共有ができなくなっていた問題の修正
- [KB-228](./infrastructure/signage.md#kb-228-生産スケジュールサイネージデザイン修正タイトルkpi配置パディング統一): 生産スケジュールサイネージデザイン修正

**解決状況**: ✅ **実装完了・CI成功・デプロイ完了・動作確認完了**（2026-02-06）

#### 追記（2026-03-31）登録製番（共有 `history` / `activeQueries`）上限 20→50

**Context**: 現場で登録製番の枠が 20 件では不足。

**仕様（契約の単一情報源）**:
- `@raspi-system/shared-types` の `KIOSK_PRODUCTION_SCHEDULE_REGISTERED_SEIBAN_MAX`（**50**）と `normalizeKioskProductionScheduleSearchHistory` を API（Zod `productionScheduleSearchStateBodySchema` の `activeQueries` / `history`）、`production-schedule-search-state` サービス、可視化データソース、Web（`useProductionScheduleQueryParams`・各ページの `activeQueries` 上限）で共有。
- 検索状態 JSON 内の各要素は従来どおり **文字列最大 200 文字**。`fseiban` 系フィールドの **`max(20)` は製番文字列長**であり、履歴件数上限とは別（変更しない）。

**UI**: `ProductionScheduleSeibanFilterDropdown` の一覧スクロール枠を **`max-h-[min(70vh,32rem)]`** に拡大（件数増に追随）。

**CI / セキュリティ**: Trivy（web イメージ）が Caddy バイナリ由来 **CVE-2026-30836**（`github.com/smallstep/certificates`）を CRITICAL 検出した場合、**上流修正版へ追従するまでの間**は既存運用どおり **`.trivyignore` に該当 CVE を追記**してパイプラインを通す（恒久対策の代替にしない）。

**デプロイ・実機検証（2026-03-31）**: ブランチ `feat/kiosk-production-schedule-registered-seiban-50`。[deployment.md](../guides/deployment.md) に従い **Pi5 → `raspberrypi4` → `raspi4-robodrill01` → `raspi4-fjv60-80` → `raspi4-kensaku-stonebase01`** を **`--limit` 1 台ずつ**（**Pi3 除外**・キオスク／サーバ寄りの変更のため Pi3 専用手順は不要）。Mac から `./scripts/deploy/verify-phase12-real.sh` → **PASS 37 / WARN 0 / FAIL 0**（約 55s・Tailscale）。

**サイネージ**: 今回は **カード高さ（KB-231 2026-02 の半分調整）は変更せず**。50 件で JPEG 生成テストは通過済み。実機で進捗リストが詰まりすぎる場合は [signage.md KB-231](./infrastructure/signage.md#kb-231-生産スケジュールサイネージアイテム高さの最適化20件表示対応) と同趣旨の係数再検討を別タスクとする。

**トラブルシュート**:
- **片側だけ 50 にした**: API が 422、Web が 20 で切る、など **値の不整合** → 共有定数と import 経路を確認。
- **CI Trivy 再失敗**: 新 CVE は `.trivyignore` か Caddy/ベースイメージ更新で対処（[ci-cd.md §KB-310](./ci-cd.md#kb-310-trivy-action-の-github-actions-参照解決失敗unable-to-resolve-action) と索引の Trivy 運用を参照）。

**解決状況（本追記）**: ✅ **実装・デプロイ・Phase12 実機検証・ドキュメント反映・`main` マージ**（2026-03-31）

---

### [KB-242] history-progressエンドポイント追加と製番進捗集計サービス

**実装日時**: 2026-02-10

**Context**:
- キオスクの生産スケジュール画面で、登録製番の×削除ボタンを進捗に応じて白/グレー白縁に切替える機能を実装する必要があった
- サイネージの`ProductionScheduleDataSource`は既に製番進捗を集計していたが、キオスクUI用のエンドポイントがなかった

**Decision**:
- `SeibanProgressService`を新設し、既存の製番進捗集計SQLを移植
- `GET /kiosk/production-schedule/history-progress`エンドポイントを追加（shared historyから進捗マップを返す）
- `ProductionScheduleDataSource`を`SeibanProgressService`を利用するように切替（重複ロジック排除）

**実装内容**:
1. **SeibanProgressService**: `progressBySeiban(fseibans: string[])`メソッドで、指定された製番リストに対する進捗マップ（`{ [fseiban]: { completed, total, pct } }`）を返す
2. **history-progressエンドポイント**: shared `search-state`の`history`から製番リストを取得し、`SeibanProgressService`で進捗を集計して返す
3. **ProductionScheduleDataSource**: 自前のSQLを削除し、`SeibanProgressService`を利用するように変更

**レスポンス形式**:
```json
{
  "progressBySeiban": {
    "ABC12345": { "completed": 3, "total": 3, "pct": 100 },
    "DEF67890": { "completed": 1, "total": 2, "pct": 50 }
  }
}
```

**テスト**:
- `apps/api/src/routes/__tests__/kiosk-production-schedule.integration.test.ts`にhistory-progressエンドポイントの統合テストを追加

**解決状況**: ✅ **実装完了・CI成功・デプロイ完了・キオスク動作検証OK**（2026-02-10）

**関連KB**:
- [KB-242](./frontend.md#kb-242-生産スケジュール登録製番削除ボタンの進捗連動ui改善): 生産スケジュール登録製番削除ボタンの進捗連動UI改善（フロントエンド側）

---

### [KB-246] Gmailゴミ箱自動削除機能（深夜バッチ）

**実装日時**: 2026-02-10

**Context**:
- CSVダッシュボード取り込みで処理済みメールをゴミ箱へ移動する機能は実装済みだったが、ゴミ箱内のメールが蓄積され続ける問題があった
- Gmail APIには`users.trash.empty`のような一括削除APIが存在しないため、個別に削除する必要があった
- ユーザーが手動で削除したメールと区別するため、処理済みメールにラベルを付与する必要があった

**Symptoms**:
- CSV取り込み後にゴミ箱へ移動したメールが蓄積され続ける
- 手動で削除する必要があり、運用負荷が高い
- ゴミ箱の容量が増加し続ける

**Investigation**:
1. **Gmail APIの調査**:
   - `users.trash.empty`のような一括削除APIは存在しない
   - `users.messages.delete`で個別に完全削除する必要がある
   - `users.messages.list`でゴミ箱内のメールを検索可能（`label:TRASH`）
2. **削除タイミングの検討**:
   - 当初は「30分後に自動削除」を検討したが、Gmail検索演算子の`older_than`は分単位をサポートしない
   - カスタムラベル（`rps_processed`）を付与し、ゴミ箱移動時にラベルを付与することで処理済みメールを識別可能に
   - 深夜バッチで`in:trash label:rps_processed`を全削除する方式に変更
3. **スケジューリングの検討**:
   - `node-cron`を使用して深夜（デフォルト: 3:00 JST）に1日1回実行
   - 既存の`CsvImportScheduler`と同様のパターンを採用

**Root cause**:
- Gmail APIに一括削除APIが存在しない
- 処理済みメールを識別する仕組みがなかった
- 自動削除のスケジューリング機能がなかった

**Fix**:
1. **ラベル管理機能の追加** (`apps/api/src/services/backup/gmail-api-client.ts`):
   - `findLabelIdByName(labelName: string): Promise<string | undefined>`: 既存ラベルの検索
   - `ensureLabel(labelName: string): Promise<string>`: ラベルの作成（存在しない場合）
   - `trashMessage`メソッドを修正し、ゴミ箱移動前に`rps_processed`ラベルを付与
2. **ゴミ箱クリーンアップ機能の追加** (`apps/api/src/services/backup/gmail-api-client.ts`):
   - `cleanupProcessedTrash(params?: { processedLabelName?: string; }): Promise<GmailTrashCleanupResult>`: ゴミ箱内の処理済みメールを検索して削除
   - Gmail検索クエリ: `in:trash label:rps_processed`
   - 検索結果の各メールを`users.messages.delete`で完全削除
3. **サービス層の追加** (`apps/api/src/services/gmail/gmail-trash-cleanup.service.ts`):
   - `GmailTrashCleanupService`: 設定読み込み、`GmailStorageProvider`の解決、クリーンアップ実行
   - Gmail設定が不完全な場合はスキップ
4. **スケジューラーの追加** (`apps/api/src/services/gmail/gmail-trash-cleanup.scheduler.ts`):
   - `GmailTrashCleanupScheduler`: `node-cron`を使用して深夜に実行
   - 環境変数で有効/無効、実行時刻、ラベル名を設定可能
5. **環境変数の追加** (`apps/api/src/config/env.ts`):
   - `GMAIL_TRASH_CLEANUP_ENABLED`（デフォルト: `true`）
   - `GMAIL_TRASH_CLEANUP_CRON`（デフォルト: `0 3 * * *`）
   - `GMAIL_TRASH_CLEANUP_LABEL`（デフォルト: `rps_processed`）
6. **メインアプリケーションへの統合** (`apps/api/src/main.ts`):
   - `GmailTrashCleanupScheduler`を起動（`csvImportScheduler.start()`の後）
   - グレースフルシャットダウン時にスケジューラーを停止

**Prevention**:
- 環境変数で動作を制御可能にし、必要に応じて無効化可能
- ラベル名を環境変数で設定可能にし、運用要件に応じて調整可能
- ユニットテストでラベル管理とクリーンアップロジックを検証

**実装ファイル**:
- `apps/api/src/services/backup/gmail-api-client.ts`: ラベル管理とゴミ箱クリーンアップ機能
- `apps/api/src/services/backup/storage/gmail-storage.provider.ts`: `cleanupProcessedTrash`メソッドの追加
- `apps/api/src/services/gmail/gmail-trash-cleanup.service.ts`: サービス層
- `apps/api/src/services/gmail/gmail-trash-cleanup.scheduler.ts`: スケジューラー
- `apps/api/src/config/env.ts`: 環境変数定義
- `apps/api/src/main.ts`: スケジューラーの起動・停止
- `apps/api/src/services/backup/__tests__/gmail-api-client.test.ts`: ユニットテスト追加
- `apps/api/src/services/gmail/__tests__/gmail-trash-cleanup.service.test.ts`: サービス層のユニットテスト
- `docs/guides/gmail-setup-guide.md`: ドキュメント更新

**学んだこと**:
- Gmail APIには一括削除APIが存在しないため、検索→個別削除のパターンが必要
- カスタムラベルを使用することで、アプリが処理したメールを識別可能に
- Gmail検索演算子の`older_than`は分単位をサポートしないため、分単位条件を要件にする場合は別実装が必要
- `node-cron`を使用したスケジューリングは、既存の`CsvImportScheduler`と同様のパターンで実装可能

**関連KB**:
- [KB-123](./api.md#kb-123-gmail経由csv取り込み手動実行の実機検証完了): Gmail経由CSV取り込み（手動実行）の実機検証完了
- [KB-190](./api.md#kb-190-gmail-oauthのinvalid_grantでcsv取り込みが500になる): Gmail OAuthのinvalid_grantでCSV取り込みが500になる
- [KB-229](./api.md#kb-229-gmail認証切れ時のslack通知機能追加): Gmail認証切れ時のSlack通知機能追加

**関連ドキュメント**:
- [docs/guides/gmail-setup-guide.md](../guides/gmail-setup-guide.md#4-ゴミ箱自動削除深夜1回): Gmailセットアップガイド（ゴミ箱自動削除セクション）

**解決状況**: ✅ **実装完了・CI成功・デプロイ完了**（2026-02-10）

**追加調査・修正（2026-02-10）**: 削除権限不足問題の解決

**事象（追加）**:
- 実装・デプロイ後、2日間監視したがゴミ箱のアイテムが削除されなかった
- タグ（`rps_processed`）は付与されていたが、削除処理が実行されなかった
- 手動実行時に`Request had insufficient authentication scopes.`エラーが発生

**調査結果（追加）**:
1. **OAuthスコープ不足**:
   - 既存のOAuthスコープ（`gmail.readonly`, `gmail.modify`）では`users.messages.delete`（恒久削除）が実行できない
   - `users.messages.delete`には`https://mail.google.com/`スコープが必要
   - `gmail.modify`はゴミ箱への移動（`users.messages.trash`）は可能だが、ゴミ箱からの恒久削除は別スコープが必要
2. **スコープ追加の必要性**:
   - Google Cloud ConsoleのOAuth同意画面に`https://mail.google.com/`スコープを追加する必要がある
   - コード側でスコープを追加しても、Google Cloud Console側で追加していないと認証時にスコープが付与されない
   - 既存のトークンには新しいスコープが含まれていないため、再認証が必要

**Fix（追加）**:
1. **コード側の修正** (`apps/api/src/services/backup/gmail-oauth.service.ts`):
   - `GmailOAuthService`のデフォルトスコープに`https://mail.google.com/`を追加
   - デフォルトスコープ:
     - `https://www.googleapis.com/auth/gmail.readonly`: 既存の取得処理
     - `https://www.googleapis.com/auth/gmail.modify`: 既存の移動処理
     - `https://mail.google.com/`: **新規追加** - ゴミ箱からの恒久削除に必要
2. **Google Cloud Console側の設定**:
   - Google Cloud Console → APIとサービス → OAuth同意画面 → スコープ
   - `https://mail.google.com/`スコープを追加（手動で追加が必要）
   - スコープ名: `View and manage your mail`（Googleが自動的に表示）
3. **再認証の実行**:
   - 管理コンソール → Gmail設定 → 「OAuth認証」ボタンをクリック
   - 新しいスコープ（`View and manage your mail`）を承認
   - 再認証後、新しいトークンに`https://mail.google.com/`スコープが含まれる
4. **動作確認**:
   - 手動実行で`users.messages.batchDelete`が正常に動作することを確認
   - 484件のメッセージが正常に削除されたことを確認

**学んだこと（追加）**:
- Gmail APIのスコープは階層的ではなく、操作ごとに必要なスコープが異なる
- `gmail.modify`はゴミ箱への移動は可能だが、ゴミ箱からの恒久削除には`https://mail.google.com/`が必要
- OAuthスコープの追加は、コード側とGoogle Cloud Console側の両方で必要
- 既存のトークンには新しいスコープが含まれないため、スコープ追加後は再認証が必須
- `users.messages.batchDelete`は大量のメッセージを効率的に削除できる（個別の`delete`より高速）

**関連KB（追加）**:
- [KB-190](./api.md#kb-190-gmail-oauthのinvalid_grantでcsv取り込みが500になる): Gmail OAuthのinvalid_grantエラー（再認証が必要な場合）

---

### [KB-248] 生産スケジュール資源CDボタン表示の遅延問題（式インデックス追加による高速化）

**実装日時**: 2026-02-11

**事象**: 
- 生産スケジュール検索画面で、資源CDの検索ボタン（資源CDピルボタン群）が表示されるまでに時間がかかるようになった
- ページマウント時に資源CDボタンが表示されず、数秒〜数十秒待たされる体感があった

**要因**: 
- **根本原因**: `GET /kiosk/production-schedule/resources` エンドポイントの実行時間が約29秒と非常に遅かった
- **直接原因**: コミット `fb95b9c`（2026-02-10）で `buildMaxProductNoWinnerCondition`（相関サブクエリ）が `resources` エンドポイントに追加され、DB負荷が増加
- **技術的詳細**:
  1. 資源CDボタン群は `resourcesQuery` の結果で描画されるため、API応答が遅いと「ボタン登場」が遅くなる
  2. `buildMaxProductNoWinnerCondition` は行ごとに「同一論理キーの中で最大ProductNoの行ID」を選ぶ相関サブクエリで、`CsvDashboardRow` 全件に対して実行される
  3. 相関サブクエリ内で `Seq Scan` が発生し、7,211行のループで各2行をスキャン（合計約14,422行スキャン）
  4. `rowData->>'FSIGENCD'` に対する式インデックスが存在せず、`DISTINCT/ORDER BY` もフルスキャンに依存

**Investigation**:
1. **仮説1: scheduleQueryの応答遅延** → REJECTED（検索時のみ実行、初期表示には影響しない）
2. **仮説2: search-state/history-progressの遅延** → REJECTED（KB-247でhistory-progressは30秒に変更済み、search-stateはシンプルなPK検索）
3. **仮説3: UIの待機条件** → REJECTED（ツールバーは`resourcesQuery`に依存せず即時レンダリング）
4. **仮説4: 資源CDピルの描画待ち** → CONFIRMED（`resourcesQuery.data`が来るまで何も表示されない）
5. **仮説5: resources APIの重いクエリ** → CONFIRMED（`EXPLAIN (ANALYZE, BUFFERS)`で約29秒を確認）

**Root cause**:
- `buildMaxProductNoWinnerCondition` の相関サブクエリ内で `Seq Scan` が発生し、7,211行のループで各2行をスキャン
- `rowData->>'FSIGENCD'` に対する式インデックスが存在せず、`DISTINCT/ORDER BY` もフルスキャンに依存
- 相関サブクエリのプランナーが部分インデックスを十分に活用できず、非部分インデックスが必要だった

**Fix**:
1. **式インデックス追加（2026-02-11）**:
   - `csv_dashboard_row_prod_schedule_resource_cd_idx`: 資源CD抽出用（部分インデックス、NULL/空文字除外）
   - `csv_dashboard_row_prod_schedule_logical_key_idx`: 論理キー一致用（部分インデックス）
   - `csv_dashboard_row_prod_schedule_winner_lookup_idx`: winner探索+ORDER BY対応（部分インデックス）
   - `csv_dashboard_row_winner_lookup_global_idx`: 相関サブクエリ用（非部分インデックス、プランナーが確実に拾うため）

2. **計測による検証**:
   - 本番DBで `EXPLAIN (ANALYZE, BUFFERS)` を取得し、ボトルネックを特定
   - 変更前: `Execution Time: 29299.650 ms`（約29.3秒）
   - 変更後: `Execution Time: 81.947 ms`（約0.082秒）
   - **改善率: 約357倍高速化**

3. **マイグレーション実装**:
   - `apps/api/prisma/migrations/20260211123000_add_prod_schedule_expr_indexes/migration.sql`
   - `IF NOT EXISTS` で安全に適用可能
   - 本番DBには直接DDL適用済み、リポジトリにはマイグレーションファイルとして記録

**実装の詳細**:
```sql
-- 資源CD抽出用（部分インデックス）
CREATE INDEX IF NOT EXISTS "csv_dashboard_row_prod_schedule_resource_cd_idx"
  ON "CsvDashboardRow" (
    "csvDashboardId",
    ("rowData"->>'FSIGENCD')
  )
  WHERE "csvDashboardId" = '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01'
    AND ("rowData"->>'FSIGENCD') IS NOT NULL
    AND ("rowData"->>'FSIGENCD') <> '';

-- 相関サブクエリ用（非部分インデックス、プランナーが確実に拾うため）
CREATE INDEX IF NOT EXISTS "csv_dashboard_row_winner_lookup_global_idx"
  ON "CsvDashboardRow" (
    "csvDashboardId",
    (COALESCE("rowData"->>'FSEIBAN', '')),
    (COALESCE("rowData"->>'FHINCD', '')),
    (COALESCE("rowData"->>'FSIGENCD', '')),
    (COALESCE("rowData"->>'FKOJUN', '')),
    (CASE
      WHEN ("rowData"->>'ProductNo') ~ '^[0-9]+$' THEN (("rowData"->>'ProductNo'))::bigint
      ELSE -1
    END) DESC,
    "createdAt" DESC,
    "id" DESC
  );
```

**Prevention**:
- パフォーマンス問題の早期発見: 新規機能追加時は `EXPLAIN (ANALYZE, BUFFERS)` で実行計画を確認
- 相関サブクエリの使用時は、プランナーがインデックスを拾えるよう非部分インデックスも検討
- 式インデックスの活用: JSONBカラムからの抽出値でWHERE/ORDER BYする場合は式インデックスを検討
- CIでの自動検証: マイグレーションファイルはCIで自動検証されるため、構文エラーは早期発見可能

**学んだこと**:
- **相関サブクエリとインデックス**: 相関サブクエリ内では、部分インデックスが十分に活用されない場合がある。非部分インデックスを追加することで、プランナーが確実にインデックスを使用できる
- **式インデックスの効果**: JSONBカラムからの抽出値（`rowData->>'FSIGENCD'`）に対する式インデックスは、`DISTINCT/ORDER BY` のパフォーマンスを大幅に改善できる
- **計測の重要性**: `EXPLAIN (ANALYZE, BUFFERS)` で実行計画を確認することで、ボトルネックを正確に特定できる
- **段階的な最適化**: まず部分インデックスを試し、効果が限定的な場合は非部分インデックスも検討する段階的アプローチが有効

**実機検証結果**: ✅ **本番DBで計測・検証完了・キオスク実機動作確認完了**（2026-02-11）
- **DB計測結果**:
  - 変更前: `Execution Time: 29299.650 ms`（約29.3秒）
  - 変更後: `Execution Time: 81.947 ms`（約0.082秒）
  - `history-progress` 相当SQLも改善: `Execution Time: 314.251 ms` → `Execution Time: 2.291 ms`
  - API体感: `curl` で `ttfb=0.244928s`, `total=0.245218s`（HTTP 200）
- **キオスク実機動作確認**（2026-02-11）:
  - ✅ 資源CDボタンが即座に表示されるようになった（ページマウント時に即時表示）
  - ✅ 体感速度が大幅に向上し、問題なく使用可能
  - ✅ ユーザー体験が改善され、待機時間が解消された
- **CI検証**: CI全ジョブ成功、マイグレーションが正常に適用されることを確認

**関連ファイル**:
- `apps/api/prisma/migrations/20260211123000_add_prod_schedule_expr_indexes/migration.sql`（新規: 式インデックス追加）
- `apps/api/src/routes/kiosk.ts`（`GET /kiosk/production-schedule/resources` エンドポイント）
- `apps/api/src/services/production-schedule/row-resolver/max-product-no-sql.ts`（`buildMaxProductNoWinnerCondition`）
- `apps/web/src/pages/kiosk/ProductionSchedulePage.tsx`（資源CDボタン群の描画）
- `apps/web/src/api/hooks.ts`（`useKioskProductionScheduleResources`）

**関連KB**:
- [KB-205](./api.md#kb-205-生産スケジュール画面のパフォーマンス最適化と検索機能改善api側): 生産スケジュール画面のパフォーマンス最適化と検索機能改善（API側）
- [KB-247](./frontend.md#kb-247-生産スケジュール登録製番削除ボタンの応答性問題とポーリング間隔最適化): 生産スケジュール登録製番削除ボタンの応答性問題とポーリング間隔最適化

**解決状況**: ✅ **実装完了・CI成功・本番DB適用完了・実機検証完了**（2026-02-11）

---

### [KB-249] CSVダッシュボードの日付パースでタイムゾーン変換の二重適用問題

**EXEC_PLAN.md参照**: feat/signage-visualization-layout-improvement ブランチ（2026-02-11）

**事象**: 
- CSVダッシュボード取り込み時に、JST日時（例: `2026/2/11 8:47`）がUTCに変換される際、UTC+9オフセットが二重に適用されていた
- 結果として、`2026-02-10T23:47:00.000Z`（1日前）として保存され、当日（JST）の未点検判定が正しく動作しなかった

**要因**: 
- **根本原因**: `CsvDashboardIngestor.extractOccurredAt`で、JST日時をUTCに変換する際に、`new Date(yearNum, monthNum, dayNum, hourNum, minuteNum, 0, 0)`でローカルタイムゾーンでDateオブジェクトを作成し、その後`- 9 * 60 * 60 * 1000`でUTC+9オフセットを引いていた
- しかし、`new Date()`コンストラクタは実行環境のローカルタイムゾーンで解釈するため、Mac（JST）とPi5（JST）では問題なく動作するが、UTC環境では異なる結果になる可能性がある
- さらに、`Date.UTC`を使用せずにローカルタイムゾーンで作成した後、手動でオフセットを引く方法は、実行環境に依存し、二重適用のリスクがある

**有効だった対策**: 
- ✅ **解決済み**（2026-02-11）: `Date.UTC`を直接使用し、JSTの時間から9時間を引いた値をUTCとして扱うように修正
  ```typescript
  // 修正前
  const date = new Date(yearNum, monthNum, dayNum, hourNum, minuteNum, 0, 0);
  const utcDate = new Date(date.getTime() - 9 * 60 * 60 * 1000);
  
  // 修正後
  const utcDate = new Date(Date.UTC(yearNum, monthNum, dayNum, hourNum - 9, minuteNum, 0, 0));
  ```
- これにより、実行環境のローカルタイムゾーンに依存せず、常にJST→UTCの変換が正しく行われる

**学んだこと**: 
- **タイムゾーン変換は実行環境に依存しない方法を使用する**: `Date.UTC`を使用することで、実行環境のローカルタイムゾーンに依存しない変換が可能
- **オフセットの二重適用を避ける**: ローカルタイムゾーンでDateオブジェクトを作成してから手動でオフセットを引く方法は、実行環境に依存し、二重適用のリスクがある
- **JST→UTC変換は`Date.UTC`で直接行う**: `Date.UTC(year, month, day, hour - 9, minute, second)`の形式で、JSTの時間から9時間を引いた値をUTCとして扱う

**関連ファイル**: 
- `apps/api/src/services/csv-dashboard/csv-dashboard-ingestor.ts`（`extractOccurredAt`メソッド）

**トラブルシューティング（2026-02-25）**:
- **CIテスト失敗**: CSV progress同期機能の実装時に、`parseJstDate`関数がローカルタイムゾーンでDateオブジェクトを作成していたため、CI環境（UTC）でテストが失敗
  - **症状**: 「同時刻の場合は本システム側を優先して更新しない」「CSVが古い場合は更新しない」のテストが失敗（`upsert`が呼び出されることを期待していたが、実際には呼び出されなかった）
  - **原因**: `parseJstDate`が`new Date(yearNum, monthNum, dayNum, hourNum - 9, minuteNum, 0, 0)`でローカルタイムゾーンでDateオブジェクトを作成していたため、CI環境（UTC）では異なる結果になった
  - **解決**: `Date.UTC`を使用するように修正し、実行環境のローカルタイムゾーンに依存しない変換を実現
    ```typescript
    // 修正前
    const utcDate = new Date(yearNum, monthNum, dayNum, hourNum - 9, minuteNum, 0, 0);
    
    // 修正後
    const utcDate = new Date(Date.UTC(yearNum, monthNum, dayNum, hourNum - 9, minuteNum, 0, 0));
    ```
  - **学んだこと**: タイムゾーン変換は常に`Date.UTC`を使用し、実行環境に依存しない実装を徹底する必要がある

**解決状況**: ✅ **解決済み**（2026-02-11、CI成功・デプロイ完了・実機検証完了）
- ✅ **再発対応完了**（2026-02-25）: CSV progress同期機能の実装時に同様の問題が再発し、`Date.UTC`を使用するように修正して解決

---

### [KB-251] 未点検加工機サイネージ可視化データソースの追加

**EXEC_PLAN.md参照**: feat/signage-visualization-layout-improvement ブランチ（2026-02-11）

**事象**:
- 既存の未点検加工機抽出ロジックを、サイネージで再利用できる可視化データソースとして提供する必要があった
- 新しい専用スロットを増やさず、既存の `visualization` 経路に乗せることが要件だった

**要因**:
- `MachineService.findUninspected` はAPIエンドポイント用には実装済みだったが、可視化基盤（DataSource/Renderer）とは未接続だった
- 運用上、`csvDashboardId` の設定漏れが起きる可能性があり、入力契約の明示が必要だった

**有効だった対策**:
- ✅ `uninspected_machines` データソースを追加し、`MachineService.findUninspected({ csvDashboardId, date? })` を直接再利用
- ✅ `uninspected_machines` レンダラーを追加し、KPI（稼働中/点検済み/未点検）+ 一覧の単画面表示を実装
- ✅ 可視化作成APIのスキーマにバリデーションを追加し、`dataSourceType=uninspected_machines` 時は `dataSourceConfig.csvDashboardId` を必須化
- ✅ 設定不足・不正時は空表示ではなく、サイネージ上に明示メッセージを表示

**検証**:
- `visualizations.integration.test.ts` に `csvDashboardId` 未設定時の400応答テストを追加
- `uninspected-machines-data-source.test.ts` で正常/設定不足/件数制限を検証
- `uninspected-machines-renderer.test.ts` で正常レンダリングとエラー表示を検証

**関連ファイル**:
- `apps/api/src/services/visualization/data-sources/uninspected-machines/uninspected-machines-data-source.ts`
- `apps/api/src/services/visualization/renderers/uninspected-machines/uninspected-machines-renderer.ts`
- `apps/api/src/services/visualization/initialize.ts`
- `apps/api/src/routes/visualizations/schemas.ts`
- `apps/api/src/routes/__tests__/visualizations.integration.test.ts`

**解決状況**: ✅ **実装完了・テスト成功**（2026-02-11）

---

### [KB-253] 加工機CSVインポートのデフォルト列定義とDB設定不整合問題

**日付**: 2026-02-11

**事象**: 
- 加工機CSVインポート時に「加工機CSVの2行目でエラー: equipmentManagementNumber と name が undefined」が発生
- DBに列定義が登録されていない場合でも、デフォルト列定義を使用するように実装したが、エラーが続いた
- 実際のCSVファイル（`加工機_マスター.csv`）はローカルテストでは正常にパースできた

**要因**: 
- **根本原因**: DB側の`master-config-machines`レコードの`columnDefinitions`で、`internalName`が壊れていた
  - 正しい値: `equipmentManagementNumber`, `name`
  - 実際の値: `設備管理番号`, `加工機_名称`（日本語ヘッダーがそのまま`internalName`になっていた）
- このため、`CsvRowMapper`がマッピングした結果、`equipmentManagementNumber`と`name`が`undefined`になり、Zodスキーマのバリデーションでエラーが発生

**試行した対策**: 
- [試行1] デフォルト列定義を`MachineCsvImporter`に追加 → ローカルテストでは成功したが、本番環境ではDB側の設定が優先され、壊れた設定が使用されていた
- [試行2] CSVインポートのエラーメッセージを改善（実際のCSVヘッダーを表示） → デバッグしやすくなったが、根本原因は解決していなかった

**有効だった対策**: 
- ✅ **DB側の列定義を直接修正（2026-02-11）**:
  - `CsvDashboard`テーブルの`master-config-machines`レコードの`columnDefinitions`を正しい`internalName`に更新
  - SQLで直接修正: `UPDATE "CsvDashboard" SET "columnDefinitions" = '[...]'::jsonb WHERE id = 'master-config-machines'`
  - 修正後、CSVインポートが正常に動作することを確認

**学んだこと**: 
- **DB側の設定が優先される**: `getEffectiveConfig`が`null`を返さない場合、DB側の設定が使用される。デフォルト列定義は「DB側に設定がない場合」のフォールバック
- **列定義の`internalName`は英語キーである必要がある**: `internalName`はシステム内部で使用するキー名であり、日本語ヘッダーとは別物。`csvHeaderCandidates`で日本語ヘッダーとマッピングする
- **DB設定の検証**: 列定義を設定する際は、`internalName`が正しい英語キーであることを確認する必要がある
- **エラーメッセージの重要性**: 実際のCSVヘッダーを表示することで、デバッグが容易になる

**再発防止**: 
- 列定義を設定する際は、`internalName`が正しい英語キーであることを確認する
- 管理コンソールの「CSV取り込み」→「取り込み設定（列定義・許可・戦略）」で列定義を設定する際、デフォルト値が正しく読み込まれることを確認する
- DB側の設定を直接確認する方法をドキュメント化する

**関連ファイル**: 
- `apps/api/src/services/imports/importers/machine.ts`（デフォルト列定義の追加）
- `apps/api/src/services/imports/csv-row-mapper.ts`（エラーメッセージ改善）
- `apps/api/src/services/imports/csv-import-config.service.ts`（列定義取得）

**解決状況**: ✅ **解決済み**（2026-02-11）
- DB側の列定義を修正し、CSVインポートが正常に動作することを確認

---

### [KB-262] 加工機点検状況サイネージのカードレイアウト変更と背景色改善

**日付**: 2026-02-14

**事象**:
- テーブルレイアウトでは49件の加工機を表示できない（フォントサイズを大きくすると全件が表示されない）
- 異常・正常の件数バッジの背景色がカードの背景色からはみ出る
- 49件すべてを表示する必要があった

**要因**:
- テーブルレイアウトでは行高さとフォントサイズの制約により、49件を1画面に収めることが困難だった
- バッジの背景色（`rect`要素）がカードの境界を超えて描画されていた
- カードレイアウトへの変更により、より多くのアイテムを表示できるようになったが、バッジの背景色設定に問題があった

**有効だった対策**:
- ✅ テーブルレイアウトからカードレイアウト（4列グリッド）へ変更
- ✅ カード背景色の条件分岐を実装:
  - 未使用: 全体背景色 + 枠線のみ表示
  - 正常1件以上・異常0件: 青（`#2d4a7a`）
  - 異常1件以上: 赤（`#8c1d18`）
- ✅ 異常・正常の件数バッジの背景色を`transparent`に変更（はみ出し対策）
- ✅ 管理番号40033をフィルタリングして非表示
- ✅ 正常/異常ラベルと件数の間にスペース（4px*scale）を追加
- ✅ 青色を明るく変更（`#1e3a5f` → `#2d4a7a`）

**トラブルシューティング**:
- カードレイアウトで49件が表示されない問題: 4列固定グリッドと高さ計算を調整し、最大表示件数を動的に計算
- バッジ背景色のはみ出し: `rect`要素の`fill`を`transparent`に変更して解決
- カード内の要素バランス: 垂直方向のセンタリングと`dominant-baseline="middle"`を適用
- 正常/異常の順序: 正常を上、異常を下に変更

**検証**:
- ローカル: `pnpm test` 成功（`apps/api`: 543 passed / 7 skipped）
- CI:
  - Run `aceb900` 成功（カードレイアウト変更）
  - Run `2d3a462` 成功（青色変更・スペース追加）
  - Run `cc6241d` 成功（背景色透明化）
- デプロイ:
  - runId `20260214-192352-16908` 成功（カードレイアウト、ok=120, changed=4, failed=0）
  - runId `20260214-205412-4936` 成功（青色変更・スペース追加、ok=120, changed=4, failed=0）
  - runId `20260214-213624-19294` 成功（背景色透明化、ok=120, changed=4, failed=0）
- 実機: 49件すべてが4列グリッドで表示され、カード背景色が状態に応じて正しく発色することを確認。バッジの背景色がはみ出さないことを確認

**関連ファイル**:
- `apps/api/src/services/visualization/renderers/uninspected-machines/uninspected-machines-renderer.ts`（カードレイアウト実装、背景色ロジック、バッジ背景色透明化）
- `apps/api/src/services/visualization/renderers/_design-system/md3.ts`（青色の変更）
- `apps/api/scripts/design-preview.ts`（現行は計測機器持出状況の HTML モックと SVG→JPEG の生成。過去の加工機向け複合プレビュー一括出力は廃止）
- `tmp/design-preview/measuring-loan-inspection-html-preview.html` / `measuring-loan-inspection-band-samples.html` / `index.html`（運用は [preview-workflow.md](../design/preview-workflow.md)）

**解決状況**: ✅ **解決済み**（2026-02-14）
- カードレイアウトにより49件すべてを表示可能に
- バッジ背景色のはみ出しを解消
- カード背景色が状態に応じて正しく発色

**学んだこと**:
- SVGレンダラーでは、`rect`要素の背景色を`transparent`にすることで、カードの境界を超える描画を防げる
- カードレイアウトは、テーブルレイアウトよりも多くのアイテムを表示できるが、レイアウト計算が複雑になる
- デザインレビューシステム（HTMLプレビュー + SVG出力）により、実装前の確認が可能

---

### [KB-216] Gmail APIレート制限エラー（429）の対処方法

**日付**: 2026-02-15

**事象**:
- CSVインポート実行時に`User-rate limit exceeded. Retry after 2026-02-15T03:22:25.039Z (status: 429/429)`エラーが発生
- Gmail受信箱に180件ほどのメールが蓄積されており、一度に処理しようとしてレート制限に達した

**要因**:
1. **PowerAutomate側**: SharePointリストのアイテム追加・変更トリガーが10時台に頻発し、大量のメールが短時間で送信された
2. **Pi5側**: `downloadAllWithMetadata`メソッドで180件のメールを一度に処理する際、短時間で大量のAPI呼び出しが発生
   - `searchMessagesAll`: 2回（100件ずつページネーション）
   - `getMessage`: 180回
   - `getFirstAttachment`: 180回
   - 合計: 約362回のAPI呼び出しが短時間で発生
   - **比喩**: 180件のメールを処理するのは、180人の人に同時に電話をかけるようなもの。Gmail APIは「1秒あたり250回まで」という制限があるため、短時間で大量のリクエストを送ると制限に達する
3. **Gmail APIのレート制限**: User-rate limitは250 queries per second per user
   - **重要なポイント**: レート制限は「1秒あたりのリクエスト数」だけでなく、「短時間での大量リクエスト」でも発生する
   - 180件のメールを一度に処理する際、約362回のAPI呼び出しが短時間で発生し、レート制限に達した
4. **スケジュール間隔**: 10分ごとの実行頻度自体は問題ないが、大量のメールを一度に処理する際にレート制限に達した

**有効だった対策**:
1. ✅ **GmailStorageProviderにバッチ処理と429エラー時のリトライロジックを追加（2026-02-15）**:
   - 1回のメール取得数を制限（環境変数`GMAIL_MAX_MESSAGES_PER_BATCH`で設定可能、デフォルト50件）
   - バッチ処理でリクエスト間に遅延を追加（環境変数`GMAIL_BATCH_REQUEST_DELAY_MS`で設定可能、デフォルト1000ms）
   - 429エラー時の自動リトライ（**1回のみ**、`Retry-After`優先。連続リトライはしない）
   - `Retry-After`ヘッダーまたはエラーメッセージからリトライ待機時間を抽出

2. ✅ **スケジュール間隔の調整（状況に応じて）**:
   - 遅延1秒 + 50件上限で安定する場合は10分ごとのままでも運用可能
   - それでも429が出る場合は、30分ごとなどに延長（管理コンソール → CSV取り込み → CSVインポートスケジュール → 編集）

3. ✅ **PowerAutomate側の改善（予定）**:
   - SharePointリストの変更トリガーをバッチ処理に変更
   - 一定時間（例：5分、10分）内の変更を蓄積して1つのCSVファイルにまとめて送信

**実装の詳細**:
```typescript
// GmailStorageProviderに追加した機能
- maxMessagesPerBatch: 環境変数から読み込み（デフォルト50件）
- batchRequestDelayMs: 環境変数から読み込み（デフォルト1000ms）
- isRateLimitError(): 429エラーかどうかを判定
- extractRetryAfter(): Retry-Afterヘッダーまたはエラーメッセージからリトライ待機時間を抽出
- calculateBackoffDelay(): 指数バックオフの遅延時間を計算
- sleep(): 指定時間待機
```

**環境変数の設定方法**（2026-02時点の記録。現行: コード既定値は10件/2000ms。`infrastructure/docker/.env` はAnsibleがテンプレートから描画するため手動追記は次の標準デプロイで上書きされ、テンプレートに`GMAIL_*`の配線はない。Pi5上で直接編集せず、変更はPRで行う）:
```bash
# Pi5にSSH接続して、環境変数を設定
cd /opt/RaspberryPiSystem_002/infrastructure/docker
echo "GMAIL_MAX_MESSAGES_PER_BATCH=50" >> .env
echo "GMAIL_BATCH_REQUEST_DELAY_MS=1000" >> .env

# APIコンテナを再起動
docker compose -f docker-compose.server.yml restart api
```

**推奨設定**（2026-02時点の記録）:
- 大量のメール（100件以上）を処理する場合: `GMAIL_MAX_MESSAGES_PER_BATCH=50`、`GMAIL_BATCH_REQUEST_DELAY_MS=1000`
- レート制限エラーが頻発する場合: `GMAIL_MAX_MESSAGES_PER_BATCH=30`、`GMAIL_BATCH_REQUEST_DELAY_MS=1500`

**学んだこと**:
- Gmail APIのレート制限は「1秒あたりのリクエスト数」だけでなく、「短時間での大量リクエスト」でも発生する
- 180件のメールを一度に処理する際、約362回のAPI呼び出しが短時間で発生し、レート制限に達した
- バッチ処理とリクエスト間の遅延により、レート制限を回避できる
- 429エラー時は`Retry-After`を尊重し、**1回だけ**再試行する（連続リトライは状況を悪化させ得る）

**関連KB**:
- [KB-215](./api.md#kb-215-gmail-oauthリフレッシュトークンの7日間制限問題未検証アプリ): Gmail OAuthリフレッシュトークンの7日間制限問題
- [KB-229](./api.md#kb-229-gmail認証切れ時のslack通知機能追加): Gmail認証切れ時のSlack通知機能追加

**関連ファイル**:
- `apps/api/src/services/backup/storage/gmail-storage.provider.ts`（バッチ処理と429エラー時のリトライロジック追加）
- `docs/guides/gmail-setup-guide.md`（環境変数の設定方法を追加）

**解決状況**: ✅ **実装完了・復旧完了**（2026-02-15〜2026-02-16）、✅ **フェーズ1実機検証完了**（2026-02-24）

**実装完了（2026-02-15）**:
- GmailStorageProviderにバッチ処理と429エラー時のリトライロジックを追加
- 環境変数で設定可能にした
- スケジュール間隔は状況に応じて調整（安定するなら10分のままでも運用可能）

**フェーズ1実機検証完了（2026-02-24）**:
- **429再突入防止機能**: 手動実行時に「Gmail API is rate limited; deferred until 2026-02-23T23:03:49.435Z」が返され、クールダウン処理が正常に動作することを確認
- **GmailRateLimitState**: 429発生時にクールダウン状態が記録され、再突入が防止されることを確認
- **単一オーケストレータ**: 3つのGmailスケジュールが同じ時刻（`*/10 * * * 0,1,2,3,4,5,6`）に発火する設定だが、システムは正常に動作
- **PROCESSING自動解消**: PROCESSING状態の履歴が0件で、古いPROCESSING状態は解消済み
- **検証方法**: Tailscale経由でAPI接続し、ヘルスチェック・スケジュール設定・インポート履歴・手動実行を確認
- **検証結果**: フェーズ1の主要機能が正常に動作していることを確認

**復旧作業（2026-02-16）**:
- **事象**: CSV自動取得が停止し、管理コンソールから手動実行しても「既に取得済み」と表示される
- **原因分析（連鎖的な問題の流れ）**:
  1. **第1段階: Gmail 429エラーの発生**
     - Gmail 429エラーが発生すると、`Retry-After`ヘッダーに従って約15分待機する必要がある
     - CSVインポート1回の実行が長時間化（待機→再試行→失敗/再試行…）
     - **比喩**: レストランで「15分待ってください」と言われて待っている状態
  2. **第2段階: PROCESSING状態の残留**
     - その途中でAPI再起動/中断が入ると、DBの`CsvImportHistory`に`PROCESSING`（処理中）状態が残留
     - **比喩**: レストランで注文したが、途中で店が閉店してしまい、「注文中」のまま残ってしまった状態
  3. **第3段階: 重複実行防止機能によるブロック**
     - スケジューラーの重複実行防止機能（`runningImports` Set）により、`PROCESSING`状態のスケジュールは「既に実行中」としてスキップされる
     - **比喩**: 「まだ注文処理中です」と表示されているため、新しい注文を受け付けられない状態
  4. **第4段階: 同時発火によるバーストアクセス**
     - 複数のスケジュールが同時刻（`*/10`、つまり毎時0分、10分、20分、30分、40分、50分）に発火
     - 3つのスケジュールが同時にGmail APIを呼び出すため、バーストアクセスが発生
     - 429エラーが連鎖的に発生し、さらに多くの`PROCESSING`状態が残留
     - **比喩**: 3つのレストランが同時に同じ食材を大量に注文し、食材店が「在庫切れ、15分待ってください」と言い続ける状態
- **実施した復旧対策**:
  1. ✅ **cronスケジュールの分散**: `/opt/RaspberryPiSystem_002/config/backup.json`の該当3スケジュールを同時発火しないように分単位でずらし（例: `15,25,35,45,55` / `18,28,38,48,58` / `21,31,41,51`）
  2. ✅ **リトライ回数の抑制**: 各スケジュールに`retryConfig.maxRetries=0`を付与し、1回の実行が何時間もロックし続けないように抑制
  3. ✅ **PROCESSING履歴のクリーンアップ**: API再起動で中断された古い`PROCESSING`履歴を`FAILED`に確定（「実行中扱い」の詰まりを除去）
  4. ✅ **APIコンテナ再起動**: スケジュール再登録と`runningImports` Setのクリア
- **復旧確認（2026-02-16）**:
  - `csv-import-加工機_日常点検結果`: ✅ **COMPLETED**（実際に添付CSVのダウンロード処理が進行して完了するログを確認）
  - `csv-import-measuringinstrumentloans`: ✅ **COMPLETED**
  - `csv-import-productionschedule_mishima_grinding`: ✅ **COMPLETED**（大きい添付を複数処理して完了を確認）
  - **実機検証結果**: ✅ **正常動作**（Gmailのメールが正常に処理されゴミ箱へ移動している）

**学んだこと（復旧作業から）**:
- Gmail 429エラーが発生すると、`Retry-After`ヘッダーに従って約15分待機する必要がある
- 複数のスケジュールが同時刻に発火すると、Gmail APIへのバーストアクセスが発生し、429エラーが連鎖する
- `PROCESSING`状態の履歴がDBに残ると、スケジューラーの重複実行防止機能により、新しい実行がスキップされる
- cronスケジュールを分単位で分散させることで、同時発火を回避できる
- `retryConfig.maxRetries=0`により、1回の実行が長時間ロックし続けることを防げる

**今後の運用**:
- 未読メールが溜まっている場合は、次のスケジュールでも継続して取り込みが走り、`PROCESSING`が一定時間出る（バックログ解消中）
- 必要に応じてPowerAutomate側で「未読を溜めない（送信頻度/まとめ送信）」対策を実施

**新しいCSV取得スケジュールを作成する際のガイドライン**:
- ⚠️ **重要**: 既存のスケジュールと分単位でバッティングしないようにする必要がある
- **現在のスケジュール分**（2026-02-16時点）:
  - `csv-import-加工機_日常点検結果`: `15,25,35,45,55`分（10分間隔、5分オフセット）
  - `csv-import-measuringinstrumentloans`: `18,28,38,48,58`分（10分間隔、8分オフセット）
  - `csv-import-productionschedule_mishima_grinding`: `21,31,41,51`分（10分間隔、1分オフセット）
- **推奨パターン**:
  - **10分間隔の場合**: 既存の分（`15,18,21,25,28,31,35,38,41,45,48,51,55,58`）を避け、空いている分を選択
    - 例: `0,10,20,30,40,50`（毎時の0分、10分、20分、30分、40分、50分）
    - 例: `2,12,22,32,42,52`（毎時の2分、12分、22分、32分、42分、52分）
    - 例: `5,15,25,35,45,55`（⚠️ 既存の`15,25,35,45,55`とバッティングするため不可）
  - **5分間隔の場合**: 既存の分を避け、空いている分を選択
    - 例: `0,5,10,15,20,25,30,35,40,45,50,55`（⚠️ 既存の`15,25,35,45,55`とバッティングするため不可）
    - 例: `1,6,11,16,21,26,31,36,41,46,51,56`（⚠️ 既存の`21,31,41,51`とバッティングするため不可）
    - 例: `2,7,12,17,22,27,32,37,42,47,52,57`（✅ 既存とバッティングしない）
- **確認方法**:
  1. 管理コンソールの「CSV取り込み」→「CSVインポートスケジュール」で既存スケジュールの分を確認
  2. 新しいスケジュールの分が既存と重複していないことを確認
  3. 可能であれば、既存スケジュールの分から最低3分以上離す（例: 既存が`15,25,35,45,55`なら、新規は`18,28,38,48,58`や`0,10,20,30,40,50`）
- **設定場所**:
  - 管理コンソール: 「CSV取り込み」→「CSVインポートスケジュール」→「新規作成」または「編集」
  - 設定ファイル: `/opt/RaspberryPiSystem_002/config/backup.json`の`csvImports`配列に追加
- **推奨設定**:
  - `retryConfig.maxRetries=0`: スケジューラーレベルでのリトライを無効化（GmailStorageProviderの内部リトライは1回のみ）
  - `enabled: true`: スケジュールを有効化
  - `schedule`: cron形式（例: `"2,12,22,32,42,52 * * * *"`）

**UI改善（2026-02-16）**:
- ✅ **CSV自動取得スケジュールのcron表示UI改善**: 分のリスト形式（`15,25,35,45,55`等）を読みやすく表示
- ✅ **規則的な間隔の自動検出**: 10分間隔などの規則的な間隔は`intervalMinutes`モードとして扱い、UIで編集可能に
- ✅ **実機検証完了**: 管理コンソールのCSV取り込みタブで、スケジュール一覧のcron表示が読みやすくなっていることを確認
- **関連KB**: [KB-111](../knowledge-base/frontend.md#kb-111-csvインポートスケジュールの表示を人間が読みやすい形式に変更)（CSVインポートスケジュールの表示改善）

**トラブルシューティング: 加工機日常点検結果がサイネージへ反映されない**:
- **前提**: サイネージの「未点検加工機/加工機点検状況」は、加工機マスタ（稼働中のみ）＋点検結果CSV（CSVダッシュボード）で集計されます
- **1) CSV取り込みが止まっていないか**:
  - 管理コンソール → CSV取り込み → CSVインポートスケジュール で `csv-import-加工機_日常点検結果` の最終実行状態を確認
  - `PROCESSING` が長時間残留している場合は、このKBの「復旧作業（2026-02-16）」の手順で詰まりを解消（429→待機→中断→PROCESSING残留→スキップが典型）
- **2) CSVダッシュボード設定の確認（internalNameが重要）**:
  - 対象CSVダッシュボードの `dateColumnName` は `inspectionAt`（当日判定に使用）
  - 行データ（`CsvDashboardRow.rowData`）は「CSVヘッダー名」ではなく **列定義のinternalName** がキーになります
  - 未点検加工機集計が参照するinternalName（必須）:
    - `equipmentManagementNumber`（設備管理番号）
    - `inspectionAt`（点検日時）
    - `inspectionItem`（点検項目）
    - `inspectionResult`（点検結果: `正常`/`異常` を含む文字列）
- **3) 点検日時のフォーマット（2026-02-18 対応）**:
  - `inspectionAt` がタイムゾーン無しの文字列でも、JSTとして解釈できるようにパースを堅牢化
  - 例: `2026-02-18 07:05:00`, `2026/02/18 07:05:00`, `2026年2月18日 07:05:00`
  - パース不能な形式だと行が集計から除外されるため、ダッシュボード上で `inspectionAt` の値（例数行）を確認する
- **4) 加工機マスタ側の確認**:
  - 集計対象は `operatingStatus === '稼働中'` の加工機のみ（停止中/メンテ/未設定は対象外）
- **5) APIで集計結果を直接確認**（要ログイン）:
  - `GET /api/tools/machines/uninspected?csvDashboardId=<UUID>&date=YYYY-MM-DD`
  - ここで期待通りの台数が出るなら、サイネージ側は「スケジュール/可視化割り当て/レンダリング更新」側が原因になりやすい
- **6) サイネージ設定の確認**:
  - 可視化ダッシュボードの `dataSourceType=uninspected_machines` に、対象の `csvDashboardId` が設定されていること
  - サイネージスケジュールのスロットに、その可視化ダッシュボードが割り当てられていること
  - 設定が欠けている場合、画像上に `csvDashboardId is required` などのエラー文言が表示される
- **7) 取込が1時間以上終わらず、次の回が `Import already running, skipping` になる（2026-10-21）**:
  - 原因: 取込後の重複 loser 削除（`CsvDashboardDedupCleanupService.deleteDuplicateLosersForKeys`）が、キー列（`equipmentManagementNumber` 等）を `rowData` JSON から取り出して突き合わせていた。生産スケジュール以外のキー列には式indexが無いため、300キーごとに最低2回、ダッシュボード全行の JSON を読む DELETE になり、`CsvDashboardRow`（約656万行・9.4GB）の増加とともに IO 待ちで長時間化した。取込履歴は削除前に `COMPLETED` になるが、スケジューラの実行中フラグは削除が終わるまで残る
  - 対策: 生産スケジュール以外の DEDUP ダッシュボードでは、今回取り込んだ行の `dataHash`（`dedupKeyColumns` から計算）で候補を `[csvDashboardId, dataHash]` index から絞り、その中でキー一致の判定をする。削除範囲は従来以下（狭まるだけ）。古い計算方式の `dataHash` を持つ重複は夜間の `deleteDuplicateLosersGlobally` が引き続き処理する
- **8) 夜間CSV重複削除が営業時間まで継続（2026-10-23）**:
  - 原因: `加工機_日常点検結果` は 10/21 まで APPEND 相当で取り込まれ（全行 `dataHash` NULL、同じ点検行が取込ごとに追加。1キーで同一内容 24,932 行の例あり）、10/22 から DEDUP になった。その約410万行（大半が重複）を、5000件削除するたびに全件再ランキングしていた。
  - 1 statement が13分以上かかり、ソートのディスク退避で Raspberry Pi 5 の IO が飽和、02:40開始の処理が営業時間へ持ち越された。
  - 対策: 同じキー・勝者順序で1回スキャンして最大20万件の loser ID を取得し、主キー指定で5000件ずつ独立した短い statement で削除する。
  - 当日05:30 JSTを期限とし、各スキャン・削除chunk前に確認する。期限到達後は残りのダッシュボードをスキップする。
  - スキャンには残り時間の `SET LOCAL statement_timeout`（期限未指定時30分）を設定し、タイムアウトは正常に中断する。スキャン回数も既定50回に制限する。
  - ダッシュボード単位の try/catch で障害を分離し、削除件数・停止理由・スキャン回数・経過時間をログに残す。
  - 当日の対応: 08:44 に走っていた削除文を `pg_cancel_backend` で取り消した（ジョブは failed で終了、autovacuum は継続）。I/O 待ちは約63%から24〜40%へ。重複の山は期限内に数夜かけて減らす想定で、`stoppedReason: deadline` が続く間は未完了。
  - 10/24 初回の結果: 02:40 開始、`加工機_日常点検結果` は約410万→226万行（約185万削除）。ただし夜通し checkpoint の sync が70〜90秒かかる I/O 飽和が続き、スワップも満杯。05:19 からホスト全体が停止（containerd の deadline 超過、全コンテナのヘルスチェック時間切れ）、05:20 に Postgres の backend が exit code 2 で終わり全接続を切って復旧、05:20〜05:27 に全キオスクで 502/500。
  - 暫定対応: 夜間ジョブを既定で停止し、`CSV_DASHBOARD_NIGHTLY_DEDUP_ENABLED=true` のときだけ動かす。負荷を下げる修正（1回の量を減らし削除の間を空け、早めに打ち切る）が入るまで再開しない。
  - 根本原因: 重複の元（APPEND 取り込み）は 10/21 の DEDUP 化で止まっている。残っているのは過去に溜まった約222万行の重複だけで、毎晩の重い再計算はこの山を少しずつ削っていたにすぎない。
  - 方針（10/24）: 夜間ジョブで削り続けるのをやめ、計画した時間に一度だけ片付ける。消す行の ID を1回だけ作業表に書き出し、5000件ずつ COMMIT と休みを挟んで消し、残った行に `dataHash` を入れ、最後に VACUUM と索引の作り直しを1回ずつ流す。手順と止め方は `scripts/ops/csv-inspection-dedup-once/README.md`。
  - 10/25 の実施結果: 08:20〜09:52 JST（日曜）。消す行の書き出し 2分、削除 444回で 2,221,099 行を約15分（1回の最長 6.4秒、エラー無し）、`dataHash` 書き込みと VACUUM が約18分、索引8本の作り直しが各2〜3分。表は 9.5GB→4.4GB、索引は 6.0GB→0.96GB。作業中も API の health は 200、取り込みは続き、以後の取り込みは同じ点検をすべて重複として飛ばしている（208件中208件）。
- **9) DEDUP 取り込みが中身の同じ行を毎回書き直す（2026-11-14）**:
  - 原因: DEDUP の `dataHash` はキー列だけから作り、既存行は `resolveUpdatedAt`（`rowData.updatedAt`、無ければ `occurredAt`）が新しければ UPDATE する。日付列の無いダッシュボードは `occurredAt` が毎回「今」になるので、中身が同じでも全行を UPDATE していた（OrderSupplement 約2.5万行/回、FKOBAINO 約0.7万行/回）。`CsvDashboardRow` は索引19本で HOT 更新が効かず重い。
  - 対策: `computeCsvDashboardDedupDiff` の `skipUnchangedRowsWithinRefreshWindow`。既存行が読み手から見え（取り込み回が null か COMPLETED）、`rowData` が同じ（キー順に依存しない比較）で、`occurredAt` が行ごとの期限（`dataHash` から決まる 23〜37 日）より新しければ書かない。対象は `csv-dashboard-ingestor.ts` の `UNCHANGED_ROW_REFRESH_DASHBOARD_IDS`（OrderSupplement、FKOBAINO、生産日程（Mishima、2026-12-23 に追加））。FKOJUNST_Status は取り込み回を世代として読むので対象外。
  - 生産日程で書かなかった行も、分割した片と進捗の突き合わせ（`ProgressSyncFromCsvService`）には毎回渡す。CSV の側に時刻が無い行の新旧は、DB の `occurredAt` と今回届いた時刻の新しい方で比べる。
  - 部品検索（`part-search.service.ts`）の生産日程の候補は、`occurredAt` の新しい順だけだと消えた注文が今の注文より先に来る。`ProductionScheduleRowSeen` で今も載っている注文を先に出す。
  - 約束: 対象ダッシュボードの `occurredAt` は「CSV に最後に出てきた日時」から最大 37 日遅れる。`occurredAt` で古い行を消す処理は、37 日より十分長い期限にする（FKOBAINO の古い行削除は 90 日）。生産日程の1年保持の削除は、受信日時（`ProductionScheduleRowSeen.lastSeenAt`）も見て、行が早く消えないようにしている。表示期間の短い可視化に対象ダッシュボードを使わない。生産日程は表示期間が1日の設定だが、2026-12-23 時点でサイネージの予定から使われていない（本番で0件）。管理画面のプレビューには、その日に書いた行だけが出る。 前々年分の共通の定期削除（`csv-dashboard-retention-sweep.ts`）は生産日程を対象にしない。
  - 効果の確かめ方: 取り込み完了ログ `[CsvDashboardIngestor] CSV ingestion completed` の `rowsCreated` / `rowsUpdated` / `rowsSkippedUnchanged`。
- **10) 追記（APPEND）取り込みの生の行が溜まり続ける（2026-11-14）**:
  - 原因: APPEND は毎回 CSV の全行を `CsvDashboardRow` に足すだけで、古い行を消さない。本番 11/14 は吊具点検 119,108 行（中身の違う行は 3,167）、製番の機種名補足 71,771 行、CustomerSCAW 35,772 行。各同期は「その回に作った行」だけを createdAt の窓で読むので、古い行は使われていない。
  - 対策: `csv-dashboard-append-raw-row-prune.service.ts`。同期が成功した後に、後処理（`runAfterSuccessfulIngest`）から裏で動かす（応答を待たせない。同じダッシュボードでは重ねない）。基準の回は「COMPLETED、completedAt あり、rowsAdded > 0」の最新回（CustomerSCAW は 0 行の回が続くため、0 行の回を基準にしない）。その startedAt より前の行を消す。吊具は backfill で全履歴を作り直せるよう、中身（rowData）ごとに最初の1行を残す（backfill は createdAt の古い順に読み、同じ点検日時では先に来た行を採るため、最新を残すと結果が変わり得る）。1回の DELETE は 1,000 行、1回の後処理で最大 20,000 行で、残りは次の回に続ける。止めるときは `CSV_APPEND_RAW_ROW_PRUNE_ENABLED=false`。
  - 守り: ダッシュボードの ingestMode が APPEND でなければ消さない。基準の回の窓の行数が rowsAdded と合わなければ消さない（時刻の受け渡しのずれ対策）。6時間以内の PROCESSING の回が基準より前に始まっていれば、その startedAt を上限にする（並行して走る回の行を消さない）。候補の id は1回だけ取り、ORDER BY は付けない。
  - 確認用: `pnpm prune:csv-append-raw-rows:prod`（既定は dry-run、`--execute` で削除）。後処理のログは `[CsvDashboardPostIngestService] append raw row prune completed`（`deletedCount` / `hasRemaining`）。
  - 前提: `CsvDashboardRow` を onDelete Cascade で参照する9表（生産日程の備考・進捗・外部完了・全体順位など。本番の外部キーも同じ9つ）に、3種の行への参照は無い（11/14 本番で 0 件）。この3種を可視化やサイネージに使うと、表示は最新の回の分だけになる。
- **11) FKOBAINO（購買）の CSV から消えた行が残り続ける（2026-11-14）**:
  - 原因: FKOBAINO は DEDUP 取り込み（キー FKOBAINO・FHINCD・FSEIBAN）で、毎回の CSV は約7千行だが、CSV から消えた行を消さない。本番 11/14 は 313,394 行。
  - 対策: `csv-dashboard-fkobaino-age-prune.service.ts`。購買照会の同期が成功した後に、後処理から裏で動かす（同じダッシュボードでは重ねない）。`occurredAt` が 90 日より古い行（＝90 日以上 CSV に出てきていない行。項目 9 で CSV に残る行は最大 37 日ごとに書き直される）を消す。今回の取り込み回の行は消さない。ingestMode が DEDUP でなければ消さない。候補の id は1回だけ取り、1回の DELETE は 1,000 行（主キーに加えて同じ条件を付け直す）、取り込みのロックは DELETE の間だけ持つ。1回の後処理で最大 20,000 行。候補は `occurredAt` の古い順に選ぶ(2026-12-29。順を付けないと、該当がほとんど無い日に `CsvDashboardRow` を全部読む計画になり、本番で約26秒かかった。順を付けると `csvDashboardId`+`occurredAt` の索引で引く)。止めるときは `CSV_FKOBAINO_AGE_PRUNE_ENABLED=false`。
  - 確認用: `pnpm prune:csv-fkobaino-aged-rows:prod`（既定は dry-run、`--execute` で1回分だけ削除。API の取り込みと重ねない）。後処理のログは `[CsvDashboardPostIngestService] fkobaino age prune completed`。
  - 前提: 購買照会の写し `PurchaseOrderLookupRow` はその回の CSV ファイルから追加・上書きするだけで行を消さないので、元の行を消しても照会は変わらない。11/14 本番で 90 日より古い行は 107,487、Cascade の9表からの参照は 0 件。FKOBAINO を可視化やサイネージに使うと、表示は 90 日以内の分だけになる。

---

### [KB-269] 生産スケジュールprogress別テーブル化（CSV取り込み時の上書きリスク回避）

**日付**: 2026-02-19

**Context**:
- 生産スケジュールの完了状態（`progress`フィールド）が`CsvDashboardRow.rowData`（JSONB）に直接保存されていた
- CSV取り込み（DEDUP更新）時に`rowData`が上書きされ、ユーザーが設定した完了状態が失われるリスクがあった
- 他のユーザー操作データ（備考、納期、処理列、加工順序割当）は既に別テーブル（`ProductionScheduleRowNote`、`ProductionScheduleRowOrder`等）で管理されていたが、完了状態のみ`rowData`に残っていた

**Symptoms**:
- CSV取り込み実行後、キオスク画面で設定した完了状態が消える可能性がある
- 完了状態が`rowData.progress='完了'`として保存され、CSV取り込み時の`rowData`更新で上書きされる

**Investigation**:
- **仮説1**: CSV取り込み時に`rowData`全体を上書きしている（CONFIRMED）
  - `CsvDashboardIngestor`のDEDUP更新処理で`rowData`が完全置換される
- **仮説2**: 完了状態だけ別テーブルに分離すれば解決する（CONFIRMED）
  - 他のユーザー操作データと同様に、`ProductionScheduleProgress`テーブルを新設
  - `rowData.progress`はAPIレスポンスで合成し、フロントエンド互換性を維持

**Root cause**:
- 完了状態が`rowData`（JSONB）に保存されていたため、CSV取り込み時の`rowData`更新で上書きされる
- 他のユーザー操作データは既に別テーブル化されていたが、完了状態のみ`rowData`に残っていた

**Fix**:
- ✅ **`ProductionScheduleProgress`テーブルを新設**:
  - `csvDashboardRowId`を主キーとする1対1の関係
  - `isCompleted`（Boolean）で完了状態を管理
  - `onDelete: Cascade`で`CsvDashboardRow`削除時に自動削除
  - `(csvDashboardId, isCompleted)`の複合インデックスを追加（進捗集計クエリ最適化）
- ✅ **既存データの移行**:
  - マイグレーションSQLで`rowData.progress='完了'`の行を新テーブルへ移行
  - `ON CONFLICT DO UPDATE`で安全に適用
- ✅ **APIサービスの更新**:
  - `completeProductionScheduleRow`: 新テーブルへの`upsert`に変更、レスポンスで`rowData.progress`を合成
  - `listProductionScheduleRows`: `LEFT JOIN`で新テーブルから完了状態を取得、`rowData.progress`を合成
  - `fetchSeibanProgressRows`: `LEFT JOIN`で新テーブルから完了状態を集計
- ✅ **テスト更新**:
  - 統合テストの`beforeEach`/`afterAll`で新テーブルのクリーンアップを追加
  - ユニットテストのPrismaモックに`productionScheduleProgress`を追加

**Prevention**:
- CSV取り込み（DEDUP更新）が走っても完了状態が保持される
- ユーザー操作データは原則別テーブルで管理し、`rowData`への依存を避ける
- マイグレーションSQLで既存データの移行を確実に実行

**実装の詳細**:
```prisma
model ProductionScheduleProgress {
  csvDashboardRowId String         @id
  csvDashboardId    String
  isCompleted       Boolean        @default(false)
  createdAt         DateTime       @default(now())
  updatedAt         DateTime       @updatedAt

  csvDashboardRow   CsvDashboardRow @relation(fields: [csvDashboardRowId], references: [id], onDelete: Cascade)

  @@index([csvDashboardId, isCompleted])
}
```

**トラブルシューティング**:
- **マイグレーション未適用エラー**: `relation "ProductionScheduleProgress" does not exist`
  - 原因: マイグレーション適用前にテストを実行
  - 解決: `pnpm prisma migrate deploy`でマイグレーションを適用
- **テストアサーション失敗**: `rowData.progress`の期待値不一致
  - 原因: テストのseedで`rowData.progress`を直接設定していたが、新テーブルが真実になった
  - 解決: `beforeEach`で`ProductionScheduleProgress`レコードを`upsert`するように変更

**検証**:
- **ローカル検証**: `pnpm --filter @raspi-system/api test`成功、`pnpm lint`成功
- **CI実行**: GitHub Actions Run ID `22178638075`成功（全ジョブ成功）
- **デプロイ結果**: Pi5でデプロイ成功（runId `20260219-200946-13664`, `state: success`, `exitCode: 0`）
- **実機検証結果**（2026-02-19）:
  - ✅ APIヘルスチェック: `status: degraded`（メモリ高負荷）だがDBは`ok`、APIは正常稼働
  - ✅ マイグレーション状態: `Database schema is up to date!`（33 migrations found）
  - ✅ テーブル存在確認: `ProductionScheduleProgress`テーブルが存在（223件の完了状態レコード）
  - ✅ 完了トグル動作: `PUT /api/kiosk/production-schedule/:rowId/complete`を2回実行し、DB `isCompleted`が`true → false → true`に変化、API返却`rowData.progress`が`'' → '完了'`に変化することを確認
  - ✅ 一覧取得: `GET /api/kiosk/production-schedule?q=A`が正常応答し、`rowData.progress`が含まれることを確認
  - ✅ 履歴進捗: `GET /api/kiosk/production-schedule/history-progress`が正常応答し、`history`と`progressBySeiban`を返すことを確認

**学んだこと**:
- ユーザー操作データはCSVデータと分離し、別テーブルで管理することで、CSV取り込み時の上書きリスクを回避できる
- APIレスポンスで`rowData.progress`を合成することで、フロントエンドの互換性を維持しながら、バックエンドのデータ構造を改善できる
- マイグレーションSQLで既存データの移行を確実に実行することで、データ損失を防げる
- KB-268の対策（フロントエンドのrefetch抑止、バックエンドのworker分離）とは衝突しない

**関連ファイル**:
- `apps/api/prisma/schema.prisma`（`ProductionScheduleProgress`モデル追加）
- `apps/api/prisma/migrations/20260219120000_add_production_schedule_progress/migration.sql`（テーブル作成とデータ移行）
- `apps/api/src/services/production-schedule/production-schedule-command.service.ts`（完了トグルAPI更新）
- `apps/api/src/services/production-schedule/production-schedule-query.service.ts`（一覧取得API更新）
- `apps/api/src/services/production-schedule/seiban-progress.service.ts`（進捗集計API更新）
- `apps/api/src/routes/__tests__/kiosk-production-schedule.integration.test.ts`（統合テスト更新）
- `apps/api/src/services/production-schedule/__tests__/production-schedule-command.service.test.ts`（ユニットテスト更新）

**CSV progress同期機能の実装**（2026-02-25）:
- ✅ **CSVの`progress`列を`ProductionScheduleProgress`テーブルに同期する機能を実装**:
  - `ProgressSyncFromCsvService`を新設し、CSV取り込み時に`progress`列の値を`ProductionScheduleProgress`テーブルに反映
  - `updatedAt`による優先順位判定（新しいCSVが優先、同時刻はシステム側優先）
  - `progress='完了'` → `isCompleted=true`、`progress=''`（空） → `isCompleted=false`、その他は無視
  - `CsvDashboardIngestor`で新規行作成時と更新時に`progressSyncCandidates`を収集し、取り込み完了後に同期実行
- ✅ **タイムゾーン非依存の`updatedAt`パース処理**:
  - `csv-dashboard-updated-at.ts`を新設し、`parseJstDate`と`resolveUpdatedAt`を共通化
  - `Date.UTC`を使用して実行環境のローカルタイムゾーンに依存しない変換を実現（KB-249の知見を適用）
- ✅ **CI修正**:
  - 初回CI実行でタイムゾーン依存のテスト失敗が発生（`parseJstDate`がローカルタイムゾーンでDateオブジェクトを作成していたため）
  - `Date.UTC`を使用するように修正し、CI環境（UTC）でも正しく動作することを確認
- ✅ **デプロイ結果**: Pi5でデプロイ成功（runId `20260225-213519-20840`, `state: success`, `exitCode: 0`）
- ✅ **実機検証結果**（2026-02-25）:
  - ✅ デプロイ実体確認: ブランチ `feat/csv-progress-sync`、コミット `bf0e23e4` が反映済み
  - ✅ 実装コード統合確認: `ProgressSyncFromCsvService`がデプロイ済み、`csv-dashboard-ingestor.js`で`progressSyncFromCsvService.sync()`が呼び出されていることを確認
  - ✅ `resolveUpdatedAt`関数の実装確認: `Date.UTC`を使用したタイムゾーン非依存の実装が確認できた
  - ✅ APIログ: エラーなし（過去10分間）
  - ✅ サービス状態: 正常稼働中

**判定ロジックの妥当性確認**（2026-02-25）:
- ✅ **CSVの`progress`列の仕様確認**:
  - CSVの`progress`列は常に存在する
  - CSVで`progress`は「完了」か「空」の2択のみ（その他の値は送られない）
  - CSVで`progress=''`（空）は新規アイテム追加時に送られる（未完了を意味する）
- ✅ **判定ロジックの動作確認**:
  - CSVの`progress='完了'` → `isCompleted=true`に反映（CSVの`updatedAt`が新しい場合のみ）
  - CSVの`progress=''`（空） → `isCompleted=false`に反映（CSVの`updatedAt`が新しい場合のみ）
  - CSVの`updatedAt` <= DB側の`updatedAt` → DB側（キオスクで設定した完了状態）を維持
  - 同時刻の場合 → DB側（システム側）を優先
- ✅ **動作ケースの検証**:
  - **ケース1: キオスクで完了設定 → その後、CSVで`progress=''`（空）が送られる**:
    - CSVの`updatedAt`がキオスク設定日時より新しい場合 → `isCompleted=false`に更新される（キオスクの完了状態が上書きされる）
    - CSVの`updatedAt`がキオスク設定日時より古い場合 → DB側（`isCompleted=true`）を維持
    - **検証結果**: この動作で問題なし（業務的に妥当）
  - **ケース2: キオスクで完了設定 → その後、CSVで`progress='完了'`が送られる**:
    - CSVの`updatedAt`がキオスク設定日時より新しい場合 → `isCompleted=true`に更新される（既に`true`なので実質変化なし）
    - CSVの`updatedAt`がキオスク設定日時より古い場合 → DB側（`isCompleted=true`）を維持
    - **検証結果**: この動作で問題なし（業務的に妥当）
- ✅ **タイムスタンプ比較の妥当性**:
  - CSVの`updatedAt`: CSVデータの更新日時（CSVファイルの`updatedAt`列、または`occurredAt`）
  - DB側の`updatedAt`: `ProductionScheduleProgress`テーブルの`updatedAt`（完了状態を最後に更新した日時）
  - 比較の意図: CSVの`updatedAt`が新しい場合、CSVの`progress`値を反映。CSVの`updatedAt`が同じか古い場合、DB側（キオスクで設定した完了状態）を維持
  - **検証結果**: この比較ロジックは業務的に妥当であることを確認
- ✅ **現在の実装の妥当性**:
  - 生産スケジュール管理の観点で、現在の判定ロジックは妥当であることを確認
  - CSVの`progress`列の仕様（「完了」か「空」の2択）と、タイムスタンプ比較による優先順位判定は、業務要件を満たしている

**関連KB**:
- [KB-184](./frontend.md#kb-184-生産スケジュールキオスクページ実装と完了ボタンのグレーアウトトグル機能): 生産スケジュールキオスクページ実装（完了状態の保存方法が変更された）
- [KB-268](./frontend.md#kb-268-生産スケジュールキオスク操作で間欠的に数秒待つ継続観察): 今回の変更とKB-268の対策は衝突しない
- [KB-249](#kb-249-csvダッシュボードの日付パースでタイムゾーン変換の二重適用問題): CSV progress同期機能の実装時にタイムゾーン問題が再発し、`Date.UTC`を使用するように修正

---

### [KB-272] Gmail csvDashboards取得を10分30件運用へ最適化

**日付**: 2026-02-22

**Context**:
- Gmail APIの429レート制限エラーが発生し、CSVダッシュボードの取得が失敗していた
- `searchMessagesAll`が全件ページングを実行し、実際に処理する件数（`maxMessagesPerBatch`、デフォルト50）を超えるAPI呼び出しが発生していた
- 失敗したメールが未読のまま残り、次回実行時に再試行され、さらにAPI呼び出しが増加する悪循環が発生していた

**原因**:
- `GmailStorageProvider.downloadAllWithMetadata`が`searchMessagesAll`を使用し、未読メールが大量にある場合、全件ページングで数百件のメッセージIDを取得していた
- 実際には`maxMessagesPerBatch`（デフォルト50）件のみ処理するため、残りのメッセージID取得は無駄なAPI呼び出しだった
- 1回の実行で最大30件処理する運用（10分間隔）を想定していたが、`searchMessagesAll`は全件取得するため、429エラーのリスクが高かった

**解決方法**:
- `GmailApiClient`に`searchMessagesLimited(query: string, maxResults: number)`メソッドを追加し、`gmail.users.messages.list`を1回のみ実行して最大N件のメッセージIDを取得
- `GmailStorageProvider.downloadAllWithMetadata`を`searchMessagesLimited`を使用するように変更し、全件ページングを回避
- デフォルトバッチサイズを50→30に変更（`GMAIL_MAX_MESSAGES_PER_BATCH`環境変数、デフォルト30）
- 加工機日常点検結果のスケジュールに日曜日（0）を追加（`21,31,41,51 * * * 0,1,2,3,4,5,6`）

**実装内容**:
- `apps/api/src/services/backup/gmail-api-client.ts`:
  - `searchMessagesLimited(query: string, maxResults: number): Promise<string[]>`メソッドを追加
  - `searchMessages(query: string)`を`searchMessagesLimited(query, 10)`に変更（既存の動作を維持）
- `apps/api/src/services/backup/storage/gmail-storage.provider.ts`:
  - `downloadAllWithMetadata`を`searchMessagesLimited`を使用するように変更
  - デフォルトバッチサイズを50→30に変更（`GMAIL_MAX_MESSAGES_PER_BATCH`環境変数、デフォルト30）
- `apps/api/src/routes/imports/schedule.ts`:
  - 加工機日常点検結果のスケジュールに日曜日（0）を追加
- ユニットテスト追加:
  - `gmail-api-client.test.ts`に`searchMessagesLimited`のテストを追加
  - `gmail-storage.provider.test.ts`に`downloadAllWithMetadata`のテストを追加

**効果**:
- `searchMessagesAll`による全件ページングを回避し、1回の実行で最大30件のみ取得することで、Gmail APIの429エラー発生リスクを低減
- 10分間隔で30件処理する運用により、1時間あたり最大180件、1日あたり最大4,320件の処理が可能（Gmail APIのレート制限1分あたり250リクエストに余裕がある）
- 失敗したメールが未読のまま残る問題は、成功時に既読化・ゴミ箱移動することで解決

**CI実行**:
- GitHub Actions Run ID `22268463453`成功（全ジョブ成功）

**デプロイ結果**:
- Pi5でデプロイ成功（runId `20260222-111603-30625`, `state: success`, `exitCode: 0`）

**実機検証結果**（2026-02-22）:
- ✅ デプロイ実体確認: ブランチ `main`、コミット `1bd081d4` が反映済み
- ✅ コード実装確認:
  - `searchMessagesLimited`メソッド定義: 存在
  - `searchMessages`が`searchMessagesLimited(query, 10)`を呼び出し: 実装済み
  - デフォルト30設定: `gmail-storage.provider.ts`で設定済み
  - `searchMessagesLimited`使用: `gmail-storage.provider.ts`で使用中
- ✅ スケジュール設定確認: 加工機日常点検結果のスケジュールに日曜日（0）が含まれることを確認
- ✅ API正常動作確認: `GET /api/system/health` → `200`、`status: degraded`はメモリ高負荷による既存の問題

**運用上の推奨**:
- `GMAIL_MAX_MESSAGES_PER_BATCH`環境変数でバッチサイズを調整可能（デフォルト30は2026-02-22時点。現行: 既定10件、`GMAIL_BATCH_REQUEST_DELAY_MS`は既定2000ms。実効値は `adaptive-rate-controller.ts` が調整する）
- 429エラーが発生した場合は、バッチサイズを減らすか、スケジュール間隔を広げることを検討
- CSVヘッダーの不一致など、失敗原因を早めに修正することで、未読メールの蓄積を防ぐ

**関連ファイル**:
- `apps/api/src/services/backup/gmail-api-client.ts`（`searchMessagesLimited`追加）
- `apps/api/src/services/backup/storage/gmail-storage.provider.ts`（`searchMessagesLimited`使用、デフォルト30）
- `apps/api/src/routes/imports/schedule.ts`（日曜日追加）
- `apps/api/src/services/backup/__tests__/gmail-api-client.test.ts`（テスト追加）
- `apps/api/src/services/backup/__tests__/gmail-storage.provider.test.ts`（テスト追加）

**関連KB**:
- [KB-216](./api.md#kb-216-gmail-apiレート制限エラー429の対処方法): Gmail APIレート制限エラー429の対処方法
- [KB-271](./api.md#kb-271-生産スケジュールデータ削除ルール重複loser即時削除1年超過は保存しない): 生産スケジュールデータ削除ルール

---

### [KB-282] 生産スケジュールhistory-progressエンドポイントにmachineName追加

**日付**: 2026-02-28

**Context**:
- 生産スケジュール画面の登録製番ボタンに機種名（FHINCDがMHで始まるアイテムのFHINMEI）を表示する要望があった
- 機種名は各製番ごとの製品名として定義され、`FHINCD`が`MH`で始まるアイテムの`FHINMEI`が機種名として扱われる
- フロントエンドで機種名を表示するため、API側で機種名を集約して返す必要があった

**実装内容**:
- ✅ **`SeibanProgressRow`型に`machineName`追加**（2026-02-28）:
  - `apps/api/src/services/production-schedule/seiban-progress.service.ts`の`SeibanProgressRow`型に`machineName: string | null`を追加
  - SQL集約で`FHINCD LIKE 'MH%'`の`FHINMEI`を`MIN`で取得（複数ある場合は最初の1件）
  - `FILTER`句で`FHINMEI`が`NULL`または空文字の場合は除外
- ✅ **`getProductionScheduleHistoryProgress`の戻り値に`machineName`追加**（2026-02-28）:
  - `apps/api/src/services/production-schedule/production-schedule-search-state.service.ts`の`getProductionScheduleHistoryProgress`関数の戻り値に`machineName`を含める
  - `progressBySeiban`オブジェクトの各エントリに`machineName: string | null`を追加
- ✅ **APIクライアント型定義の更新**（2026-02-28）:
  - `apps/web/src/api/client.ts`の`ProductionScheduleHistoryProgressEntry`型に`machineName?: string | null`を追加
- ✅ **テストの更新**（2026-02-28）:
  - `seiban-progress.service.test.ts`のモック戻り値に`machineName`を追加
  - `production-schedule-search-state.service.test.ts`の期待値に`machineName`を追加
  - `kiosk-production-schedule.integration.test.ts`のアサーションを`toMatchObject`に変更し、`machineName`の存在を確認

**実装ファイル**: 
- `apps/api/src/services/production-schedule/seiban-progress.service.ts`（`SeibanProgressRow`型、SQL集約）
- `apps/api/src/services/production-schedule/production-schedule-search-state.service.ts`（`getProductionScheduleHistoryProgress`関数）
- `apps/web/src/api/client.ts`（`ProductionScheduleHistoryProgressEntry`型）
- `apps/api/src/services/production-schedule/__tests__/seiban-progress.service.test.ts`（テスト更新）
- `apps/api/src/services/production-schedule/__tests__/production-schedule-search-state.service.test.ts`（テスト更新）
- `apps/api/src/routes/__tests__/kiosk-production-schedule.integration.test.ts`（テスト更新）

**SQL集約の詳細**:
```sql
MIN(("CsvDashboardRow"."rowData"->>'FHINMEI')) FILTER (
  WHERE UPPER(COALESCE("CsvDashboardRow"."rowData"->>'FHINCD', '')) LIKE 'MH%'
    AND ("CsvDashboardRow"."rowData"->>'FHINMEI') IS NOT NULL
    AND ("CsvDashboardRow"."rowData"->>'FHINMEI') <> ''
) AS "machineName"
```

**CI実行**: 
- GitHub Actions成功（Run ID: `22515259397`、全ジョブ成功）

**デプロイ結果**: 
- Pi5＋Pi4（raspi4-robodrill01）でデプロイ成功（Run ID: `20260228-170617-12957`, `state: success`, `exitCode: 0`）

**実機検証結果**: 
- ✅ APIレスポンスに`machineName`が含まれることを確認
- ✅ `FHINCD`が`MH`で始まるアイテムの`FHINMEI`が正しく取得されることを確認
- ✅ 機種名が存在しない場合（MHアイテムがない）は`null`が返されることを確認

**学んだこと**:
- SQL集約で`FILTER`句を使用することで、条件に合致する行のみを集約できる
- `MIN`関数で複数候補がある場合の最初の1件を取得できる
- API側で機種名を集約することで、フロントエンドのロジックを簡潔に保てる（SOLID原則のSeparation of Concerns）
- テストのアサーションを`toEqual`から`toMatchObject`に変更することで、柔軟な検証が可能になる

**関連KB**:
- [KB-242](./api.md#kb-242-history-progressエンドポイント追加と製番進捗集計サービス): history-progressエンドポイントの追加（`machineName`追加の前段階）
- [KB-282](./frontend.md#kb-282-生産スケジュール登録製番ボタンの3段表示と機種名表示全角半角大文字化): フロントエンド側の実装

---

### [KB-285] 生産スケジュールhistory-progressエンドポイントのmachineName取得にSH追加

**EXEC_PLAN.md参照**: Progress (行101)

**事象**: 
- `history-progress`エンドポイントの`machineName`は`FHINCD LIKE 'MH%'`の条件のみで取得していた
- ユーザーから「SHアイテムも機種名として扱い、MHまたはSHのいずれかから機種名を取得してほしい」という要望があった

**実装内容**: 
- ✅ **SQL集約条件の拡張**（2026-03-02）:
  - `apps/api/src/services/production-schedule/seiban-progress.service.ts`のSQL集約で`machineName`取得条件を拡張
  - `FHINCD LIKE 'MH%'`に加えて`FHINCD LIKE 'SH%'`も条件に追加
  - `OR`条件で`MH`または`SH`のいずれかに該当する行から機種名を取得

**SQL集約の変更**:
```sql
-- 変更前: MH のみ
WHERE UPPER(COALESCE("CsvDashboardRow"."rowData"->>'FHINCD', '')) LIKE 'MH%'

-- 変更後: MH または SH
WHERE (
    UPPER(COALESCE("CsvDashboardRow"."rowData"->>'FHINCD', '')) LIKE 'MH%'
    OR UPPER(COALESCE("CsvDashboardRow"."rowData"->>'FHINCD', '')) LIKE 'SH%'
  )
```

**実装ファイル**: 
- `apps/api/src/services/production-schedule/seiban-progress.service.ts`（修正、SQL集約条件を拡張）

**CI実行**: 
- GitHub Actions成功（Run ID: `22561525885`、全ジョブ成功）

**デプロイ結果**: 
- Pi5＋Pi4（raspberrypi4研削メイン）でデプロイ成功（Run ID: `20260302-140800-7286`, `state: success`, `exitCode: 0`）
- Pi5: `ok=125, changed=5, failed=0`
- Pi4: `ok=102, changed=16, failed=0`

**実機検証結果**: 
- ✅ APIレスポンスに`machineName`が含まれることを確認
- ✅ `FHINCD`が`MH`または`SH`で始まるアイテムの`FHINMEI`が正しく取得されることを確認
- ✅ 機種名が存在しない場合（MH/SHアイテムがない）は`null`が返されることを確認

**学んだこと**:
- **SQL集約条件の拡張**: `FILTER`句内で`OR`条件を使用することで、複数のパターンに該当する行から集約できる
- **既存機能との整合性**: KB-282で実装したMHのみの条件を拡張し、SHも追加することで、機種名の取得範囲を拡大
- **フロントエンドとの連携**: フロントエンド側のフィルタリング条件（MH/SH除外）とAPI側の集約条件（MH/SHから機種名取得）を一致させることで、UIの一貫性を維持

**関連KB**:
- [KB-282](./api.md#kb-282-生産スケジュールhistory-progressエンドポイントにmachinename追加): history-progressエンドポイントにmachineName追加（MHのみ、SH追加の前段階）
- [KB-285](./frontend.md#kb-285-生産スケジュールアイテム一覧からshアイテムも除外し機種名表示にsh追加): フロントエンド側のSH除外と機種名表示へのSH追加

**解決状況**: ✅ **解決済み**（2026-03-02、実機検証完了）

---

## KB-375: キオスク生産スケジュール完了 API（`/completion` 主経路・`/complete` トグル互換）

**要約**: キオスク完了の **推奨契約**は `PUT /api/kiosk/production-schedule/:rowId/completion` + JSON `{ "intent": "complete" | "incomplete" }`。**同じ `intent` を再送**しても **状態は変わらず** `unchanged: true`（**二重タップでトグル戻りしない**）。**後方互換**の `PUT …/complete` は **トグル**のまま。**CSV→`ProductionScheduleProgress`** の同期は **`progress` 空文字では手動完了済みを落とさない**（`progress-csv-sync-decision.policy.ts`）。

**参照**: [KB-375](./KB-375-kiosk-leaderboard-completion-integrity.md)·実装 [`complete.ts`](../../apps/api/src/routes/kiosk/production-schedule/complete.ts)·[`production-schedule-command.service.ts`](../../apps/api/src/services/production-schedule/production-schedule-command.service.ts)

---
