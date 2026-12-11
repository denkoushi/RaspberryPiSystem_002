---
title: "KB-459: Pi5 の Postgres が入れたときのメモリ設定のままで、並べ替えがディスクにあふれていた"
tags: [PostgreSQL, Pi5, 性能, 設定]
audience: [開発者, 運用者]
last-verified: 2026-11-30
related: [KB-452, KB-458]
category: knowledge-base
---

# KB-459: Pi5 の Postgres のメモリ設定を見直す

- Status: 本番反映済み(2026-11-28 08:46 JST、db の止まった時間は約13秒)。効果の確認は翌日
- Date: 2026-11-28
- Data: 本番 DB の読み取りのみ(`statement_timeout` 付き)

## 見つけたこと

- Pi5 はメモリ 8GB、空きは約 4.4GB。
- Postgres は入れたときの設定のままだった: `shared_buffers=128MB`、`work_mem=4MB`。
- 並べ替えなどの途中結果がディスクにあふれた量は、統計を取り始めてから累計 79,785 回・268,522,993,450 バイト(2026-11-28 08:21 JST)。あふれたファイル1つあたり平均約 3.4MB(問い合わせ1回あたりではない)。統計は一度もリセットされていない(`stats_reset` が空)ので、DB を作ったときからの累計。
- DB は約 4GB。最大の表は `CsvDashboardRow`(2.6GB)。

## 変えたこと

`infrastructure/docker/docker-compose.server.yml` の `db` の `command` に次を足した。

- `shared_buffers=1GB`
- `work_mem=16MB`(ファイル1つあたり平均 3.4MB なので、大半は収まる見込み。ただし1つの問い合わせが複数のファイルを作ることがあるので、効果は反映後に測って確かめる)
- `log_temp_files=10MB`(10MB を超えるあふれだけを DB のログに残す。db のログには大きさの上限が無い(json-file、`max-size` なし)ので、0 や 1MB には下げない)

`docker-compose.replication-primary.yml` は `command` を丸ごと置き換えるので、同じ3つを書いた。片方だけ変えると、複製を有効にしたときに設定が元に戻る。

`shm_size: 512mb` は変えない。`shared_buffers` は `/dev/shm` から取らない。

## 本番に効かせる方法(標準の反映とは別)

標準の反映で届かない変更の一覧と、今の本番の状態は [デプロイメントガイド](../guides/deployment.md#標準の反映で届かない変更) にまとめている。

標準の反映(`release_pi5`)は `docker-compose.phase3.yml` だけを使い、`db` を作り直さない。マージと反映だけでは本番の DB は古い設定のまま動き続ける。

1. 前日の同じ時刻と比べて、1日あたりのあふれ(`pg_stat_database` の `temp_files`、`temp_bytes`)を記録する。
2. 前に確かめる: Pi5 の checkout がこの PR を含むマージ後の SHA にあること(`git rev-parse HEAD`)、複製の印 `config/pi5-replication-primary` が無いこと(あれば複製用の重ね書きも使う手順に変える)。
3. 業務の外の時間に、Pi5 の `/opt/RaspberryPiSystem_002` で `db` だけを作り直す。再起動の数十秒、キオスクと API は DB につながらない。

   ```bash
   docker compose -f infrastructure/docker/docker-compose.server.yml up -d --no-deps --pull never --wait --wait-timeout 120 db
   ```

4. 確かめる: `SHOW shared_buffers; SHOW work_mem; SHOW log_temp_files;`、API の health、Pi5 の空きメモリ(2GB 以上残るか)、翌日の1日あたりのあふれ。

元に戻すときは、この PR を戻してから、3 をもう一度行う。

急いで戻すときは、PR を戻す前に、一時ファイル(例: `/tmp/db-default.yml`)に次を書き、重ねて作り直す。`-c` の設定は `ALTER SYSTEM` より強いので、DB の中からは戻せない。

```yaml
services:
  db:
    command: [postgres]
```

```bash
docker compose -f infrastructure/docker/docker-compose.server.yml -f /tmp/db-default.yml up -d --no-deps --pull never --wait db
```

## 注意

- 3 を行うまでは、ほかの手順で `db` を `up` すると(例: `scripts/server/pi5-replication.sh apply`)、予定外の時間に新しい設定で再起動する。

## 本番の反映の記録(2026-11-28)

- PR のマージ前に、ユーザーの許可を得て、同じ `command` を一時ファイル `/tmp/db-mem.yml` で重ねて `db` だけを作り直した(Pi5 の checkout は `5022d3e5d`)。マージ後の compose と中身が同じなので、マージ後に作り直しは起きない。
- 作り直す前(08:45): 累計 79,978 回・269,228,062,506 バイト。08:21 からの24分で 193 回・約 705MB あふれていた。
- 作り直した後: `shared_buffers=1GB`、`work_mem=16MB`、`log_temp_files=10MB`。API の health は 200。止まっていた約13秒の間だけ、API に DB へつながらないエラーが出た。空きメモリは約 4.8GB。
- 翌日の同じ時刻に、1日あたりのあふれを前と比べる。

## 追記(2026-11-30): 遅い問い合わせの記録 `pg_stat_statements`

全件読みの多い表が統計で見つかったが、どの問い合わせかが分からない。索引を勘で足さず、問い合わせごとの時間を1週間ためてから判断する。

- `db` の `command` に `shared_preload_libraries=pg_stat_statements` と `pg_stat_statements.track_utility=off` を足した(複製用の compose も同じ)。`track_utility=off` は、`CREATE ROLE ... PASSWORD` などの文を記録に残さないため。値は `$1` に置き換わって残る。
- 拡張は `borrow_return` ではなく `postgres` データベースに作る。共有メモリの統計は全 DB 分が見える。`borrow_return` に作ると、アプリのバックアップに `DROP/CREATE EXTENSION` が入り、superuser でない `raspi_migrator` の復元が止まりうる。手元の pg18 で、別 DB の問い合わせが見えること、パスワードの文が残らないこと、対象 DB の `pg_dump` に拡張が入らないことを確かめた。
- 本番に効かせるには、上の手順で業務外に `db` だけを作り直し、次を1回実行する。

  ```bash
  docker compose -f infrastructure/docker/docker-compose.server.yml exec -T db psql -U postgres -d postgres -c 'CREATE EXTENSION IF NOT EXISTS pg_stat_statements'
  ```

- 確かめる: `SHOW shared_preload_libraries`、`SELECT count(*) FROM pg_stat_statements`、API の health。1週間後に `total_exec_time` の上位だけを見る。
- 戻すときは、拡張を `DROP EXTENSION` し、この2つの値を外して `db` を作り直す。
- DB を別のデータ領域へ移すと、`postgres` データベースの拡張は引き継がれない。要るなら作り直す。

### 本番の反映の記録(2026-11-30)

- 22:10:43 JST に `db` だけを作り直した(checkout は `f673863b0`、コマンド全体で約8秒)。複製の印は無く、`command` 以外の設定、イメージ、データの置き場所は変わっていない。
- 拡張は `postgres` に作り、`borrow_return` には入れていない。記録は始まっている(22:11 で 180 種類・1,778 回)。API が DB へつながらないエラーは 22:10:44〜22:10:46 JST の11行だけ。health は 200。
- 作り直す直前の `temp_files` は 80,088 回・272,874,692,562 バイト。
- 1週間後の確認は 2026-12-07 22:15 JST の予定に入れた。

## 追記(2026-12-09): `total_exec_time` 上位の判定

見た時刻は 2026-12-09 14:28 JST。統計の始まり(`pg_stat_statements_info.stats_reset`)は 2026-12-08 10:40 JST で、約28時間分。DB は 2026-12-08 18:16 JST に起動し直しており、表の統計(`pg_stat_user_tables` の `last_autoanalyze` など)はそこで消えている。12/07 22:20 JST に見た約1日分とも上位の顔ぶれは同じなので、ためる期間を延ばさずに判定した。

調べ方: 問い合わせは読むだけにし、毎回 `SET statement_timeout=10000` を付けた。全文を `pg_stat_statements` から取り、値を入れ直して `EXPLAIN`(ANALYZE なし)を取った。引数が多いものは PostgreSQL 18 の `EXPLAIN (GENERIC_PLAN)` に、`"csvDashboardId"` だけ実際の値を入れて見た。

1. 一覧の1ページ(`production-schedule-query/raw-page.ts`、`seibanJoinKey` の SELECT)。計 4,621 秒、6,655 回、平均 694ms。
   - 原因: 索引は全部効いている(資源の絞り込みは `csv_dashboard_row_prod_schedule_resource_norm_idx`、結合先は各表の主キー)。重いのは、資源で絞った行(`10` なら約4.9万行)の1行ごとに「見える行」の相関サブクエリ(`row-resolver/max-product-no-sql.ts`)を引き、全部を並べてから `LIMIT/OFFSET` で切ること。サイネージの自動選択(`signage-auto-target.ts`)は `OFFSET` でページを送るので、ページごとに同じ並べ替えをやり直す。
   - 確かめたこと: 印(`supersededAt`)の無い行で、4列 + `BTRIM(ProductNo)` の鍵が重なる組は0件。いまのデータでは、相関サブクエリは行を1つも落としていない。
   - 打ち手: 問い合わせを直す。相関サブクエリをやめるか、サイネージの呼び方を変える。索引では直らない。#3361 のとおり、表示・保存の照合・相関版を同時に変える必要があるので、別の作業として扱う。
2. 変化の確かめ(`leaderboard/leaderboard-shell-snapshot-generation.ts`、19個のスカラー副問い合わせ)。計 2,352 秒、13,647 回、平均 172ms。
   - 原因: `MAX("updatedAt") ... WHERE "csvDashboardId" = $n` が、`ProductionScheduleExternalCompletion`(約16.5万行)、`ProductionScheduleFkojunstMailStatus`(約4.5万行)、`ProductionScheduleOrderSupplement`(約4.6万行)を全件読みしている。ほぼ全行が同じダッシュボードなので、`"csvDashboardId"` だけの索引では絞れない。この3つで計画のコストの約6割。
   - 打ち手: 索引を足す。3表に `("csvDashboardId", "updatedAt")` を足した(マイグレーション `20261209150000`〜`20261209150200`。同期処理と複数表のロックの順が食い違わないよう、索引ごとに分けた)。`MAX` は索引の端を1つ読むだけになる。手元の pg18 に16.5万行を入れて測ると、`ExternalCompletion` の `MAX` は 8.7ms から 0.02ms になった。`COUNT(*)` の部分は残る。
3. 切削の組の世代(`sessaku-pieces/piece-key.ts` の `readSessakuPieceGeneration`、`parents` の CTE)。計 1,808 秒、9,396 回、平均 192ms。
   - 原因: 製番で `csv_dashboard_row_prod_schedule_sort_idx` を使って引けている。重いのは、選んだ製番の行の `DISTINCT` を毎回作ることと、呼ぶ回数。
   - 打ち手: 索引では何もしない。
4. 自動の1台ずつ分割の候補(`sessaku-pieces/auto-unit-split-candidates.ts`、`splittable_rows`)。計 1,655 秒、12,048 回、平均 137ms、返す行は0。
   - 原因: 引数が344個あり、汎用の計画(GENERIC_PLAN)では鍵の名前も引数になるため、実際の計画と同じにならない。分かったのは、`ProductionScheduleOrderSupplement` から入って主キーで行を引くことと、1 と同じ「見える行」の相関サブクエリを中で使っていること。
   - 打ち手: 索引では何もしない。1 の直しと一緒に見直す。
5. 製番ボードの上書きの指紋(`grinding-planning-board/state.ts`)。計 1,353 秒、13,616 回、平均 99ms。
   - 原因: `"itemKey" LIKE 'row:%' OR 'piece:%' OR 'pieceops:%'` が、拠点ごとの約1.8〜2万行のほぼ全部に当たる。索引で絞れる行が無く、毎回全部の md5 を作っている。
   - 打ち手: 索引では何もしない。
6. 資源の一覧(`production-schedule-query/resources.ts`、`DISTINCT rowData->>FSIGENCD`)。計 1,013 秒、335 回、平均 3.0 秒。
   - 原因: 5分のキャッシュの切れ目ごとに、印の無い約12.5万行すべてで 1 と同じ相関サブクエリを引いている。
   - 打ち手: 1 と同じく問い合わせを直す。索引では直らない。
7. 製番ボードの負荷の集計(`grinding-planning-board-load-summary.ts`、`baseRows` の CTE)。計 843 秒、289 回、平均 2.9 秒、1回あたり約1.1万行を返し、並べ替えが一時ファイルにあふれている。
   - 原因: 結合は全部索引で引けている。返す行の多さと結合の数による。
   - 打ち手: 索引では何もしない。

まとめ: 索引で効く根拠があるのは 2 だけで、ユーザーの了承を得て索引を足した。1・4・6 は「見える行」の相関サブクエリが共通の原因で、問い合わせの直しが要る(ユーザーの了承済み、別の PR で進める)。

## 追記(2026-12-09): 反映の記録(索引と「見える行」の直し)

- 索引(#3468): merge `1625455b`、run `20261209-083957-9521df`、raspberrypi5 failed=0、health 200。`pg_indexes` で `%dashboard_updated` の3つを確認した。
- 「見える行」の直し(#3470): merge `c4c3a360`、run `20261209-090044-5df0d6`、raspberrypi5 failed=0、health 200。
  - 中身: 相関サブクエリ(`id = (SELECT ... LIMIT 1)`)を、「より前に来る同じキーの数える行が無い」(`NOT EXISTS`)に書き直した。同じキーの行が重なったときに選ぶ1行は変えない(順位付き `rn = 1` と同じ集合)。`NOT EXISTS` なら、行が少ないときは行ごとの索引引き、多いときはハッシュでまとめる計画を選べる。保存の照合(`grinding-planning-board/source.ts`)の SQL は変えていない。
  - 反映前の確認(本番、読むだけ): 旧と新の行の集合は印の無い 125,000 行で一致。資源の一覧 2,381ms → 396ms、一覧のページ(資源1つ)1,674ms → 171ms。並列なしでは Merge Anti Join で 44MB の一時ファイルを2本使うが、2,646ms → 2,281ms で遅くはならない。
  - 反映直後の `pg_stat_statements`(18時台 JST、呼ばれた回数が少ない): 一覧の1ページ 平均 690ms → 361ms(10回)、資源の一覧 平均 2,983ms → 443ms(1回)。
  - 合わせて見つけたこと: 順位割り当ての自動解除(`order-assignment-release.repository.ts`)の `NOT 見える行` の枝は、括弧が無いため `(NOT 印なし) AND (先頭の1行)` と解釈され、印の判定が入って以来ずっと偽だった。今の動きを保つため枝を外し、条件全体を括弧で包んだ。効かせ直すかは、対象が0件なのでいまは直さない(2026-12-09 ユーザーの判断)。
- 残り: サイネージの自動選択(`signage-auto-target.ts`)の `OFFSET` でのページ送りは手を付けていない。
