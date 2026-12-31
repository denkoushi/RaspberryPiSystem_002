# 仙台の製番ボードを端末内で動かし、復帰後に差分を同期する（案 A）


## Purpose / Big Picture


三島からすぐに保守に行けない仙台工場の SSD 搭載端末 `raspi4-sendai-01` で、Wi-Fi が切れたまま端末やブラウザを再起動しても、最後に保存した製番ボードを開けるようにする。普段からガント（工程を時間軸に並べる画面）の並べ替えなどを端末で受け付け、変更した操作だけをサーバーへ送る。復帰後に三島と仙台の同じ対象への変更がぶつかったら、後から操作した方を残し、人の操作を待たずに処理を終える。

この文書は `.agent/PLANS.md` に従い、進捗、発見、判断、結果を各段階で更新する。PR は個別にレビューして取り込む変更単位を指す。今回の実施範囲は計画作成と PR 1 のローカル実装・指定検証までである。

## 2方式の共存で守る条件

製番ボードを読む端末には、通常の端末と、端末設定の「圏外表示」（`planningBoardOfflineEnabled`）や「ローカル運用」（`localOperationEnabled`）を有効にした端末がある。同じ API を別々のコードで読むため、片方だけで確かめた変更はもう片方を壊しうる。画面、API、共有型のどれを変えるときも、次を両方式で成り立たせる。

- 読む側は2か所ある。通常の端末は `useKioskGrindingPlanningBoardProgressive`（届いたページから順に出す）、圏外表示とローカル運用の端末は `useOfflineBoard` と `PlanningBoardPageCache`（全ページがそろってから出す）。ページの分け方、読む順番、並行読み込みを変えるときは両方を直す。
- 1回の一覧の全ページで `snapshotId`、`sourceRevision`、`siteKey`、`category`、`view` が一致し、`itemId` が重複しない。途中で元データが変わっても、違う版のページを混ぜない。サーバーは、読み始めた版を最後まで返すか、409 `STALE_PLANNING_BOARD_SNAPSHOT` を返して端末に最初のページから読み直させる。どちらでも、端末は遅くとも次の定期読み直し（5分）で新しい内容へ追いつく。
- ローカル運用の端末は、変わっていないページを 304 で受け取る。ETag と `X-Planning-Board-Snapshot-Id` の意味を変えない。
- 圏外表示とローカル運用の端末の制限時間は1リクエスト15秒で、超えると圏外と判定される。1ページを重くする変更はこの範囲に収める。ただし、開く・工程を替える・定期の読み直しで出す `changes` は、版の無い最初の1回が重いので60秒(保存の後の読み直しは `lossAfterMs`、圏外から戻ったときの全体の読み直しは `refreshTimeoutMs` で打ち切る)。サーバーは端末が打ち切った後も計算を続けるので、選んだ工程がまだ出ていないときのやり直しは5・10・20・30秒と間をあけ、盤面のほかの読み直しが終わるまで待つ。
- 送信待ち（Outbox）と操作 ID の経路は `localOperationEnabled === true` の端末だけが使う。通常の端末の書き込み経路は変えない。

`e2e/planning-board-local-first.spec.ts` が、実際の API に両方式の端末を1台ずつつないで確かめる。CI は、画面、生産日程の API、製番ボードの共有型のどれかが変わった PR でこれを流す（`scripts/ci/classify_changes.py`）。条件を増やしたら、この一覧と試験の両方に足す。

## Progress

- [x] PR 5C の設定版・操作台帳・保存・投影・再送を実装。加工時間は編集開始時の設定版で更新・削除を照合し、版のない旧 Outbox にも対応した。
- [ ] PR 5C の分離 PostgreSQL 検証は `planning-board-pieces-minutes-ledger.integration.test.ts` と `grinding-planning-board-lane-version.integration.test.ts` で行う。未統合・未配備。


- [x] (2026-12-21 05:24Z) 指定の作業ツリーに既存差分がないことを確認し、起動経路と保存境界を調査資料に照合した。
- [x] (2026-12-21 05:26Z) PR 1 の端末照合、入口の転送、登録と画面を含むテストを実装し、3 ファイル 57 件が合格した。
- [x] (2026-12-21 05:27Z) Web 単体の型検査が成功した。
- [ ] PR 1 の準備済み端末でブラウザ・端末の圏外再起動を確認する。
- [x] (2026-12-21 07:12Z) PR 2 の順位系4経路に操作台帳と競合分類を追加した。実 PostgreSQL での並行送信・ロールバック・テスト加工レーンを含む関連5ファイル255件が合格した。レビュー修正後、実 PostgreSQL を含む対象3ファイル205件と API 型検査（`tsc --noEmit -p tsconfig.build.json`）が合格した。
- [x] (2026-12-21 09:55Z) PR 3 の順位系4操作の端末保存・投影・再送・保留通知と台帳整理を実装した。共有パッケージのビルド、API と Web の型検査、Web 対象14ファイル146件、API 対象4ファイル20件が合格した。専用 PostgreSQL 接続が必要な10件はスキップした。
- [ ] PR 3 の実機で圏外再起動、複数タブからの復帰、別端末変更時の保留を確認する。
- [x] (2026-12-21 13:00Z) PR 4 のローカル実装で、資源移動・取付・投入・製番・到着・計時・通常行完了と戻しを Outbox と操作台帳に接続し、独立二重レビュー（Fable + Codex）の指摘を反映した。Web 対象 4 ファイル 54 件と分離した PostgreSQL での API 対象 3 ファイル 22 件がスキップなしで成功した。
- [x] (2026-12-21) PR 4 のローカル実装完了を受け、PR 5A で範囲納期・テスト加工 7 経路・ペア登録と解除を台帳と Outbox に接続し、仮 ID の永続対応表を追加した。
- [x] PR 5B の片 8 経路・加工時間保存をローカル実装。操作台帳、端末別 Outbox、完了・加工時間の投影、依存操作の保留を追加。未統合・未配備。
- [x] (2026-12-22) PR 5C で設定版・時間参照元・容量・同型機を追加し、設定の保存も同じ規則で自動解決するようにした。
- [x] (2026-12-22) PR 6 のうち競合の自動解決を、反映済みの操作（PR 3〜5B）について実装した。利用者の判断で比較・選択の画面は作らず、PR 5C より先に出す。
- [x] (2026-12-22) 製番チェック・製番順・交互順を、画面の一覧ではなく動かした品目だけの変更として保存・再送するようにした。描き直す前の連打は直前に受け付けた状態から続け、別の端末が後から外して戻した製番には古い操作を適用しない。
- [x] (2026-12-22) PR 6 の仙台・三島 2 台を想定した総合試験 `e2e/planning-board-local-first.spec.ts` を作り、3件とも合格した。試験で見つかった、ローカル運用の端末でも圏外で押せなかった操作を直した。
- [ ] integrationPending。各 PR または代替変更、必須 CI（自動検査）、main への取り込みと取り込み後の検証、作業ツリー整理、本番反映の証跡は未取得。

## Surprises & Discoveries

- （2026-12-22）2台の総合試験で、ローカル運用の端末でも圏外で押せない操作が残っていた（完了、棚からの配置、順番の入れ替え、表示の切り替えなど）。部品が `frozen`（表示の固定）だけを見て止めていたためである。書き込みを止めるかどうかは `isPlanningBoardWriteBlocked(frozen, gate)` か `gate.attemptLocal()` で決め、`frozen` は表示と再取得の抑制だけに使う。圏外の黄色い帯は左右の引き出しの閉じるボタンも覆っていたので、帯が出ている間は引き出しをその下から始める。
- （2026-12-22）仙台の端末で電源断の後、控えの保存が毎回失敗した。Chromium は大きな値を別ファイルに置き、電源断でその1つが壊れると、読んだときに `UnknownError`（途中で切れた）か `NotReadableError`（消えた）になる。エラーを `preventDefault` しても、同じ取引の書き込みはすべて取り消される（Chromium 156 で実測）。控えの中身は書き込みの取引の中で読まず、専用の取引で読む `readStored` で先に確かめる（`idb` は `done` も失敗させるので、受け止めないと別の異常記録が送られる）。Outbox の書き込みは `durability: 'strict'` とし、約15秒の間に5回続けて読めないときだけ、記録を送って空から始める。端末に残っていた未送信の操作は戻せない。
- PR 4 では取付だけの変更が従来のレーン照合対象から外れ、計時補正の例外も従来は警告で終了することを確認した。操作 ID 付きの変更では取付も照合し、期待状態付き完了の補正失敗は再送できるよう全体を取り消す。

- Observation: ローカル運用の解除時は表示用 IndexedDB がデータベースごと削除される。また、圏外の frozen は再取得の抑制にも使われる。
  Evidence: `usePlanningBoardOfflineConfig.ts` の `clearPlanningBoardLocalSnapshots()` と `planningBoardOfflineQueries.ts` の再取得条件を確認した。操作と復旧基準は別 DB に保存し、対象端末の編集表示だけを固定から外した。

- Observation: 順位更新でテスト加工が見つかった場合は、通常レーンのロックを解放してから別のトランザクションで保存する。
  Evidence: `write.ts` の判定結果が null の場合は記録せず、`test-bars.ts` の `reorderPlanningTestBarLane` で同じ操作 ID を再度ロックして保存する。


- Observation: `apps/web/public/kiosk-offline-sw.js` の `boardAsset()` は要求元の画面 URL も調べるため、入口 `/kiosk` で HTML だけを返すとボード専用の JavaScript や CSS を読めない。また `apps/web/src/features/kiosk/useKioskDeployment.tsx` も、保守状態が不明なときの表示例外をボード直 URL とローカル運用端末に限っている。
  Evidence: `apps/web/public/kiosk-offline-sw.js` の `boardAsset()` は `isPlanningBoardPath(url.pathname)` を要求し、`apps/web/src/features/kiosk/useKioskDeployment.tsx` の `boardShellWithoutStatus` は `isPlanningBoardPath(pathname) && isKioskLocalOperationTerminal()` を要求する。`kioskOfflineServiceWorker.test.ts` の `serves assets only to same-origin board clients` と `KioskLayout.offline-planning-board.test.tsx` の `fails closed on /kiosk/production-schedule` がこの境界を固定している。
- Observation: 現在の `apps/web/src/features/kiosk/grindingPlanningBoard/usePlanningBoardWriteQueue.ts` は保存処理を関数としてメモリに持つため画面を閉じると消え、保存済みの `hasUnconfirmedWrites` からは操作内容を復元できない。さらに圏外表示は固定されるため、書き込み許可だけを変更しても編集は見えない。
  Evidence: `usePlanningBoardWriteQueue.ts` の `PlanningBoardWrite` 型は `apply`・`save`・`onSaved` などの関数を保持し、アンマウント時に `discard()` される。`planningBoardOfflineContext.tsx` の `frozenDisplay` と `useFrozenValue()` が圏外時の画面表示を固定している。

## Decision Log

- Decision: 2026-12-22 Codex — PR 5C は拠点・設定種別ごとに版を持つ。台帳、必要な共通ロック、設定版の種別昇順、片の順に取得する。管理画面も同じ版を進め、暗黙の独自時間化は新規行ができた場合だけ一度進める。同型機の再編は再計算済み加工時間の応答を待ち、先行操作の更新前の版と一致する未送信要求だけを進める。品番値の食い違いは、変更時刻が最も新しい機械の値を自動で採用する。時刻の記録が無いか同時刻なら、機械コードが最小の機械の値を採用する。

- Decision: 2026-12-22 利用者了承。接続順にかかわらず操作時刻が後の変更を残す。動かした品目だけを現在の並びに入れ直す。実行できない操作は取りやめ、後続も自動処理して帯を消す。時刻が不確かな競合は現在のボードを残す。ただし、その対象を最後に変えたのが同じ端末なら、操作は端末で行った順に送られるため、時刻が不確かでも続く操作を採用する。採用されなかった変更は確認なしで消えるが、判断の記録は残す。

- Decision: 2026-12-30 — 圏外のまま開いた画面の操作は、圏内に戻る前に画面を開き直すと操作時刻を失っていた。経過時間の時計（`performance.now()`）が画面ごとに切れるためで、後の変更が消える、別の端末が取り消した「着」が戻る、の両方を検証場で再現した。開き直しをまたいだ操作は、保存済みの `createdAt`（端末の時計）とサーバー時刻の差から操作時刻を求める。端末の時計とサーバーの差が1分を超えるとき、または `createdAt` が今より先のときは、操作時刻は求めない（競合すれば現在のボードを残し、競合しなければ届いた時刻の操作として保存する。変更前と同じ）。同じ画面の中の操作は今までどおり経過時間で求める。残る制約: 操作した時に端末の時計がずれていて、つながるまでに直った場合は、ずれた時刻のまま比べる。

- Decision: 2026-12-22 Codex — PR 5B は IndexedDB v1 の端末レコードに確定加工時間を保存する。片の構造や工程集合が変わる場合は確定応答を待ち、配列順から ID を推定しない。時間だけの変更は確定した工程 ID と時間で後続の期待値を進める。
  片と汎用操作の双方向連鎖は previousItemRevisions または送信時の期待値と一致する行に限る。全片結合は parentItem に置換し、加工時間が未確定の同一品番の片操作は保留する。

- Decision: PR 5 を 5A・5B・5C に分割し、5A は端末別レコードで仮 ID の確定と未送信の依存操作の更新を同時に保存する。
  Rationale: 仮 ID、片の構造、設定版は復旧単位が異なる。送信開始済みの要求は再送時の同一性を維持する。
  Date/Author: 2026-12-21 / Codex

- Decision: PR 4 の通常行完了は行 ID も要求ハッシュに含め、ロック取得後に完了状態・項目版を照合する。完了・計時補正・台帳を同時に確定し、学習イベントは確定後に記録する。製番の自動分割は初回成功時だけ起動する。
- Decision: 対応種別が減った場合はその操作と依存操作を保存したままにする。製番変更は拠点内で順序を保ち、ほかは項目とレーンの重なりを使う。未送信の後続だけを確定応答で更新し、計時補正では利用者が動かした時間差を保つ。

- Decision: PR 3 は `kiosk-planning-board-outbox` に端末区画ごとの連番・操作・確定基準をまとめて保存する。送信時は毎回 capabilities の拠点と対応種別を照合し、先行操作の成功応答で該当する未送信操作の期待版を進める。PR 6 で保留操作を自動解決する。
  Rationale: 無効化や応答消失で操作を失わず、未確認の再取得結果で他端末の変更を上書きしないため。Web Locks 非対応時の排他は同一 JavaScript 実行環境内に限られる。
  Date/Author: 2026-12-21 / Codex

- Decision: 毎日日本時間 03:35 に30日を過ぎた操作台帳と90日を過ぎた項目別変更時刻を削除する。初回送信から30日以上たった操作は比較し直し、新 ID で再適用するか取りやめる。
  Rationale: 台帳の保持期間を過ぎると、応答を失った操作の二重実行を排除できないため。未送信のままの操作には期限を設けない。
  Date/Author: 2026-12-21 / Codex

- Decision: 操作台帳は再送窓を十分に超える期間（最低30日）保持し、将来は保持期間を過ぎた行を定期削除する。responseStatus は確定した成功応答の再現に使う。
  Rationale: 業務更新に失敗した場合は台帳もロールバックされ、失敗応答は保存されない。
  Date/Author: 2026-12-21 / Codex

- Decision: レーンの版競合は origin を unknown とする。
  Rationale: 順位などの内容ハッシュには各項目の版やテストバーの版が含まれず、空レーンに戻ると同じ値になる。台帳には LaneVersion の単調増加カウンタを記録していないため、最新記録とハッシュが一致しても他端末による更新と断定できない。
  Date/Author: 2026-12-21 / Codex

- Decision: PR 2 は認証済みの拠点・端末と `x-planning-board-operation-id` を台帳の一意キーにし、Zod 検証前の request.body・経路・メソッド・操作種別の SHA-256 を比較する。期待版は検証済み本文から取り出す。既定値の省略と明示は別の要求として扱い、本文の複製は残さない。再送窓を十分に超えた古い台帳行（例: 30 日超過）を定期的に削除するバッチ・手順は PR 3 以降（Outbox 導入に合わせて `createdAt` 索引を活用する整理処理）で実装する。
  Rationale: 初回の更新と応答を同じトランザクションで確定し、再送では版検査前に応答を復元する。競合元は変更対象の最新記録と実際に不一致だった現在版が一致した場合だけ判定する。
  Date/Author: 2026-12-21 / Codex


- Decision: PR 1 は入口 `/kiosk`・`/kiosk/` の通信失敗時にだけ HTTP 302（一時転送）でボード直 URL（`/kiosk/production-schedule/planning-board`）に移す。
  Rationale: 既存のボード用キャッシュシェル、`boardAsset()` の配信条件、`useKioskDeployment.tsx` の保守判定例外、サブパスでは遷移しない `KioskRedirect` をそのまま共用でき、ランチャーや React 側を変更せず最小差分で成立するため。
  Date/Author: 2026-12-21 / Codex
- Decision: 同じ配信元で端末設定が切り替わるため、SW 登録 URL に端末キーの SHA-256（元の値を直接載せず照合するための要約）の先頭 16 バイトを小文字 32 桁の十六進数で渡す。照合不能や複数キーは転送しない。非同期計算中の再設定では最新の登録だけを開始する。この値は認証には使わない。
  Rationale: Service Worker は配信元（origin）単位で動くため、別端末の `clientKey` を付けたリクエストを誤ってローカル運用端末のボードへ転送しないようにし、かつ登録 URL に生キーを新たに増やさないため。
  Date/Author: 2026-12-21 / Codex
- Decision: 応答だけ失われた更新を重複実行しないため、操作 ID による再送保証（PR 2）をローカル編集機能（PR 3）より先に導入する。競合時は項目ごとに操作時刻で決め、未対応操作は圏外では引き続き禁止する。
  Rationale: ネットワーク断直前の応答消失による偽競合と、仙台・三島の両工場同時編集による真の競合を正確に区別し、現場データの意図しない上書きを防ぐため。
  Date/Author: 2026-12-21 / Codex
- Decision: 「差分だけ同期」の範囲は、端末からサーバーへの書き込みを操作単位の差分同期（Outbox）とし、サーバーから端末への読み取りは当面既存の完全スナップショット取得・復元を維持する。
  Rationale: 既存の完全スナップショット取得は既に安定稼働しており、未送信操作を確定スナップショットへ順序投影する方式と組み合わせることで表示の不整合や部分欠損を防げるため。サーバーからの差分読み取り最適化は通信負荷が課題になった段階で別途検討する。
  Date/Author: 2026-12-21 / 親オーケストレータ（第三者レビュー反映）
  更新（2026-12-26）: 利用者の了承により、読み取りも差分の範囲に入れる。計画と進み具合は `docs/plans/kiosk-local-data-sync-execplan.md` に書く。
- Decision: PR 3 以降の永続 Outbox 経路（送信前に端末へ保存してから受理する経路）は `localOperationEnabled === true` のローカル運用端末に限定し、既存の三島端末および SD 端末（`localOperationEnabled === false`）の書き込み経路は現行のまま維持する。
  Rationale: 既存の稼働端末（三島・SD 7 台）への影響と回帰リスクをゼロに保ち、仙台の SSD 端末から段階的に安全展開するため。
  Date/Author: 2026-12-21 / 親オーケストレータ（第三者レビュー反映）

## Outcomes & Retrospective


PR 1 の模擬通信で、入口からボードへの転送、保存済み HTML とスクリプトの配信、端末不一致時の停止を確認した。現時点で圏外のボードは閲覧専用である。実機の起動待ち時間、保存領域の保持、再起動後の実データ復元、編集・同期の実証は残る。

## Context and Orientation


本計画は、PR #3878 までに構築済みの製番ボード閲覧用オフライン基盤（履歴文書: `docs/plans/2026-11-10-planning-board-offline-readonly.md`）の上にローカル編集・同期を積み上げる。現行基盤の仕様は次のとおりである。管理画面の端末設定には、圏外時の閲覧・退避を有効にする `planningBoardOfflineEnabled` と、SSD 端末向けのローカル運用を有効にする `localOperationEnabled` の 2 つの独立したスイッチがある。ローカル運用が有効な端末では、直近の完全なボード取得結果（スナップショット）を IndexedDB に保存し、通信断時には表示時刻と内容を固定して閲覧操作（スクロール・検索など）だけを許可し、書き込み操作はすべて禁止する。既存 SD 端末（`planningBoardOfflineEnabled=true` かつ `localOperationEnabled=false`）では、ボード用アプリシェルをキャッシュせず、圏外での再起動時には 503 圏外画面と接続回復監視を維持する。

以下の Web 機能ファイルの基点は `apps/web/src/features/kiosk/grindingPlanningBoard/`、API（サーバーとの通信窓口）の処理の基点は `apps/api/src/services/production-schedule/grinding-planning-board/` とする。`offline/usePlanningBoardOfflineConfig.ts` は端末設定を取得し、`offline/planningBoardOfflineContext.tsx` は疎通と表示を管理する。`offline/planningBoardSnapshotStore.ts` はブラウザ内のデータベース IndexedDB から同じ配信元、端末区画、拠点の完全なデータを復元する。途中ページや別端末の内容を使わない。

`infrastructure/ansible/templates/kiosk-launch.sh.j2` が開く入口は `/kiosk` で、起動識別用の `_appRef` が付く。Service Worker（SW）はブラウザが画面の前で通信を処理する仕組みである。初回は必ずオンラインで本番相当の HTTPS 版を同じブラウザプロファイルで開く。端末設定が保存され、対象 SW が有効になり、`/app-shell-manifest.json` の依存一覧から動的に読み込む分まで取得し、完全なスナップショットを保存して読めることを確認する。ブラウザの `navigator.storage.persist()` で自動削除からの保護を要求し、`persisted()` が真で空き容量もあることを準備完了の条件にする。拒否時は運用開始を保留する。SSD 容量だけでは保証できない。これは導入条件であり PR 1 に自動判定は含めない。

## Plan of Work


### PR 1　圏外で入口からボードを開く


`apps/web/src/features/kiosk/offlineShell/registerKioskOfflineShell.ts` の `syncKioskOfflineShell()` は、ローカル運用時だけ `getResolvedClientKey()` の前後空白を除き、Web Crypto で要約した `clientHash` を `?boardShell=1` に追加する。空値や計算失敗ならハッシュなしで登録する。SD 端末の登録は `/kiosk-offline-sw.js` のままにする。

`apps/web/public/kiosk-offline-sw.js` の `kioskRootNavigation()` は同一配信元の GET 画面遷移で `/kiosk` と `/kiosk/` のみを扱う。サーバーが返した保守応答もそのまま返す。通信例外か 8 秒の時間切れに限り、登録ハッシュが有効で、指定されたキーが一つで空白除去後に一致し、`cachedShell()` で HTML と直接依存が揃えば転送する。キー省略時は登録ハッシュを要求し、遷移後にアプリが解決した端末の設定も確認する。明示的な空値は省略と区別する。なお、アプリ側 `apps/web/src/lib/client-key/sources.ts` の `normalizeRawKey()` は接頭辞が合わない URL の `clientKey` を無視して保存済みの鍵へフォールバックするが、SW 側は安全側に倒し、そのままハッシュ比較して不一致なら 503 圏外画面を維持する。

転送先は `packages/shared-types/src/kiosk/kiosk-initial-route.ts` の `KIOSK_INITIAL_ROUTE_PATHS.grinding_planning_board` と同じ `/kiosk/production-schedule/planning-board` とする。元のクエリから `__raspi_kiosk_idle_update` だけを外す。`__raspi_kiosk_web_release` または `__raspi_web_runtime_recovery` があれば通信失敗時は常に 503 にする。下記 Concrete Steps の検査で転送と拒否を確認する。戻す場合は登録側と SW を一緒に旧版へ戻し、オンラインで旧版有効化を確認する。

### PR 2　再送を一度の更新として扱う


`apps/api/prisma/schema.prisma` と `apps/api/prisma/migrations/` に操作台帳を追加する。既存表を削除せず、サーバーが確認した端末、拠点、操作 ID の組を一意にする。`apps/api/src/routes/kiosk/production-schedule/grinding-planning-board.ts` と `write.ts` でまず順位系を対象にし、認可後に同じ組の要求を直列化する。操作種別、経路、対象、期待版を含む本文をキー順に正規化し、保存内容と比較する。期待版とは、操作者が見ていた時点のデータの版である。

初回は版検査、業務更新、応答状態・本文・更新後の版の保存を一つのトランザクション（全て成功するか全て取り消す処理）で確定する。同じ内容なら版検査より先に保存結果を返す。異なる内容は `OPERATION_ID_REUSED` で拒否する。旧クライアントの ID なし要求は既存処理を維持する。HTTP 409 のうち `STALE_PLANNING_BOARD_LANE` 等の版不一致を競合候補とし、業務エラーは取りやめる。

次の新規テストで並行送信、確定直後の応答消失、本文違い、更新途中の例外、別端末の先行変更、旧要求を試す。更新が一度だけで、例外時に片方だけ残らなければ合格とする。戻す場合は新契約の送信を停止し、台帳を残す。

    pnpm --filter @raspi-system/api exec vitest run src/services/production-schedule/grinding-planning-board/operation-ledger.test.ts

### PR 3　順位を端末で確定して順に送る


Web 基点の `offline/planningBoardOutbox.ts` に未送信操作の永続待ち行列（Outbox）を作る。この Outbox 経路は `localOperationEnabled === true` の端末に限定し、既存の三島端末・SD 端末（`localOperationEnabled === false`）の書き込み経路は変更しない。`offline/planningBoardWriteGate.ts` で端末内への受付とサーバー送信を分ける。`usePlanningBoardWriteQueue.ts` と `usePlanningBoardPageGantt.ts`、`apps/web/src/pages/kiosk/ProductionScheduleGrindingPlanningBoardPage.tsx` から一括順、ドラッグ順、個別順位・解除、固定・解除を操作データに変換する。対象端末ではオンラインでも保存完了後にだけ受理し、容量不足なら表示を成功状態にしない。`usePlanningBoardPaneOrder.ts` の資源ペイン順は端末専用の localStorage にだけ保存する。

`offline/planningBoardOfflineContext.tsx` では対象端末だけ `frozenDisplay` と `useFrozenValue()` による編集結果の固定を解除する。完全な確定データに操作を順番に反映し、表示済みの結果を次の基準にしない。未確定表示しか残っていない旧データは再取得まで閲覧専用とする。送信前後の再取得結果を無条件に採用せず、応答不明の操作を同じ ID で照会相当の再送をしてから確定状態を更新する。

`/resource-order/bulk`、`/resource-order`、`/rank` は元データ、対象項目、レーン（資源ごとの並び）の版を保持し、`/pins` は元データと項目の版を保持する。先行操作の成功結果で該当する後続の期待版だけを進める。自動解決中は帯に保留件数だけを表示し、解決後に後続を処理する。

    pnpm --filter @raspi-system/web exec vitest run planningBoardWriteEntrypoints.test.tsx planningBoardWriteQueue.offline.test.tsx planningBoardSnapshotStore.test.ts

### PR 4　資源移動から通常完了までを扱う


Web 基点の `usePlanningBoardPageGantt.ts`、`createPlanningBoardSeibanActions.ts`、`usePlanningBoardArrival.ts`、`usePlanningBoardCompletion.ts` とボードページに操作変換を追加し、各 API に PR 2 の台帳を適用する。`/resource-move` と `/overrides` の移動・投入・取付・解除では移動元と先のレーン、項目、期待取付資源を照合する。`/seiban-order` と `/seiban-checks` は未チェック製番の期待集合、到着・取消と初工程到着は項目版、計時変更は開始時刻を照合する。

`apps/api/src/routes/kiosk/production-schedule/complete.ts` の通常行完了・戻しには操作意図に加え期待する完了状態と版を導入し、取付時間補正も同じ確定処理に含める。旧版 API へ期待値を落として再送しない。以下の新規テストで移動、取付、完了、戻しの連続操作を再起動越しに再現し、移動先の他端末更新時も動かしていない品目の並びが残ることを確認する。戻す場合は追加種別とその依存操作を保留し、順位だけを独立して処理できる場合に限り継続する。

    pnpm --filter @raspi-system/web exec vitest run planningBoardOutboxWorkflow.test.ts
    pnpm --filter @raspi-system/api exec vitest run planning-board-workflow-replay.test.ts

### PR 5　納期、加工単位、時間と設定を扱う


Web 基点の `usePlanningBoardDueActions.ts`、`usePlanningBoardTestBars.ts`、`PlanningBoardPairsDialog.tsx`、`gantt/PlanningBoardResourceMinutesSheet.tsx`、`gantt/usePlanningBoardGantt.ts` とボードページを拡張する。API 側の `test-bars.ts`、`pairs.ts`、`apps/api/src/routes/kiosk/production-schedule/sessaku-pieces.ts`、`apps/api/src/services/production-schedule/grinding-planning-board-due-scope.service.ts` と `apps/api/src/services/production-schedule/grinding-planning-board-resource-minutes.service.ts` に台帳と版検査を適用する。

範囲納期は元データの世代と範囲版、テスト加工の作成・変更・削除・復元は仮 ID と確定 ID の対応と対象版、片（分割した加工単位）の分割・結合・工程設定・完了は片集合版と項目版を保存する。確定 ID は未送信の依存先へ一度だけ対応付ける。ペアは所属集合、加工時間は工程集合と元の時間を照合する。時間参照元、稼働時間、休憩、台別分割、同型機設定の全置換には設定版を追加する。サーバー側の再計算結果を受け取るまで依存処理を止める。

次の新規テストで応答消失後も作成が一件で数量が保存され、他端末の設定を上書きしないことを確認する。仮 ID の確定、片の構造変更、設定の版追加がそれぞれ独立した移行や復旧を必要とする場合は PR 5 内をその単位で分割する。戻す場合は該当群を停止し、対応表と依存操作を保持する。

    pnpm --filter @raspi-system/web exec vitest run planningBoardOutboxAdvanced.test.ts
    pnpm --filter @raspi-system/api exec vitest run planning-board-advanced-replay.test.ts

### PR 6　保留操作を自動解決する

同条件のボードを取得し、対象の変更記録があれば操作時刻を優先し、なければ基準との一致を確認する。並べ替えは移動 ID が並びと整合するときに使う。テスト加工は項目別、片の完了は片別、構成は親別に判定する。一括納期は対象範囲と品目の両方を確認し、製番全体の解除では全表面処理も確認する。

採用分は現在版と新 ID で送り、10回作り直しても競合したら取りやめる。既知の業務・競合コード付きの403も取りやめる。読めない成功応答は同じ ID で間隔を空けて再送し、10回で再取得して未確認（unconfirmed）とする。後続も操作時の基準で処理する。元 ID、結論と対象別の採否・比較時刻（先頭50件）を端末に直近200件保存し、サーバーにも送る。

容量は項目別、時間参照元は機械別、同型機は組が変わった機械別に判定する。同型機の `SAME_MODEL_MINUTES_CONFLICT` は保存済みの `sameModelConflict` から採用元を自動で決め、`resolutions` 付きで送り直す。

`e2e/planning-board-local-first.spec.ts` にブラウザからサーバーまで通す総合試験を作る。隔離したテスト用拠点の同じ対象を仙台・三島の二つのブラウザ環境で開き、片方の通信を長期間遮断して編集し、強制終了後も同じ保存領域で再開する。その間にもう片方で同じ対象を更新する。復帰後の自動解決と帯の消去、応答消失、容量不足、端末変更、保守・更新、既存 SD の 503 と復帰監視を確認する。容量不足は、ブラウザの保存を失敗させて代用する。既存 SD（圏外の準備をしていない端末）の 503 は `e2e/planning-board-offline-readonly.spec.ts`、復帰監視は `kioskOfflineServiceWorker.test.ts` が受け持つ。下記で消失・重複・他端末への漏れがなく、解決後に両画面が一致すれば合格とする。

    pnpm test:e2e e2e/planning-board-local-first.spec.ts --workers=1

## Concrete Steps


リポジトリルートで、依存導入と共有パッケージのビルド済みの専用作業ツリーを使う。PR 1 は既存の `feat/planning-board-offline-restart` 用作業ツリーを引き継いだ。以下を順に実行する。後続 PR は各節に示す新規または既存のテストを対象実装と同時に作成・更新し、同じルートから実行する。

    pnpm --filter @raspi-system/web exec vitest run src/features/kiosk/offlineShell/kioskOfflineServiceWorker.test.ts src/features/kiosk/offlineShell/registerKioskOfflineShell.test.ts src/layouts/KioskLayout.offline-planning-board.test.tsx
    pnpm --filter @raspi-system/web exec tsc --noEmit
    git status --short && git diff --check

2026-12-21 のローカル実行で Vitest は次の結果となり、型検査は診断なしで終了した。差分検査は変更した 5 ファイルとこの新規文書だけが表示され、空白エラーがないことを確認する。

    Test Files  3 passed (3)
    Tests       57 passed (57)

後続の新規作業では `python3 -m scripts.git_lifecycle.cli` の audit、start の順で専用作業ツリーを準備し、既存作業は引き継ぐ。承認された統合後に finish、audit の順で整理を記録する。既存の未保存変更はそのまま残す。

## Validation and Acceptance


PR 1 の `redirects offline %s to a working board shell` は、従来 503 だった入口二通りで 302 を受け、転送先のオフライン識別用 meta 要素とキャッシュ済み JS を確認する。57 件の合格にはオンライン優先、空・不一致・未設定キー、直接依存欠損、更新用クエリ、SD と他画面、明示的な保守表示も含む。テストは SW と画面を別々に模擬している。

実機確認は承認された対象と CI 成功を確認してから行う。まずオンラインの準備確認として、試験端末のブラウザ開発者ツールで `await navigator.storage.persisted()` が `true` を返すことと十分な空き容量があること、対象 SW の有効化および完全スナップショット保存を確認する。そのうえで Wi-Fi を切り、通常の起動方法でブラウザ、続いて端末を再起動する。入口 URL を手でボードへ変えずに保存時の製番と順序が読めることを確認する。あわせて `infrastructure/ansible/templates/kiosk-browser.service.j2` のネットワーク待ちによる起動遅延と、通信遅延で 8 秒を超えた場合に保存版へ転送される挙動が現場で誤認されないかを観察・記録する。Wi-Fi 復帰後に保守中なら保守画面が優先されること、通常時は取得が再開することを確認する。PR 3 以後は送信前の再起動でも編集結果が残り、復帰後にサーバーで各操作が一度だけ確定することも確認する。

## Idempotence and Recovery


同じ操作を何度送っても結果を一つに保つ性質を冪等性と呼ぶ。送信中のまま終了したら保存済みの同一 ID と同一本文で再送する。通信失敗時は間隔を延ばして再試行し、版不一致は再比較し、業務エラーは取りやめる。新しい取得結果で期待版を一括更新しない。送信結果の記録と確定データの更新は IndexedDB 内で一緒に確定し、途中失敗時は以前の状態からやり直す。

無効化や旧版への切り戻しでは新規受付と送信を停止する。`offline/usePlanningBoardOfflineConfig.ts` のスナップショット削除対象から未送信操作、競合記録、復旧用の基準データを分離する。ブラウザのデータ消去、台帳の削除、期限切れによる未確認操作の破棄は行わない。同じ端末と拠点で対応版に戻した後に保存件数と操作 ID を照合して再開する。容量不足時も既存分を保持し、新規受付を停止する。

## Artifacts and Notes


以下は模擬試験の期待経路である。記録には架空の端末だけを使用し、実際のキーを登録 URL、診断ログ、証跡に追加しない。

    GET /kiosk?clientKey=client-key-ssd&_appRef=1
    302 Location: /kiosk/production-schedule/planning-board?clientKey=client-key-ssd&_appRef=1
    200 HTML with kiosk-planning-board-offline
    200 /assets/a.js

統合時は各 PR、取り込みコミットの識別値（SHA）、CI、取り込み後の確認、cleanup と main_sync の結果を記録する。作業ツリーが清潔でローカルとリモートの枝が一致し、有効な変更と配布した SHA がすべて origin/main に含まれるまで完了扱いにしない。本番の SHA と確認結果は別に記録する。

## Interfaces and Dependencies


PR 1 の `syncKioskOfflineShell({ force? }): void` の呼び出し方は維持する。SW はブラウザ標準の Cache Storage（取得済みファイルの保管場所）と Web Crypto を使う。追加依存はない。

PR 2 以後は `packages/shared-types/src/kiosk/planning-board-operation.ts` に共有型を新設し、`apps/web/src/api/domains/production-schedule/grinding-planning-board.ts` とサーバーで使う。既存経路の要求に一意の `operationId` を付け、成功時に同じ ID と確定版、必要なら採番対応を返す。エラーは既存の `errorCode` と `details` に分類と対象を含める。対応可能な操作種別を端末設定の応答で明示し、情報がなければ送信を止める。

PR 3 の `PlanningBoardOperation` は形式版、operationId、端末内の連番 sequence、devicePartition、siteKey、plant、scheduleSource、category、対象 ID、種別、変更内容、期待版、依存 ID、状態を持つ。状態は pending（待機）、sending（送信中）、conflict と failed（自動解決待ち）とする。`enqueue(operation): Promise<void>` は保存後に完了し、`project(confirmed, operations)` は確定結果に連番順で各変更を一度だけ反映した表示を返す。`replay(): Promise<void>` は起動、疎通復帰、定期確認で呼び、端末区画ごとに複数タブ間で送信を排他する。端末・拠点一致、疎通成功、保守状態確認済みかつ保守外、対応 API 有効を毎回確認する。独立性が確認できない後続操作は先行操作の解決まで止める。

改訂記録（2026-12-21、Codex）。遠隔地での起動復旧を先行して検証できるよう、既存の閲覧基盤に積み上げる六段階を定義し、PR 1 のローカル検証と未確認の実機条件を分けて記録した。

改訂記録（2026-12-21、親オーケストレータ）。Claude Fable による第三者レビューの指摘を反映し、`Surprises & Discoveries` と `Decision Log` を `.agent/PLANS.md` の項目形式へ整備、`Context and Orientation` を自己完結化、「差分だけ同期」の定義と PR 3 以降の Outbox 適用対象（`localOperationEnabled === true` 端末限定）を明記、実機確認手順に `navigator.storage.persisted()`・空き容量確認・8 秒遅延時の観察項目と SW 鍵照合の厳格性を追記した。
