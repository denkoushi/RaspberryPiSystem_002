# 製番ボードの列照合を DB の版番号に替える

この ExecPlan は `.agent/PLANS.md` に従う。実装の節目ごとに `Progress`、`Surprises & Discoveries`、`Decision Log`、`Outcomes & Retrospective` を更新する。

## Purpose / Big Picture

研削・切削の製番ボードで、現場の担当者が見た並びを基準にガントの棒を移動できるようにする。
読み取りと保存で列の中身をハッシュし直す方式をやめ、資源CDごとの版を PostgreSQL に持つ。
別端末の編集や CSV 取り込みで対象列が変わっても、動かした棒と置き先の前後の棒が変わっていなければ、サーバーが最新の並びに当てて保存する。その棒か前後の棒が同時に変わったときだけ 409 を返し、読み直して再操作してもらう。
空の移動先、日程の出どころを絞った画面、テスト加工と実品が混じる列でも同じ動きになる。
12/07 朝に報告された、振り直しで隠した行の扱いの差による連続 409 は、列の版を双方で再計算していたことが発端だった。

## Progress

- [x] (2026-12-07 JST) 現行の読み取り、書き込み、画面キュー、キャッシュと既存 migration を調べ、設計と確認項目を記載。
- [x] A1 の版テーブルとボード内のトリガーをマージし、本番に反映。
- [x] A2 の共有ソースのトリガーと結合テストをマージし、本番に反映。
- [x] A3 は #3391 でマージし、12/08 11:25 JST に本番へ適用。
- [ ] B1 / B2 で DB 版の読み取りと保存を順に公開し、旧キオスクとの互換を確認。
  - 2026-12-08 B1 の GET に列の DB 版と棒の配置リビジョンを追加。版集合でキャッシュを照合し、ページ継続の不一致は既存の 409 で先頭から再取得する。
  - 2026-12-08 B2 の保存 API に列の DB 版と当て直しを追加。旧 API と同じ DB を使う結合試験を追加した。
  - 2026-12-08 B2 のレビュー指摘に対応。棒の内容と移動元を照合し、投入順・未完了戻しに一致を要求。計時開始後の列の版を保存応答に反映する。
  - 区切り日の判定の一本化は B2 の保存側と一緒に行う。B1 の読み取りは既存の世代キーで区切り日の変化を検知する。
- [ ] B3 / B4 で画面キューを修正し、DB 版へ切り替え。
- [ ] C で旧クライアントの利用状況を確認し、ハッシュ照合を撤去。
- [ ] integrationPending。各 PR の対象 SHA、CI、main への統合、本番への反映は承認された段階で証拠を記録。

## Surprises & Discoveries

- ハッシュの直接入力は各棒の ID・個別順位・投入済み・完了状態。納期や旧順位も、ソートを通じてハッシュに影響する。行の改訂番号をそのままハッシュしているわけではない。根拠は `lane-revisions.ts:18–35`。
- 振り直しでは、元 CSV 行の印付けと、旧行の順位・完了・片・上書き・入荷の引き継ぎが別々の DML に現れる。DML はデータの追加・更新・削除を指す。根拠は `superseded-order-marker.ts:144–154` と `superseded-order-carry-over.ts:206–321`。
- 取り込み完了の公表だけで表示対象の日が変わりうる。CSV 行に変更がなくても、`schedule-row-presence.service.ts:17–45` は確定日の `RowSeen` を使って未完了行を絞る。
- 区切り日は読み側の `resolveScheduleRowPresence` と保存側のインライン SQL（`test-bars.ts:118–128`）にある。どちらも日本時間の受信日ごとに確定するので、日付が変わるだけで版を進めるジョブは要らない。
- 取付と完了点滅は他拠点の表示にも届く。Mount の `siteKey` は計時の所有者で、表示範囲は `read.ts:48–70` が決める。CompletionBlink 自体には `siteKey` がない。
- 同じ画面でも、テスト加工を含む移動では上書きと並べ替えを別々にキューへ入れ、後者の登録結果を確認していない。根拠は `usePlanningBoardPageGantt.ts:147–162,204–231`。

## Decision Log

- 2026-12-07 設計担当。版の更新は PostgreSQL の文単位トリガーに置く。既存の Prisma 経路と直接 SQL に同じ更新規則を適用できる。
- 2026-12-07 設計担当。版の単位は拠点と物理資源CD。研削・切削・全件や日程の出どころで表示を絞っても、同じ物理列の版を返す。絞り込みの外側で起きた同列変更による 409 は許容する。
- 2026-12-07 設計担当。画面が待たせた操作の基準を進めるのは、その操作が依存する自端末の保存応答で更新前後を確認できた場合に限る。分割や完了の後にその証拠がなければ、重なる操作は表示を更新してやり直してもらう。
- 2026-12-07 設計担当。旧 API のハッシュ項目とは別名で DB 版を公開する。新旧どちらか一方の照合方式を要求単位で選び、旧端末が残る間は旧 API を提供する。
- 2026-12-07 A2。取引内の異なる変更キーを最大20件まで保持し、21件以上または公開履歴の変更など全列指定を受けたら、そのダッシュボードの全列を一文で進める。最初の変更でコミット時の反映を予約し、以降の文は取引ローカル設定だけを使う。
- 2026-12-07 A2。取り込み・完了同期・旧オーダー引き継ぎは対象 CSV 行を ID 順に確保し、取り込みで順番枠も取るときは CSV 行を先に確保する。通常完了は Progress 更新の前に順番割当を解放する。
- 2026-12-07 A2。予約行はコミット時の flush でだけ取る。B2 で列の行を先にロックする処理も、flush と同じく予約行から列の行の順で、それぞれ主キー順に取る。
- 2026-12-07 ボード側の列は flush で予約行を取った後に解決し直す（並行する移動で移動先の版の更新が漏れるため）。
- 2026-12-08 A3。片・工程と設定は拠点・ダッシュボード単位で変更キーを20件まで保持し、A2と同じ遅延 flush で対象列に合流する。片の後工程とペアの相方をたどり、工程別工数は時間の参照資源から配置先を引く。
- 2026-12-08 A3。不足列の初期登録は候補を集めてから予約行を主キー順に取得し、既存版を保持する。片同期中は予約行を取らず、COMMIT 時の列更新だけに使う。
- 2026-12-08 A3 レビュー。同期は差分を書き、工数忘れ・品番・相方は実際に影響する列を進める。品番から CSV の論理キーを探す処理は予約行の取得前に行う。
- 2026-12-08 ユーザー決定。購買の入荷と状態メールの入荷・相方待ち表示は保存照合の対象外とする。保存を止めず、知らせも出さず、表示は次の読み込みで新しくする。
- 2026-12-08 ユーザー決定。置場・照合表示は列の版の対象外のままとする。保存を止めず、知らせも出さず、表示は次の読み込みで新しくする。
- 2026-12-08 ユーザー決定（B2 に入れる）。列の版が合わなくても、動かした棒そのものと置き先の前後の棒が変わっていなければ、サーバーが最新の並びに当てて保存し直し、画面に知らせは出さない。409 で止めて読み直してもらうのは、同じ棒か置き先の前後の棒を他端末や取り込みが同時に変えたときだけ。取り込み中は全列の版が進むため、関係ない保存まで止めないための変更。「前後の棒」の定義と、分割・完了・テスト加工が絡む操作の判定は B2 の設計で決め、判定が難しい型は 409 のままとする。
- 2026-12-08 決定2の判定。予約行と対象列を主キー順にロックし、版がずれたら配置リビジョンを照合する。
  移動とテスト加工追加は、動かす棒を除いた日程絞り込み後の表示順で、置き先の前後が隣接していることを確かめる。位置指定のない上書きは対象の棒、テスト加工自身の編集はその棒の版を照合する。
  条件がそろえば最新の並びで保存して `rebased: true` を返す。前提が崩れた場合、全体順・数値順位・投入順・復元で版がずれた場合は、409 で取引を取り消す。
- 2026-12-08 B2 の当て直しでは、順位番号を含まない内容の版と、任意の `origin` による移動元の前後関係を確かめる。元の前後が未指定なら既存の棒の版で確認する。
  元行等をロックしてから投影し、予約行と対象列の取得前後で列の版集合が変わった場合だけ、ロック下で投影し直す。
  計時開始で版が進んだ列は計時トランザクションの版を応答に使う。間に別の保存が入った列には、自分の保存時の版を返す。

## Outcomes & Retrospective

現行コードを調べて実装順を定めた。12/07 の本番ログ、既存データの資源CD分布、取り込み負荷とロック待ちは未計測。
実装時は A3 の全書き手の試験結果、B4 の新旧実機相当の保存結果、C の旧リクエスト消滅をここに記録する。

## Context and Orientation

API の入口は `apps/api/src/routes/kiosk/production-schedule/grinding-planning-board.ts`。
以下の短い参照名は、ボード内の `apps/api/src/services/production-schedule/grinding-planning-board/`、
ボード外の `apps/api/src/services/production-schedule/`、または画面の `apps/web/src/features/kiosk/grindingPlanningBoard/` からの相対パス。
CSV 側、SQL migration、ルートなど別ディレクトリはリポジトリ相対パスを示す。

`read.ts:119–151,167–208,499–597` の `preparePlanningPayload`、`buildPlanningPayload`、`getGrindingPlanningBoard` が読み込みを組み立てる。
`planning-source.ts:42–126` の `readPlanningSource` はサイトと登録製番で範囲を定め、正本として選ばれた CSV 行（winner）と片を取得する。
`lane-revisions.ts:11–55` の `planningBarResource` は実品の移動先、テスト加工の資源CDを取り、空の列は `boardLaneRevisions` が補う。
`planningLaneRevisions` が資源CDで束ね、実品を製番順と個別順位、テスト加工を連番で整列して SHA-256 を計算する。
保存側の `savedPlanningLaneRevisions` は元資源CDの区分で絞って同じ計算をし、`assertLaneRevisions` が比較する。
`source.ts:33–93` は保存側の winner と区切り日を解決し、`test-bars.ts:113–153` が列の候補を集める。旧クライアントは `laneRevisions` を持たなければ、対象操作の既存 `sourceRevision` 照合に入る。

旧ハッシュを照合する API は次のとおり。パスはすべて `/kiosk/production-schedule/grinding-planning-board` からの相対。

| API | 照合の入口 |
| --- | --- |
| PUT `/overrides` の投入順・順位 | ルート :112–129,481。 `write.ts:121–134,208–209` の `applyOverridesInTransaction`。普通の上書きとピンはこのハッシュ検査の対象外。 |
| PUT `/rank` | ルート :535。 `write.ts:305–319` から同じ照合へ。 |
| PUT `/resource-order` | ルート :544。 `write.ts:329–379` の `updateGrindingPlanningBoardResourceOrder`。テスト加工が絡む列は `test-bars.ts:325–337` の `reorderPlanningTestBarLane`。 |
| PUT `/resource-order/bulk`、PUT `/resource-move` | ルート :553–568。 `write.ts:431–487` の `saveGrindingPlanningBoardResourceOrderBulk`。bulk のテスト加工経路も `reorderPlanningTestBarLane`。 |
| POST `/test-bars`、DELETE `/test-bars/:id`、POST `/test-bars/:id/restore`、PUT `/test-bars/:id/{completion,mount,minutes,name}` | ルート :426–465。 `test-bars.ts:238–283` の `createPlanningTestBar` と `mutatePlanningTestBar`。 |

## 書き手と版を進める範囲

版を進める対象は、列の所属・並び・棒の内容・編集の可否に使う永続データ。
「片」は製造オーダー内の数量を分けた棒。`row:` は親行、`piece:` は片、`pieceops:` は片の工程範囲を示す ID。
各行の「対象」には変更前後を含む。以下の行番号は設計時点の目印で、実装時はテーブル名と関数名でも再検索する。

| 書き手と現行コードの根拠 | 採用するトリガーと対象 |
| --- | --- |
| 製番順・製番チェック、入替、追加。 `write.ts:549–621`、ルート :571–601。完了製番の prune は `completion.ts:69–82` から同じ順序保存を使う。 | BoardState の `seibanOrder` / `uncheckedFseibans` が変わったサイトの全列。State の `version` だけの変化は無視。 |
| 上書き、資源移動、納期・特納期、投入・投入順、rank、resource-order、bulk、move、pins。 `write.ts:91–109,239–291,305–319,378–419,431–537`。 | Override の `itemKey` と `overrideResourceCd` の前後から、元・実効・移動先の列を確定。テスト加工を一緒に並べる場合は次行のトリガーも動く。 |
| テスト加工の追加、削除、復元、完了、取付、時間、名前、並び、投入順。 `test-bars.ts:197–232,238–299,325–358`、`write.ts:268–286`。 | TestBar の旧・新 `resourceCd`。名称履歴 TestBarPartName は候補用で、棒の名前は TestBar 自体で検知。 |
| 製番・表面処理別納期の設定と解除。 `grinding-planning-board-due-scope.service.ts:395,419–441`。 | DueScope の旧・新製番についてサイト内の全対象列。生成する Override も対象。 |
| 入荷／取消、先頭工程の着・外、親から片への振り分け。 `write-arrival.ts:46–61,95–116`。スキャン入荷は `write-scan-arrival.ts:47,100–107`。 | Arrival / FirstProcessArrival から親・片・工程範囲の実効列。スキャンは同じ表へ書くので API が別でも検知。 |
| 取付・外し、計時設定・整列、自動完了、完了点滅解除。 `mount-write.ts:35–65`、`mount-auto-completion.ts:77–110,115–183,192–246`。 | Mount / CompletionBlink の資源CD・参照行から表示に関わる全サイト。テスト加工の完了・計時は TestBar も対象。自動完了の実品は Progress / 片にも反映。 |
| 手動完了・未完了、CSV 完了同期、外部完了。 `production-schedule-command.service.ts:116–225`、`progress-sync-from-csv.service.ts:83`、`external-completion/fkojunst-external-completion-sync.repository.ts:161`、`sessaku-pieces/piece-completion.ts:37`。 | Progress / ExternalCompletion の旧・新 `csvDashboardRowId` を全サイトの親列・実効列・関連する片へ展開。外部完了に伴う資源付け替えも前後を取る。 |
| 片分割／結合、後工程継承、片完了、工程完了。 `sessaku-pieces/sessaku-pieces.service.ts:178–233,499–552,585–619`。付随する上書き・入荷は `piece-board-records.ts:9–31` と `piece-lane-writes.ts:131,159`（ともに `sessaku-pieces/`）。 | PieceSet / Piece / PieceOpCompletion と付随表。後工程、工程範囲、上書き先も含む。共通の片は全サイト。 |
| 工程の分割・結合と構成の設定／解除、同じ品番の他製番への反映。 `sessaku-pieces/piece-op-splits.ts:56–97,122`、`piece-op-configuration.ts:93–166`、`piece-operation-definitions.ts:61–108,230–270`（同ディレクトリ）。 | PieceOpSplit / PieceOpCompletion / PieceSet / PieceHistory。工程構成の参照単位である品番から他製番にも広げる。 |
| 自動片分け（API、製番追加・チェック後、バックグラウンド）。 `apps/api/src/routes/kiosk/production-schedule/sessaku-pieces.ts:33–43`、ボードのルート :580,600、`sessaku-pieces/auto-unit-split.service.ts:66–132,400`。研削復元は `sessaku-pieces/piece-grinding-restore.ts:66–74`。 | 通常の片・工程・Override・State のトリガー。復元・削除は削除前の親列と移動先も対象。 |
| CSV 行の追加・置換、資源の差分消失、製造オーダー振り直し、CSV 保持期限。 `apps/api/src/services/csv-dashboard/csv-dashboard-ingestor.ts:242,296,331–339`、`dropped-resource-marker.ts:52`、`superseded-order-marker.ts:144–154`、`retention/production-schedule-cleanup.service.ts:131,208,259`。 | CsvDashboardRow の対象ダッシュボードだけ。旧新の資源、論理注文と winner 候補および実効列を全サイトで対象にする。非表示印の設定・解除も変更。参照が崩れる削除と TRUNCATE は後述の範囲更新。 |
| CSV 公開・行の存在記録、公開履歴の prune。 `apps/api/src/services/csv-dashboard/csv-dashboard-ingestor.ts:162,409,521`、同ディレクトリの `csv-dashboard-retention-sweep.ts:55–85`。 | RowSeen のデータハッシュから対象列へ。IngestRun の完了、公表日・資格の変化、履歴削除は対象ダッシュボードの全サイト・全列。 |
| 振り直し時の引き継ぎ、同一論理片の同期。 `superseded-order-carry-over.ts:206–321`、`sessaku-pieces/piece-sync.ts:32,67–85`。 | CsvDashboardRow と各引き継ぎ先の表で検知。旧・新の親、片、履歴、上書き、入荷、完了を対象にする。GlobalRowRank 単体は下記を参照。 |
| 旧順位の登録・自動登録・解除。 `production-schedule-auto-rank.service.ts:72,94`、`production-schedule-command.service.ts:492,500`、`order-assignment/order-assignment-release.repository.ts:101,154`。 | ボードが読むのは `source.ts:217–232` の OrderAssignment。旧新の siteKey / location の両方で元・実効列を対象にする。GlobalRowRank / GlobalRank / 一時順位は旧リーダーボード・納期管理側で、ボードの `readRanks` には入らない。 |
| D日程の取り込み・自動登録。 `d-schedule-minutes/apply-d-schedule-minutes.service.ts:124,185–200`、`d-schedule-minutes/auto-register-d-schedule-minutes.service.ts:174,194`。 | DScheduleMinutes / KindMembership から旧新製番の全対象列。自動登録と計時整列は State / Mount でも検知。 |
| SCAW 補足、手入力納期の設定・解除。 `order-supplement-sync.pipeline.ts:325,503,548,566`、`shared-schedule-fields.repository.ts:46–53`、`due-date-writeback.service.ts:83–91`、`due-management-command.service.ts:366–374`、`empty-row-note.ts:7`。 | OrderSupplement / RowNote を旧新の親から全サイトへ。製番納期の参照元も `grinding-planning-board-due-scope.service.ts:419–432` に従い SeibanDueDate / SeibanProcessingDueDate の旧新製番で拾う。 |
| 品番の表面処理区分。 `shared-schedule-fields.repository.ts:111–120` が設定・解除し、`grinding-planning-board-due-scope.service.ts:150,319` が納期適用対象を選ぶ。 | PartProcessingType の旧新品番に一致する行の列を全サイトで対象にする。 |
| ペア、同型機グループ、資源の所要時間と工程別内訳、資源能力と設定。 `pairs.ts:58–71`、`same-model-resource-groups.service.ts:121–156`、`grinding-planning-board-resource-minutes.service.ts:100–216`、`grinding-planning-board-resource-capacity.service.ts:54–62`。 | Pair はサイトの対象品番、SameModelResourceGroup / Member は旧新メンバー、Minutes / Capacity は旧新資源。工程別所要時間は参照元資源から実効列へも展開する。 |
| 区分・資源マスター・不足標準工数・製番機種名。 `production-schedule-settings.service.ts:79`、`apps/api/src/scripts/import-resource-groupcd.ts:92`、`missing-standard-hours-process.ts`、`seiban-machine-name-supplement-sync.pipeline.ts`。 | ResourceCategoryConfig は影響サイトの全列、ResourceMaster は資源CDと資源グループの変更、MissingStandardHoursProcess は旧新の `fkoteicd`、SeibanMachineNameSupplement は旧新製番の列を対象にする。 |

`read.ts:425–458` で後付けする置場・照合表示などの参照情報と、時計だけで変わる経過時間・表示期限は、保存する列の状態と別の表示更新とする。
列の版の対象外とする表示: 完了済みの行の完了時刻だけの変化(`Progress.updatedAt`)と、LSLH の★・送り先(状態メールのダッシュボード側)。保存の照合に使わないため。

入荷、取付、完了、特納期の DB 書き込みは上表どおり含める。実装時に上表へない読み取り依存を見つけたら、保存や棒の投影に使うか確認し、トリガーか除外理由とテストを同じ PR に入れる。
網羅の単位は `State.version` の有無より細かい。たとえばテスト加工の通常操作は State も進めるが、自動完了・計時や一部の並べ替えは TestBar の直接変更でも起きる。

## 推奨方式

| 観点 | DB トリガー | 全書き手が通る一つの関数 |
| --- | --- | --- |
| CSV の大量更新 | 文単位で変更集合を束ね、一つの文で同じ列を一度だけ増やせる。JOIN・ロックと既存の行単位 UPDATE のコストを計測する。 | 取り込み全体で一括更新しやすい。各チャンク、公開処理、片同期、直接 SQL に共通関数を通す設計変更が要る。 |
| Prisma migration | Prisma モデルで表を管理し、カスタム migration SQL に関数・トリガーを書く。既存の `apps/api/prisma/migrations/20261009120000_add_production_schedule_row_revision/migration.sql` に文単位の先例がある。 | 表だけなら通常の Prisma migration で済む。SQL・運用スクリプトも同じ関数を経由するには実行入口の制限が要る。 |
| テスト | 実 DB で migration と直接 SQL、FK の連動削除を試せる。Prisma のモックだけでは検証できない。 | TypeScript の単体テストを作りやすい。全入口が関数を通ることは実 DB と静的検査でも確認を要する。 |
| 上げ忘れ | 既存表の新しい書き手も自動で対象。新表を購読し忘れる余地は依存表の検査で塞ぐ。 | 書き手を追加するたびに共通関数の呼び出しが必要。Prisma を経ない引き継ぎや保守 SQL が迂回しうる。 |

DB トリガーを推す。対象 DB にコミットされた変更と版の更新が同じトランザクションになり、巻き戻しも一緒になる。
変更文が触れた行集合を読み、該当列だけを集合 SQL で更新する。投影や並びのハッシュを SQL に再実装する必要はない。

## Interfaces and Dependencies

`apps/api/prisma/schema.prisma` に `ProductionScheduleGrindingPlanningBoardLaneVersion` を追加する。
複合主キーは `(csvDashboardId, siteKey, resourceCd)`。資源CDは前後の空白を除き英字を大文字にする。空は API の既存キー `未設定`。
`siteKey` は認証済み端末から解決する（`apps/api/src/lib/location-scope-resolver.ts:103–113`）。
区分（研削・切削・全件）、日程の出どころ、納期モード、1台表示は同じ列の投影なのでキーから外す。
021+022 は表示上の束ね方で、保存は `021` と `022` を別キーとして必要な列を照合する。片の工程範囲も表示資源CDで扱う。

`version` は PostgreSQL `bigint NOT NULL DEFAULT 0` と非負制約。共有型では十進文字列で渡し、JavaScript の丸めを避ける。
同じ行は列が空になっても保持する。値は単調増加し、既存の State / 行 / 片 / テスト加工の版と独立する。
`packages/shared-types/src/common/production-schedule-grinding-planning-board.ts` に `laneVersions`（GET と保存後）、`expectedLaneVersions`（保存要求）、`previousLaneVersions`（保存直前）を追加する。
すべて正規化資源CDから版へのマップ。API は既存の `laneCategory` で表示・保存対象の区分を扱い、DB のキーには使わない。

A1 の migration で既存 `Site` と BoardState の siteKey、`source.ts:247–270` 相当の資源候補、CSV・上書き・片・テスト加工の資源と `未設定` を 0 で登録する。
変更済みの行には `ON CONFLICT DO NOTHING` で既存版を保持する。CSV 行や上書きの値を更新する移行は不要。
A3 完了後に現行候補でもう一度不足分を登録し、その時点から DB 版を公開できる。未公開の履歴をさかのぼって版に換算する必要はない。
新拠点や資源の未発行キーは初回の公開前に 0 で登録する。旧行が空になった場合は新規扱いに戻さない。

範囲更新との競合を防ぐため、新キーの一括登録と全サイト・全列の展開には短い DB 行ロックを使う。
A1 でダッシュボードごとに空文字キーを予約した行を作る。新キー登録はこの行の版を更新して排他を取る。登録は変更元の表や列のロックを持たない短い独立トランザクションにする。
COMMIT 時の flush は予約行をダッシュボード順に `FOR NO KEY UPDATE` で取得する。取得後に、ボード側の品目キーから最新の上書きと登録済み拠点を読み直し、文の時点で解決した列と合わせて対象を列挙する。
ボードの書き込みは Read Committed で行い、予約行の取得後は新しいスナップショットを使う。登録前のスナップショットを固定していた取引は、予約行が更新されていれば PostgreSQL の直列化エラーになる。
トリガーは発行済みの列を更新し、未発行キーの初期化は登録処理に寄せる。取得中に初登場する資源があれば初期化して読み直す。登録済みの通常 GET は版を読むだけで済む。

## Plan of Work

### A1 / A2 / A3　DB で版を更新する

A1 は BoardState・Override・TestBar・入荷・Mount・CompletionBlink・DueScope などのボード専用表を対象にする。
A2 は CSV の公開と行の存在、振り直し、完了、共通の納期・順位・D日程の元表。A3 は片・工程の連鎖、ペア、資源と品番設定への依存を加えて網羅確認を終える。
各 PR は migration を当て、該当する表への変更で版が進むことを確認する。A3 の確認が終わるまでは API が旧方式を提供する。

トリガーは `AFTER … FOR EACH STATEMENT` とし、更新の前後の行を集められる `REFERENCING OLD TABLE / NEW TABLE` を使う。
INSERT / UPDATE / DELETE は個別に登録する。文トリガーはドメイン列を比較して空更新と版・監査時刻だけの更新を除き、影響先を取引内のキューに積む。
COMMIT 時の遅延制約トリガーが予約行を取得し、重複を除いた列の行を主キー順にロックして `version = version + 1` にする。通常の保存では取引内の複数文が同じ列に影響しても一度だけ進める。
TRUNCATE は行集合が取れないので、対応を許す管理経路では登録済みの該当範囲を更新する。対象表の削除と FK の連動削除を回帰テストに入れる。

親行は `row:` の末尾を base64url から論理キーの JSON 配列へ戻す。既存の 4 要素 ID は製造オーダー番号を持たないので、同じ 4 要素に当たる候補を全て含める（`shared.ts:98–112`）。
片は PieceSet の論理キー（製番・品番・資源CD・工順・製造オーダー番号）に戻す。
`sourcePieceSetId` / `sourcePieceId` の後工程、`pieceops:` の工程範囲、Override の旧新資源CDを加える。
工程範囲は配置先と、所要時間を引く資源CDが異なる場合がある（`grinding-planning-board-projection.ts:511–538`）。参照元の時間設定が変われば、その工程範囲の配置先を進める。
納期・完了・CSV の変更は製番または論理注文単位で候補を広げ、勝者の入替・削除・引き継ぎで親が見つからない場合は該当サイトの全列を更新する。
共通データでは登録済みの全サイトを使う。旧新の実効先を安全に特定できない場合も狭く推測せず、適用範囲の全列を更新する。
この保守的な分岐の頻度は測る。CSV 各行を毎回全列更新する実装は、集合処理で対象を絞れるまで B1 に進めない。

### B1 / B2　API を二方式で提供する

B1 は最初に列の読み取りだけを追加する。`shared.ts` の `PlanningSnapshotPayload`、`read.ts` の構築と応答、`state.ts` の世代情報に DB 版を含める。世代はキャッシュの再利用可否を示す値。
`laneVersions` は前後の同一版集合を確認した投影と対で格納する。winner・詳細・進捗のキャッシュは既存の順位ボード世代を使う。品番別の処理種別は投影の世代に含め、Excel 納期と手動納期が競合する行は優先判定の時刻を直接読む。
比較は当該サイトの版集合を資源CD順で読み、元データ取得後、投影後、応答確定前に照合する。後から付ける手動入荷など版の対象項目も確認範囲に入れ、前後が異なる構築は破棄して回数を限って再取得する。
`payloadFormat` を更新し、再利用、作り置き、ページ継続のキーに版集合と既存の表示条件を反映する。前のページと現在の版が混ざるときは先頭から読む。
`scheduleSource` の `both` と絞り込みのどちらでも、編集可能なボードには全描画資源・空の移動先の版を付ける。個別製番の情報表示と負荷集計には列照合を要求しない。
B2 で区切り日の判定を `schedule-row-presence.service.ts` の一つの SQL 問い合わせにまとめ、読み・保存とも同じクライアント引数で呼ぶ。保存では既存どおり DB 内で集約し、ロック保持中に取り込み履歴を Node.js へ転送しない。
取得した区切り日は `buildScheduleRowPresenceCondition` へ渡し、`supersededAt` と winner の条件を読み・書きで確認する。日本時間の 0 時と受信メッセージ 4 件で確定する境界を固定する。
資源CDの SQL と TypeScript の正規化を `shared.ts:15` の空白集合と `grinding-planning-board-projection.ts:85–88` に合わせる。全角空白・タブ・大小文字・NULL の一致を試験する。

B2 は既存照合 API と列を動かす通常の `/overrides` に DB 版を追加する。
ボード内の `lane-versions.ts` に版の取得、初期登録、期待版の照合を置き、`write.ts` と `test-bars.ts` からトランザクションを渡す。
新方式の要求は、実データから求めた全対象列の `expectedLaneVersions` を必要とする。元列を要求欄から信用せず、永続化された親・片・上書きから求める。
照合範囲は操作が前提とする列。トリガーの範囲更新で他列も保守的に進む場合、操作と無関係な列の期待版までクライアントには要求しない。
対象列は版の条件を付けずに `SELECT … FOR NO KEY UPDATE` でロックし、取得した版を API で比較する。
版を進める責任はトリガーに置き、照合だけの操作や失敗で版を増やさない。
既存の片・State・元行のロック順を保ち、書く前に対象列を主キー順に照合する。後から対象列が増えた保存は中止して、同じ基準版からやり直す。
複数列のうち一つでも欠ける、または一致しなければ、2026-12-08 の決定に従い、動かした棒と置き先の前後の棒が基準から変わっていないかを確かめる。変わっていなければ最新の並びに当てて保存し、変わっていれば全体をロールバックして 409 を返す（判定の詳細は B2 で決める）。
現行の行版・上書き版・片セット版・テスト加工の版の検査は継続する。製番順・チェックや due-scope、片・完了など既存の専用照合がある操作も、その前提を維持した上でトリガーで列を進める。

409 は `STALE_PLANNING_BOARD_LANE` とし、`details.conflicts` に `siteKey, resourceCd, expectedVersion, actualVersion` を返す。欠けた期待版は `null`。
旧ルートでも比較したハッシュを同じ項目に入れ、方式を区別する。`apps/api/src/plugins/error-handler.ts:228–257` が同じ details を応答と構造化ログへ出す。
デッドロックや直列化失敗は既存の DB エラー経路で扱う。再試行できる場合も元の期待版は固定し、409 の版差は実際の読み取りで確認する。
成功応答の前後の版は対象列をロックしたトランザクション内で採る。コミット後の計時整列などの別変更は次の GET に現れる。保存後に別トランザクションの棒と版を組み合わせない。

`expectedLaneVersions` がある要求は DB 版、旧要求は既存のハッシュまたは `sourceRevision` 分岐を使う。
DB 版の検査失敗を旧方式へフォールバックさせない。新旧の期待マップを同時に送る要求は 400。
B4 の画面は B2 の書き込み対応を示す GET の `laneVersionWritesSupported: true` を確認してから新方式を使う。B1 の版フィールドだけでは切り替えない。

### B3 / B4　画面の復旧と切り替え

`usePlanningBoardWriteQueue.ts:159–211,291–341,450–486,570–585` の競合時の復旧を一つの処理に揃える。
成功した再取得を行・列・テスト加工・ボードの版ごと取り込み、オブジェクトや `snapshotId` が同じでも、必要な列を含む成功応答ならブロックを解く。
待ちの判定は `isError` や版欠落、タイムアウト、拠点変更にも終端を設ける。失敗時は一回の明示再取得で復旧可能にし、待機中の依存操作には既存のエラー表示を出して終了する。
再取得の結果は次の操作の基準にする。 `usePlanningBoardWriteQueue.ts:300–312` が保留操作の基準をまとめて進める処理をやめる。
分割・完了に依存する操作は、保存応答で基準からの更新前後を証明できない場合、重なる列・片だけを終了させる。関係のない列は元の版で照合を続ける。
先行する自端末の保存が返した `previousLaneVersions` が基準と一致する場合だけ、その保存に依存する後続へ `laneVersions` を渡す。行版も先行保存が実際に更新した行だけを引き継ぐ。

`usePlanningBoardPageGantt.ts:147–162,204–231` のテスト加工がある列の二段移動では、順位の保存が必要なことを操作に保持し、移動の成功応答を受けてから第2段を実行する。
第2段を登録できない、または失敗したときは「資源CDは変更済み、順番は未保存」と表示して読み直す。片方だけ成功した操作を全体成功として扱わない。
B4 で `usePlanningBoardPageGantt.ts`、`usePlanningBoardTestBars.ts`、`planningBoardEnteredOrderActions.ts` と `apps/web/src/api/hooks/production-schedule/grinding-planning-board.ts` を新項目へ移す。
フィルター変更時やオフライン復帰では、同じ拠点・条件の編集可能な GET がそろってから操作を有効にする。

### C　旧ハッシュ照合を取り除く

旧書き込みの方式別メトリクスを確認し、管理対象の全キオスクが新画面で、遅延更新・復帰端末を含む観測期間に旧方式がない状態で撤去する。
旧要求の形は再読み込みを案内するエラーに必要な範囲で識別し、旧要求を DB 版なしで保存する経路は設けない。
`planningLaneRevisions`、`savedPlanningLaneRevisions`、`assertLaneRevisions` とハッシュ項目・互換分岐を整理する。`planningBarResource` 等の現役のキー解決は参照先を保つ。
観測中に旧端末が戻れば B4 に留まる。必要なら C の前の API へ戻す。列の版データは保持する。

## PR の順番と本番データへの影響

| PR | 一つの目的 | 本番データへの影響と戻し方 |
| --- | --- | --- |
| A1 | DB 版テーブルとボード専用表の捕捉を追加 | 追加 migration あり。既存候補は 0。既存値の更新なし。旧 API へのアプリ切り戻しで互換維持。DB トリガー自体に問題があれば公開前に修正 migration。 |
| A2 | CSV・完了・納期・順位の共通データを捕捉 | 追加 migration あり。既存版を維持。取り込み測定に失敗したら DB 版の公開を保留し、旧 API のまま修正 migration を出す。 |
| A3 | 片・工程と設定の依存を捕捉し、網羅を固定 | 追加 migration あり。不足キーを 0 で補う。過大な範囲更新や漏れがあれば旧 API のまま修正 migration を出す。 |
| B1 | キャッシュを含む GET で DB 版を並行提供 | migration なし。未登録の新しい列だけ 0 を登録。応答を戻しても旧キオスクは保存可。 |
| B2 | DB 版の条件付き保存と 409 詳細を追加 | migration なし。旧 API 互換。新方式の画面公開前なら API を戻せる。公開後は先に画面の新方式を止める。 |
| B3 | 画面キューの待機・復旧と二段移動を修正 | migration・初期化なし。旧ハッシュでも動作。画面リリース単位で戻せる。 |
| B4 | 対応済み画面を DB 版へ移す | migration・初期化なし。旧画面は B2 の旧方式で保存可。画面を戻し B2 の二方式を維持できる。 |
| C | 旧ハッシュ照合の撤去 | migration・初期化なし。問題時は B4 時点の二方式 API を再配備できる。DB 版を維持する。 |

各 PR の Deploy impact に migration と初期値、対象テーブル、想定ロック、機能の停止点、対応する戻し先を書く。A1〜C の各段階は承認された範囲で独立してデプロイできる。
旧 API・新 API のサーバーが混在する切替では、新しい画面の配信を B2 の API 稼働確認より後にする。前の API に戻す場合も先に B4 を切り戻し、残存端末の照合方式を確認する。

## Concrete Steps / Validation and Acceptance

以下は実装時にリポジトリルートで行う。使い捨て PostgreSQL に `DATABASE_URL` と `TEST_DATABASE_URL` を向ける。DB テストが skip なら検証は未完了。

    pnpm --filter @raspi-system/api exec prisma migrate deploy
    pnpm --filter @raspi-system/api test src/services/production-schedule/__tests__/grinding-planning-board-lane-version.integration.test.ts
    pnpm --filter @raspi-system/api test src/routes/kiosk/production-schedule/__tests__/grinding-planning-board-write-contract.integration.test.ts
    pnpm --filter @raspi-system/web test src/features/kiosk/grindingPlanningBoard/usePlanningBoardWriteQueue.test.ts src/features/kiosk/grindingPlanningBoard/usePlanningBoardPageGantt.unitOrder.test.tsx

A1〜A3 の新規 DB テストは上記の `grinding-planning-board-lane-version.integration.test.ts` に置く。
独立した「投影・保存の依存表と除外理由」の一覧を持ち、`pg_trigger` / `pg_proc` から migration が作った有効なトリガー、イベント、旧新集合を照合する。
ボードの投影・保存に使う Prisma モデル参照と固定 raw SQL の表参照が一覧にあることを対象パスの CI で検査する。新しい表は捕捉か除外の判断が必要になる。
検査に含めるのは直接の呼び出しに加え、取り込み後の処理、スキャン、自動完了、片同期の依存先。リポジトリ外の保守 SQL でも対象テーブルを変えればトリガーが動く。
DB ケースは `.github/workflows/ci.yml` の Prisma migration と API worker DB を使う。Prisma のモック版テストで成功しても、実 DB ケースが通るまで A3 は完了扱いにしない。
書き込みの表が同じなら新入口にもトリガーが効く。上の書き手一覧は個別の実経路試験にし、前後で棒と版を読み、対象列の全加算、無関係な対照列、ロールバックを確かめる。
代表の書き手ごとにトリガーを一つ外した使い捨て DB でも試し、該当ケースが落ちることを確認する。Prisma を通さない直接 SQL と複数行の一文も通す。
旧新列、空列、新規サイト・資源の登録と共通書き込みの競合、跨ぎ移動、021+022、後工程、他製番、カスケード削除、行判定の境界を含める。

B1/B2 の API 試験で A/B 端末が同じ版を取得し、A が別列を保存した場合は B の保存が通り、同列の離れた位置を保存した場合は B が `rebased: true` で最新の並びに保存できることを確認する。保存直前と直後の版は応答とログを照合する。
A が B の置き先から前後の棒を移す、間に棒を入れる、前後の棒を完了する場合は B が 409 となり、列の版と棒の理由が応答とログに出ることを確認する。移動先で失敗した場合は元列も変化しない。取り込みによる全列の版更新と、日程絞り込みで隠れた棒が前後に挟まる場合も、前提がそろえば当て直せることを確認する。
二つの DB 接続で CSV と画面保存、逆向きの列移動、登録中の範囲更新を競合させ、片側がロールバックしても部分保存が出ないことを確認する。
読み取り途中の CSV 更新、作り置きの再利用、ページ継続、キャッシュに同一内容が返る場合も試す。旧画面のハッシュ専用要求と新画面の DB 要求は同じ DB で両方通す。

B3/B4 の画面試験は、再取得失敗・版欠落・同じ結果での再取得、二段目の失敗、別端末の変更を挟んだ分割・完了を含める。
確認操作では 021+022 と日程の出どころの絞り込みで棒を移し、意図した棒が保存されることと、409 の後に画面を読み直して再操作できることを確認する。
C では旧要求に再読み込み案内が出て DB が変わらず、新方式の 409 と成功の挙動が維持されることを確認する。

## Idempotence and Recovery

既存の取り込みを使った A2 前後の比較で、実データ相当の行数・資源数・サイト数で公開までの時間、トリガー時間、ロック待ち、ガント保存の 409 を測る。
文単位で同一列を束ねても既存の細かい UPDATE が多ければ遅くなる。受入値を超えた場合は、更新文の集約や安全に対象を狭められる索引を別 PR とし、DB 版を公開しない。
migration の既存候補の追加は繰り返せる。業務表の DDL ロック時間とバックフィル量を事前に確認し、時間超過なら取り込みを待たせ続けず migration を停止して再計画する。
DB 版を発行した後にトリガーや版の更新を止める必要がある場合は、先に新方式の受付を止めて旧方式へ切り戻す。
再開時は停止中の変更を包含するよう、全発行済み列を進めてから DB 版を再公開する。既発行の版番号を 0 に戻さない。
障害判断では、版不一致、版欠落、アプリの DB ロックエラーを分けて数える。機密情報や行内容は 409 ログに含めない。

## 確認したいこと

- C の撤去判断に使う無旧版の観測期間と、長期オフライン端末を誰が確認するか。少なくとも端末更新・強制再読込の完了を確認し、最大の復帰猶予を含む期間を取る。
- A2 の許容値となる CSV 公開時間とガント保存の待ち時間。現行値と台数を検証環境で測ってから、本番判定の基準を合意する。
- 置場・照合表示と時刻経過を保存対象から除外する境界について、現場で同時編集の対象にしたい項目があれば B1 前に確認する。

## Artifacts and Notes

期待する確認例。021 の版 12、022 の版 7 を取得後、他端末が 022 を版 8 に進める。
その後の 021 から 022 への移動は 409 となり、`conflicts` に `resourceCd: "022", expectedVersion: "7", actualVersion: "8"` が入る。021 の棒も版も変わらない。
同じ操作を再取得した内容から実行すると成功し、両列の保存前後の版が返る。
