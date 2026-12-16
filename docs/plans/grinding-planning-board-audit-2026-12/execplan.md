# 製番ボードの全体調査と直し(2026-12)

この文書は、2026-12-16 に行った製番ボード(キオスクの研削・切削の計画ボード、grinding-planning-board)の全体調査の結果と、その直しの進め方・進捗の正本である。.agent/PLANS.md に従う生きた文書で、作業が進むたびに「作業の一覧と状態」と「Progress」を書き換える。

## Purpose / Big Picture

ユーザーの依頼(原文): 「いい機会だから、製番ボードの全機能に不整合がないか、バグがないか、拡張しやすい構造か、速度のボトルネックはないか、を広く深く完璧に調査して」。続けて「調査結果を詳細に情報を減らすこと無く記録して、進捗管理にも使って。セッションを分けて、管理しやすい、完了しやすい粒度ですべてを、あなたの考えるベストプラクティスで処理、対処して、完璧なシステムに作り上げて」。

目的は、仙台工場への展開(三島・仙台の切り替え #3755)を機に、製番ボードの誤動作・食い違い・遅さを洗い出して直し、これからも直し続けられる形に保つこと。直した結果は、各 PR の再現テストと、反映後のキオスクでの動きで確かめる。

## 調査の方法と確かさ

- 対象: main 713d6445(#3755 マージ後)。
- 調べた者: Codex(gpt-6.3-astra / high、API・DB・共有型)、Sonnet(画面)、Sonnet(拡張しやすさと API の速度)、Fable(全体を独立に。親の途中の結論は渡していない)。親(Claude Opus)が突き合わせ、重い指摘をコードで確かめた。
- 生の報告(情報を減らさず全文): [raw-codex-api.md](raw-codex-api.md)、[raw-sonnet-web.md](raw-sonnet-web.md)、[raw-sonnet-extensibility-api-perf.md](raw-sonnet-extensibility-api-perf.md)、[raw-fable-overall.md](raw-fable-overall.md)。
- 確かさの印: 「確」=親がコードで道筋を確かめた。「確(コード上)」=コードでは成り立つが、実データで起きるかは未確認。「未確」=作業役の指摘で、親はまだ読んでいない(直す前にその担当が確かめる)。
- 実測: API の所要時間は測れていない(Claude から Pi5 へ ssh できない。手元に製番ボード用のテスト DB が無い)。参考の実測は、2026-11-29 の端末の通信統計で製番ボード画面の p95 399ms(三島の端末、定期の再取得を含む)と、既存の画面計測(2026-11-05、M3 で CPU 4倍遅延、1,500件)。
- 誰も深く読んでいない所: ガントの部品の大半(GanttView / ForwardGanttRow / Display / Shelf)、書き込みの順番待ち(usePlanningBoardWriteQueue)の本体、オフライン時の再送、prisma の索引とトリガー。→ 作業 I で調べる。

## 見つかったこと(全項目)

番号は作業の一覧から引く。パスの略: API = apps/api/src/services/production-schedule/、GPB = API の grinding-planning-board/、WEB = apps/web/src/features/kiosk/grindingPlanningBoard/、PAGE = apps/web/src/pages/kiosk/ProductionScheduleGrindingPlanningBoardPage.tsx、ST = packages/shared-types/src/common/。

### バグ
- F-01 確 17時の目印が工場で分かれない(#3755 で表に出た)。WEB gantt/PlanningBoardDayGoalMark.tsx:92(保存キーが `kiosk.planning-board.day-goal:${category}`)、gantt/PlanningBoardGanttDisplay.tsx:406(Provider の key が category だけ)。三島で自動配置→仙台へ切替→三島の機械に紐づいたまま隠れ、saved があるので再配置されず、見えないので掴めない。仙台が先なら逆。保存した time が翌日に前日のまま残る疑いもある(anchor 無しのとき)。
- F-02 確 一覧表示(資源CD)で投入済み↔未投入をまたぐ並べ替え: 画面は特別納期の期限だけ比べて通す(PAGE:547、WEB PlanningBoardResourceView.tsx:82-83,231)、API は planningBoardRankBand(item, true) で投入済みを別帯にして 409 SPECIAL_DUE_ORDER_BAND_MISMATCH(GPB write.ts:373-376)。無関係な「特別納期の優先帯をまたいで…」が出る。固定するテストは無い。
- F-03 確 通常の棒の取付が古い画面から上書き・解除される。棒の版(API grinding-planning-board-projection.ts:389-418 の revisionInput)に取付が入らず、GPB mount-write.ts:57-75 は期待状態を照合しない。2台で同じ棒を触ると先の取付が黙って消える。
- F-04 疑い 着・外も古い版で上書きできる(GPB write-arrival.ts:35-53,85-101、read-arrival-revision.ts:4-18)。古い画面から反対の操作を押す場面は限られる。
- F-05 確 日程から消えた行が取付の自動計時の先頭に残る。GPB mount-auto-completion.ts:46 の readWinnerRowsByFseibans に presenceCutoff を渡さず、条件は TRUE(API schedule-row-presence.service.ts:40)。ガントでは先頭の取付済みの棒が数え始めない。
- F-06 確(コード上) スキャンで完了させる候補を工程順だけで絞る(GPB scan-completion.ts:52、write-scan-arrival.ts:64-74,112-122)。同じ製造番号・同じ工程順で機械の違う行があると、着いていない方まで候補に入る。
- F-07 確 試しの棒だけ別工場の機械へ移せる(#3755 の漏れ)。GPB write.ts:276-281 はマスタと切削区分だけ確認。通常の棒は write.ts:164-167 で RESOURCE_PLANT_MISMATCH。API に直接送った場合だけで、キオスクからは通常起きない。
- F-08 確 削除していない試しの棒にも「元に戻す」が通る。GPB test-bars.ts:280 の条件が restore のとき deletedAt を見ない。取付・パレット・計時が消え、順位も振り直す。API に直接送った場合だけ。
- F-09 未確 Excel の納期が更新されたあと、棒と製番詳細で納期が食い違う(API grinding-planning-board-due-scope.service.ts:219-245,278-286、projection.ts:64-67、d-schedule-minutes/resolve-board-due-date.ts:23-32)。範囲指定の納期に Excel 更新時刻の失効判定が無い。
- F-10 未確 連動した後工程の片で、棒の工数と機械負荷が合わない(projection.ts:468-470、grinding-planning-board-load-summary.ts:188-189,318,348-350)。集計側が連動片組の数量を分母に使わない。
- F-11 未確 表面処理の納期を外したとき順位を外す判定が誤る(due-scope.service.ts:324,353,361-371,385-392)。
- F-12 未確 通常の列の一括順位変更が優先帯を検査しない(GPB write.ts:373-376,490-543、test-bars.ts:347-355、projection.ts:202-207)。保存は通るが再取得で並びが戻る。
- F-13 未確 State 未作成のサイトで最初の製番納期の保存が 409 STALE_PLANNING_DUE_SCOPE(due-scope.service.ts:120-121,289-296,403-417、GPB state.ts:71-81)。
- F-14 未確 撤去した機械 582・583 を保存先に指定できる(GPB source.ts:236-250、write.ts:160-167、test-bars.ts:245-248)。
- F-15 未確 資源CD の空白(全角含む)・大文字小文字の扱いが SQL・API・共有型で違う(GPB shared.ts:16,25-29、planning-source.ts:65-67、production-schedule-query/filters.ts:210-225、seiban-candidates.service.ts:123-149、ST production-schedule-resource-category.ts:36-60)。
- F-16 疑い 完了製番の自動除外が古い完了判定を使う(GPB completion.ts:65-81)。
- F-17 疑い 工場をまたぐ既存の上書きがあると棒が両工場から消え、負荷集計からも漏れる(GPB planning-source.ts:62-68、read.ts:62,83-84、load-summary.ts:233-244)。その列の保存が毎回 409 になる疑いも(Fable 2-3)。#3755 より前の上書きや API 直呼びのときだけ。
- F-18 疑い 同じ資源CD が両工場に登録されると仙台扱いになる(prisma の一意制約が CD と名前の組、resource-master.service.ts:16-28)。
- F-19 疑い 書き込み応答の試しの棒一覧が工場で絞られていない(GPB read.ts:209 は絞る、test-bars.ts:228-234,355-359、write.ts:295-303 は絞らない)。
- F-20 疑い レーン版を省略した順位操作では隣の棒の変更を検出できない(write.ts:136-137 ほか、ST production-schedule-grinding-planning-board-write.ts:132-188)。DB のトリガーで進むレーン版(schema の BigInt)と API の SHA-256 のレーン版が別物(lane-revisions.ts:18-49)。

### 不整合(仕様の判断が要るものを含む)
- F-21 工場で分かれているのは機械だけ。製番の登録・並び順・チェック外し・製番ごとの納期・ペア登録は siteKey 単位で両工場共通(GPB read.ts:592-595、pairs.ts、due-scope)。引き出しの「登録製番」一覧と件数に、その工場に棒の無い製番も並ぶ。→ 決め事 D-1。
- F-22 ペア登録の一覧: 仙台だけ候補で絞り、三島は絞らない(WEB PlanningBoardPairsDialog.tsx:46-52)。→ 決め事 D-4。
- F-23 朝8:00前は画面も API も暦日で日付が変わる(WEB planningBoardPageModel.ts:78、API grinding-planning-board-special-due.ts:15,36-48)。両者は同じ規則。0〜8時に「一晩」を付けると翌営業日8:00まで(最大約29時間)。金曜06:00の「朝まで」は月曜08:00。→ 決め事 D-2。
- F-24 納期の決め方が3通り(登録候補=製番納期→手入力→SCAW、差し込み位置=D社エクセル優先、棒=dueSource)。API grinding-planning-board-seiban-candidates.service.ts:67,95,151-154。
- F-25 製番ごとの納期は過去日を断らず dueSource を受け取らない(due-scope.service.ts:401、buildWriteTargets は常に source:'excel')。個別の納期は GPB shared.ts:157-160 で断る。
- F-26 列の名前の正規化が2か所で別実装(GPB lane-revisions.ts:14、WEB planningBoardWriteRecovery.ts:40)。片方だけ変わるとその列の保存が毎回 409。
- F-27 エラーコードの一覧が共有型に無く、画面は 409 と「STALE_」で分けるだけ(WEB planningBoardWriteConflict.ts:8-14)。RESOURCE_CATEGORY_MISMATCH が write.ts:163 では 400、:366 では 409。
- F-28 疑い 特別納期の期限を過ぎても優先帯が残る(projection.ts:166-169,202-207)。→ 決め事 D-5。
- F-29 疑い 取付の自動完了は時計の経過時間で決まる(mount-auto-completion.ts の elapsed())。ガントは稼働時間と休憩で棒を置く。→ 決め事 D-3。
- F-30 軽微 工程チップの取得は工場をキーにだけ入れ API に送らない(apps/web/src/api/hooks/production-schedule/grinding-planning-board.ts:36-38)。害なし。

### 速度
- P-01 確 読み込みごとに世代の確認(約12〜13本、上書き全件・取付・試しの棒の string_agg を含む、GPB state.ts:100-170)を2回。作り置きに当たっても直前の値をすぐ読み直す(read.ts:127 と :164)。外れたら前後で2回(:204)。
- P-02 確 続きのページごとに準備をやり直す(read.ts:505 → preparePlanningPayload で世代の確認をもう1回)。組の到着情報(9本前後)と D社日程もページに関係なく読み直す(read.ts:551-580)。画面は1ページ目160件、以降640件ずつ。
- P-03 確 保存の応答が取付の自動計時を待つ(apps/api/src/routes/kiosk/production-schedule/grinding-planning-board.ts:252-255 の afterBoardWrite、11か所)。その中で機械ごとに1本ずつ問い合わせ(mount-auto-completion.ts:39)、上書き全件の読み込み、研削と切削の両方の投影。毎分の定期実行でも同じ処理。
- P-04 確 並べ替えは列の全件を1件ずつ upsert、拠点の状態行のロック(lockState、state.ts:239 の FOR UPDATE)を持ったまま(write.ts:409-419,516,529-538)。両工場の保存が順番待ちになる。全書き込みが lockState を取る(write.ts:131,350,471,576,605、write-arrival.ts:30,80、write-scan-arrival.ts:176,295、completion.ts:76)。ロック中に resolveCurrentProjectionInTransaction(write.ts:40-90)。
- P-05 確 起動時の先読みが三島だけ(startup-warmup.ts:33-42、plant を渡さない)。作り置きの枠は最近の3件+完了一覧1件で工場をまたぐ(read.ts:263,279-282)。
- P-06 製番ごとの納期の保存が行ごとのロックと upsert(due-scope.service.ts:133-170,294-296,406-440。まとめてロックする関数は source-row-lock.ts:20 にある)。
- P-07 到着スキャンが親行ごとの逐次ロック(write-scan-arrival.ts:150-,177)と十数本の固定の問い合わせ。
- P-08 資源マスタ全件の読み込みが1リクエストの中で重複(source.ts:236 readMasterResourceCds、readResourcePlantCodes、getSendaiResourceCds)。完了フラグと割当の読み込みが分割の逐次 await(source.ts:195,208)。
- P-09 疑い 上書きの表の行が片の分しか消えず、全件読みが年々重くなる(sessaku-pieces/piece-board-records.ts:14 ほか)。本番の件数は未測定。取付の表を拠点の条件なしで全件読む(read.ts:49-51)。
- P-10 工数設定の探索が項目数×設定数(grinding-planning-board-required-minutes.ts:21-25、projection.ts:358,472、op-bar-load.ts:63-80)。
- P-11 画面 30秒の時計でページ全体を描き直す(WEB offline/usePlanningBoardNow.ts:8-30、state は PAGE:109 付近)。既存計測で Script 67ms / wall 116ms。
- P-12 画面 段階取得のたびにページ全体を描き直す(api/hooks の progressive の publish→setMerged)。1,500件で4回前後、工場切替のたび。
- P-13 画面 保存状態が変わるたびに全件をなめる(WEB usePlanningBoardWriteQueue.ts:236-258 の display)。
- P-14 画面 メモリ: progressive の completeDataRef が完全な板を最大6つ、react-query にも工場×工程×…のキーごとに残る(gcTime 5分)。Pi4 での影響は未測定。
- P-15 画面 軽微 todayJst() がレンダーごとに Intl.DateTimeFormat を作る(usePlanningBoardPageGantt.ts:95、PAGE:524)。オンライン・オフライン両方のフックが常に走る。arrival-revision は工場に依らず、他工場の到着でも板を取り直す。
- 取得の頻度に危ないものは無い(板 300秒、到着 15秒、設定 60秒、D日程分数 30秒)。

### 拡張しやすさ(ADR-20261116 の物差し)
- X-01 直近4週の変更(`REV=HEAD sh scripts/analysis/feature-reach/change-width.sh 2026-11-18 <パス>`): 画面 137 コミット(1件のファイル数 中央値5・75%点10・最大70)、API 65 コミット(中央値8・75%点14・最大51)。よく触るファイル: PlanningBoardGanttView.tsx 45回、ForwardGanttRow 33、SeibanShelf 29、GanttDisplay 26、write.ts 23、read.ts 21、ST 本体 19。3か月では GanttView 123、ForwardGanttRow 85、PAGE 78。→ ADR の週1回の測定で対象を選ぶ(この計画では手を入れない)。
- X-02 3つ目の工場: 判定が「仙台か否か」の真偽(GPB shared.ts:25-31、resource-master.service.ts の S- 前置き、apps/web/src/features/kiosk/plant/KioskPlantToggleButton.tsx、useKioskPlant.ts:9、gantt/usePersistedPlanningBoardSingleResource.ts の保存キー、resources.ts:90-98、write.ts の RESOURCE_PLANT_MISMATCH、pairs.ts)。約16ファイル。kiosk-plant の値の形を変えると検査図面と在庫の仙台対応にも響く。→ 3つ目が決まるまで保留。
- X-03 機械追加: 三島は ST production-schedule-resource-category.ts に1行。仙台の研削19台は直書きで、仙台かどうかはマスタ(S-)。同じ事実が2か所。1台ずつ分ける既定 '021'/'022'(ST production-schedule-grinding-planning-board.ts:374)。撤去機械の除外 source.ts:242。
- X-04 工程追加: 'grinding'|'cutting' の二択が29ファイル(78か所)。4週の変更に工程追加は無い。→ 保留。
- X-05 表示追加: 型→API の projection/read→ガント部品と縦に3区画を通る(画面 45/137、API 38/65 コミットが3区画以上)。
- X-06 「今日(JST)」が5か所、8:00 始業と休憩が画面と API に別々。単独で寄せるのは片付けなので行わない。日付の規則を直すとき(D-2)に一緒に寄せる。

## 作業の一覧と状態

1つの作業は1つの会話が受け持つ。会話どうしで担当ファイルを重ねない。PR は1本に1種類(テストで固定→直す、を混ぜない場合は ADR-20261116 の決定2〜5と12に従う)。マージと反映は進捗追跡の会話(local_043c4914-0262-4823-aced-adf5b95b8f96)だけが行う。状態の列は、各会話の報告を受けてまとめ役(この計画を作った会話)が書き換える。進行中の写しは共有メモ `planning-board-audit-progress.md` にある。

- A 17時の目印を工場ごとに(F-01)。担当: WEB gantt/PlanningBoardDayGoalMark.tsx、gantt/planningBoardDayGoal.ts、gantt/PlanningBoardGanttDisplay.tsx の Provider の行。状態: 未着手。
- B 画面のページ: 並べ替えの帯(F-02)→ 時計の描き直し(P-11)→ 段階取得の描き直し(P-12)→ 書き込みの全件なめ(P-13)→ P-15。担当: PAGE、WEB PlanningBoardResourceView.tsx、offline/usePlanningBoardNow.ts、usePlanningBoardWriteQueue.ts、usePlanningBoardPageGantt.ts、apps/web/src/api/hooks/production-schedule/grinding-planning-board.ts、__perf__。速さの PR は反映後に Pi4 で1回見る(ADR 決定6)。状態: 未着手。
- C API の書き込みの検査と版: 試しの棒の工場と「元に戻す」(F-07、F-08)→ 取付・着の古い画面からの上書き(F-03、F-04)→ 一括順位の帯(F-12)→ 撤去機械(F-14)→ エラーコードの 400/409(F-27 の一部)→ 並べ替えのまとめ書き(P-04、計測の後)。担当: GPB write.ts、test-bars.ts、mount-write.ts、write-arrival.ts、projection.ts の revisionInput、routes の該当スキーマ。状態: 未着手。
- D 取付の自動計時: presenceCutoff(F-05)→ 機械ごとの問い合わせを1本に(P-03)→ 保存の応答から切り離す(P-03、D-3 の答えを待つ部分あり)。担当: GPB mount-auto-completion.ts、grinding-planning-board-mount-auto-completion.scheduler.ts、routes の afterBoardWrite。状態: 未着手。
- E 読み込みの速さ: 本番の所要時間と表の件数を測る(P-01、P-02、P-09)→ 仙台の先読みと工場ごとの作り置き枠(P-05)→ 世代の確認の重複(P-01)→ 続きのページの使い回し(P-02)→ 資源マスタの重複読み(P-08)→ 上書きの表の後始末(P-09、測った件数しだい)。担当: GPB read.ts、state.ts、startup-warmup.ts、source.ts の読み込み関数、warm-listener.ts。状態: 未着手。
- F 製番ごとの納期: F-09、F-11、F-13、F-25、F-24、P-06 を確かめてから直す。担当: API grinding-planning-board-due-scope.service.ts、grinding-planning-board-seiban-candidates.service.ts、grinding-planning-board-special-due.ts(D-2 の答えのあと)。状態: 未着手。
- G 負荷とスキャン: F-10(load-summary 側)、F-06、P-07、P-10。担当: API grinding-planning-board-load-summary.ts、grinding-planning-board-required-minutes.ts、grinding-planning-board-op-bar-load.ts、GPB scan-completion.ts、write-scan-arrival.ts。projection.ts は読むだけ(直す必要があれば C に頼む)。状態: 未着手。
- H 名前の正規化: 資源CD(F-15、F-18)と列の名前(F-26)を確かめ、1つの関数にそろえる。担当: ST production-schedule-resource-category.ts、apps/api/src/services/production-schedule-query/filters.ts、GPB shared.ts の正規化、lane-revisions.ts、WEB planningBoardWriteRecovery.ts、resource-master.service.ts。状態: 未着手。
- I 未読の範囲の調査(読み取りだけ): ガントの部品、書き込みの順番待ちの本体、オフラインの再送、prisma の索引とトリガー、F-16、F-17、F-19、F-20 の確かめ。見つけたものはこの文書に F-/P- の番号で足し、担当の会話へ渡す。状態: 未着手。
- 保留: X-02(3つ目の工場)、X-04(工程追加)、X-01 の区切り直し(ADR の週1回の測定で選ぶ)、X-06(D-2 と一緒に)。

## 決め事(ユーザーの判断待ち)

- D-1 製番の登録・並び順・チェック外し・製番ごとの納期・ペア登録を、三島と仙台で共通のままにするか、工場ごとに分けるか(F-21)。分けるなら kiosk-plant と保存の形に響き、検査図面・在庫の仙台対応の会話にも知らせる。
- D-2 朝0〜8時の「今日」「一晩」「朝まで」の扱いを今のまま(暦日)にするか、8:00 区切りにするか(F-23)。
- D-3 取付の自動完了を時計の経過時間で決めてよいか、ガントの稼働時間で決めるか(F-29)。
- D-4 ペア登録の一覧を工場で絞るか、工場共通にするか(F-22)。
- D-5 特別納期の期限を過ぎた棒を、優先帯に残すか外すか(F-28)。

## Progress

- [x] (2026-12-16) 4人の調査と親の突き合わせ。生の報告と、この計画を記録。
- [ ] 作業 A〜I の会話を立てる。
- [ ] 決め事 D-1〜D-5 の答え。
- [ ] 本番の所要時間と表の件数の計測(E)。

## Surprises & Discoveries

- 2026-12-16: 製番ボードの結合テストと perf テストは専用のテスト DB(TEST_DATABASE_URL)が無いと skip される。手元では API の実測ができなかった。
- 2026-12-16: 作業役の「世代の確認は最大3回」は誤りで、親の確かめでは通常2回、続きのページごとに1回ずつ増える。

## Decision Log

- 2026-12-16: 作業は担当ファイルが重ならない9つ(A〜I)に分け、それぞれ1つの会話が受け持つ。同じファイル群の直しは同じ会話で順に PR にする。理由: 同じファイルを2つの会話が触るとぶつかるため(split-sessions)。
- 2026-12-16: 「今日(JST)」や始業時刻の定数を共有型へ寄せるだけの PR は作らない。理由: ADR-20261116 は量を減らすだけの片付けを採らない。日付の規則を直すとき(D-2)に一緒に寄せる。
- 2026-12-16: 3つ目の工場・新しい工程の作り直しは保留。理由: 予定が無く、ADR の物差し(変更の多さ)に当たらない。kiosk-plant の形を変えると検査図面と在庫の仙台対応にも響く。
- 2026-12-16: 速さの直し(C の P-04、E)は本番の計測のあとに順番を決める。理由: 実測が無いまま推定のミリ秒で順位を付けない。

## Outcomes & Retrospective

(作業が終わったら書く)
