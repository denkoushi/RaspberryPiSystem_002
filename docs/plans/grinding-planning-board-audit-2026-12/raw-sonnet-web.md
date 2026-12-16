# 生の報告: Sonnet — 画面側

2026-12-16、main 713d6445。コード変更なし。worktree に node_modules が無くテストは未実行。すべてコードを読んだ結果で、実機・ブラウザでは確かめていない。親の確かめの結果は execplan.md の各項目にある。

## 結論
- 工場(三島/仙台)の切り替えは、取得まわりでは工場ごとに分かれている。
  - クエリキー: 板・負荷・チップ・候補・resources・スナップショットの各キーに plant が入っている。
  - placeholderData: 他の工場の古いデータを出さないよう、plant が違えば捨てる作り(grinding-planning-board.ts:58-63、56-62 付近)。
  - 進行中の取得: progressive の merged(`setMerged({data, plant})`)で、他の工場のデータを出さない。
  - オフライン読み: useOfflineRead が plant 不一致の結果を隠す(planningBoardOfflineQueries.ts:110)。
  - 書き込みキュー: scope に plant を含む(Page:186, 同:529)。
  - 切り替えの順序: 保存中は requestScopeChange で切り替えを待たせる(Page:220-231)。
- 分かれていない所が1つ(バグ)と、画面間の食い違いが1つ(疑い)。

## 1. 不整合・バグ(重い順)

### 【バグ・コード上確定】17時の目印(DayGoal)が工場ごとに分かれていない
- 場所: gantt/PlanningBoardDayGoalMark.tsx:92-93、gantt/PlanningBoardGanttDisplay.tsx:406。
  - 保存キーが `kiosk.planning-board.day-goal:${category}` で plant を含まない。
  - Provider の key も `props.category` だけで、plant が変わっても作り直されない。
- 再現の道筋:
  1. 三島のガントで目印を表示する。最初の表示時に、先頭の機械へ自動で付いて保存される(同:125-131)。
  2. 仙台へ切り替える。保存済みの目印は三島の機械・三島の棒に紐づいているので、仙台の行には該当せず、目印は隠れる(同:79-84 のコメントどおり「画面にない機械の目印は隠す」)。
  3. saved が空でないので自動配置は走らない。目印が見えないので `begin` で掴むこともできない。結果、仙台では目印が出なくなる。
  4. 仙台を先に開いた端末では逆に、三島側の目印が出なくなる。
- 直す案: storageKey と Provider の key に plant を含める。
- 補足: 保存した time は日付を持つ。anchor(紐づく棒)が無いと、翌日に前日 17:00 のまま残るはず。未確認で疑い。

### 【疑い】ペア登録ダイアログの一覧が三島と仙台で非対称
- 場所: PlanningBoardPairsDialog.tsx:46-52。
  - `candidateCodes` は `plant === 'sendai'` のときだけ作られる。
  - 三島では、登録済みペアの部品(仙台にしか無いものも含む)が seibanCount 0 で並ぶ。
  - 仙台では、三島の部品のペアが除かれる。
- 影響: 三島側の一覧に仙台の部品が混ざる見え方になる。API の pairs 自体は工場共通で、候補・status・suggestions だけ工場別(API pairs.ts 側のコメントどおり)。
- 直す案: 三島でも候補コードで絞る。または、工場共通の一覧という意図なら仙台側の絞りを外す。

### 【疑い】朝8:00前の扱いが画面・API とも暦日で、ガントの「1日は8:00開始」とずれる
- 画面の `todayJst()`(planningBoardPageModel.ts:78)も API の `todayJstYmd`(grinding-planning-board-special-due.ts:15)も、0:00 で日付が変わる。
- 特別納期の「一晩」の期限は「今日の翌営業日の 08:00」(同:36-44)。
- 0:00〜8:00 に「一晩」を付けると、今朝 8:00 ではなく翌営業日 8:00 までになる(最大約 29 時間)。「今日」は翌 0:00 まで。
- 画面と API が同じ規則なのでずれ自体はない。業務の日の区切りと合っているかの確認が要る。
- 補足: オンラインの `today` は端末時計(todayJst())、オフライン時はサーバー時計(usePlanningBoardPageGantt.ts:95)を使う。規則は同じで時計の出所だけが違う。

### 【軽微】process-chips の取得は plant をキーにだけ入れ、API には送らない
- 場所: grinding-planning-board.ts:37-38。
- parts が板由来なので結果は同じ。実害なしだが、キーが plant で分かれる分、同じチップを工場ごとに別キャッシュで持つ。

### 【確認済みで問題なし】
- 楽観ロックの 409(STALE_*)は planningBoardWriteErrorMessage が `STALE_` 接頭辞で「ほかの変更と重なったため保存しませんでした」に統一し、2.5秒で消える(planningBoardWriteConflict.ts:11-16、Page:155-160)。
- キューは衝突した書き込みと、同じレーンの書き込みを取り消して、再読込(recover)に入る(usePlanningBoardWriteQueue.ts:487-515)。
- STALE_PLANNING_BOARD_SNAPSHOT は最大2回まで自動再取得する(grinding-planning-board.ts の progressive の catch)。
- オフライン読みにはこの再試行がない。ただし arrival-revision の15秒ポーリングで取り直される。
- 資源の付け替えは API が `RESOURCE_PLANT_MISMATCH`(400)で拒否する。画面側は plant 別の資源一覧だけを出すので、通常は到達しない。
- 試しの棒は、API が `plantScope.includes(resourceCd)` で絞る。画面側の accept も板の資源で絞る(usePlanningBoardTestBars.ts:78-84)。overlay も scope=plant で分けている。
- 単一機械の選択は plant つきキー(`:sendai` を付け、三島は旧キーのまま互換)。
- 窓ごとの並び保存(resource-panes / machine-partners)のキーは siteKey:category で plant なし。ただし保存時に不在の資源の位置を残す作りで、三島と仙台の資源は重ならないため問題ない。

## 2. 速度

### 実測の読み方(既存 __perf__ の要約)
- 測り方: `__perf__/browser/run.mjs`。Apple M3、Chromium、1920x1080、CPU 4倍遅延、暖機1回+測定3回の中央値。
- データ: 1,500件・80製番・20資源の fixture。日付は 2026-11-05。
- 注意点:
  - Pi4 での実測ではない。
  - 工場切り替えは、この日付以降(12/16)に入ったので、計測対象外。
  - refetch はクローンしたペイロードを通知するだけで、HTTP・query-cache・サーバーの時間を含まない。
  - wallMs は Playwright 通信と二重 rAF を含む。item_selection は意図的な 550ms の長押しを含む。
- 主な中央値(browser-shelf.json、wall / Script、ms):
  - 初回表示: 619 / 352
  - ガント非表示(gantt_off): 1329 / 443(DOM 46,952 ノード)
  - ガント表示(gantt_on): 414 / 237
  - 工程切替: 約190 / 約134
  - 30秒の時計更新(now_tick_30s): 116 / 67
  - ドラッグ20回: 715 / 94
  - 縦スクロール20回: 712 / 57
  - 2台表示の初回: 319 / 133(レイアウト 67)
  - 片分割の成功(pieces_split_success): 940 / 181(DOM 約 54,000 ノード)
- 通常ガントの DOM は約 4,055 ノード。

### 重い順の指摘
1. 30秒ごとの時計で、ページ全体が再描画される。
   - 場所: offline/usePlanningBoardNow.ts:8-30。state が PlanningBoardPage(Page:109 付近)にある。
   - 実測の目安は上のとおり、M3 の CPU 4倍遅延で Script 67ms / wall 116ms。Pi4 では同程度か、それ以上と見込む(推測)。
   - 直す案: 時計の購読を、時刻を使う葉(table の期限切れ判定、ガントの現在線)へ下げる。
2. 板の段階取得ごとに、ページ全体が再描画される。
   - 場所: grinding-planning-board.ts の progressive の `publish()` → `setMerged`。
   - 1,500件だと、160件、続けて 640件ずつなので、全件が揃うまでに 4 回前後の再描画(推定)。工場を切り替えるたびに、新しい工場の分でも同じ回数が走る。
   - 初回表示 619ms が、工場の切り替えごとに発生する計算(推測、未測定)。
   - 直す案: 続きのページは、最後のページが来るまで公開を間引く。または、切り替えを測る計測シナリオを追加する。
3. 保存のたびに、全件のなめ込みが走る。
   - 場所: usePlanningBoardWriteQueue.ts の `display`(約 L236-258)。書き込み状態が変わるたびに、`withPieceOpResult` の畳み込みと全件 map と `sharePlanningBoardItems`(各件 `replaceEqualDeep`)を回す。
   - 1,500件で、操作の連続時に効く可能性。数字は未測定。
   - 直す案: confirmed と pieceSets が空のときは早期に return する。
4. 取得の頻度は妥当で、危険な高頻度はない。
   - 板・チップ: 300秒(LEADER_BOARD_SCHEDULE_REFETCH_MS)。
   - arrival-revision: 15秒ごとの軽い問い合わせ(offline/planningBoardOfflineQueries.ts:244 付近)。リビジョンが変わったときだけ板を再取得。
   - 資源・容量・分数の設定: 60秒。
   - D日程の分数(d-schedule-minutes): 30秒(d-schedule-minutes.ts:20)。
   - 製番候補: ドロワーを開いている間だけ30秒。
   - 保存済み棚の完了: 300秒。
   - 仙台でも同じ間隔。ただし arrival-revision は工場に依らないので、他の工場の到着記録でもこちらの板が再取得される(軽微)。
5. メモリ: progressive の `completeDataRef` は完全な板を最大6つ保持する。
   - 加えて、react-query にもキーごと(工場×工程×ソース×完了×納期種別)に板が残る(gcTime 既定 5 分)。
   - 工場の分、キーが倍になる。Pi4 のメモリでの影響は未測定。
6. 軽微: `todayJst()` がレンダーごとに `Intl.DateTimeFormat` を作る(usePlanningBoardPageGantt.ts:95、Page:524)。オフライン無効時のみ。時計の値から計算すれば十分。
7. 軽微: オンライン・オフライン両方のフックが常に走る(片方は enabled=false)。空回りの分だけ、毎レンダーの処理が増える。

## 3. 次にやるなら
- 17時の目印を plant 別にするのは小さい修正(2〜3行)で、再現の道筋も確定。
- 「一晩」の期限規則は、業務の側で決めること(0:00〜8:00 の扱い)。
- 工場切り替えの時間を、Pi4 実機または CPU 倍率の高い計測で測るのが速度の次の一手。fixture に plant を追加する。

## 参照ファイル(apps/web/src/ 以下)
- pages/kiosk/ProductionScheduleGrindingPlanningBoardPage.tsx
- features/kiosk/grindingPlanningBoard/gantt/PlanningBoardDayGoalMark.tsx
- features/kiosk/grindingPlanningBoard/gantt/PlanningBoardGanttDisplay.tsx
- features/kiosk/grindingPlanningBoard/PlanningBoardPairsDialog.tsx
- features/kiosk/grindingPlanningBoard/usePlanningBoardWriteQueue.ts
- features/kiosk/grindingPlanningBoard/offline/planningBoardOfflineQueries.ts
- features/kiosk/grindingPlanningBoard/offline/usePlanningBoardNow.ts
- api/hooks/production-schedule/grinding-planning-board.ts
- features/kiosk/grindingPlanningBoard/__perf__/browser-shelf.json(数字の出どころ)
