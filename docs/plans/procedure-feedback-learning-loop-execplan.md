# 要領書の感想から専門知識の追加案を夜間に比較する

この実装計画は `.agent/PLANS.md` に従い、進捗、発見、判断、結果を更新する。

## Purpose / Big Picture

組立要領書を読んだ業務 AI の感想に人が付けた評価を使い、専門知識へ足せる考え方を毎晩試す。担当者は、案が外れを減らして有用な感想を保てたかを、後から案と文書ごとの記録で確かめられる。採用は人が判断する。

## Progress

- [x] (2026-11-30 04:03Z) 既存の感想メッセージと指示文の版を固定し、専門知識の追加を共通化した。
- [x] (2026-11-30 04:03Z) 評価の選択、前後の比較、一括保存、夜間スケジュールを実装した。
- [x] (2026-11-30 04:05Z) Prisma Client 生成、API 型検査、対象4ファイルの46テストを確認した。
- [ ] 画面、HTTP ルート、通知は画面モック承認後の別作業とする。
- [ ] 実際の GLM と業務データで比較を確認する。
- [ ] 統合待ち。PR、CI、main への統合、デプロイは今回の作業範囲外。

## Surprises & Discoveries

以前の「整える」の学習では、候補ゼロの回に実行記録が残らず、同じ材料で翌晩も推論した。今回はゼロ件でも評価を読んだ位置を `NO_PROPOSAL` に保存する。既存の推論アダプターに渡す HTTP 応答の JSON が壊れていた場合、本文の断片を含まないエラーに置き換える。

## Decision Log

- 2026-11-30 / Codex。初回の案作り用入力を1文書8,000文字に制限する。前後の比較には保存済みの全文を使い、同一の条件で読む。
- 2026-11-30 / Claude。レビューを受け、案作り用の文書本文を合計30,000文字にも制限する。評価は古い文書から読み、上限で選ばれなかった文書の評価を飛ばさない位置までを読んだことにする。「夜に読む」がオフの要領書は材料にしない。
- 2026-11-30 / Codex。上限内で評価の更新が新しい感想を優先し、一方に偏った場合は最後の1件を反対側の最新に替える。評価位置は選定のために読んだ新規評価全体の最終更新日時とする。
- 2026-11-30 / Codex。比較中に選んだ感想が消えた場合は、案と評価位置の保存を取り消して次の回に譲る。保存時に選んだ行をロックし、同時実行の保存は最後の案と保留中の案を再確認する。

## Outcomes & Retrospective

対象のローカル検証は通過した。通常の夜間処理は件数を返し、前後の感想と判定は DB で照合できる。実際のモデルの判定精度と人による採用操作は今後確認する。

## Context and Orientation

`apps/api/src/services/assembly/procedure-document-feedback.service.ts` は、要領書を読み、4見出しの感想とその入力を保存する。人の評価は `AssemblyProcedureDocumentFeedbackRating` に入る。`procedure-document-feedback.prompt.ts` は感想を書かせる指示と知識を組み立てる。保存済み入力には文書の文字と写真の読み取り結果がある。

## Plan of Work

`apps/api/prisma/schema.prisma` と加算専用 migration に案と文書ごとのケースを追加する。感想を生成する既存処理と前後を比較する `procedure-document-feedback-learning.service.ts` が、共通の指示文と決定順の採用済み知識を使う。

既定で毎晩 05:40（日本時間）に、評価が20件以上更新され、検討中の案が空の場合に実行する。改訂系列 ID のハッシュで改善用と確認用に分け、既定で最大10件、両側を選ぶ。改善用だけで文章案を作り、選んだ各文書の感想を現在の知識と追加後の知識で再生成する。どちらの感想に元と同じ趣旨があったかは、前後の区別と評価の種別を渡さず、同じ指示で個別に判定する。

## Concrete Steps

リポジトリのルートから次を実行する。

    pnpm --filter @raspi-system/api exec prisma generate
    pnpm --filter @raspi-system/api exec tsc -p tsconfig.build.json --noEmit
    pnpm --filter @raspi-system/api exec vitest run src/services/assembly/procedure-document-feedback-learning.property.test.ts src/services/assembly/procedure-document-feedback-learning.service.test.ts src/services/assembly/procedure-document-feedback.service.test.ts src/bootstrap/__tests__/start-post-listen-schedulers.test.ts

## Validation and Acceptance

全体で外れの再現が減り、有用な感想が減らず、確認用でも外れが増えず有用な感想が減らなければ `PROPOSED` とする。比較できて条件を満たさなければ `NOT_BETTER`、案が空か両側で比較できなければ `NO_PROPOSAL` とする。対象テストでこの分岐、次回の評価位置、名前伏せ、採用済み知識の読み込み、従来のメッセージと版を確認した。

## Idempotence and Recovery

比較後に案とケースを一括で保存する。通信エラー、推論の延期、中断、材料の削除は評価位置を進めず、翌晩にやり直す。migration は表と索引の追加のみで、従来版の API も稼働できる。

## Artifacts and Notes

追加が空のときの既存の版は `4ec8977c7ffb`。本文は業務 AI と DB の間で扱い、ジョブの結果ログには件数だけを残す。対象テストは4ファイル46件が通過した（約9秒）。

## Interfaces and Dependencies

`runProcedureDocumentFeedbackLearning({ signal, dryRun })` は `business_hermes` を使う。`dryRun: true` では `materials` に合成した感想・評価を渡せる。スケジューラは既存の `PROCEDURE_DOCUMENT_FEEDBACK_ENABLED` を使い、時刻と二つの件数は `PROCEDURE_DOCUMENT_FEEDBACK_LEARNING_CRON`、`PROCEDURE_DOCUMENT_FEEDBACK_LEARNING_MIN_RATINGS`、`PROCEDURE_DOCUMENT_FEEDBACK_LEARNING_MAX_DOCUMENTS` で設定できる。

更新（2026-11-30 / Codex）。実装、評価位置の扱い、ローカル検証結果を記録した。
