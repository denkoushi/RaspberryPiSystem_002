# 治具配置ガイドを固定カメラに重ねる

この計画は .agent/PLANS.md に従い、作業と判断が進むたびに更新する。

## Purpose / Big Picture

段取担当者が移動票を読み、選んだ加工機のパレットにどの治具をどの向きで置くかを映像上で確認できるようにする。登録担当者は同じ画面から撮影し、指で枠を描く。段階1では人が見比べる。未配置を意味する「未」は自動判定の結果ではない。

## Progress

- [x] (2026-12-17 09:11Z) feat/jig-placement-guide の差分なしを確認し、承認済み jig-placement-mock.html と既存の境界を確認した。
- [x] (2026-12-17 09:14Z) 段階1のテーブルと管理・端末APIを追加し、Prisma Client生成に成功。
- [x] (2026-12-17 09:18Z) 管理、作業、登録の画面をつないだ。
- [x] (2026-12-17 09:23Z) API 28件、Web 6件に合格し、API・Webの型検査が通った。

## Surprises & Discoveries

既存の resolveScheduleSnapshotForPalletItem の返り値には工程がない。csvDashboardRowId で同じ予定行を読み、readProductionScheduleRowKeyFields の processOrder（工順 FKOJUN）を使える。加工機名は製番に対する機種名と別なのでパレット可視化の機械一覧を使う。

## Decision Log

- 2026-12-17 Codex。配置は品番 fhincd、資源CD resourceCd、パレット番号 palletNo で一意とする。枠は描画順と治具IDを持つ子行にし、台帳の名前やコードの編集を反映する。無効な治具は新規選択・保存を拒否し、既存配置でも案内を止める。誤指示を避けるためである。
- 2026-12-17 Codex。撮影したJPEGは端末ごとの下書きとして保存し、保存時に枠と一緒に確定する。撮り直しや途中離脱で従来の案内を壊さず、次の撮影で古い下書きを回収する。カメラの変更で別の画角に古い枠が重ならないよう、撮影時のカメラと照合する。
- 2026-12-17 Codex。写真の左上を原点として位置・幅・高さを0〜1で表し、モックの右向き矢印を0度として時計回りに90度ずつ指定する。パレット番号を座標に混ぜず、後で位置合わせを追加できるようにする。

- 2026-12-17 Codex。作業と登録は同一画面のタブにし、資源CDと読み取った予定行、パレット番号を共有する。機械を変更すると読み取り結果を破棄する。段取写真と手順書はそれぞれ既存の写真グループと工程別手順書に対応させ、複数候補がある場合だけ選択する。
- 2026-12-17 Codex。固定カメラは管理者が割り当てた有効なものだけを直接撮影する。追跡用の分析を待たず約1秒ごとに取得するため、人物マスクは行わない。画角はパレットに限定する前提。基準写真は専用の永続名前空間 `jig-placement` に保存し、追跡画像の削除対象から外す。配置は読み込んだ updatedAt（未登録なら null）が一致した場合だけ保存する。画面の登録・競合表示は `apps/web/src/pages/kiosk/KioskJigPlacementPage.test.tsx` で確認する。

- 2026-12-17 Codex。黒枠と回転対称の4×4符号を採用。貼る向きに依存せず、既存のsharpとNodeだけでPi5内で処理できる。長辺960px以下で検出し、同じJPEGでは結果を共有する。
- 印刷用は `docs/plans/jig-placement-markers/1.svg` 〜 `4.svg`。白い余白を残し、四隅に1種類ずつ貼り、撮影後は位置を変えない。

- 腕や治具による一時的な遮蔽を許容し、移動後に古い枠が残り続けるのを防ぐため、同じ配置ID・更新日時・カメラの補正結果は最後の成功から3分間だけサーバーで保持する。

### 既知の制約

- 撮影時は検出位置に丸を表示する。4種類がそろわない写真や markers 内の fileKey が写真と異なる配置は旧配置と同じ点線。マーク付き配置は補正済みの実線だけを表示し、初回成功前・期限切れ・鏡像や極端なつぶれの検出時は枠を隠す。
- 写真を書き込んだ直後にプロセスが停止すると、DBから参照されない写真が残りうる。
- 段取場カメラの映像は人物マスクなしで端末に表示される。扱いはユーザーに確認中。

## Outcomes & Retrospective

段階1のローカル実装を完了した。APIの初回型検査でZodの数値変換の入力型が広すぎたため、文字列または数値に型を限定し、同検査のみ再実行して成功した。実DB、ブラウザ、カメラ実機での確認は未実施。integrationPending。PR、CI、main統合、実機反映は今回扱わない。

## Context and Orientation

apps/api/prisma/schema.prisma がDB定義で、apps/api/src/routes/index.ts が /api 配下の入口。apps/api/src/services/pallet-visualization/ の機械と日程の処理、apps/api/src/services/pallet-tracking/pallet-tracking-camera.service.ts の takeSnapshot（住所復号、コマ取得、JPEG正規化）を利用する。apps/web/src/App.tsx が画面の入口。移動票の製造order番号は予定行の検索用で、製番は表示にだけ使う。

## Plan of Work

段階1の最初の節目では apps/api/prisma/migrations/ に追加専用のSQLを置き、apps/api/src/services/jig-placement/ で台帳、機械ごとのカメラ、撮影、配置の読み書きを実装する。apps/api/src/routes/jig-placement.ts で管理はADMIN、端末は既存パレット可視化と同じ端末鍵と回数制限を使う。認証失敗、範囲外の枠、撮影時と異なる条件を拒否できれば次へ進む。

次の節目では apps/web/src/features/jig-placement/ に共通の画像と枠を置く。作業は左に映像、右に加工機、パレット、スキャン、予定、治具一覧、段取写真・手順書を置く。登録は右にスキャン、品番、資源CDとパレット、撮影、枠一覧、治具と向き、保存を並べる。apps/web/src/pages/admin/ に台帳とカメラ選択を追加する。作業と登録は同じキーを引き継ぐ。

最後に下記の指定検査で両側の契約を確認する。段階2の最初に四隅のマークから写真と映像のずれを補正する。今後はDGXで枠の自動検出と種類・位置の判定を行い製番とともに記録する。段階3では合格時だけ MachinePalletItem に登録する。DGX連携と段階3は今回の実装には含めない。

## Concrete Steps

依存関係を用意済みの作業ディレクトリ直下で以下だけを実行する。生成と型検査は終了コード0、テストは全件成功を期待する。

    pnpm --filter @raspi-system/api exec prisma generate
    pnpm --filter @raspi-system/api exec tsc -p tsconfig.build.json --noEmit
    pnpm --filter @raspi-system/web exec tsc --noEmit
    pnpm --filter @raspi-system/api exec vitest run src/routes/__tests__/jig-placement.test.ts src/services/jig-placement src/services/pallet-tracking
    pnpm --filter @raspi-system/web exec vitest run src/pages/kiosk/KioskJigPlacementPage.test.tsx src/features/jig-placement

## Validation and Acceptance

管理は /admin/jig-placement、作業は /kiosk/pallet-visualization/jig-placement、登録は同じパスに ?mode=register を付ける。別途DB適用済みの環境での受入例として、管理者がバイスを有効登録し、資源に有効なカメラを割り当てる。端末で同じ資源の移動票を読み、パレット1で未登録から撮影し、ドラッグした枠にバイスと90度を指定して保存する。作業で水色の点線と下向き矢印が出て一覧は「未」、パレット2に切り替えると1の枠が消える。写真と手順書は対象品番で開く。今回は実機・画面確認を行わない。

## Idempotence and Recovery

下書きと配置にNULL許容の markers 列を追加し、既存行はマーク無しとする。DB適用前には別途バックアップを取り、切り戻しは旧アプリに戻して追加データを保持する。配置の再登録は同一キーを置換する。保存失敗時は確定済みの写真と枠を維持し、再撮影または再保存する。

## Artifacts and Notes

対象は既存worktreeのみ。新しいマイグレーションは作成だけとしDBに接続しない。

## Interfaces and Dependencies

Fastifyの /api/kiosk/jig-placement と /api/jig-placement/admin でZodにより入力を検査する。JPEGの保存は getFileStorageRuntime().store.writeBatch を使う。Webは apps/web/src/features/work-instructions/useSelfInspectionWorkInstructions.ts と同じ検索フックと既存ビューアーを使い、移動票の解決結果から品番を渡す。

初版は承認済みモックと段階1の実装境界を残すために作成した。

段階1の完了時に実装した画面と保存方法、検証結果を追記し、実機での受入と区別した。
