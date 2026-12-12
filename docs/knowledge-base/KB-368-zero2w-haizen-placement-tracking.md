---
title: 'KB-368: Zero 2 W 配膳追跡（haizen API・エージェント・キオスク表示）'
tags: [Zero2W, mobile-placement, 配膳, HID, API]
audience: [開発者, 運用者]
last-verified: 2026-10-30
category: knowledge-base
---

# KB-368: Zero 2 W 配膳追跡（haizen API・エージェント・キオスク表示）

## Context

- Zero 2 W は **1 台 1 棚番**前提で、USB HID バーコードリーダーから **製造 order（＋任意で分配番号）**を Pi 5 API へ送る。
- 既存の **分配枝**（`OrderPlacementBranchState`）とは **別モデル**で、Zero2W 専用に **現在値**と**履歴**を分離して保持する。

## データ（Prisma）

- **`HaizenScanEvent`**: 1 スキャン 1 行の履歴（端末・プリセット棚・製造 order・分配・日程解決結果など）。
- **`HaizenCurrentPlacement`**: **`manufacturingOrderBarcodeRaw` を一意キー**とする最新行（棚・分配・日程スナップショットを上書き）。
- **`ClientDevice.haizenPresetShelfCodeRaw`**: 端末に紐づく **構造化棚**（`西-北-01` 形式）。`POST …/haizen-scans` の前に必須。
- **`ClientDevice.haizenEdgeEnabled`**: **`GET …/haizen-target-devices` の抽出条件**および **`PUT …/haizen-target-devices/…` の対象可否**。既定 `false`。マイグレーションで **`apiKey`/`name` に `zero2w` を含む既存端末は `true` にバックフィル**。新規は **管理画面（クライアント端末管理の「Zero2W配膳」）** または **`PUT /api/clients/:id`** で明示する。

## API（すべて `x-client-key`）

| メソッド | パス | 説明 |
|--------|------|------|
| GET | `/api/mobile-placement/haizen-preset-shelf` | 端末の棚プリセット取得 |
| PATCH | `/api/mobile-placement/haizen-preset-shelf` | `{ "shelfCodeRaw": "西-北-01" }`。**棚マスタ未登録棚は拒否**（`HAIZEN_PRESET_SHELF_NOT_REGISTERED`）。キオスク経由の target 更新と **同一のマスタ規則** |
| POST | `/api/mobile-placement/haizen-scans` | `{ "manufacturingOrderBarcodeRaw", "distributionNumber?", "rawBarcode?" }` |
| GET | `/api/mobile-placement/haizen-current` | クエリ **`shelfCodeRaw`**（推奨）または **`shelfCode`**（後方互換）、`limit?`（省略時は全棚から最新 N 件） |
| GET | `/api/mobile-placement/haizen-target-devices` | キオスク設定用。**`ClientDevice.haizenEdgeEnabled === true`** の端末のみ。要素は `id` / `name` / `location` / `shelfCodeRaw` / `lastSeenAt`（**`apiKey` は返さない**） |
| PUT | `/api/mobile-placement/haizen-target-devices/:clientDeviceId/preset-shelf` | `{ "shelfCodeRaw" }`。**対象は `haizenEdgeEnabled` が true の端末に限定**。**棚マスタ未登録棚は拒否**（`HAIZEN_PRESET_SHELF_NOT_REGISTERED`） |

仕様の詳細: [api/mobile-placement.md](../api/mobile-placement.md)

## キオスク（Android 向け配膳 Web）

- **`/kiosk/mobile-placement`** は **既存の照合・棚選択・製造 order 登録**を優先する。**Zero2W 配膳一覧**は別画面 **`/kiosk/mobile-placement/zero2w-status`**（配膳ハブのタイル **「Zero2W 配膳」**）。
- **`haizenEdgeEnabled` の端末**の担当棚は、**棚マスタ `/kiosk/mobile-placement/shelf-master`** の「Zero2W 担当棚」で **登録済み構造化棚**に割り当てる（旧 `/kiosk/mobile-placement/zero2w-assignment` は棚マスタへリダイレクト）。
- メイン画面と一覧画面では **選択棚は共有しない**（一覧は既定で全棚の最新数十件。必要なら画面内更新や製造 order で確認）。

### 日程の区分・範囲（2026-11-12）

- 一覧 API `GET /api/mobile-placement/schedule-seibans` は `source=general|dCompany|both`（既定 `both`）、`range=all|aroundMonth|excludeOlderThanHalfYear`（既定 `all`）を Zod で検証する。区分は製番ボードの kind 判定を共用し、不明な製番は残す。
- 範囲は JST の暦日を基準に、前後1か月は両端を含めて日付なしを除外、半年より前の除外は日付なしを残す。月末は対象月の末日に丸める。部品取得前に root 製番を絞り、未完了製番の200件上限と `truncated` は絞り込み後に判定する。個別 API は変更しない。
- スマホの選択は `haizen-schedule-view` に `{schemaVersion:1, source, range}` で保存する。不正値は既定値へ戻し、ストレージ利用不可でも画面内の選択は使える。区分・範囲・状態フィルターは1行で、その行だけ横スクロールする。
- 一覧カードは2行とし、個別画面の下部「照合」は削除する。品番20px・品名18pxは棚のまとまり・棚写真内も共通。部品押下の照合遷移と照合後の自動復帰は維持する。
- 対応テスト: `schedule-seiban-status.service.test.ts`、`mobile-placement-schedule-seibans.test.ts`、`HaizenSchedule.test.tsx`、`api/hooks/schedule-seibans.test.tsx`。ローカル実装のみで、commit・push・本番反映は未実施。

## エッジエージェント

- **`clients/haizen-agent/`**: `evdev` または stdin フォールバック、分配番号ゲート、分類、HTTP POST。Ansible は **`roles/client/tasks/haizen-agent.yml`**（`haizen_agent_enabled`）で **unit + `/etc/raspi-haizen-agent.conf`** を配布。
- **TLS**: 設定 **`HAIZEN_TLS_VERIFY_MODE`**（`insecure` \| `system`）と、互換の **`TLS_SKIP_VERIFY`**（`1` = 検証スキップ）。運用は [zero2w-tanaban-edge-setup.md](../runbooks/zero2w-tanaban-edge-setup.md) 参照。
- **分配番号の入力**: 設定 **`HAIZEN_DISTRIBUTION_MODE`**。既定 **`legacy_short_numeric`** は **1〜999 の単独整数スキャン**を分配とみなし **製造 order と誤認しうる**。誤認対策として **`prefixed_dist`**（または別名 `prefixed` / `dist_prefix`）では **`DIST:<整数>`** 形式のみを分配とみなす。詳細は **`clients/haizen-agent/README.md`**。

## 調査・テスト

- API サービス: `apps/api/src/services/mobile-placement/__tests__/haizen-placement.service.test.ts`（Vitest）。
- エージェント: `clients/haizen-agent/tests/`（pytest）。

## 実機検証（2026-05-04・工場 Pi5 + Zero2W `zero2w-tanaban01`）

**前提**: Pi5 に当該機能ブランチ相当がデプロイ済み（API に `haizen-*` ルート・Prisma マイグレーション適用済み）。`ClientDevice` の `apiKey` がインベントリ断片の `status_agent_client_key`（例: `client-key-zero2w-tanaban01-edge1`）と一致。

1. **Pi5 上**（自己署名 TLS のため `-k` 相当）で **棚プリセット**を設定する。  
   `PATCH /api/mobile-placement/haizen-preset-shelf`、ボディ `{ "shelfCodeRaw": "西-北-01" }`、ヘッダ `x-client-key: <端末の apiKey>`。  
   **200** で `shelfCodeRaw` が返ること。

2. 同じキーで **スキャン相当**の POST。  
   `POST /api/mobile-placement/haizen-scans`、例 `{ "manufacturingOrderBarcodeRaw": "E2E-HAIZEN-20260504", "rawBarcode": "E2E-HAIZEN-20260504" }`。  
   **200**、`resolutionStatus` が `RESOLVED` または `UNRESOLVED`（日程未一致時は後者で正常）、`current` に同梱されること。

3. **一覧**: `GET /api/mobile-placement/haizen-current?shelfCodeRaw=<URLエンコードした棚>&limit=5`（後方互換として **`shelfCode=`** も可）で **当該製造 order 行が返る**こと。

4. **Zero 側**: `systemctl is-enabled haizen-agent.service` / `is-active` が **enabled / active**、`journalctl -u haizen-agent.service` に **`haizen-agent start base=https://… hid=…`** の起動ログがあること（`/dev/input/by-id/...-event-kbd` 等。README 参照）。

**知見**: キオスク（Android）の `x-client-key` で既存 self API をそのまま叩くと **別端末のキーで誤設定**しうるため、**担当棚の更新は専用ページ + 対象端末指定 API** とした。**一覧閲覧**もメインとは別 URL に分離し、既定業務 UI を優先する。

### UI／対象端末の変更履歴（2026-05-07）

- **マイグレーション**: `ClientDevice.haizenEdgeEnabled` を追加し、`apiKey`/`name` に `zero2w` を含む既存端末は **`true` にバックフィル**。
- **ランタイム抽出**: `haizen-target-devices` は **`haizenEdgeEnabled === true` のみ**（命名規約への依存をやめる）。
- **一覧ページ**: `/kiosk/mobile-placement/zero2w-status` を追加。**メイン** `/kiosk/mobile-placement` から Zero2W 常設パネルを削除。

## 本番デプロイ・広域検証（2026-05-04 evening・Pi5 のみ）

- **変更**: キオスク **Zero2W 担当棚** ページ・`haizen-target-devices` / `…/preset-shelf` API（一覧はブラウザへ **`apiKey` を載せない**）。
- **標準デプロイ**: [deployment.md](../guides/deployment.md)。**対象インベントリ名**: **`raspberrypi5` のみ**（`./scripts/update-all-clients.sh <ref> infrastructure/ansible/inventory.yml --limit raspberrypi5 --detach --follow`）。**Pi4／Pi3 は当該 play にマッチしない**ため **個別 Pi3 手順は不要**。
- **実績**: **`main`** へ fast-forward **`8c2dfbf4`**（実装基底 **`153af161`**）。**Detach Run ID** **`20260504-183939-27983`**（**`PLAY RECAP` `ok=134` `changed=4` `failed=0` / `unreachable=0`**・リモート exit **`0`**）。
- **実機（自動）**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（所要 **約 95s**・Tailscale）。
- **実機（手動・任意）**: キオスク URL で **`/kiosk/mobile-placement/zero2w-assignment`** を開き **Zero2W 関連ボタン**の有無を確認。**一覧**は **`/kiosk/mobile-placement/zero2w-status`**。Android で **古いバンドル**が残る場合は [verification-checklist.md](../guides/verification-checklist.md) §6.6.4 の **強制リロード**。API スモーク: キオスクの `x-client-key` で `GET /api/mobile-placement/haizen-target-devices` が **200**（候補は DB 次第で 0 件もあり得る）。
- **トラブルシュート**
  - **候補端末が常に 0 件**: `ClientDevice.haizenEdgeEnabled` が **true** か（管理画面「Zero2W配膳」列または **`PUT /api/clients/:id`**）。マイグレーション適用済みか。
  - **保存が 400 `HAIZEN_PRESET_SHELF_NOT_REGISTERED`**: 選択棚が **`MobilePlacementShelf` 未登録**。既存の棚番登録フロー（`POST /api/mobile-placement/shelves`）でマスタ投入後に再試行。
  - **保存が 400 `HAIZEN_TARGET_DEVICE_INVALID`**: 指定 `clientDeviceId` が Zero2W 候補に当てはまらない（一覧外の ID を直接叩いていないか）。

**トラブル**: Zero のリポジトリが **`main` のまま**だと `clients/haizen-agent` が無く `WorkingDirectory` の **CHDIR 失敗**で `haizen-agent` がループする。**対処**: Pi5 で `ANSIBLE_REPO_VERSION=feat/zero2w-haizen-tracking`（マージ後は `main`）を指定して `zero2w-edge-setup.yml` を再実行する。現行標準の Ansible 配備では設定ファイルは **`/etc/raspi-haizen-agent.conf` = `root:root` + `640`**。**独自に非 root 実行へ変えている場合のみ**、その実行ユーザーが読める最小権限へ調整する（[KB-367](./KB-367-zero2w-tanaban-edge-tailscale-ansible.md)・Runbook）。

## 本番ロールアウト記録（2026-05-05 · **`feat/zero2w-haizen-edge-hardening`**）

- **Pi5（標準 `update-all-clients.sh`）**: **`raspberrypi5` のみ**・**Detach Run ID** **`20260505-201203-6644`**（**`PLAY RECAP` `ok=134` `changed=4` `failed=0` / `unreachable=0`**・exit **`0`**）。ブランチ先端検証時の代表コミット **`1237f37a`**。**CI**: GitHub Actions **`25372469180`** **success**。
- **広域自動検証**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（**約 102s**）。
- **Zero2W `zero2w-tanaban01`**:
  - 初回: `ansible_host` への SSH `:22 Connection timed out` で `UNREACHABLE`。
  - 復旧: 端末再起動後に Pi5 から `ssh` と `ansible ping` が復旧。
  - 追加トラブル: `zero2w-edge-setup.yml` 再実行時に **`Missing sudo password`**。また `haizen_agent_hid_device` 未指定で `hid=stdin` 起動となり `haizen-agent.service` が `inactive`。
  - 対処: `-e ansible_become_password='...'` を付与し、断片インベントリへ **`haizen_agent_hid_device: /dev/input/by-id/usb-TMC_HIDKeyBoard_1234567890abcd-event-kbd`** を追記して再実行。
  - 最終: playbook **成功**（`ok=81 changed=11 failed=0 unreachable=0`）、`haizen-agent.service` / `status-agent.timer` とも **active + enabled**。
- **Zero2W E2E（Pi5 実行）**: `PATCH /api/mobile-placement/haizen-preset-shelf` → `POST /api/mobile-placement/haizen-scans` → `GET /api/mobile-placement/haizen-current?shelfCodeRaw=西-北-01&limit=5` で、Zero2W キー (`client-key-zero2w-tanaban01-edge1`) の新規イベント (`eventId`) と `rows` 反映を確認。`UNRESOLVED` は日程未一致時の契約どおり。

## 本番ロールアウト記録（2026-05-06 · **`feat/mobile-placement-zero2w-hardening`**）

- **Pi5（標準 `update-all-clients.sh`）**: **`raspberrypi5` のみ**・**Detach Run ID** **`20260506-203237-17583`**（**`PLAY RECAP` `ok=134` `changed=4` `failed=0` / `unreachable=0`**・リモート **`exit` `0`**）。**`Run prisma migrate deploy`**: **成功**（**`20260507190000_client_device_haizen_edge_enabled`** 相当が適用済みであることを前提）。代表コミット（fixture 整合）**`a533f7b6`**。
- **キオスク Pi4（`--limit` 順次 1 台ずつ）**: **`20260506-204833-27605`**（`raspberrypi4`）/ **`20260506-205620-28633`**（`raspi4-robodrill01`）/ **`20260506-210226-30541`**（`raspi4-fjv60-80`）/ **`20260506-210653-10599`**（`raspi4-kensaku-stonebase01`）。いずれも **`failed=0` / `unreachable=0`**。**Pi3 は本変更の必須対象外**（前回提示どおりデプロイ未実施でよい）。
- **広域自動検証**: `./scripts/deploy/verify-phase12-real.sh` → **PASS 43 / WARN 0 / FAIL 0**（**約 67s**・Tailscale）。
- **API スモーク（Pi5 ローカル）**: `GET /api/mobile-placement/haizen-target-devices` + **`x-client-key: client-key-raspberrypi4-kiosk1`** → **HTTP 200**。
- **Zero2W `zero2w-tanaban01`（`zero2w-edge-setup.yml`・Pi5 実行）**: **解消済み**。Zero の自動化ユーザーを **Pi3/Pi4 と同じく `NOPASSWD: ALL`** にそろえたあとで、Pi5 から **`ANSIBLE_REPO_VERSION=main ansible-playbook playbooks/zero2w-edge-setup.yml -i inventory.yml -i inventory-zero2w-edge-fragment.yml --limit zero2w-tanaban01`** を再実行し、**`ok=82 changed=10 failed=0 unreachable=0`** で完了。`status-agent.timer` / `haizen-agent.service` は **enabled + active**。  
- **Zero2W E2E（Pi5 実行・2026-05-06 late）**: `PATCH /api/mobile-placement/haizen-preset-shelf` → `POST /api/mobile-placement/haizen-scans` → `GET /api/mobile-placement/haizen-current?shelfCodeRaw=西-北-01&limit=5` を再確認し、**HTTP 200 / `found_in_rows=true`** を確認。`resolutionStatus=UNRESOLVED` は日程未一致時の契約どおり。

## 運用・ドキュメント整合（2026-05-06）

- **限定 NOPASSWD と全体 sudo の役割分離**: 断片の **`sudo_nopasswd_commands`** は **`status-agent` / `haizen-agent` の `systemctl`** などサービス操作向けで、サンプル断片に残す。**一方、Pi3/Pi4 と同じく playbook 全体を無人で通す前提**に合わせるには、**Zero の自動化ユーザー側で `sudo -n true` が通ること（実運用では `NOPASSWD: ALL`）** が必要だった。今回の `zero2w-tanaban01` はこの前提へそろえ、以後は Pi3/Pi4 と同じ感覚で `zero2w-edge-setup.yml` を再実行できる。
- **広域健全性**: 当該運用整理後、**コード変更なし**で `./scripts/deploy/verify-phase12-real.sh` を再実行し **PASS 43 / WARN 0 / FAIL 0**（**約 74s**・Tailscale）を確認（[deployment.md](../guides/deployment.md) 2026-05-06 項）。

## 読み取り機の OK/NG（2026-10-30）

- `zero2w-tanaban01` の Tera 9200 を USB シリアルにし、Code128 だけ読むよう設定した。Code128 以外は鳴らない。長さ・数字の絞り込みと NG 音はこの機種では不可で、Code128 の `MD〜`（11文字）は鳴るがサーバーの 422 と通知で知らせる。設定命令と手順の正本は [zero-edge-agent.md](../runbooks/zero-edge-agent.md) の「読み取り機（Tera 9200）をシリアルで使う」。

## References

- Runbook: [mobile-placement-smartphone.md](../runbooks/mobile-placement-smartphone.md)（curl 例・UI 節）
- Zero 2 W セットアップ: [zero2w-tanaban-edge-setup.md](../runbooks/zero2w-tanaban-edge-setup.md)
- 既存配膳経路: [KB-339](./KB-339-mobile-placement-barcode-survey.md)

## 研削の着スキャン(2026-11-17)

- Zero 2W の用途を `PUT /api/clients/:id {"haizenScanMode":"grinding_arrival"}` で設定する。
- 端末の `siteKey` に工場の明示設定が必要。未設定・`shared`・`default` は 400 (`HAIZEN_SCAN_SITE_REQUIRED`)。
- agent とスキャンURL・リクエストは従来どおり。研削用途では棚設定も棚への記録も不要。
- 拠点の研削資源ポリシーに従い、製造オーダの未完了研削工程のうち工順が最小の1工程に着を付ける。
- 最初の工程は `FirstProcessArrival` を `arrived` にし、「外」も着へ戻す。
- 以降の工程は日付を問わず既存の着記録を保ち、未記録なら当日JSTで保存する。
- 対象なしは 200 / `UNRESOLVED`。棚用途へ戻すには `haizenScanMode` を `shelf` にする（既存端末の既定値）。

## 研削の着・完スキャン端末(Xperia、2026-12-10)

Zero 2W の研削の着は音が出ず結果が分かりにくいため、Xperia 10 IV を研削の着・完の端末にした(#3490、#3498)。端末名 `xperia-kensaku01`、場所「研削」、`siteKey` 第2工場、`haizenScanMode` `grinding_arrival`。

### 入れ方

- 最初の1回: `apps/android-haizen-shell` で `JAVA_HOME=/opt/homebrew/opt/openjdk@17 ./gradlew testGrindingDebugUnitTest assembleGrindingDebug`。`app/build/outputs/apk/grinding/debug/app-grinding-debug.apk` を USB の `adb install -r` で入れ、`adb shell appops set jp.raspisystem.haizen.grinding REQUEST_INSTALL_PACKAGES allow` で更新の入れ直しを許可する。あわせて `adb shell appops set jp.raspisystem.haizen.grinding SYSTEM_ALERT_WINDOW allow` を入れる(更新が終わると `AppRelaunchReceiver` がアプリを開き直す。Android 10 以降は裏からの起動にこの許可が要り、無いと更新後はホーム画面のまま)。
- 更新: `app/build.gradle.kts` の grinding の `versionCode` を上げ、`scripts/publish-to-pi5.sh raspi5-tailscale /opt/RaspberryPiSystem_002/storage/haizen-app grinding` で Pi5 の `haizen-app/grinding/` に置く(`/api/kiosk/mobile-app/*?flavor=grinding`)。アプリは起動時と暗い画面から戻るとき(10分に1回まで)に確かめ、上に「新しい版があります」を出す。押すと OS の更新確認が出るので「更新」を押す。標準デプロイでは配らない。
- Tailscale: ストアは使わず、aiwa のタブレットと同じく pkgs.tailscale.com の APK を sha256 を確かめて `adb install`。Tailnet Lock のため Mac で `tailscale lock sign nodekey:...` を行う。
- 端末の登録: 管理画面に新規作成のボタンが無いため、管理者でログイン(TOTP あり)して `POST /api/clients` → `PUT /api/clients/:id {haizenEdgeEnabled:true, haizenScanMode:"grinding_arrival", siteKey}` を行う。スクリプトの写しは Mac の `~/tools/xperia-frontcam-test/register-xperia-grinding.sh`(秘密は持たない。ログイン情報はその場で入力)。
- クライアントキーは画面に出さず、`adb shell run-as jp.raspisystem.haizen.grinding` で `shared_prefs/grinding.xml` の `clientKey` に直接書く。画面の「研削」を長押しすると手入力もできる。
- 端末の設定: 常時接続 VPN を Tailscale(`always_on_vpn_app=com.tailscale.ipn`)、電池の最適化から外す(`deviceidle whitelist`、`RUN_ANY_IN_BACKGROUND allow`)。

### 動き

- 着・完のボタンは無い(2026-12-12、画面に触らない運用)。伝票を読むと `GET /api/mobile-placement/grinding-scan-next` が決める: 着スキャンと同じ選び方の工程(未完の最小の研削工程)に、スキャンか製番ボードの手押しの着の記録(`ProductionScheduleGrindingPlanningBoardArrival`、または最初の工程の `FirstProcessArrival` の `arrived`)が無ければ着、あれば完(候補はその工程だけ)。製番ボードの `arrived` は後工程で既定が着なので使わない。完は「完 3・2・1」と数え、その間に手をかざすと取りやめ。候補が1つなら自動、2つ以上なら資源CDを声で言う(数字が1つの候補だけに合うときだけ決める。3回まで聞き直し、タイルは触っても選べる)。このアプリが5分以内に着を付けた伝票、または送信待ちに着がある伝票は「さっき着を付けました」で何もしない。完を付けた伝票と取りやめた伝票は60秒読まない。圏外のときは着として送信待ちにする(着はサーバーで重複しない)。接続中に判定が失敗したときはエラー音だけで何も送らない。現品票(購買の番号)は着だけ解決し、完の候補は出ない。
- 同じ番号は5秒間読み直さない。送れない記録は端末に保存して5秒ごとに送り直す。先頭が 401/403 なら止めてエラー表示、409 は5回まで送り直す。圏外の間は完の資源CD候補を出せない。
- アプリ前面の間は画面を消させない。無操作30秒で黒い表示・明るさ最小・カメラ停止にし、近接センサー(手をかざす)か画面タッチで戻る。暗い間のタッチは復帰だけでボタンは押さない。送り直しは暗い間も続ける。
- 電池が10%以下で充電していない間は、背面のライトを「2回光って約4秒休む」で点滅させる(`GrindingBatteryAlert`)。充電を始めるか11%以上で止まる。読み取り用の前カメラと同時に使える(Xperia 10 IV で確認)。
