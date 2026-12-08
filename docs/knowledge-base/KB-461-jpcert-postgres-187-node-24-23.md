---
title: "KB-461: JPCERT の注意喚起に合わせて Pi5 の PostgreSQL を 18.7、Node を 24.23.0 に上げる"
tags: [PostgreSQL, Node.js, Pi5, セキュリティ, JPCERT]
audience: [開発者, 運用者]
last-verified: 2026-12-08
related: [KB-459, KB-438]
category: knowledge-base
---

# KB-461: Pi5 の PostgreSQL 18.7 と Node 24.23.0 への版上げ

- Status: 本番反映済み(2026-12-08。Node は #3398/#3411 の標準の反映、DB は 18:16 JST に作り直し)

## なぜ

2026-12-08 の JPCERT 注意喚起「PostgreSQLに複数の脆弱性」「Node.jsに複数の脆弱性」に対して、Pi5 は PostgreSQL 18.6(`docker-db-1`)、API の Node v24.22.2(`bluegreen-api-*`)で動いていた。直った版は PostgreSQL 18.7(2026-11-12)と Node 24.22.3 以上(2026年11月のセキュリティリリース)。

## 何を変えたか

- `infrastructure/docker/docker-compose.server.yml` の `db` を `pgvector/pgvector:pg18@sha256:38681dc6…`(PG 18.7-1.pgdg12+2、2026-11-12 ビルド、amd64/arm64)に固定した。メジャー版(18)は変えない。データ領域はそのまま使える(18.x の中ではダンプと復元は要らない)。
- `Dockerfile.api` の3段を `node:24-trixie-slim@sha256:83079001…`(Node 24.23.0)にした。API イメージは CI で作り直され、標準の反映で入る。
- 業務 Hermes の egress(`business-hermes-egress`、`business-hermes-chat-egress`)を `node:24-alpine@sha256:c20202e3…`(Node 24.23.0)にした。標準の反映が pull して作り直す。
- Hermes 本体(`nousresearch/hermes-agent`、Node 26 系)とビルド専用の `Dockerfile.web`(`node:24-alpine` 固定なし)は変えていない。
- `Dockerfile.kiosk-sop-generator` も変えていない。手順書の生成に使うだけで Pi5 で動き続けるものではなく、変えると生成済み手順書の `sourceSha256` がずれて作り直しが要るため(`scripts/kiosk-sop/source-digest.mjs`)。

## 反映後に DB だけ作り直す(標準の反映では DB は変わらない)

標準の反映(`release_pi5`)は `db` を作り直さず、`--pull never` で動く。マージと反映だけでは DB は 18.6 のまま。KB-459 と同じく、業務の外の時間に `db` だけを作り直す。止まるのは数十秒で、その間キオスクと API は DB につながらない。

1. 前に確かめる: Pi5 の checkout がこの PR を含むマージ後の SHA にあること(`git rev-parse HEAD`)。複製の印 `config/pi5-replication-primary` が無いこと(あれば複製の待機側を先に上げる手順に変えるので、ここで止める)。
   新しいイメージは Debian bookworm 上の版(`PG_VERSION=18.7-1.pgdg12+2`)。今の `docker exec docker-db-1 printenv PG_VERSION` も `pgdg12` であることを確かめる。`pgdg13`(trixie)だった場合は glibc の並び順が変わり文字列のインデックスの作り直しが要るので、ここで止める。
2. 戻せるように今のイメージ ID を控える: `docker inspect -f '{{.Image}}' docker-db-1`
3. Pi5 の `/opt/RaspberryPiSystem_002` で、イメージを取ってから `db` だけを作り直す。

   ```bash
   docker compose -f infrastructure/docker/docker-compose.server.yml pull db
   docker compose -f infrastructure/docker/docker-compose.server.yml up -d --no-deps --pull never --wait --wait-timeout 120 db
   ```

4. 確かめる: `docker exec docker-db-1 postgres --version` が `18.7`、API の health が 200。

## 18.7 のリリースノートで作り直しが要るインデックス

リポジトリのマイグレーションで当たるのは GIN だけ(`pg_trgm` の `gin_trgm_ops` を使う2つ: `CsvDashboardRow` の `ProductNo` と `PartMeasurementVisualTemplate_searchDigits_trgm_idx`)。`gist_trgm_ops` の GiST、長さ指定のない `bpchar` の B-tree、パーティション表は無い。ただしマイグレーション外で作られた物もありうるので、作り直した後に本番で次を読み取って確かめる。

```sql
-- GIN(VACUUM とページ分割の不具合。壊れていれば作り直しが勧められている)
SELECT c.oid::regclass, pg_size_pretty(pg_relation_size(c.oid))
FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_am am ON am.oid = c.relam
WHERE am.amname = 'gin';
-- pg_trgm の GiST(作り直し必須)
SELECT i.indexrelid::regclass FROM pg_index i JOIN pg_opclass oc ON oc.oid = ANY(i.indclass::oid[])
WHERE oc.opcname = 'gist_trgm_ops';
-- 長さ指定のない bpchar の B-tree(作り直し必須)
SELECT DISTINCT i.indexrelid::regclass FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
JOIN pg_am am ON am.oid = c.relam JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
WHERE am.amname = 'btree' AND a.atttypid = 'bpchar'::regtype AND a.atttypmod = -1;
-- パーティション表の NOT NULL NO INHERIT(0 件のはず)
SELECT conrelid::regclass, conname FROM pg_constraint
WHERE contype = 'n' AND connoinherit AND conrelid IN (SELECT oid FROM pg_class WHERE relkind = 'p');
```

- GIN は壊れているかを外から見分けにくく、件数も小さいので、出てきた GIN はすべて `REINDEX INDEX CONCURRENTLY <名前>;` で作り直す(業務を止めない)。
- `gist_trgm_ops` と `bpchar` の B-tree が出たら同じく作り直す。NO INHERIT が出たら、ここで止めて相談する。

## 戻し方

18.x の中なので 18.6 のイメージに戻しても同じデータ領域で動く。手順 2 で控えたイメージ(`pgvector/pgvector:pg18` の古いタグとして Pi5 に残っている)を一時ファイルで重ねて `db` を作り直す。Node はこの PR を戻して標準の反映をやり直す。

## 本番の結果(2026-12-08)

- 標準の反映(merge `5a6344cc`、run `20261208-042847-24abfd`)で API、`business-hermes-egress`、`business-hermes-chat-egress` の `node --version` が `v24.23.0` になった。#3398 だけの反映(run `20261208-031529-a3dbeb`)は、今の egress の固定 `node:24-alpine@sha256:06d7adf3…` が入れ替えてよい前の版のリストに無く止まって自動で戻った。#3411 でリストに加えて通った。版を上げるときは、前の版をこのリスト(`release_pi5_business_hermes_egress_replaceable_images`)に足す。
- DB は 18:16 JST に作り直した(checkout `3784e4d0`、複製の印なし、前は `18.6-1.pgdg12+2`、止まりは約16秒)。結果は `postgres (PostgreSQL) 18.7 (Debian 18.7-1.pgdg12+2)`、API の health 200。旧イメージは `sha256:2358fcba…`。
- インデックス: GIN 2件(`PartMeasurementVisualTemplate_searchDigits_trgm_idx` 16kB、`csv_dashboard_row_prodno_trgm_idx` 18MB)を `REINDEX INDEX CONCURRENTLY` で作り直し、`indisvalid` は true。`gist_trgm_ops`、長さ指定なし `bpchar` の B-tree、パーティション表の NOT NULL NO INHERIT はいずれも 0 件。
