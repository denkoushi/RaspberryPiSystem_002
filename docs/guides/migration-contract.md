---
title: migration の決まりと、消す変更の宣言
tags: [DB, migration, CI]
audience: [開発者, AI]
last-verified: 2026-12-26
related: [deployment.md, ../plans/deployment-foundation-refactor-execplan.md]
category: guides
update-frequency: low
---

# migration の決まりと、消す変更の宣言

最終更新: 2026-12-26

## 決まり

本番の DB は戻さない(down migration をしない)。そのため、新しい migration は、前の版の API が動いたままでも壊れない追加にする(2026-07-15 の決定)。

CI が止めるのは、新しい migration の中の消す・書き換える文だけ。ふつうの追加は通す。

- 止める文: `DROP`(列・表・制約・索引・既定値・NOT NULL など全部)、`DELETE FROM`、`TRUNCATE`、`RENAME`、列の型の変更(`ALTER COLUMN ... TYPE`)、`SET NOT NULL`、`MERGE ... THEN DELETE`、`SET SCHEMA`。`DO` ブロックは、`EXECUTE` に渡す文字列も含めて中身を全部見る。
- 通す文の例: `CREATE TABLE`、既定値つきの `ADD COLUMN`、外部キーの `ADD CONSTRAINT`(`ON DELETE CASCADE` を含む)、初期データの `INSERT`、埋め戻しの `UPDATE`、`ALTER TYPE ... ADD VALUE`、`CREATE INDEX`、`CREATE FUNCTION` / `CREATE TRIGGER`(関数の中身と、`AFTER TRUNCATE` などの起動の条件は見ない。消す関数を作ってその migration の中で呼ぶ書き方は、検査をすり抜けるので使わない)、同じ migration で作る一時表の `ON COMMIT DROP`。
- main にある migration は、もう流れたものとして見ない。中身を書き換えることはできない(本番で未適用のものに限り `scripts/deploy/migration-repairs.json` で直す)。
- 前の migration と似た SQL を新しい名前で書くのは、ふつうの追加として扱う(関数の作り直しなど)。中の文は、ほかの追加と同じように調べる。

検査は `scripts/ci/check_new_migrations.py`。migration を変えた PR では、CI の `deploy-contract` が必ずこれを流し、落ちれば必須チェック `ci-required` が通らない。本番の反映の経路(`release_pi5`)には検査を入れない。

## 消す変更が要るとき(宣言)

製番ボードのデータ直しなど、消す・書き換える文がどうしても要るときは、`scripts/ci/destructive-migration-declarations.json` に1件足して通す。

```json
{
  "version": 1,
  "declarations": [
    {
      "migration": "20261211090000_fix_planning_board_rows",
      "sha256": "migration.sql の sha256(小文字64桁)",
      "reason": "なぜ消すか、前の版の API が困らない理由(10〜300字)"
    }
  ]
}
```

1. migration を書き終えてから、`shasum -a 256 apps/api/prisma/migrations/<名前>/migration.sql` で値を出す。CI が落ちたときの出力にも、その値と貼れる1件が出る。
2. `migration.sql` を直したら、`sha256` も入れ直す。
3. `reason` には、前の版の API が動いたままでも困らない理由を書く。困るなら、消す前に API 側を先に反映する順番にする。

宣言は消さずに残す。宣言の件数が、消す変更の数の記録になる。

検査の本体(`scripts/deploy/validate-expand-only-migrations.py`)へ、個別の例外の正規表現を足すことは、もうしない。

## 手元で確かめる

```bash
python3 scripts/ci/check_new_migrations.py --base-ref origin/main --candidate-ref HEAD
```

main が先に進んで落ちたときは、main を取り込んでから流し直す。
