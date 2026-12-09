# 検査図面テンプレート作成をタブレット(aiwa JA2-TBA1002)で行う ExecPlan

This ExecPlan is a living document. Keep `Progress`, `Surprises & Discoveries`, `Decision Log`, and `Outcomes & Retrospective` up to date. Follow `.agent/PLANS.md`.

## Purpose / Big Picture

今は検査図面テンプレート(図面に丸数字の測定点を置き、基準値と公差を入れた雛形)をキオスク(Pi4、1280px 横長の画面)でしか作れない。棚卸で導入中の aiwa のタブレット(Android、閲覧アプリ `apps/android-haizen-shell` の WebView で Web 画面を表示、画面 800x1280 縦 / 1280x752 横、計算資源が小さい)でも、同じテンプレートを一覧から探し、新規作成・編集・保存できるようにする。

完成すると、タブレットの閲覧画面で「⋮」(ほかの画面)→「検査図面」を押すとタブレット向けの一覧が開き、テンプレートの編集や図面ライブラリからの新規作成ができる。作成画面は縦でも横でも使え、指で図面を動かし・拡大し、丸数字を置き、専用の数字キーで基準値と公差を入れて「保存」できる。

承認済みのモックが見た目と操作の正本である: `docs/design-previews/inspection-drawing-tablet-mock.html`(ブラウザで開くと縦・横の切替つきで動く)。実装はこのモックと突き合わせる。

キオスク(Pi4)の既存画面 `apps/web/src/pages/kiosk/KioskInspectionDrawingCreatePage.tsx` とその見た目・契約(KB-399 のヘッダー2行、`e2e/inspection-drawing-create-header-layout.spec.ts`)は変えない。

## Requirements (ユーザー承認済みの決定)

入口: 閲覧画面の「⋮」メニュー(`apps/web/src/features/kiosk/viewer/ViewerMoreMenu.tsx` の `viewerMoreTiles`、ホストは `apps/web/src/pages/kiosk/KioskViewerPage.tsx` の `selectMobile`)に「検査図面」タイルを足す。押すとタブレット向けの一覧を出す。

一覧: キオスクの一覧(`apps/web/src/pages/kiosk/KioskInspectionDrawingLibraryPage.tsx`)の項目とボタンを全部残す。テンプレート行は 品番/図面名/工程/資源/点/更新/検査数 と 編集・帳票・雛形・履歴・無効。図面ライブラリ行は 図面名/登録 と 切削・研削(新規)・名称。絞り込みは 品番・図面名・工程・資源CD・無効OFF/ON・再読込。縦はテンプレート/図面ライブラリを切り替え、横は左右に並べる。戻ると絞り込みを1つの帯にまとめる。図面はライブラリから選ぶだけで、タブレットからのアップロードは入れない。

作成画面(縦 800x1280): 上の1行に 戻る・品番と版(押すと窓が開き、品番/工順/工程/検査数(指定数は数の欄)/テンプレ名/図面(既存から選択)/資源/保存範囲(改版時だけ)/履歴 を編集)・丸数字/矢視/寸法(X/Y)・AI案・…(テスト入力/ガイド試行/全削除/取消)・保存。その下に図面(残りの高さ全部。開いた時は高さいっぱいに拡大し、「全体を表示」ボタンを置く)、点の帯(折り返し、最大6段、未入力の印)、点の設定(測定点⇄入替・名称・通し/面・呼び径・直接入力/基準値・上限公差・下限公差を1行、桁に合わせた幅/図面から読んだ値の候補)と専用数字キー(7 8 9 ⌫ / 4 5 6 C / 1 2 3 − / 0 . ± 次へ)、一点削除と位置の微調整。

作成画面(横 1280x752): 左に図面(幅800)、右(幅480)に点の帯・設定・候補と一点削除と微調整・数字キー。

操作: 1本指で図面を移動、触って離すと点を置く(移動10px未満なら「置く」と判定)、丸数字の長押しで移動(動かす間は指の上に表示)、2本指で拡大。点を選ぶとその点へ寄って3倍(すでに自分で拡大していればその倍率を保つ)。矢視は図面を1回、寸法は2回押して置く。AI案は点の帯に出して ✓/✕、「すべて承認」、未配置の案は「置く」を押してから図面を押す。入替・削除・承認・却下・全削除は「元に戻す」で戻せる(次の操作まで残す)。

重さ対策: 画面のコードは端末に保存(既存の仕組みで足りるか確認)。ライブラリ一覧と名称・呼び径の選択肢は裏で取得。開いた図面画像は端末に残す。編集は端末内だけで行い、下書きを都度端末に保存する。OCR と AI案はサーバーのまま。拡大・移動は図面1枚を CSS transform で動かし、丸数字の逆拡大は倍率が変わった時だけ計算する。図面は今の 4096px 幅のまま(解像度を下げない)、重さは実機で測る。

保存: 「保存」を押した時だけ送って結果を出す(裏で黙って送らない。版がぶつかるため)。圏外で「保存」を押したら「未送信」と分かる状態で端末に残し、つながったら自動で送り、結果を出す。版がぶつかったら下書きを消さずに残して知らせる。

画面の向き: 検査図面の画面だけ縦横の回転を許す。棚の閲覧などほかの画面は今の縦固定のまま。閲覧アプリ(`apps/android-haizen-shell/app/src/main/AndroidManifest.xml` は今 `screenOrientation="portrait"`、`MainActivity.kt` に `HaizenNative` という JS 連携口がある)に向きを切り替える口を足し、回転で Activity が作り直されて WebView が再読込みされないようにする(`configChanges`)。Web 側はその口があるかを確かめてから呼ぶので、古いアプリでも縦で動く(Web の反映がアプリ更新に依存しない)。

## Context and Orientation

API: `apps/api/src/routes/part-measurement/visual-templates.ts` ほか。書き込みは `allowWriteKiosk`(`apps/api/src/routes/part-measurement/index.ts`)で、登録済み端末キー(x-client-key)を受け付けるので、タブレットから API 変更なしで使える見込み(実装中に確かめ、違えば Surprises に書く)。

Web: 作成画面の部品は `apps/web/src/features/part-measurement/inspection-drawing/`、保存は `apps/web/src/pages/kiosk/kioskInspectionDrawingCreateSave.ts`、下書きは `inspectionDrawingCreateDraft.ts`、指の判定は `inspectionDrawingCanvasPointer.ts`(テストあり)。端末保存と未送信の仕組みは `apps/web/src/features/mobile-placement/`(`local-data/mobileLocalDataStore.ts`、`haizen/offline/haizenOfflineQueueStore.ts`、`connectivity.ts`、`sync/networkGate.ts`)に既にあるので、新しく作らずに使う。

## Plan of Work (段階)

段階1 共有ロジックの切り出し: キオスクの作成画面から、状態・保存・下書き・点の操作などのフックを、見た目を変えずに切り出す。合格条件はキオスク作成画面の既存テストとヘッダー E2E が変わらず通ること。段階2 入口タイルとタブレット一覧。段階3 作成画面の縦横レイアウトと専用数字キー。段階4 指の操作と拡大。段階5 端末保存・下書き・未送信。段階6 閲覧アプリの回転許可。段階ごとに親が差分と画面を確かめてから次へ進む。

OCR の文字をまとめて端末に取り込む案は今回は入れない(今の `GET /visual-templates/{id}/ocr` は要約だけを返す)。段階5の後に実際のデータ量を測って別に決める。

## Validation

各段階で、触った部品の型チェックと関係するテストだけを回す。画面はブラウザ枠を 800x1280 と 1280x752 にして、モックと突き合わせる。ピンチと長押しはマウスで確かめられないので、指の判定はユニットテストで固定する。

## Progress

- [x] 段階1 共有ロジックの切り出し。Web 型チェックと指定の Vitest 496 件が成功。ヘッダー E2E は未実行。
- [ ] 段階2 入口タイルと一覧を実装。型チェックと ESLint は成功。指定の Vitest は56件中55件成功（追加4件は成功）。
- [ ] 段階3 作成画面のレイアウト、数字キー、取消を実装。型チェックと Vitest 489件（追加6件）は成功。ESLint の import 順1件を修正し、指定回数に従い再実行は省略。
- [ ] 段階4 タブレット専用の指操作と拡大を実装。型チェックと ESLint は成功。Vitest は503件中499件成功（指操作の純粋関数10件と段階3のテストを含む）。追加の統合テスト4件は表示枠の取得方法を修正し、指定回数に従い再実行は省略。
- [x] 段階5 下書き、未送信の再送、一覧・選択肢・図面画像の端末保存。親の確かめで関係テスト1257件合格(数字キーの入力待ちと一覧の行き先の古い期待値をテスト側で直した)。
- [x] 段階6 閲覧アプリ 0.10(versionCode 10)に `HaizenNative.setRotationAllowed` を足し、`configChanges` で回転時の再読込みを防ぐ。新しいページは縦に戻す。Web は作成画面の間だけ許可し、口の無い古いアプリでは縦のまま。

## Surprises & Discoveries

- `KioskInspectionDrawingEditPage` は検査票の編集画面。テンプレートの新規作成と改版は `KioskInspectionDrawingCreatePage` に同居する。
- キオスクの「元に戻す」は番号入替に付く。段階3ではタブレットの取消を次の操作まで保持し、AI案の却下は取消が消える時点で記録する。
- 閲覧画面の既存テストはメニューのボタン数を6個と固定しており、「検査図面」の追加でその1件が失敗する。
- 配信中のワーカー `apps/web/public/sw.js` は検査図面のURLを対象にしていなかったため、圏外で編集画面を開けなかった。対象に `/kiosk/viewer/inspection-drawing` 以下を足した。
- 改版APIの詳細DTOには更新時刻がなく、グループ改版では元の版を条件に渡せない。再送前に有効版と兄弟グループを確認し、HTTP 409では下書きを保持する。確認から書き込みまでの競合を原子的に防ぐ契約はない。

## Decision Log

- 2026-12-09: 上記 Requirements はモック(claude.ai artifact LWWs9jQN43Z4CvD11Lfpgx)とともにユーザー承認済み。キオスク画面は変えず、タブレット用は別の外枠でロジックを共有する。
- 2026-12-09 段階1では `useInspectionDrawingEditor` に図面・点・保存をまとめ、読込・差し替え・保存で同期する状態を同じフックで扱う。資源、図面、点の操作などを用途別に返し、キオスク側で描画と遷移先を決める。
- 2026-12-09 段階2では `useInspectionDrawingLibrary` に一覧の共通処理を切り出し、タブレットの編集・新規作成は既存キオスク作成画面のURLを使う。
- 2026-12-09 段階3ではタブレット作成画面を専用URLに移し、共有フックを維持したまま縦横のグリッドだけを切り替える。未配置のAI案は、タブレットでは図面に置いてから承認する。
- 2026-12-09 段階4では既存ズームの下限を全体表示として使う。画像と重ね表示を1層にまとめ、操作中は CSS transform を更新する。寸法は1タップ目で基準点、2タップ目で線の位置を決め、既存の矢視先端をもう一端に使う。
- 2026-12-09 段階5では端末キーと編集対象ごとに下書きを保存する。新規は編集URLに識別子を付ける。「保存」で確定したデータだけを既存キューに入れ、閲覧アプリ再起動後も既存のWi-Fi・有線接続判定で再送する。モックには保存中の表示があるため維持し、未送信と競合は保存ボタンの直下に表示する。

## Outcomes & Retrospective
