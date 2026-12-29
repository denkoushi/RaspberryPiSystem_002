# KB-440: Sessaku piece quantity, operation completion and parent audit

- Status: active
- Date: 2026-11-09
- Scope: API sessaku pieces and parent completion commands; local implementation only

## Symptoms And Root Cause

Quantity growth used the final unfinished piece even for unit-split lots. Operation
replacement removed obsolete evidence without aggregating remaining operations.
Parent completion updated pieces without passing through the piece audit writer.

## Fix

- For existing all-one pieces on an enabled effective resource, append units up to
  50 pieces. Put overflow on the final unprotected unfinished piece. Keep the
  existing decrease and non-unit policies. Import callers resolve effective
  resources and stored flags from boards displaying the lot inside the transaction.
- When all 50 pieces are protected, preserve evidence and report
  `INVALID_PLANNED_QUANTITY` rather than create piece 51 or change recorded work.
- Enforce this cap regardless of unit splitting or piece quantities; growth uses each site's parent resource override (or the set resource), ignoring piece overrides.
- Complete unfinished pieces with a nonempty retained operation set whose evidence
  is complete. Use existing quantity/progress synchronization to publish parent
  completion and downstream arrival. Later pieces retain independent completion.
  Empty definitions preserve completion; added operations fill completed pieces.
- Audit parent completion/cancellation after commit with before/after piece and
  operation snapshots and versions. Reuse the existing best-effort audit writer.

## Automatic Unit Split Runs In The Background (2026-11-11)

- Symptom: after PR #2682 the automatic unit split never split a production lot.
  Each lot rewrites ranks for every lane and site (estimated ~5.6 s on Pi5, not
  measured), but the per-lot budget was 3 s, and the split only ran while a
  planning board page polled `POST .../pieces/auto-unit-split`.
- The split is a first-time-only process. It now runs as the post-listen scheduler
  `sessaku-auto-unit-split` (leader only, gated by `SESSAKU_PIECES_CREATE_ENABLED=true`).
  It starts 30 s after start-up, repeats every 1 s while `hasMore`, and every 60 s when idle or after an error.
  A round that reports `hasMore` but splits nothing waits 2 s, then twice as long each time, up to
  60 s. This covers fast lot failures (P2034, SOURCE_ITEM_MISSING, PIECE_REFERENCED), a budget hit
  before any lot is chosen, and lots that keep exceeding the budget. One split returns it to 1 s.
  Wakes from old pages do not shorten this delay.
- Pacing (2026-11-11, after the Pi5 deploy): each lot rewrote 12k-19k rows and the 1 s interval kept
  docker-db-1 busy (lock held 141 s in 6 min, CPU up to 228%). A round that split a lot and still has
  more now waits 3 times its own duration (up to 5 min), so the job holds the DB at most about a quarter
  of the time. Wakes are ignored during this wait. Log event: `sessaku_piece.auto_unit_split_background_pacing`.
  The existing xact advisory lock still prevents a double run, and progress is
  re-derived from the DB after a restart or blue/green switch.
- The background job splits one lot per transaction, so every lot gets the full
  budget and a flush or commit failure is attributed to that lot. Per-lot budget
  is 20 s (runner timeout 27 s); the #2733 extended retry was removed. Retry delays are kept in memory only:
  - A lot that yields to a human save is deferred for 30 s, doubling up to 5 min.
  - A lot that exceeds the budget or fails is deferred for 3 min.
  - The lots behind a deferred lot keep progressing.
- Scoped sweeps (2026-12-29): one changed seiban used to re-check every registered seiban at every site
  (21 s on Pi5 at 06:15, while the board list waited 11 s). After a full sweep that found nothing, the next sweeps check only
  the seibans recorded in `ProductionSchedulePlanningSourceChange` since the snapshot taken before that sweep.
  - Still a full sweep: after start-up, on a registration, setting or day change, while deferred or rejected lots remain,
    when the change records cannot tell (including more than 400 seibans), and once an hour.
  - `auto_unit_split_background` logs `sweep` and `fullReason`. Hourly sweeps also log `missedSplitCount`: lots the scoped
    sweeps should have found (0 is expected, null is unknown). `sessaku_piece.auto_unit_split_missed` names their seibans.
    A change saved while the hourly sweep checks that site can also be counted, so compare the time with the audit log.
  - Later-process sets link only within one seiban today. If another seiban is ever linked, two changes wait for the hourly
    sweep: removing the link, and any change while that other seiban is not registered at any site.
- `mergeSessakuPieces` sets `ProductionScheduleSessakuPieceSet.autoUnitSplitHeldAt`
  for both partial and full merges. Candidate SQL, the TS predicate and the
  automatic path of `splitSessakuPieces` skip held sets, so human merges are never
  split again automatically. Manual split is unchanged and keeps the marker.
  `ProductionScheduleSessakuPieceHistory` is not used as the marker: #2727 removed
  that gate on purpose, and the table also holds keys from manual sets made before the feature existed.
- The POST route now only wakes the scheduler and returns `hasMore: false`, so
  pages that are already open stop polling after one response. The board shows
  background splits on its next refetch (up to 5 min) or on reload.
- Log events to watch: `sessaku_piece.auto_unit_split_background`,
  `sessaku_piece.auto_unit_split_background_error`, `sessaku_piece.auto_unit_split_deferred`,
  `sessaku_piece.auto_unit_split_background_backoff` (`retryAfterMs`),
  `sessaku_piece.auto_unit_split_background_pacing` (`retryAfterMs`),
  and `sessaku_piece.auto_unit_split_call` (`totalMs`, `lockHeldMs`, `yieldReason`, `errorCode`).
- 2026-12-04: Adding BA1S9310 and BA1S9318 (20 lots) in the left pane took 10.5 min to split fully.
  - On Pi5, one lot takes 7-10 s (all audit rows 11/28-12/04). The same lot takes 0.3-0.5 s on a Mac with the production-scale fixture.
  - The timed stages covered under 1 s of it.
  - The save-time split (#3272, 8 s budget) never fit one lot. It returned after 6.5 s with nothing split.
  - The 120 s priority window expired by wall clock. The rest went back to the paced sweep (about 30 s between lots).
- Fix:
  - Saves now only queue a priority round and return at once.
  - Priority is extended whenever a lot commits or a new seiban is added, and it ends after 120 s without progress.
  - Priority runs without pacing for at most 10 min (`PRIORITY_MAX_MS`). After that the paced sweep takes over.
  - The board re-reads 15, 40, 70, 110, 160 and 220 s after the last seiban save (`usePlanningBoardSplitRefresh`).
  - The audit `timing` now records the previously untimed reads: `pieceSetReadMs`, `laterReadMs`, `winnerReadMs`, `rowDetailsMs`, `laterAuditMs`, `progressMs`, `resourceConfigMs`, `batchProjectionCopyMs`, `dbAwaitMs` and `lockRetryCount`.
  - Read these on the next production split to find the per-lot cost.

## Planning Board Override Lost Updates (2026-11-11)

- Cause: lane rewrites (automatic/manual split, merge, quantity removal) run at
  ReadCommitted, read every override in the resource lane, and later upsert the
  whole lane with those read values. Piece-free item saves and due-scope saves did
  not take the site's board state lock, so a save committed in between was
  overwritten (due date, pin, special due, resource reverted).
- Fix: item/rank saves and due-scope writes always take `lockState` for their site
  before reading overrides (order: logical → state → parent row). Due-scope writes
  ensure the state row exists before the transaction. Arrival writers keep their
  conditional lock because they write separate tables.
- `lockState` converts a raw `40001` (P2010) to 409 `STALE_PLANNING_BOARD`. A
  RepeatableRead/Serializable save that waited behind a committed lane rewrite
  otherwise returned 500. Users now see "reload" instead of a silent revert.
- Evidence (local Postgres): `preserves a piece-free sibling save across a
  ReadCommitted split lane rewrite` fails without the fix ("successful sibling save
  must survive the split lane flush", value lost) and passes with it (409, values
  unchanged). The resource-reorder case only proves serialization; its RR rewrite
  already returned 409 before the fix.
- The tombstone due-scope test now expects the state lock (still no `sessaku`
  logical lock). `keeps an override on a same-logical-key winner…` in the board
  integration suite also fails on unchanged HEAD and is unrelated.

## FHINCD Investigation

Resource-part minute writes use `z.string().trim()`, and piece operation lookups
and definition reconciliation also use `trim()` and exact matching. These rules
agree. Neither side performs NFKC normalization or case folding. No change to the
resource-minutes/capacity files is required for this mismatch investigation.

## Validation

Unit tests cover unit growth, 50-piece overflow, protected evidence, independent
later links, operation removal/addition/empty definitions and parent audit failure.
DB cases are added to `sessaku-pieces.integration.test.ts` for user execution;
no DB connection or `.env` read is part of this local validation.

## References

- [Quantity planning](../../apps/api/src/services/production-schedule/sessaku-pieces/piece-quantity.ts)
- [Operation reconciliation](../../apps/api/src/services/production-schedule/sessaku-pieces/piece-operation-definitions.ts)
- [Parent commands](../../apps/api/src/services/production-schedule/production-schedule-command.service.ts)

## テスト加工の棒

- 2026-11-17: 差し込みダイアログの「部品」で、選択機械の在庫品名を選べる。先頭の「テストN」は従来どおりで、機械切替時は先頭へ戻す。
- `partName` は nullable な VARCHAR(200)。作成時に trim し空は null とし、表示名は部品名、未選択なら「テストN」。候補 GET は `test-bars/part-candidates?resourceCd=...` で、既存クライアント認証と資源マスター・カテゴリ検査を通し、生産日程 CSV の `FSEIBAN = '********'` と `FSIGENCD` から空を除く重複なしの `FHINMEI` を取得する。
- テスト加工はサイト別の独立表で管理し、公開IDは `test:<UUID>`。削除は論理削除で連番を再利用しない。
- 独自割当の資源内順位は通常棒と共有し、分割・まとめ・自動1台ずつ分割でも相対位置を維持する。
- 自動並べ替え・納期順はテスト棒のスロットを固定し、テスト棒の後は同品番でも段取りを付け直す。
- 完了・削除済みを除く時間を両時間ソースの合計と負荷へ加算する。変更はボード版を上げてキャッシュを更新する。
- 元割当は通常棒の既存順を保ち、テスト棒を保存順位に表示・集計する。編集は独自割当で行う。
- 対象検証: `grinding-planning-board.integration.test.ts`、`planning-board-test-bar-lanes.test.ts`、`PlanningBoardTestBars.test.tsx`。
- フォロー修正: テスト棒を含むレーンの保存前スナップショット・入荷フィルター中のundo・自動提案の現在順が
  `alternateRank` だけで並び、帯ごとの順位が混ざって `SPECIAL_DUE_ORDER_BAND_MISMATCH` になっていた。
  表示と共通の「特別納期の期限帯→帯内順位」で揃え、テスト棒は帯なしとして同じ帯へのドラッグだけを許可する。
- 自動提案の保存は `preview.sourceRevision` を優先し、提案後の別端末更新を競合として扱う。
  提案中はテスト棒の変更操作も無効になる。提案以外の保存はキューの最新リビジョンを使う。

## 1台の棒を工程で分ける (2026-11-12)

- 1台の棒の「数量」窓で「工程の数」(1〜6)と各工程の1台の時間を入れ、「{n}工程にする」で分ける。品番の値が未登録でも使える。
- API `POST .../pieces/ops/configure` は、その機械×品番の品番の値を1件だけ保存(既存は置き換え)し、同じロットの数量1・未完了の片すべての分け目を `fromOpNo` = 2..n にそろえる。品番の値の保存と分割は1トランザクションで、片セットの version と品番の値の期待値で衝突を検出する。
- 初期値は、未登録なら2工程で元の1台の時間を均等割り(0.5 丸め)、登録済みなら登録値。空欄は残り時間の均等割りで保存する。
- 段取りは窓に出さない。既存登録があれば工程番号で引き継ぎ、未登録なら1工程目に今の段取りを入れる。2台目以降の段取りは従来どおり先頭の台だけ。
- 分けるのは押したロットだけ: 同じロットの数量1・未完了で、先頭の棒が押した棒と同じ機械にある片と、押した片そのもの。先頭の棒を別の機械へ移した片は触らない(後ろの工程の棒だけがこの機械にあっても触らない)。工程完了記録は残る工程番号で引き継ぐ。完了済みの片で消える分け目は外す。
- 工程を減らすと、消える工程は直前の残る工程にまとまる。まとまる工程に未完了が1つでもあれば、残る工程の完了の印を外し、片は未完了のまま棒を残す。全部の工程が完了していた片だけが完了になる(品番の値の画面で工程を減らしたときも同じ)。完了済みの片は完了のまま。押した片が完了済みなら 409 `COMPLETED_PIECE`、1台分割が無効な機械で分け目の無い片は 409 `PIECE_NOT_UNIT`(✂ と同じ条件)。完了済みの片と1台分割が無効な機械の棒の窓には工程の数の欄と「{n}工程にする」を出さない。
- 時間は別ロットにも出る: 品番の値は機械×品番の標準の時間。窓からでも「品番の値」の画面からでも、値を保存するとその機械は同じトランザクションで「品番の値を使う」設定になる(既に設定済みなら何もしない、値を消しても設定は残す)。入れた時間がそのまま棒の長さになる。同じ機械・同じ品番の別ロットの棒は分け目を作らず1本のままで、長さは各工程の合計になる。機械の設定を手で切る操作は残し、切ったあとに値を保存すればまた入る。
- 先頭の棒と機械が違う後ろの工程の棒の窓では、工程の数と時間の欄と「{n}工程にする」を出さず「まとめる」「全部まとめる」だけを出す。API もこの場合は 409。工程の数を変えるときは元の機械に残っている先頭の棒から操作する。
- 窓の操作で版が古いと 409 になり、ほかの片の操作と同じ「表示中のデータが更新されています。最新状態を取得してください。」を出してボードと品番の値を読み直す。
- 工程番号は残す既存番号を引き継ぎ、新しい工程はそれより大きい番号にする(20 を超えると 409 `OPERATION_NUMBER_LIMIT`)。工程を減らして消える番号を対象外の片の分け目が使っていれば 409 `OPERATION_SPLIT_IN_USE`(先にそのロットをまとめる)。
- `POST .../pieces/ops/clear` は「まとめる」(scope=piece: その片の分け目を全部消す)と「全部まとめる」(scope=set: 未完了の全片)。✂ で入れた分け目も含めて消し、一部だけ残すことはしない。工程完了記録があっても実行でき、記録と品番の値の登録は残る。
- ガントでは同じ台の工程の棒をすき間なしで並べ、台の間を約8px空け、台ごとに途切れる製番色の下線を引く。後の工程ほど白を22%ずつ混ぜる(上限66%)。棒の中に番号は出さない。同じ片の工程が続くときは各工程の段取りを数え、それ以外は直前と同じ品番なら段取りを省く従来の規則のまま。この規則は通常ガント・「今日から」・負荷の振り分けで共通。
- 対象検証: `piece-op-splits.service.test.ts`、`PlanningBoardUnitOpEditor.test.tsx`、`planningBoardGanttLayout.test.ts`、`PlanningBoardGanttView.test.tsx`。

## 行の詳細の読み込みを1回にまとめる (2026-12-06)

- 症状: 手動の分割 3.0秒・まとめ 5.1秒・工程構成 7.2秒・工程解除 5.0秒。監査の `timing.sourceDetailsMs` が 1.3〜2.5秒で最大(`sourceRowCount` 5000〜8700)。
- 原因: `readRowDetails`(`grinding-planning-board/source.ts`)が900件ずつに分け、1件ごとに Prisma の関連取得と納期 SQL で `CsvDashboardRow` を2回引いていた。本番 Pi5 で全拠点の登録製番 14,412行が 3.3〜4.2秒。チャンクの回数がそのまま時間になる(900行 約0.1秒/回)。
- 対応: 納期 SQL に `updatedAt` を足して元行は1回だけ引き、メモ・数量補完・進捗・外部完了はそれぞれの表を `= ANY($1::text[])` で1回ずつ引いて組み立てる。戻り値は同じ。
- 証拠: 本番の稼働中 API コンテナで旧関数と新しい形を全14,412行で突き合わせ、差分0件。0.7〜0.9秒(トランザクション内 0.9秒)。1・50・900行でも一致。
- 使う所: 手動の分割・まとめ・工程操作、1台の自動分割、後工程、保存(`write.ts`)、完了(`completion.ts`)。

## 保存後のボード作り直しの元データ読み込みを軽くする (2026-12-06)

- 症状: 保存や操作のあとのボード作り直しで `readPlanningSource`(`grinding-planning-board/planning-source.ts`)が、完了操作などで leaderboard の世代が変わった直後は 1.7〜2.9秒、世代が同じときも 0.5〜0.6秒かかる。
- 原因: 進捗の分母用に登録製番の全工程行(約6,000〜7,000行)を、使わない納期・数量などの詳細込みで読み直していた(約1秒)。表示用と進捗用の行選択を別々に2回引き、互いに依存しない読み込みも直列に待っていた。
- 対応: 行選択を1回にして表示用(資源区分に入る行)の印を同じ問い合わせで付ける。進捗用は行ID・製番・ProductNo・FHINCD・資源CD・完了だけを読む軽い問い合わせにして、世代トークンで同じように無効になる専用キャッシュに置く。依存しない読み込みは2〜3本ずつ並べる。世代の確認(409 の判定)は変えない。
- 証拠: 本番の稼働中 API コンテナで旧関数と新関数を、第2工場 cutting・第1工場 grinding・第2工場 all で突き合わせ、表示行・行データ・詳細・進捗・片の出力が一致。冷えた時 cutting 2.9→1.9秒、grinding 1.7→1.0秒。温まった時 0.57→0.39秒、0.53→0.47秒。
- 残り: 冷えた時の winner の読み込み(約0.6秒)、generation の確認(各約0.18秒)、pieceSets(約0.1〜0.2秒)。

## 保存中もボードを止めない画面と、反映後の実測 (2026-12-06〜08)

- 画面(#3337、12/06 21:17 JST 反映): 片の分割・まとめ・完了・取り付け・工程編集を親ごとの書き込み待ち行列に通し、応答の片で先に描く。ほかの行は保存を待たずに触れる。完了・分割・まとめの直後は、その加工機の並べ替えを読み直しで列の版を取り直すまで待たせる。全部まとめの空応答でもロットを消さない。
- 監査ログ `timing.totalMs`(#3333・#3334・#3337 の前後。前 = 11/22〜12/06 夕、後 = 12/06 21:20〜12/08 午前):
  - 1台の自動分割(`auto_unit_split_lot`): p50 8329→3623ms、p90 10261→4962ms(n 34→10)。
  - 完了(`complete`): p50 809→479ms、p90 1187→1088ms(n 35→7)。
  - 手動の分割・まとめ・工程構成・工程解除: 反映後の実行が0件で比べられない。
- 409: 片操作の 409 は反映後0件。12/07 9〜12時 JST に研削メイン端末で `resource-move`/`resource-order` が 14回 `STALE_PLANNING_BOARD_LANE` になったが、原因は #3294 の列の照合が振り直しで古くなった行を数えていたこと(#3361 で修正、12/07 12:26 JST マージ)。12/07 12時以降と 12/08 は同じ操作がすべて 200。
- 保存→同じ端末のボード読み直し完了(Caddy、同じ端末で15秒以内): p50 12/03 2.71s・12/04 3.51s → 12/07 3.45s・12/08 4.22s。読み直しの GET 本体は p50 1.5〜1.8s → 2.1s で、短くなっていない。同じ期間に列の版の表とトリガー(#3365・#3373・#3374)、作り置きの鍵の変更(#3362)が入っており、どれが効いたかは分けて測れていない。画面は読み直しの間も止まらないので、待ちとしては見えにくくなった。
- pg_stat_statements(12/08 10:40 JST リセット後、CSV 取り込みと重なった時間帯): 片セットの親を引く `WITH parents AS (... "ProductionScheduleSessakuPieceSet" ...)` が平均 2.3秒 × 49回で合計1位。
- 残り: 保存後のボード読み直し(約2秒)、片セットの親の読み込み、冷えた時の winner の読み込み(約0.6秒)・generation の確認(各約0.18秒)、工程構成の upsert(約2,000件)。
