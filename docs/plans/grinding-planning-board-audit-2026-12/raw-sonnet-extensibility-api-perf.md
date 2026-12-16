# 生の報告: Sonnet — 拡張しやすさと API の速度

2026-12-16、main 713d6445。読み取りのみ。コード変更なし・本番接続なし。親の確かめの結果は execplan.md の各項目にある(親の確かめでは、世代トークンの確認は「最大3回」ではなく、作り置きに当たっても外れても通常2回、続きのページごとにさらに1回ずつ)。

## 先に結論
- A: 機械の一覧は1か所(shared-types)にまとまっていて、機械を1台足す変更は小さい。重いのは「工場を3つ目に増やす」。工場が「仙台(資源マスタのグループCDが S-)か、それ以外=三島」の2択で作られていて、3つ目には作り直しが要る。
- B: 読み込みは世代トークン(約12本の問い合わせ)を1リクエストで最大3回流している。書き込みは全部、ボード状態の1行を FOR UPDATE で握る。ウォームアップは三島だけ。

## A. 拡張しやすさ
測定: `REV=HEAD sh scripts/analysis/feature-reach/change-width.sh 2026-11-18 <パス>`(4週間前=11/18起点、コミット単位、テスト・文書・生成物は除外、全ファイルで数える --full-diff)
- 画面側 apps/web/src/features/kiosk/grindingPlanningBoard: 137コミット、ファイル数 中央値5・75%点10・最大70、3区画以上にまたがる45件
- API側 apps/api/src/services/production-schedule/grinding-planning-board: 65コミット、中央値8・75%点14・最大51、3区画以上38件
- 件名に「製番ボード」を含む非マージコミット(`git log --since='4 weeks ago' --no-merges --grep='製番ボード'`): 80件
- 4週間で多く触られたファイル(`git log ... --name-only | uniq -c`): PlanningBoardGanttView.tsx 45回、PlanningBoardForwardGanttRow.tsx 33、PlanningBoardSeibanShelf.tsx 29、PlanningBoardGanttDisplay.tsx 26、api の write.ts 23、read.ts 21、shared-types の production-schedule-grinding-planning-board.ts 19。ADR の物差し(変更の多さと広さ)では、この上位が整える候補。

### (1) 工場を1つ増やす(影響大。目安15〜20ファイル+テスト約16)
- 数え方: `grep -rnE "PRODUCTION_SCHEDULE_PLANTS|ProductionSchedulePlant|SENDAI_GRINDING|'sendai'|'mishima'|PRODUCTION_SCHEDULE_GRINDING_RESOURCE_CDS|ALL_PLANTS_GRINDING" apps packages`(テスト除く)→ 51行・16ファイル。plant という語を使う web ファイルは18、routes の plant 行は9、plant を触るテストは16ファイル。
- 構造の問題: 工場判定は `planningPlantScope`(grinding-planning-board/shared.ts:25-31)が `sendai.has(cd) === isSendai` の真偽2値。`sendai` 集合は資源マスタの `isSendaiResourceGroupCd`(resource-master.service.ts:31)から作る。3つ目は「どのグループCDがどの工場か」の対応表を新設し、このスコープ関数・resources.ts:90-98(`scope.plant === 'sendai' ? … : …`)・write.ts の RESOURCE_PLANT_MISMATCH 判定(write.ts:~168、`sendaiResourceCds.has(original) !== has(candidate)`)・pairs.ts を全部書き換える必要がある。
- 画面: KioskPlantToggleButton.tsx は押すと三島⇄仙台を切り替える2状態ボタン(`sendai ? 'mishima' : 'sendai'`)。3つ目は選び方の作り直し。useKioskPlant.ts:9 も `plant === 'sendai'` 固定。
- 重複: 仙台の研削機械一覧(19台)が packages/shared-types/src/common/production-schedule-resource-category.ts に直書きされ、一方で「仙台か」は資源マスタ(DB)でも判定している。同じ事実が2か所にある。

### (2) 研削の機械を1台増やす(小。1ファイルが中心)
- 三島: shared-types の PRODUCTION_SCHEDULE_GRINDING_RESOURCE_CDS(production-schedule-resource-category.ts:1-12)に1行。仙台は同ファイルの SENDAI 配列。ただし機械の一覧は資源マスタ(DB)からも出るので、DBに登録されていれば列は出る。直書きは「研削か切削か」の判定にだけ効く。
- 別に残る一覧: 撤去した機械の除外 RETIRED_PLANNING_BOARD_RESOURCE_CDS(grinding-planning-board/source.ts:242)、切削除外の既定 ['10','MSZ']。機械コード直書きは web 側では検査図面のサンプルデータ(inspectionDrawingPreviewFixtures.ts)にあるだけで、製番ボード本体には無い。つまり重複は少ない。

### (3) 新しい工程(研削・切削以外)を足す(影響大。目安25〜30ファイル+テスト)
- 数え方: GrindingPlanningBoardCategory を含む非テストファイル 29(78か所)、'cutting' を含む 38ファイル(66か所)、isCategoryResource / includesCutting / isProductionScheduleCuttingResourceCd 11ファイル(42か所)(planning・production-schedule 配下に絞った数)。
- 工程区分は `'grinding' | 'cutting' | 'all'` の3値で、「研削でなければ切削」の2択判定が随所にある。例: read.ts:222・549、write.ts:161・362・494(`isGrinding… ? 'grinding' : 'cutting'`)、startup-warmup.ts:33 の配列、routes の laneCategorySchema(grinding-planning-board.ts:80)。write.ts:240 は `['grinding','cutting']` を回して両方を投影しており、3つ目の工程を足すと投影も3回になる。
- 直す案: 工程区分を「区分→判定関数と資源一覧」の表にして、'cutting' の else 分岐を表引きに置き換える。ただし今の4週間の変更に工程追加は無く、ADR の物差しでは優先度は低い。

### (4) 表示(列・バーの印)を1つ足す(中。目安8〜12ファイル)
- 直近の実例 713d6445(三島|仙台の切り替え)は本体57ファイル(テスト含む)。通常の印の追加は、shared-types の型(production-schedule-grinding-planning-board.ts、4週間で19回変更)→ API の projection/read → web の PlanningBoardGanttView / ForwardGanttRow / SeibanShelf / GanttDisplay のどれか、と縦に3区画を通る。3区画以上にまたがるコミットは画面側45/137件、API側38/65件。
- 責務が混ざっているファイル(行数・触る頻度が両方高い): PlanningBoardGanttView.tsx 625行(45回)、ProductionScheduleGrindingPlanningBoardPage.tsx 804行、read.ts 651行(1行が非常に長い型宣言・payload 組み立てを含む)、write.ts 624行(override・並べ替え・移動・完了・チェックを1ファイル)、routes/grinding-planning-board.ts 612行(34本のルート+入力スキーマ)。ADR の物差しで「整える価値がある」のは、変更回数が多い GanttView と write.ts。量を減らすだけの整理は提案しない。

## B. API の速度(静的に数えた。実測はしていない)
実測の可否: `docker ps` で動いているのは別用途の pgvector コンテナ(voice-eval-pg-a、ポート55432)だけで、製番ボード用のテスト DB(TEST_DATABASE_URL)は無い。perf のテストは専用 DB が無いと skip される作りなので、DB は起動せず静的な数え上げだけにした。

既存の計測テストが測っているもの:
- planning-board-test-bars.perf.integration.test.ts: 40製番・400行のボードで、試し棒の作成・削除・復元・完了を3回ずつ。Prisma の query イベントで `queries=` と `ms=` を console に出すだけで、閾値の assert は無い(件数・並びの正しさだけ検証)。読み込みや並べ替えは測っていない。
- grinding-planning-board-performance.ts / .test.ts: read の各段(state / generationBefore / source / projection / loadSummary / generationAfter 等)の所要時間を1行ログに出す仕組みで、テストはその出力形式の確認だけ。
- 画面側の __perf__ フォルダ(before/after.json)は web の描画の計測で API ではない。

重い順:
1. 【読み込み GET】世代トークンの問い合わせが1リクエストで最大3回(read.ts:127 の generationBefore、:140 の再利用確認 generationSnapshot、:195 の generationAfter)。state.ts:100-170 の readPlanningSnapshotGenerationDetails は1回で Promise.all の12本(状態・上書き集計・生SQLの md5 string_agg 3種・資源マスタ/機械名/同型グループ/分数/容量などの集計・ピース指紋)。再利用(キャッシュ命中)でも約24本、作り直しで約36本の問い合わせが、実データを読む前に走る。生SQLは override 全行と Mount・TestBar 全行を string_agg で毎回なめる(行数に比例)。直す案: 世代の確認を短時間(例: 数百ミリ秒)メモ化するか、書き込み側で版番号の1行を更新して読み込みはその1行だけを見る。
2. 【全書き込み】どの書き込みも lockState(state.ts:239 の ProductionScheduleGrindingPlanningBoardState を siteKey 単位で FOR UPDATE)を取り、ボード全体で1本ずつの直列になる。write.ts:131(overrides/rank)、:350(resource-order)、:471(resource-move)、:576・:605(seiban-checks/order)、write-arrival.ts:30・:80、write-scan-arrival.ts:176・:295、completion.ts:76。ロック中に resolveCurrentProjectionInTransaction(write.ts:40-90)が走り、行の読み込み・ピース・資源分数・上書き・資源マスタ全件(readResourcePlantCodes)・研削と切削の2回投影をやる。タイムアウトは30秒。ロック保持が長いと並べ替え・到着スキャン・完了が互いに待つ。直す案: 重い読み込みをロックの前に出して版番号だけロック内で照合する(resource-order の readPlanningLanes も同様)。
3. 【並べ替え】resource-order(write.ts:409)は帯の全アイテムに対し `for … await writeOverrideIfChanged`(upsert)を1件ずつ逐次実行。列に N 件あれば最大 N 回の upsert をロック内で直列に行う。resource-move(:516・:529)も同様に items と rankedItemIds を逐次 await。N+1 に当たる。直す案: 変更があった行だけまとめて VALUES + ON CONFLICT の1本の SQL にする(perf テストの「201件の連続した順位」がその規模の目安)。
4. 【到着スキャン】applyGrindingPlanningBoardScanArrival(write-scan-arrival.ts:150-)は、探索(discover)+ピース鍵の読み込み + トランザクション内で ピースロック・lockState(ピースがある時だけ)・親行ごとの advisory ロックを `for (const rowId of sourceRowIds) await …`(:177)で逐次・勝者行の再読込・投影・enrich・firstProcess の findUnique→upsert(または findFirst→create)。1スキャンあたり固定で十数本+親行数。edge 再送時は先に HaizenScanEvent を読み(:228)、さらに create(:248)。同じ行の連続スキャンは親行ロックで待つ。
5. 【GET の大きい読み込み】source.ts の readRowCompletionFlags(:195)と readOrderAssignments(:208)は chunkLeaderboardRowIdsForHydrate で分割した逐次 await(行が増えると本数が増える)。readMasterResourceCds(:236)と readResourcePlantCodes は資源マスタ全件を毎回 findMany し、1リクエストの中で重複して読まれる(read の resources、書き込み時の resolveCurrentProjection、listProductionScheduleResources の getSendaiResourceCds で別々に読む)。直す案: 世代トークンに資源マスタの件数/更新時刻が既に入っているので、それをキーに1プロセス内で使い回す。
6. 【キャッシュ・ウォームアップ】read.ts:149 の filterFingerprint に plant が入っているのに、startup-warmup.ts:33-42 は plant を渡さず三島だけを暖める。仙台の最初の1回は必ず作り直し(キャッシュ無し・未ウォーム)になる。さらに warm は category 3種×(payload + load)を逐次。直す案: plant ごとに暖める(2工場なら6本の payload+load)。キャッシュ自体は良くできていて、同じキーの同時実行は inFlightPlanningPayloads で共有され、再利用の TTL もある。
7. 【GET 内の小さい追加】read.ts:208 の `attachPlanningBoardCompletionBlinks` は GET の中でトランザクション用クライアント型を使って書き込み相当の処理を呼ぶ形(切削のとき)。`readUndismissedMountSeibans`、`readPlanningTestBars`、`readMissingStandardHoursBoardRows`、`resolveSeibanMachineDisplayNamesBatched` はそれぞれ1〜数本。ループ内の await prisma(.map(async …) / forEach(async …))は state.ts・source.ts・read.ts・write.ts のこの範囲には見つからなかった(`grep -nE "\.map\(async|forEach\(async"`)。N+1 に当たるのは上の3・4の `for … await` 型。

## 優先度の私見(ADR の物差し)
- 速度: 1(世代トークン)と6(仙台のウォームアップ)が効果対コストで最も良い。2・3は書き込みが混む時間帯に効くが、変更が大きい。
- 拡張: 工場を3つ目に増やす予定が実際にあるときだけ、工場の対応表への置き換えをする価値がある。予定が無いなら、変更回数の多い GanttView と write.ts の分割を先に。機械追加はすでに1か所なので手を入れなくてよい。

## 限界
- 問い合わせ本数は静的に数えた値で、行数・データ量による実時間は未測定(専用テスト DB が無いため)。
- ファイル数の目安((1)(3)(4))はコミット実績(713d6445 の57ファイル、grep の該当数)からの推定で、実際に変更して数えたものではない。
