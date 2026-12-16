# 生の報告: Fable — 全体(親の途中の結論は渡さず、依頼の原文とコードの場所だけで独立に調査)

2026-12-16、main 713d6445、コード変更なし、テスト実行なし、すべてコードを読んだ結果で実測ではない。親の確かめの結果は execplan.md の各項目にある。

## 読んだ範囲(書いていない所は「問題なし」ではなく「未確認」)
- 全文: API の write.ts、read.ts、lane-revisions / write-source / source-row-lock / seiban-order / saved-items / seiban-write-revision、special-due、startup-warmup、scheduler、画面の hooks/grinding-planning-board.ts、usePlanningBoardPaneOrder、usePlanningBoardPageItems、planningBoardWriteRecovery / WriteConflict、shared-types の本体、713d6445 の差分(テスト以外)
- 一部: projection(並べ替えと行の組み立て)、shared.ts、state.ts(世代トークン)、mount-auto-completion、due-scope(保存側)、seiban-candidates、test-bars(withBoard 付近)、route(スキーマと先頭)、Page.tsx 528–572、ガントの 8:00 と窓の計算
- 未読: ガントの部品の大半(GanttView / ForwardGanttRow / Display / Shelf など)、usePlanningBoardWriteQueue の本体、オフライン系、pairs の判定、load-summary、resource-minutes、shared-types の write 型、prisma の index とトリガー、completion / scan 系
- パスの略: apps/api/src/services/production-schedule/ を「API:」、apps/web/src/features/kiosk/grindingPlanningBoard/ を「画面:」

## 1. 不整合(重い順)

### 1-1. 工場(三島/仙台)は「機械の絞り込み」だけで、ボードの状態は工場で分かれていない
- どこ: API:grinding-planning-board/read.ts:592-595(registeredFseibans / uncheckedFseibans / seibanOrder / machineNames は工場に関係なく返す)。状態・順位・テスト加工・納期範囲の表はすべて siteKey 単位で、工場の列は無い
- 影響: 仙台側で製番を登録・チェック外し・並べ替えすると三島側の登録一覧にも効く。引き出しの「登録製番」一覧と件数には、その工場に棒が1本も無い製番も並ぶ(ボード本体は 画面:PlanningBoardPageView.tsx:181 で空の製番を隠すので見えない)。製番ごとの納期(due-scope)も製番の全行に効き、工場をまたぐ
- 案: 「登録・チェックは工場共通」を仕様として決めて文書に書くか、引き出しの一覧だけ工場に棒がある製番に絞る(どちらにするかはユーザー判断)

### 1-2. 「納期」の定義が3通りある
- どこ: 登録候補の一覧は 製番納期→手入力→SCAW 完了予定(API:grinding-planning-board-seiban-candidates.service.ts:67、絞り込みと並びは :151-154)。登録時の差し込み位置は D社エクセルの部品完成を最優先(同 :95)。ボードの棒は dueSource(excel/scaw)で resolveBoardDueDate
- 影響: エクセル日程の納期が期間内でも SCAW 側が期間外の製番は候補に出ない。候補に出る日付とボードの納期が食い違う
- 案: 候補の SQL にもエクセル日程の日付を先頭に入れ、差し込みと同じ式1つにする

### 1-3. 製番ごとの納期(due-scope)は個別の納期変更と決まりが違う
- どこ: 個別は過去日を断る(API:grinding-planning-board/shared.ts:157-160、PAST_DUE_DATE)。due-scope は形式だけ確認(API:grinding-planning-board-due-scope.service.ts:401)。また due-scope は dueSource を受け取らず、基準日を常に source:'excel' で計算(同ファイル buildWriteTargets 内)
- 影響: 製番単位なら過去日が入る。SCAW 表示中に製番納期を変えると、変更有無の判定がエクセル基準になる(後者は疑い。結果のずれまでは追っていない)
- 案: 過去日の判定を1つの関数にして両方から呼び、due-scope の要求に dueSource を足す

### 1-4. 8:00 始業と休憩の定義が画面にしか無い
- どこ: 画面:gantt/planningBoardGanttLayout.ts:261-262、画面:gantt/PlanningBoardGanttView.tsx:78。API 側は「朝まで」の 08:00 を別に直書き(API:grinding-planning-board-special-due.ts:48)
- 影響: 始業や休憩を変えると画面と API の2か所、計3定数を直す。食い違っても検査に掛からない
- 案: shared-types に始業・休憩の定数を1つ置く

### 1-5. 列の版の「列の名前」が2か所で別実装
- どこ: API:grinding-planning-board/lane-revisions.ts:14、画面:planningBoardWriteRecovery.ts:40(trim+大文字)
- 影響: 正規化が片方だけ変わると、その列の保存が毎回 409 になる。今は同じ結果に見える(正規化関数の中身までは照合していない)
- 案: shared-types に1つ置いて両方から呼ぶ

### 1-6. 工場をキーに入れたが API に送っていない読み取り(害なし)
- どこ: apps/web/src/api/hooks/production-schedule/grinding-planning-board.ts:36-37(工程チップ)。API 側も工場を見ない
- 影響: 表示は正しい。工場を切り替えると同じ内容を取り直すだけ

## 2. バグと疑い

### 【バグ】2-1. 一覧表示(資源CD の表)で「投入済み」と「未投入」をまたぐ並べ替えが、画面は通して API が断る
- どこ: 画面は特別納期の期限だけを比べる(apps/web/src/pages/kiosk/ProductionScheduleGrindingPlanningBoardPage.tsx:547、画面:PlanningBoardResourceView.tsx:82-83, 231)。API は投入済みを別の帯として比べる(API:grinding-planning-board/write.ts:373-376、planningBoardRankBand(item, true))
- 再現の道筋: 切削、資源CD の一覧表示、テスト加工の無い機械で、投入済みの棒を未投入の棒の前後へドラッグ → 画面は落とせる → 保存が 409 SPECIAL_DUE_ORDER_BAND_MISMATCH → 「特別納期の優先帯をまたいで並べ替えできません」と出る(特別納期は関係ないのに)
- 確かさ: コード上で両側を追っただけで実機・テストでは未実行。この動きを固定するテストは見つからなかった(見つかったのは API のテスト加工側の1件のみ)
- 案: 画面の2か所も shared-types の planningBoardRankBand(item, true) で比べる

### 【疑い】2-2. 取付の自動完了は壁時計の経過分で判定する
- どこ: API:grinding-planning-board/mount-auto-completion.ts の elapsed()(now − countingStartedAt ≥ 分)。ガントは 8H/10H の稼働時間と休憩で棒を置く
- 影響の見込み: 8H の機械で夕方に数え始めた長い棒が、ガント上は翌日終わりなのに夜中に自動で完了になる可能性。無人運転の前提なら意図どおり。画面が数え中の先頭の棒をどう描くかは未確認

### 【疑い】2-3. 工場をまたぐ上書きが DB にあると、その列の保存が毎回 409 になる
- どこ: 読みは元の機械(SQL)と今の機械(read.ts:83)の両方で工場を絞る。保存側の列の照合は工場で絞らない。テスト加工の移動(write.ts:278-281)には工場の確認が無い(通常の棒は write.ts:164-167 で断る)
- 条件: 画面からは作れない。API 直呼びか、713d6445 より前に入った上書きがある場合だけ

### 【疑い】2-4. 工場切り替え直後の先読みは三島だけ
- どこ: API:grinding-planning-board/startup-warmup.ts:36-38(plant を渡さない=三島)。保存後の温め直しは最近使った3件まで(read.ts:263, 279-282)
- 影響の見込み: 仙台の端末は API 再起動後と、他端末の保存直後に、作り置きなしの重い読みに当たりやすい(下の 4-3 と同じ根)

## 3. 拡張しやすさ

### 3-1. 工場を足す(3つ目)
- 工場の判定が「仙台か、そうでないか」の二択: API:grinding-planning-board/shared.ts の planningPlantScope(isSendai の真偽)、資源マスタのグループCD「S-」の前置き(API:resource-master.service.ts:10)、画面:../plant/KioskPlantToggleButton.tsx(2つを行き来するボタン)、画面:gantt/usePersistedPlanningBoardSingleResource.ts の保存キー(`:sendai` を付けるか否か)
- 直す所: 上の4か所+shared-types の一覧。案: 「機械→工場」を返す表1つ(マスタのグループCD→工場)にして、真偽ではなく工場名で比べる

### 3-2. 機械を足す
- 仙台の研削機は shared-types に19台を直書き(packages/shared-types/src/common/production-schedule-resource-category.ts の PRODUCTION_SCHEDULE_SENDAI_GRINDING_RESOURCE_CDS)。一方「仙台かどうか」はマスタで決まる。機械を1台足すとコード変更とデプロイが要る
- 1台ずつ分ける既定は '021'/'022' の直書き(packages/shared-types/src/common/production-schedule-grinding-planning-board.ts:374)。保存値があればそちらが勝つので、仙台の機械は設定を入れれば動く
- 案: 研削/切削の区分もマスタか設定表から読む(今ある getResourceCategoryPolicy の中身を表に替える)

### 3-3. 工程・表示を足す
- 直近3か月の変更回数(テスト除く): GanttView.tsx 123回、ForwardGanttRow.tsx 85回、Page.tsx 78回、shared-types 本体 59回、route 51回、read.ts 48回、write.ts 42回。ボード全体で 368 コミット
- GanttView.tsx(625行)と Page.tsx(804行)は、1行に複数の hook を詰めて行数上限に収めている箇所がある(例 Page.tsx:235, 269)。表示を1つ足すたびにこの2ファイルと PageView の props を通す形
- ADR-20261116 の物差し(変更の多さと広さ)では GanttView / ForwardGanttRow / Page が上位。量を減らす片付けは提案しない

### 3-4. 重複した小物
- 「今日(JST)」の関数が5か所: API special-due.ts:13、seiban-candidates.service.ts:46、grinding-planning-board/shared.ts:142、画面 planningBoardPageModel.ts:78、usePlanningBoardPageGantt.ts:95。到着日だけ別の計算(shared.ts:245-247、+9時間)
- 保存のエラーコードは API に約15種あるが、画面は 409 かどうかと「STALE_」始まりか文言で分けるだけ(画面:planningBoardWriteConflict.ts:8-14)。コードの一覧は shared-types に無い。RESOURCE_CATEGORY_MISMATCH は write.ts:163 では 400、:366 では 409

## 4. 速度(コードから読んだもの。実測なし)

### 4-1. 続きのページを読むたびに、全体の準備をやり直す
- どこ: read.ts:505(世代トークンの読み=並列12本、state.ts の readPlanningSnapshotGenerationDetails)、:551-573(組になる部品の到着情報を、ページに関係なく組の棒すべてについて読み直す。1回あたり順に9本前後の問い合わせ)、:578(D社日程)
- 影響: 画面は1ページ目160件、以降640件ずつ(hooks/grinding-planning-board.ts:283)。研削・全部の区分で組があると、ページ数ぶん同じ読みを繰り返す
- 案: 組の到着情報と D社日程はスナップショットに1回だけ持たせ、続きのページでは使い回す

### 4-2. 保存のたびに「取付の数え始め」を待ってから返す
- どこ: route の afterBoardWrite(apps/api/src/routes/kiosk/production-schedule/grinding-planning-board.ts:252-255、呼び出し11か所で await)→ mount-auto-completion.ts の readHeads。その拠点の上書きを全件読み、取付中の機械ごとに1本ずつ問い合わせ(for の中の await)、研削と切削の両方を組み立てる
- 影響: 取付中の棒が1本でもあると、全部の保存の応答がその分遅くなる。同じ処理が毎分の定期実行でも走る
- 案: 応答は先に返し、数え始めは裏で行う(完了判定は毎分の定期実行が受け持つ)。機械ごとの問い合わせは1本にまとめる

### 4-3. 作り置きの枠が工場の追加に追いついていない
- どこ: 温め直しは最近使った3件+完了一覧1件(read.ts:263, 279-282)、起動時は三島の3区分だけ(startup-warmup.ts:33-38)。条件の組み合わせは 工場×区分×表示×完了絞り×納期元×日程元
- 影響: 三島と仙台で同時に使うと、誰かの保存のあと枠から外れた端末が重い作り直しに当たる
- 案: 枠を「工場ごとに3件」にし、起動時の先読みに仙台を足す

### 4-4. 並べ替えは列の全順位を振り直し、1件ずつ順に書く
- どこ: write.ts:409-419、529-538(for の中で upsert)。拠点の状態行のロック(lockState)を持ったまま
- 影響: 300本の列で1本を先頭へ動かすと、最大300回の書き込みが直列。その間、同じ拠点の他の保存(両工場とも)は待つ
- 案: 変わった行だけを1回の SQL(UPDATE … FROM VALUES / INSERT … ON CONFLICT)でまとめて書く

### 4-5. 製番ごとの納期の保存が行数ぶんの往復
- どこ: due-scope.service.ts:412(行ごとにロックを1本ずつ。まとめて取る関数は source-row-lock.ts:20 で既に使っている)、:434(対象ごとに upsert)
- 案: ロックはまとめ版に替え、書き込みも1回にまとめる

### 4-6. 上書きの表は行の分が消えず、読むたびに全件を見る
- どこ: 削除は片(piece)の分だけ(sessaku-pieces/piece-board-records.ts:14 ほか2か所。production-schedule 配下と migrations を検索した範囲)。全件読みは read.ts:48、readHeads、世代トークンの string_agg(state.ts、1回の読みで2〜3回)
- 影響: 使うほど読みが重くなる。今の件数は本番を見ていないので不明
- 案: まず本番の件数を測る。多ければ、日程から消えた行の上書きを消す定期処理を足す

### 4-7. 取付の表を条件なしで全件読む
- どこ: read.ts:49-51(拠点の条件なし)。件数は少ないはずなので軽い
- 案: siteKey の条件を足す

画面の再描画と Pi4 での重さは、ガントの部品を読んでいないので判断していない(#3368、#3401、#3423 で手当て済みの範囲と重なるため、実測なしに新しい指摘は出さない)。

## 直す PR の切り方の案(1PR1種類)
1. 一覧表示の並べ替えの帯を API と同じ関数で比べる(2-1。画面2か所+テスト1本)
2. 製番ごとの納期に過去日の確認と dueSource を足す(1-3)
3. 登録候補の日付をボードと同じ式にする(1-2)
4. 保存の応答から取付の数え始めを外す+機械ごとの問い合わせをまとめる(4-2)
5. 続きのページで組の到着情報と D社日程を使い回す(4-1)
6. 作り置きの枠と起動時の先読みを工場ごとにする(4-3、2-4)
7. 並べ替えと製番納期の書き込みをまとめ書きにする(4-4、4-5)
8. 列の名前・始業と休憩・今日(JST)を shared-types に1つずつ置く(1-4、1-5、3-4。固定するテストを先に)
9. 工場の判定を二択から「機械→工場」の表にする(3-1。3つ目の工場が決まってからでよい)
- ユーザーの判断が要るもの: 1-1(登録製番を工場で分けるか共通のままか)、2-2(自動完了は壁時計でよいか)
- 先に本番で測るもの: 4-6(上書きの件数)、4-1/4-2 の実際の所要時間(grinding-planning-board の perf ログ)
