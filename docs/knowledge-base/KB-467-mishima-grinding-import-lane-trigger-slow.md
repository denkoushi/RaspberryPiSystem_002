---
title: "KB-467: 三島研削の生産日程の取込が 8分から 15〜19分に延びた(列の版のトリガーが中身の同じ更新でも重い処理をしていた)"
tags: [PostgreSQL, 生産日程, CSV取込, トリガー, 性能]
audience: [開発者, 運用者]
last-verified: 2026-12-13
related: [KB-459]
category: knowledge-base
---

# KB-467: 三島研削の生産日程の取込が遅くなった

- Status: 直しは本番反映済み(#3665、2026-12-13 12:34 JST)。書き込みは 12/8 以前の水準に戻った
- Date: 2026-12-13
- Data: 本番 DB の読み取りのみ(`statement_timeout` 付き)と、手元の PostgreSQL 18 での試験

## 見えたこと

- 取込スケジュール画面で、毎日 07:08 の「三島研削 生産日程」(`csv-import-productionschedule_mishima_grinding`、メール4通・約7.4万行)が 07:24 まで実行中だった。
- 取込全体は 11月中旬に約8分、12月は 15〜19分。
- `CsvImportHistory` と `CsvDashboardIngestRun` の内訳:
  - 行の書き込み: 12/8 までは 200〜290秒、12/9 から 390〜614秒。
  - 書き込み後の計算: 11月中旬 260〜300秒、今は 500〜560秒(少しずつ増えている)。

## 原因(書き込みの跳ね上がり)

- 12/08 11:25 JST に本番へ入った migration `20261208120000_planning_board_lane_version_a3` が `queue_planning_board_csv_row_change()` を書き換えた。
- この関数は `CsvDashboardRow` の UPDATE 1文ごとに、`format()` で組み立てた問い合わせを `EXECUTE` で2回(版の変更と補足)動かす。
- 取込は Prisma で1行ずつ UPDATE する(100行ずつの取引)ので約7.4万回動く。中身が同じ行ばかりなので、2回とも何も見つからずに終わっていた。

## 直し

- migration `20261213120000_planning_board_lane_skip_unchanged_update` で同じ関数を置き換える。
- UPDATE のときだけ、最初に固定の問い合わせで「生産日程と補足の行で、比べる列(`id`、`csvDashboardId`、`rowData`、`dataHash`、`createdAt`、`supersededAt`、`supersededReason`)が変わった行があるか」を見て、無ければそこで終える。
- 版が進む条件は変えない(元の処理も、変わった行が無ければキューに何も積まない)。INSERT、DELETE、TRUNCATE と、変わった行がある UPDATE は今までどおり。
- 移行表(`old_rows`/`new_rows`)は UPDATE のときしか無いので、問い合わせは `IF TG_OP = 'UPDATE'` の中に入れ子で書く。同じ IF の条件に `AND` で並べると、INSERT のときも計画が作られて `relation "old_rows" does not exist` で失敗する(手元の試験で一度起きた)。
- 戻すとき: A3 の migration の関数本文で `CREATE OR REPLACE FUNCTION` し直す。

## 手元の試験

- `pgvector/pgvector:pg18`、全 migration を順に適用、生産日程 20万行と他のダッシュボード 100万行。中身が同じ 2万行を 100行ずつの取引で UPDATE。
- 12/13 の測定: A3 の関数 12.5秒・14.6秒、直した関数 5.4秒・6.9秒。
- 前回(同じ日の別の測定、機械の負荷が違うので秒数は直接比べない): A3 8.2秒、版のトリガーを止めたとき 3.7〜4.0秒。どちらの測定でも、A3 はトリガー無しのおよそ2倍。
- 本番で何秒縮むかは、反映後の `CsvDashboardIngestRun` の書き込み時間で確かめる。
- 動きの確認: 中身が同じ UPDATE ではキューが空のまま。`rowData` を変えた UPDATE と `supersededAt` を入れた UPDATE では、今までどおり変わった行のキーが積まれた。
- 結合テスト `grinding-planning-board-lane-version.integration.test.ts` に、生産日程の行で同じ中身の書き直しで版が進まない場合と、変わると進む場合がすでにある。補足ダッシュボードの行は INSERT のテストだけで、UPDATE のテストは無い。

## 反映後の本番

- 12/14 07:08 の取込(反映後の最初の回)を `CsvDashboardIngestRun` と `CsvImportHistory` で確かめた。
- 行の書き込み(4通の合計): 12/7・12/8 は 287秒・272秒、12/13(直す前)は 424秒、12/14 は 301秒。
- 取込全体: 12/7・12/8 は 793秒・760秒、12/13 は 990秒(07:24 に終了)、12/14 は 841秒(07:22 に終了)。
- 残りの差は書き込み後の計算の分で、下の「残り」で扱う。

## 残り(書き込み後の計算)の直し

- 書き込み後の計算(post-ingest と重複削除。特に `loadFkojunstMailSourceRows` が FKOJUNST_Status の生データ約102万行を読むのに1回約26秒)を、メール1通ごとではなく4通の取込が終わってから1回だけ回すようにした(PR #3705、merge `fb751930`)。
- 対象は `BATCH_POST_INGEST_DASHBOARD_IDS`(今は生産日程だけ)。後の計算が成功するまでメールはゴミ箱へ移さない。4通の取込が終わるまでは、新しい行への印が付かない。
- 12/14 16:33 JST に Pi5 へ反映(run `20261214-072143-aca749`)。

## 反映後の本番(書き込み後の計算をまとめた後)

- 12/15 07:08 の取込: 取込全体 444秒(07:15 に終了)。12/14 は 841秒、12/10〜12/13 は 905〜1019秒。11月中旬の約8分より短い。
- ログ置き場(VictoriaLogs)で、`Coalesced Gmail post-ingest`(messageCount 4)と `external completion sync completed` がそれぞれ1回だけ出たことを確かめた。

## 仕上げの同期でメモリ切れ(2026-12-24)

- 12/24 07:31:06 JST、三島研削のメール8通の取込が終わった後(07:29:11 `Coalesced Gmail post-ingest`)、外部完了の同期の途中で API が heap out of memory で落ちた。直前のヒープは約2,010MB、上限は 2,240MB。07:31:10 に自動で起動し直した。
- 原因: 同期が FKOJUNST_Status の生データ(本番 約114万行)を一度に全部読み、終わるまで持っていた。生産日程に合うのは約8.6万行だけ。朝の状態メールの同期(06:13)も同じ読み方だった。ふだんの控えとボードの計算に、この分が重なった。落ちた瞬間の内訳は記録に無く、手元の測定からの推定。
- 直し: カーソルで4,000行ずつ読み、製造番号ごとに重複を絞って、生産日程にある製造番号の行だけを残す。工程変更の証拠は今までどおり全製造番号から作る。読んだ後や照合の途中で生産日程へ増えた製造番号は、共通ロックの中で索引を使って読み足し、照合をやり直す。
- 落ちた回のメールは、仕上げが済んでいないのでゴミ箱へ移らない。次の取込でもう一度読む。
