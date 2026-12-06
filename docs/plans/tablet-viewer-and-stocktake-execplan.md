# 閲覧用タブレットで配膳・照合を軽く見る(A)と、12月末の棚卸しの準備(B)

この ExecPlan は生きた文書であり、`Progress`、`Surprises & Discoveries`、`Decision Log`、`Outcomes & Retrospective` を作業のたびに更新する。形式は `.agent/PLANS.md` に従う。

## Purpose / Big Picture

現場のタブレット(aiwa JA2-TBA1002、Android 12、MT8168B、RAM 4GB、画面 800x1280 縦、CSS 幅 800px)で、スマホが入力した配膳(どの部品をどの棚に置いたか)と照合(移動票と現品票が合っていたか)を見たい。今は Chrome で `/kiosk/inventory/haizen` を開いており、重くて使いにくい。

A が終わると、タブレットの「閲覧」アプリを開くだけで、1画面目に棚の一覧が出て、棚を押すと棚の写真が画面幅いっぱい(800x600)で出て、その棚の部品が並ぶ。照合の記録にも切り替えられる。データと写真はタブレットの内部ストレージに保存してあり、画面はそこから表示する。Wi-Fi があるときだけ裏で取り直す。回線の無い場所でも、最後に取った内容で見られる。

B が終わると、12月末の棚卸しで、Excel の対象部品リストを取り込み、スマホで対象ごとに棚を紐づけ(既存の棚の機能)、対象を3枚撮影し、移動票か現品票のバーコードを読んで紐づけて保存できる。票が破れて読めないものは、写真を見て人が後から目で照合する。その照合は、タブレットと Pi4 のキオスクで見られ、PDF をメールで送って PC から紙に印刷もできる。

## Progress

- [x] (2026-12-05 09:00 JST) 現状の調査と計画書の初版。
- [x] (2026-12-05 JST) ユーザーの合意: モックの形と端末内保存の形で進める。
- [ ] B の Excel 見本(ユーザーは自宅のため、次の営業日に受け取る)。
- [x] (2026-12-05 JST) A-1 閲覧用のデータ一式(サーバー)。#3300 で本番反映。
- [x] (2026-12-05 JST) A-2 閲覧ページ(画面)。#3300 で本番反映。
- [x] (2026-12-05 JST) A-3 閲覧アプリ(Android)。#3300、写真の直しは #3304(0.6)。
- [x] (2026-12-05 JST) A-4 タブレットへの導入と実機の計測。導入・端末登録・開く時間・圏外表示を確かめた(下の観察)。Chrome の画面との比較は、専用アプリで運用するため行わない(Decision Log)。
- [x] (2026-12-05 JST) B 第1弾: 対象部品の表、スマホでの棚・写真3枚・票の記録、閲覧タブレットの「棚卸し」一覧と PDF メール、管理画面の CSV 取り込み(feat/stocktake-prep-phase1)。
- [ ] B 第2弾: Excel の対象部品リストの取り込み(見本を受け取ってから)。

## Surprises & Discoveries

- 観察: 今の配膳画面 `/kiosk/inventory/haizen` は `apps/web/src/App.tsx` で `MobileSyncProvider` の中に置かれている。この中では、画面を開くだけでスマホ用の同期係(購買・生産日程などの全データの取り込み、送信キュー)が動く。
  証拠: `App.tsx` の `<Route element={<MobileSyncProvider>...}>` の子に `/kiosk/inventory/haizen*` がある。
  注意: これがタブレットの重さの主な原因だという見込みは、まだ測っていない。A-4 で今の画面と新しい画面の開く時間を実測して確かめる。
- 観察: 棚の写真は保存時に長辺 800px、JPEG 品質 0.8 に縮めている(`apps/web/src/features/mobile-placement/shelfPhoto/resizeShelfPhoto.ts`)。タブレットの CSS 幅と同じなので、拡大せずに幅いっぱいで出せる。サーバーの変更は要らない。
- 観察: 照合の記録(`GET /mobile-placement/verify-records`)は文字だけで、画像は含まない。モックの「移動票/現品票」の欄は、記録の `transfer`(移動票の値)と `actual`(現品票の値)を並べた文字の箱なので、管理者だけが見られる読取画像(`scan-frames`)は使わない。
- 観察: スマホの配膳アプリ `apps/android-haizen-shell` には、アプリを閉じていても Wi-Fi のとき 30 分ごとにデータを落とす仕組み(`LocalDataPrefetchWorker`、`androidx.work`)と、落としたファイルを画面へ渡す仕組み(`MainActivity.localDataResponse` が `/__haizen-native/local-data/<key>` を横取りして返す)が既にある。データは `GET /kiosk/mobile-local-data/versions?format=2` と `GET /kiosk/mobile-local-data/<dataset>` で配られ、今の種類は `purchase`、`schedule`、`placements`、`purchaseEnrichment` の4つ(`apps/api/src/routes/kiosk/mobile-local-data.ts`)。棚の一覧と照合の記録は含まれていない。
- 観察: 画面そのもの(HTML と JS)を圏外で開くための Service Worker(`apps/web/public/sw.js`)は、`/kiosk/mobile-placement` 以下と `/kiosk/purchase-order-lookup` だけを対象にしている(`isMobileAppShellPath`)。新しい閲覧ページはこの判定に足さないと圏外で開けない。
- 観察: `apps/android-haizen-shell/app/build.gradle.kts` には今は flavor(同じソースから作り分ける設定)が無い。カメラの権限は `src/main/AndroidManifest.xml` にある。

- 観察(A-4、2026-12-05): Tailscale の ACL は変えずに、タブレットから Pi5 の 443/8443 に届いた。端末登録は管理者のログインが要るため、ユーザーが Mac のターミナルで登録用の手順を動かし、キーは画面に出さずにアプリへ入れた。
- 観察(A-4): 半角空白を含む棚番号(26棚中24棚)の写真が取れなかった。`URLEncoder` が空白を `+` にしていたため。#3304 で `%20` にした。
- 観察(A-4): 実機の計測(画面の撮影で判定、1回あたり約1秒の誤差を含む)。ホームから戻る: 約2.7秒。裏で終了された後に開く: 約7秒。Wi-Fi を切って裏で終了された後に開く: 約9秒で写真付きの一覧が出た(圏外表示を確認)。
- 観察(A-4): adb の `am force-stop` の直後に開くと、画面が黒いまま止まることがあった(描画用のプロセスが起動しない)。ホームから戻る、`am kill` の後に開く、端末の再起動後は毎回開いた。普段の使い方では起きない見込みだが、現場で黒い画面が出たら、この記録を手がかりにする。
- 観察(A-4、2026-12-05): #3306 と #3307 の反映後、実機で、下のバー・棚の写真の固定・番号の検索を確かめた。閲覧アプリ 0.6(6) を Pi5 に公開した。裏で終了された後に開くと、約8秒で写真付きの棚の一覧が出た(前回の約7秒とほぼ同じ)。
- 観察(A-4、2026-12-05): このタブレットの Chrome には端末の鍵が入っておらず、`/kiosk/inventory/haizen` はデータの問い合わせがすべて 401 で、一覧が出なかった。

## Decision Log

- Decision: 他社のブラウザ(Firefox、Kiwi など)は入れない。自前の「閲覧」アプリ(WebView の全画面アプリ)と、タブレット専用の軽い閲覧ページで見る。
  Rationale: Android の他社ブラウザも中身は同じ Chromium 系で、端末の非力さは変わらない。重さを減らすには、画面が読むデータと動く処理を減らす方が効く。アプリにすれば、閉じている間も裏でデータを落とせる(スマホの配膳アプリで実績あり)。
  Date/Author: 2026-12-04 / Claude、ユーザーに説明済み
- Decision: 画面は承認待ちのモック https://claude.ai/artifact/RAj8BhPDmt99CXpL4gHW8y の形にする。上に「配膳の場所/照合の記録」の切り替えと番号の入力、棚のカードを2列、棚を開くと写真 800x600 と部品一覧、照合は行の一覧と、置いた棚の写真、移動票/現品票の値。
  Rationale: ユーザーはモックを見て質問に答えた。明示の「この形で」はまだ無いので、合意を取ってから実装する。
  Date/Author: 2026-12-05 / Claude
- Decision: 表示は端末内に保存したデータと写真だけから行い、サーバーとの通信は裏の同期だけにする(ユーザーの希望「基本は内部ストレージから参照で、background で同期」)。
  Rationale: 表示のたびに通信を待たないので速く、回線の無い場所でも見られる。スマホの計画(`docs/plans/mobile-local-first-sync-execplan.md`)と同じ方針。
  Date/Author: 2026-12-05 / ユーザー、記録 Claude
- Decision: 閲覧アプリは `apps/android-haizen-shell` の flavor「viewer」として作る(新しいモジュールにしない)。viewer ではカメラの権限、ML Kit、`ScanActivity` を外し、開始ページを閲覧ページにし、アプリ ID を `jp.raspisystem.haizen.viewer` にする。
  Rationale: 裏の取得、横取り、更新の仕組みをそのまま共有でき、直しが一か所で済む。権限は flavor 別の `src/viewer/AndroidManifest.xml` で `tools:node="remove"` を使えば外せ、ML Kit は `phoneImplementation` のように flavor 別の依存にすれば viewer に入らない。A-3 の最初にこれが組めることを確かめ、組めなければ別モジュールに切り替えてここに記録する。
  Date/Author: 2026-12-05 / Claude
- Decision: 閲覧に要るデータは、新しいデータ種類 `viewer` 1つにまとめて既存の配布の仕組みで配る。中身は棚の一覧(棚コード、名前、写真の版 `photoUpdatedAt`)、配膳の今の置き場(今の `haizen-overview` と同じ行)、照合の記録(直近 7 日)。棚の写真は、アプリが `viewer` の棚の一覧を見て、写真の版が変わった棚だけ `GET /mobile-placement/shelves/:code/photo` で落とし、内部ストレージに保存する。
  Rationale: 既存の `placements` は部品検索用の全件で、棚の一覧と照合の記録を含まない。閲覧に要らない購買・生産日程を落とさないことで、タブレットの負荷を減らす。1つにまとめると、版の比較と取り込みが1回で済む。
  Date/Author: 2026-12-05 / Claude
- Decision: B の取り込み形式(列、シート)は Excel の見本を受け取ってから決める。それまで表の設計を書かない。
  Rationale: 見本なしに決めると作り直しになる。12月末の期限があるので、見本はすぐユーザーに頼む。
  Date/Author: 2026-12-05 / Claude
- Decision: Chrome の配膳画面との開く速さの比較は行わない。
  Rationale: タブレットは専用の閲覧アプリで運用するので、Chrome の画面と比べる意味が無い。ユーザーの指摘で決めた。
  Date/Author: 2026-12-05 / Claude、ユーザーの指摘

## Outcomes & Retrospective

(作業が進んだら書く)

## Context and Orientation

このリポジトリは、工場の現場端末(Raspberry Pi 4 のキオスク、Android スマホ)と、サーバー役の Raspberry Pi 5 からなる。サーバーは `apps/api`(Fastify と Prisma、TypeScript)、画面は `apps/web`(React、Vite、TanStack Query)。スマホ向けの Android アプリは `apps/android-haizen-shell`(Kotlin、WebView で `https://raspberrypi.tail7312a3.ts.net:8443/kiosk/mobile-placement` を開く入れ物)。

「配膳」は、移動票で運ばれた部品をどの棚に置いたかの記録。画面は `apps/web/src/pages/kiosk/KioskHaizenPage.tsx`、データは `apps/web/src/api/hooks/haizen-overview.ts` の `useHaizenOverview`(置き場の行)と `useHaizenShelves`(登録済みの棚、`GET /mobile-placement/registered-shelves`)。「照合」は、移動票と現品票のバーコードを読んで部品が合っているかを確かめた記録で、画面は `KioskHaizenVerifyHistoryPage.tsx`、データは `apps/web/src/api/hooks/haizen-records.ts` の `useHaizenVerifyRecords`(`GET /mobile-placement/verify-records?days=`)。棚の写真は `HaizenShelfPhoto` が `useShelfPhoto` で取る。

「端末内のデータ配布」は `apps/api/src/routes/kiosk/mobile-local-data.ts` と `apps/api/src/services/mobile-placement/mobile-local-data.service.ts`。`/versions` が各データ種類の版を返し、端末は版が変わった種類だけを `/:dataset?version=&format=2` で取る。端末はクライアントキー(端末登録 ClientDevice のキー)で認証する。

Android アプリの裏取得は `LocalDataPrefetchWorker.kt`(Wi-Fi のとき 30 分ごと)。落としたファイルは `filesDir/local-data/<key>.json`。画面には `MainActivity.kt` の `localDataResponse` が `/__haizen-native/local-data/<key>` として返す。種類名の許可は `LocalDataVersions.isValidKey`。

## Plan of Work

### Milestone A-1: 閲覧用のデータ一式(サーバー)

`mobile-local-data.service.ts` に種類 `viewer` を足す。版は、棚(件数、最終更新、写真の版)、置き場(`placements` と同じ件数・更新日時・チェックサム)、照合の記録(直近 7 日の件数と最終の `verifiedAt`/`recheckedAt`)から作る。中身は `{ shelves, placements, verifyRecords }` で、それぞれ今の `registered-shelves`、`haizen-overview`、`verify-records?days=7` の応答と同じ形にする(同じサービス関数を呼ぶ)。ルートの `z.enum` に `viewer` を足す。`format=2` の全件1回取得でよい(小さいため分割しない)。

受け入れ: `apps/api/src/routes/kiosk/__tests__/mobile-local-data.route.test.ts` に、`viewer` が版を返すこと、同じ版なら 304、中身に3つの鍵があること、を足して通る。

### Milestone A-2: 閲覧ページ(画面)

新しいページ `/kiosk/viewer` を `apps/web/src/pages/kiosk/KioskViewerPage.tsx` に作る。`App.tsx` では `MobileSyncProvider` の外に置く。データは、アプリの中なら `/__haizen-native/local-data/viewer`、棚の写真は `/__haizen-native/shelf-photo/<棚コード>` から読み、通信しない。アプリの外(PC の確認用)では `GET /kiosk/mobile-local-data/viewer` を1回読む。`isMobileAppShellPath` と `sw.js` の判定に `/kiosk/viewer` を足し、画面そのものも圏外で開けるようにする。見た目はモックどおり。既存の部品(`haizenDueRows`、`haizenSearch` の検索、`effectiveVerifyResult`、`normalizeMachineName`)を使い回す。写真は棚を開いたときだけ読み、一覧のカードは小さい表示にする(一覧で 800px の写真を何十枚も展開しない)。

受け入れ: `KioskViewerPage.test.tsx` で、保存データから棚の一覧・棚の詳細・照合の記録が出る、通信の関数が呼ばれない、を確かめる。Mac で画面を立ち上げ、800x1280 で見た目をモックと突き合わせる(`ui-review` スキル)。

### Milestone A-3: 閲覧アプリ(Android)

`build.gradle.kts` に flavor `phone`(今のまま)と `viewer` を足す。viewer は開始ページ `/kiosk/viewer`、アプリ ID `jp.raspisystem.haizen.viewer`、カメラ権限と ML Kit と `ScanActivity` を外す。`LocalDataPrefetchWorker` は flavor ごとに取る種類を変える(phone は今の4つ、viewer は `viewer` だけ)。viewer では `viewer.json` を取ったあと、棚の写真の版が変わった棚だけ写真を `filesDir/local-data/shelf-photos/<棚コード>.jpg` に落とし、使われなくなった写真を消す。`MainActivity` に `/__haizen-native/shelf-photo/<棚コード>` の横取りを足す(棚コードは許可した文字だけ通す)。アプリを開いたときにも1回取得を走らせる。

受け入れ: `./gradlew testPhoneDebugUnitTest testViewerDebugUnitTest assembleViewerDebug assemblePhoneDebug` が通る。viewer の APK の権限一覧にカメラが無い(`aapt dump permissions`)。phone の APK の中身が今と同じ動きをする(既存テストが通る)。

### Milestone A-4: タブレットへの導入と計測

Pi5 の復電後に行う。タブレットから Pi5 に届くか確かめる(Tailscale は 12/4 に入れて Tailnet Lock 署名済み。ACL が届かせない場合は、管理画面を変える前にユーザーに聞く)。端末登録(ClientDevice)は本番データの変更なので、先にユーザーに聞く。新しいアプリで、起動から棚の一覧が出るまでの時間を測り、ここに記録する。Wi-Fi を切っても表示できることを確かめる。

### Milestone B: 棚卸し(12月末、詳細は Excel 見本の後)

流れは次のとおり。管理画面で Excel の対象部品リストを取り込む。スマホで対象を選び、置いてある棚を紐づける(既存の棚の機能)。対象を3枚撮影する。移動票か現品票のバーコードを読んで紐づけて保存する。読めないものは写真だけで保存する。タブレットと Pi4 のキオスクで、対象ごとの写真3枚と紐づけ結果を見て、人が目で照合する。照合用の資料を PDF にしてメールで送り、PC から印刷する(組立の `apps/api/src/routes/assembly/procedure-manual-mail.ts` と同じ送り方)。

新しい表と写真の保存場所が要るため、本番データを変える PR になる(Fable と Gemini のレビュー対象)。

第1弾(Excel 見本の前に作れる所)の中身:
- 表: `StocktakeTarget`(機種名・製番・品名・個数・品番・棚・票)と `StocktakeTargetPhoto`(対象ごとに 1〜3 枚)。既存の表は変えない。migration `20261205230000_add_stocktake_targets`。
- スマホ(配膳アプリ `/kiosk/mobile-placement/stocktake`): 対象の一覧、棚を選ぶ、写真3枚、移動票か現品票のバーコードを読んで紐づける。票で対象を探せる。
- タブレット(閲覧アプリ `/kiosk/viewer` の「棚卸し」): 一覧と済み具合、写真3枚、PDF をメールで送る(全部か未完了だけ)。送り方は組立要領書の Gmail 送信と宛先の決まりを使う。
- 済みの判定は `packages/slip-match-core/src/stocktake.ts` の `isStocktakeComplete`(API と画面で共通)。
- 対象を入れる最小の手段: 管理画面 `/admin/stocktake` の CSV 取り込み(列: 機種名・製番・品名・個数・品番。製番と品番で同じ対象を更新)と全件削除。第2弾の Excel 取り込みは、`apps/api/src/services/stocktake/stocktake-import.ts` の行の形に変換して同じ保存処理に渡す。

第2弾:
- 対象リストの到着前から棚ごとに記録し、現場の個数は `countedQuantity`、対象リストの印は `listed` に保存する。
- 票の読み取りや生産日程の検索で部品を決める。部品未定の記録はスマホとタブレットから後で紐づける。
- 同じ製番・品番の棚と個数の合計を表示し、棚と現場の個数を PDF に載せる。
- CSV 取り込みと対象リストの全件削除では、棚・個数・写真・票がある現場記録を保持する。

## Concrete Steps

作業場所は `/Users/tsudatakashi/Library/Cursor-SSD/RaspberryPiSystem_002-worktrees/feat--tablet-viewer-and-stocktake`(branch `feat/tablet-viewer-and-stocktake`)。

    pnpm --filter @raspi-system/api exec vitest run src/routes/kiosk/__tests__/mobile-local-data.route.test.ts
    pnpm --filter @raspi-system/web exec vitest run src/pages/kiosk/KioskViewerPage.test.tsx
    cd apps/android-haizen-shell && ANDROID_HOME=~/Library/Android/sdk JAVA_HOME=/opt/homebrew/opt/openjdk@17 ./gradlew testPhoneDebugUnitTest testViewerDebugUnitTest assembleViewerDebug

(パッケージ名は実装時に `package.json` で確かめて直す。)

## Validation and Acceptance

A の完成は、タブレットで閲覧アプリを開くと、通信を待たずに棚の一覧が出て、棚を押すと写真が幅いっぱいで出て、Wi-Fi を切っても同じように見られること。開く時間を A-4 で実測して記録する。

## Idempotence and Recovery

データ配布は読み取りだけで、何度取っても同じ。アプリは別 ID なので、スマホの配膳アプリに影響しない。閲覧ページは新しい URL なので、既存の画面を変えない。戻すときはアプリを消し、ルートを外す。

## Interfaces and Dependencies

`GET /kiosk/mobile-local-data/viewer?version=&format=2` は `{ version, dataUpdatedAt, shelves, placements, verifyRecords }` を返す。アプリの横取りは `/__haizen-native/local-data/viewer` と `/__haizen-native/shelf-photo/<棚コード>`。新しい外部ライブラリは使わない。
