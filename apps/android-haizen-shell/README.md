# 配膳 Android シェル（Milestone 2）

既存の配膳Web画面をWebViewで開き、現品票の撮影ボタンから端末内OCRを起動します。
ML KitのLatinモデルはAPKに同梱されます。製番候補の補正・業務操作にはサーバー接続が必要です。
仕様は [ExecPlan](../../docs/plans/android-haizen-shell-ocr-execplan.md) を参照してください。

## ビルド・インストール

独立したGradleプロジェクトです。JDK 17、Android SDK 34を使用します。
このディレクトリで `local.properties` の `sdk.dir` または `ANDROID_HOME` を設定して実行します。
依存関係の初回取得には開発端末のネット接続が必要です。

```sh
./gradlew testDebugUnitTest
./gradlew assemblePhoneDebug
adb install -r app/build/outputs/apk/phone/debug/app-phone-debug.apk
adb shell am start -n jp.raspisystem.haizen.shell/.MainActivity
```

Windowsでは `gradlew.bat` を使用します。アプリ名は「配膳」、パッケージは
`jp.raspisystem.haizen.shell` です。旧OCR計測スパイクとは別アプリになります。
同じ署名鍵を保持して更新してください。

## 端末の固定(管理者にする)

1. 固定する前に USB デバッグを有効にし、そのままにします。無効だと、暗証番号を忘れたりアプリが落ち続けたりしたときに、初期化しか復旧手段がない場合があります。
2. 次のコマンドでアプリを入れ、管理者にします。設定 → アカウントですべてのアカウントを外すのは、`dpm set-device-owner` の実行時だけです。実行後は Google アカウントを入れ直せます。

   - phone は `jp.raspisystem.haizen.shell`
   - viewer は `jp.raspisystem.haizen.viewer`
   - grinding は `jp.raspisystem.haizen.grinding`

   ```sh
   adb install -r <APK>
   adb shell dpm set-device-owner <applicationId>/jp.raspisystem.haizen.shell.KioskAdminReceiver
   ```

   電源ボタンの長押しがアシスタントになっている端末(Xperia など)は、固定中に電源メニューが出ません。`adb shell settings put global power_button_long_press 1` で電源メニューにします。

3. アプリを開き、暗証番号を決めます。
4. 管理メニューを開くには、左上の題名付近（96dp 四方）を3秒以内に5回押します。暗証番号を入力します。
5. 通常の端末に戻すには「管理者を外す」を選び、「外す」を押します。

debug 版で暗証番号を忘れたら、USB デバッグで `adb shell run-as <applicationId> rm shared_prefs/kiosk_pin.xml` を実行します。アプリを強制停止して開き直すと決め直せます。

## 研削端末

`./gradlew testGrindingDebugUnitTest assembleGrindingDebug` で研削 APK をビルドします。
`adb install -r app/build/outputs/apk/grinding/debug/app-grinding-debug.apk` でインストールします。
「研削」の初回起動時に、研削スキャン・エッジ有効・拠点設定済みの端末のクライアントキーを入力し、カメラを許可します。
キーを入れ直すには画面上部の「研削」を長押しします。

## バックグラウンド取得（0.2）

この機能には APK の入れ直し（上記 `adb install -r` による更新）が必要です。アイコンも棚の絵に変わります。
配膳画面を一度開くとクライアントキーをアプリ専用設定へ渡し、Wi-Fi など従量制でない回線で
即時取得と30分間隔の定期取得を登録します。アプリを閉じても Android がバックグラウンドで取得し、
起動時・前面に戻ったときに保存済みデータを取り込むため、圏外でも取り込めます。
実行時刻は Android の省電力制御により遅れることがあります。Tailscale もバックグラウンドで接続を維持してください。
Chrome で開いた画面には適用されません。

接続先は `app/build.gradle.kts` の `BuildConfig.HAIZEN_ORIGIN`、開始画面は
`BuildConfig.HAIZEN_START_PATH` で設定します。端末からTailscale経由で接続先へ到達でき、
HTTPS証明書が有効である必要があります。

## クライアントキーの初回設定（debug版）

1. 端末のUSBデバッグを許可してPCへ接続し、「配膳」を開きます。
2. PCのChromeで `chrome://inspect/#devices` を開き、配膳WebViewの **inspect** を選びます。
3. DevToolsのConsoleで次を実行し、ダイアログに管理者から受け取ったキーを入力します。
   キーをソースコードや共有ログへ記載しないでください。

```js
const clientKey = prompt('配膳端末のクライアントキー');
if (clientKey) {
  localStorage.setItem('kiosk-client-key', JSON.stringify(clientKey));
  location.reload();
}
```

値は文字列をJSON化して保存します。アプリデータを削除しない限り設定は保持されます。
WebViewのリモートデバッグはdebugビルドだけで有効です。

## 読み取り・操作

- 「部品」の検索欄のマイクから日本語の音声検索を開始します。初回はマイク権限（`RECORD_AUDIO`）を許可し、もう一度押すと発話を終了します。
  新しいAPKが必要です。音声認識はオフライン優先ですが、端末の認識サービスとダウンロード済み日本語オフライン音声パックに依存します。
- 現品票の撮影ボタンを押し、カメラ権限を許可します。
- 製番全体を黄色い枠へ入れます。枠内の文字から候補を表示し、同じ候補が2フレーム連続すると確定します。
- 確定時は端末設定に従った短い触覚フィードバックがあり、Webへ戻ってサーバー補正結果を反映します。
  製造オーダー抽出のため、確定フレームの認識全文も送ります。
- 「やめる」またはスキャン画面の戻る操作でキャンセルします。入力値は変更しません。
- シェルの戻る操作はWebView履歴を戻し、履歴がなければ何もしません。
- 接続先と異なるoriginのリンクはシステムブラウザへ渡します。
- Webの既存バーコード読取には同一originのカメラ権限のみ許可します。
  通常ブラウザでは写真読取ボタンを表示せず、写真読取はネイティブアプリでのみ利用できます。

ビルド・単体テストに加え、実機で読取、キャンセル、連打、戻る、バーコードカメラ、
ファイル選択、外部リンクと権限拒否を確認してください。

## 閲覧アプリの夜間・土日の消灯

土日の終日と、平日 20:00〜翌 07:30（日本時間）は、画面を真っ暗にして明るさを最小にします。祝日は扱いません。
暗い間に画面へ触れると点き、5分触らなければまた暗くなります。最初のタッチは点灯だけに使い、画面の操作にはなりません。
閲覧アプリが前面にあるときだけ効きます。バックライトは最小になるだけで、画面の電源が完全に切れるわけではありません。
夜の時間帯が終わると、一時点灯の状態に関係なく元の明るさに戻ります。

## 閲覧アプリの機器情報

閲覧アプリは起動時に本体・CPU・メモリ・容量などを Pi5 へ送り、週次サマリー PDF の「機器台帳」に載ります。

## 新しい版を出す

更新機能を含む 0.3 は、最初に一度 `adb install -r` で入れます。
以後は `app/build.gradle.kts` の `versionCode` を必ず増やし、`versionName` も更新して、Mac で実行します。

```sh
./scripts/publish-to-pi5.sh
```

スクリプトは APK の署名証明書の SHA-256 が `signing-cert.sha256` と同じときだけ公開します。
既定の接続先は `raspi5-tailscale`、置き場は `/opt/RaspberryPiSystem_002/storage/haizen-app` です。
第1引数（または `PI5_SSH_HOST`）で接続先、第2引数（または `PI5_APP_DIR`）で置き場を変更できます。
Pi5 の同じ版以下では公開を拒否します。APK を先に、版情報を最後に配置します。

閲覧アプリは第3引数に `viewer` を指定して公開します（接続先と置き場を既定にする例）。

```sh
./scripts/publish-to-pi5.sh "" "" viewer
```

閲覧用の APK と版情報は、指定した置き場の `viewer/` に公開します。版の比較も同じフォルダの `version.json` を使います。
自動更新を含む閲覧アプリは、最初に一度 `adb install -r` で入れます。

アプリを開くか前面へ戻すと（確認は10分に1回まで）、新しい版なら「新しい版があります」が出ます。
押すと取得・照合後に Android のインストール画面が開きます。初回はこのアプリからのインストールを許可し、
アプリへ戻ってインストールします。配布元は業務用 Pi5 のみです。

## 署名の鍵

Mac の `~/.android/debug.keystore` は必ず安全な場所へバックアップしてください。
この鍵を失うと、既存アプリへの上書き更新ができなくなります。鍵をリポジトリへ置かないでください。
`signing-cert.sha256` は鍵そのものではなく、公開時に同じ署名かを確認するための証明書の指紋です。
