---
title: Pi5 復旧訓練 Runbook
tags: [operations, backup, restore, drill, Google Drive, restic, Raspberry Pi 5]
audience: [operators, recovery operators]
last-verified: 2026-12-11
related: [./google-drive-disaster-recovery.md, ../plans/fleet-100-scale-gap-execplan.md]
category: runbooks
update-frequency: medium
---

# Pi5 復旧訓練 Runbook

## 目的

「Pi5 が死んだ」と宣言してから、代替機の API health が応答し、代表的な業務画面が表示されるまでを測る。
予備の Pi5 または予備 SSD を付けた別の Pi5 で、本番のスナップショットから作り直す。
本番 Pi5 は稼働させたまま触らない。本番への切り替えはしない。
これは [M1 の訓練](../plans/fleet-100-scale-gap-execplan.md#progress)用の記録表である。実行手順の正本は以下のリンク先とする。

## 安全ルール

- 訓練機は本番の名前・識別情報を引き継がない。古い `.ssh` や Tailscale の状態をコピーしない。
- 本番名で tailnet に参加しない。キオスクの接続先、Caddy、サーバー名を切り替えない。
- [全損復旧 step 6](./google-drive-disaster-recovery.md#total-loss-recovery-procedure)は実施しない。
- 本番の DB・コンテナ・ボリューム・ネットワークを訓練対象にしない。本番 SSD を抜き差ししない。
- [新規 Pi5 の規則](./google-drive-disaster-recovery.md#preconditions-and-safety-boundaries)どおり、毎回 `-e google_drive_dr_timer_enabled=false` を付ける。訓練中も終了時も DR タイマーは無効のままにする。
- [別承認の境界](./google-drive-disaster-recovery.md#initial-provisioning-separate-approval)をまとめない。初回導入、資格情報配置、初回手動バックアップ、タイマー初回有効化、本番変更の承認はそれぞれ別とする。
- この文書は承認を代行しない。訓練で本番変更・切り替え・タイマー有効化は行わない。
- パスワード、OAuth トークン、秘密設定、業務データの内容を記録・ログに残さない。

## 先に用意するもの

- 予備 Pi5／予備 SSD と接続する別の Pi5、電源、空き容量：＿＿＿＿
- 承認済みの OS と、使用するマージ済み不変 SHA・CI 成功の証拠：＿＿＿＿
- 承認済みパスワードマネージャーから restic パスワードと OAuth を使える担当者：＿＿＿＿
- 訓練機だけを選ぶ Ansible 対象と、隔離した DB・アプリ・閲覧経路：＿＿＿＿
- 作業担当（OS／Ansible／資格情報／DB・アプリ）：＿＿＿＿
- 計時・記録担当／結果確認者／必要な別承認の状況：＿＿＿＿
- 代表画面・行数・クエリ・一次ファイルの比較対象と、秘密を含まない比較証拠：＿＿＿＿

空欄と末尾の「足りないもの」を解決してから開始する。値や保管場所は推測しない。
既に準備済みの作業と所要時間も記す。準備済み部分を復旧できた実績と混同しない。

## 訓練と区間計時

時刻には日付とタイムゾーンを付ける。待ち時間も止めずに測り、理由を残す。

### 1. 障害を宣言する（既存 step 1）

[全損復旧 step 1](./google-drive-disaster-recovery.md#total-loss-recovery-procedure)に沿って、障害を仮定し、最後の成功スナップショットと SHA を記録する。
開始時刻を「Pi5 が死んだ」時刻とする。本番の故障を実際に起こさない。
開始時刻：＿＿＿＿ ／ 終了時刻：＿＿＿＿（宣言・対象確認）

### 2. OS と Ansible 前提を用意する（既存 step 2）

[全損復旧 step 2](./google-drive-disaster-recovery.md#total-loss-recovery-procedure)を、訓練機にだけ適用する。
開始時刻：＿＿＿＿ ／ 終了時刻：＿＿＿＿（OS・Docker・ストレージ・新しい識別情報）
開始時刻：＿＿＿＿ ／ 終了時刻：＿＿＿＿（Ansible 前提・訓練機だけが対象である確認）

### 3. DR runner を入れる（既存 step 3）

[全損復旧 step 3](./google-drive-disaster-recovery.md#total-loss-recovery-procedure)と[初回導入](./google-drive-disaster-recovery.md#initial-provisioning-separate-approval)を参照する。
承認済み SHA と資格情報を使う。本番を選ばないこととタイマー無効を確認する。
開始時刻：＿＿＿＿ ／ 終了時刻：＿＿＿＿（DR runner 導入・資格情報配置・確認）

### 4. 容量と隔離復元を確かめる（既存 step 4）

[全損復旧 step 4](./google-drive-disaster-recovery.md#total-loss-recovery-procedure)の[容量確認](./google-drive-disaster-recovery.md#capacity-check)を行う。
開始時刻：＿＿＿＿ ／ 終了時刻：＿＿＿＿（容量確認）
[隔離復元確認](./google-drive-disaster-recovery.md#isolated-restore-check)に従い、新しい未使用ディレクトリへダウンロードして検証する。
実際に選ばれたスナップショット ID・日時を記す。manifest・Git bundle・dump 形式・一次ファイルのハッシュを確認する。
開始時刻：＿＿＿＿ ／ 終了時刻：＿＿＿＿（restore-check のダウンロード＋検証）

### 5. DB とアプリを戻す（既存 step 5、step 4 の DB 検証も含む）

[全損復旧 step 5](./google-drive-disaster-recovery.md#total-loss-recovery-procedure)と[隔離 DB の検証条件](./google-drive-disaster-recovery.md#isolated-restore-check)に従う。
隔離証拠の確認後、レビュー済みの明示操作で訓練機へファイルを戻す。同じ SHA・リリース設定を使う。
訓練 DB へロードし、承認済み migration、スキーマ・migration 台帳・代表行数・クエリを確認する。
開始時刻：＿＿＿＿ ／ 終了時刻：＿＿＿＿（ファイル配置・DB ロード＋migration・比較）
訓練アプリを起動する。訓練用の閲覧経路で API health と合意した代表業務画面を確認する。
開始時刻：＿＿＿＿ ／ 終了時刻：＿＿＿＿（アプリ起動＋health＋画面確認）
この終了時刻で総時間を確定する。既存 step 6 は飛ばす。

### 6. 結果を残す（既存 step 7）

[全損復旧 step 7](./google-drive-disaster-recovery.md#total-loss-recovery-procedure)の証拠を、下の記録表へ残す。
切り替え承認欄に相当する記録は「訓練のため切り替えなし」とする。失敗時は成功扱いにしない。
開始時刻：＿＿＿＿ ／ 終了時刻：＿＿＿＿（結果整理。復旧総時間には含めない）

## 記録表

```text
実施日・タイムゾーン：
作業者／計時担当／確認者：
使用機材（Pi5・SD/SSD）／準備済みの範囲と所要時間：
スナップショット ID／日時：
使用 SHA／承認・CI 成功の証拠：
障害宣言・対象確認 開始／終了／所要：
OS 準備 開始／終了／所要：
Ansible 前提 開始／終了／所要：
DR runner 導入 開始／終了／所要：
容量確認 開始／終了／所要：
restore-check ダウンロード＋検証 開始／終了／所要：
ファイル配置・DB ロード＋migration・比較 開始／終了／所要：
アプリ起動＋health＋代表画面 開始／終了／所要：
総時間（障害宣言から health・画面確認まで。待ちも含む）：
想定障害日時／スナップショット時点からのデータの古さ：
dump・migration・行数・クエリ・ハッシュの確認結果：
health・代表画面の確認結果（データ内容は転記しない）：
問題・待ち時間と理由／未完了部分：
結果整理 開始／終了：
後片付け結果（隔離先の正確なパス・所有者確認／削除／停止・消去）：
切り替え：訓練のため実施なし
```

### 実施記録 1：2026-12-11（Mac での練習）

予備の Pi5 と予備 SSD が無いため、Mac と外付け SSD を使った。
本番の Pi5 には触っていない。バックアップは、Pi5 を使わずに Google Drive から読んだ。
Pi5 本体でしかできない段（OS・Ansible・DR runner・容量確認）は行っていない。これらは、予備の Pi5 を用意したときに行う。

```text
実施日・タイムゾーン：2026-12-11 JST
作業者／計時担当／確認者：Claude（作業・計時）／所有者（パスワード・Google の許可）
使用機材（Pi5・SD/SSD）／準備済みの範囲と所要時間：Mac（Docker Desktop）と外付け SSD。作業ファイル・DB・保存先はすべて外付け SSD に置いた。準備済みの範囲は無し
スナップショット ID／日時：048322d7／2026-12-10 23:01:59 JST（manifest の SHA c5c4f053、dirty なし、warning なし）
使用 SHA／承認・CI 成功の証拠：c5c4f053（スナップショット内の Git bundle から clone。main のマージ済み）
障害宣言・対象確認 開始／終了／所要：19:06:26／19:09:52／3分
OS 準備 開始／終了／所要：行わなかった（Mac のため。予備の Pi5 を用意したときに行う）
Ansible 前提 開始／終了／所要：行わなかった（同上）
DR runner 導入 開始／終了／所要：行わなかった（同上）
容量確認 開始／終了／所要：行わなかった（同上）
restore-check ダウンロード＋検証 開始／終了／所要：19:09:52／20:12:48／63分。内訳は下のとおり
- 19:09〜19:17 パスワードと Google の許可の用意（所有者の操作待ち。途中 19:12〜19:14 は経路の相談で中断）
- 19:17:50〜20:12:06 Google Drive から外付け SSD へ restic リポジトリ全体（570 ファイル、8.4 GiB）を写した（54分）
- 20:12:15〜20:12:48 restic restore（2.8 GiB）。終了の 20:12:48 を「バックアップを手に入れた時刻」とする
ファイル配置・DB ロード＋migration・比較 開始／終了／所要：20:12:48／20:18:49／6分。pg_restore は 20:14:00〜20:18:36。ロール作成（リポジトリの postgres-role-bootstrap.sql）は 20:18:38 に終わった。20:18:49 を「DB を戻した時刻」とする
アプリ起動＋health＋代表画面 開始／終了／所要：20:18:49／20:50:07／31分
- 20:20:33〜20:39:49 API イメージのビルド（19分）
- 20:39:56〜20:48:54 Web イメージのビルド（API の起動と並行）
- 20:40:21 API を起動。最初の起動は練習用 compose の設定誤りで失敗し、約3分を失った
- 20:44:06 API health が 200（database ok）
- 20:49:32 管理画面（/admin）を表示
- 20:50:07 キオスク画面（研削の製番ボード）を表示
総時間（障害宣言から health・画面確認まで。待ちも含む）：1時間43分41秒（19:06:26〜20:50:07）。Pi5 での復旧時間ではない。Pi5 の4段（OS・Ansible・DR runner・容量確認）を含まない。Chromium を省いたビルドで、Mac の性能で測った
想定障害日時／スナップショット時点からのデータの古さ：2026-12-11 19:06／約20時間
dump・migration・行数・クエリ・ハッシュの確認結果：
- Git bundle：verify 成功
- dump 形式：postgresql-custom
- pg_restore：エラー 0
- migration 台帳：351本すべて完了。失敗・戻しは 0。スナップショットの SHA の migration も 351本で一致した
- migrate deploy の再実行：適用待ち 0
- ハッシュ：完全性目録の 19,307件のうち、18,577件が sha256 一致、不一致 0。見つからない 730件はすべて thumbnails（設計どおりバックアップ対象外）
- 代表クエリの EXPLAIN：行っていない
- 本番との行数比較：行っていない（本番 DB に触らないため）
health・代表画面の確認結果（データ内容は転記しない）：
- health：200、database ok。playwright は warning（ビルド時間を縮めるため Chromium を入れなかった）
- 管理画面：バックアップ時点のアラートと件数が表示された
- キオスク画面：研削の製番ボードに製番が表示された。WebRTC の接続エラーは、練習で WebRTC を切ったため
問題・待ち時間と理由／未完了部分：下の「分かったこと」
結果整理 開始／終了：20:50／（この PR）
後片付け結果（隔離先の正確なパス・所有者確認／削除／停止・消去）：コンテナは 20:57 ごろ停止。Google の読み取り許可が入った rclone の設定ファイルは削除した。Google 側での許可の取り消しは所有者が行う。写し（restic の写し、戻したファイル、DB のデータ、restic パスワードのファイル、Docker イメージ pi5drill-api・pi5drill-web）は、所有者の判断で次の練習のために残す。置き場所は Mac の外付け SSD（SSD01）の ~/Library/Cursor-SSD/pi5-restore-drill-20261211。本番データと秘密を含むので、扱いに注意する。外へ持ち出さず、ほかの用途に使わない
切り替え：訓練のため実施なし
```

隔離のしかた：
- API と DB は、外へ出られない Docker の内部ネットワークだけにつないだ。API から外への通信は名前解決の段で失敗することを確かめた。
- 外の連携の秘密（Dropbox、Slack、LLM・DGX の token）は空にして起動した。
- 画面は 127.0.0.1 だけで開いた。

練習用の変更（写した DB にだけ行った）：
- 練習用の管理者を1人足した。本番の管理者のパスワードは使っていない。
- キオスク端末1台の端末キーを練習用の値に替えた。

分かったこと（重い順）：
1. Pi5 が夜や週末に壊れると、オフラインの USB の写しは職場にあるので、すぐには戻し始められない。USB の最後の更新は 11/18 で、使えても約3週間分古い。今回は、所有者が Google アカウントで「読み取りだけ」の許可を新しく出し、Google Drive から読んだ。
2. Google Drive のバックアップを読む認証は、本番の Pi5 の中にしか無い（drive.file の許可）。Pi5 無しで読む手順は文書に無かった。今回は rclone の共用 client_id で読んだ。この共用 client_id は 2026 年中に止まると rclone が予告している。
3. restic のパスワードは所有者が覚えていた。文書ではパスワードマネージャーに保管したことになっているが、所有者はパスワードマネージャーを使っていないと答えた。保管場所の記録は無い。
4. 本番の docker-compose.server.yml は、Pi5 のホストのパス（/etc/raspi-backup-ansible、/sys/class/thermal、/opt 以下）に結び付いている。そのため、Pi5 以外の機械ではそのまま動かせない。今回は練習用の compose を外付け SSD に手で書いた。
5. 一番時間を使ったのは、リポジトリ全体の写し（54分）と API のビルド（19分）だった。最新のスナップショットだけを取り出せば、写す量は減らせる。
6. 練習の差：Web のイメージは、バックアップの apps/web/.env の VITE_ 値を渡さず、Dockerfile の既定でビルドした。
7. 練習用 compose で足した主な設定：db・api を内部ネットワークだけにした。api の env_file には、リポジトリの apps/api/.env.example と、バックアップの infrastructure/docker/.env を使った。保存先は外付け SSD を結び付けた。web は 127.0.0.1 だけに公開し、ADMIN_ALLOW_NETS を全許可にした。compose の変数は `--env-file` でバックアップの .env から渡した。Pi5 専用の db-start-guard は使っていない。

リポジトリとバックアップだけでは作れなかった設定（名前と置き場所だけ。値は写していない）：
- restic のリポジトリパスワード：今回確かめられたのは所有者の記憶だけ。ほかには Pi5 の /etc/raspi-google-drive-dr にある。
- Google Drive の読み取り認証（rclone の OAuth）：Pi5 の /etc/raspi-google-drive-dr にだけある。今回は所有者の Google アカウントで新しく許可を出した。
- Oracle の写しを読む権限：Oracle の管理者のサインインだけ（Pi5 の鍵は書き込み専用）。今回は試していない。
- 管理画面の管理者パスワードと MFA：所有者の手元だけ。今回は、MFA を使わない練習用の管理者で入った。

設計どおり引き継がないもの：Tailscale の識別情報。

バックアップから作れて、実際に使ったもの：
- infrastructure/docker/.env（API の設定と DB の接続先）
- DB の superuser パスワードと migration.env
- config/backup.json（API にそのまま渡した）

バックアップに入っていたが、今回は使っていないもの：
- apps/api/.env、apps/web/.env
- 証明書、端末バックアップ用の SSH 鍵と inventory
- Dropbox・Slack・LLM・DGX の token。値は infrastructure/docker/.env に入っていたが、外へ送らないよう空にして起動した

キオスク端末の本物のキーは、戻した DB にあった。今回は、本物の値を画面の URL に出さないため、練習用の値に替えた。

データの古さは想定障害日時からスナップショット日時を引いて読む。
毎日23:00の次回実行直前に壊れた想定では、失う可能性のある記録は最大で約24時間分となる。欠測・失敗があればさらに古くなる。
夜間コピーは約3.5 GB・約6分という実測前提だが、6分は復旧時間ではない。

## 決めてもらうこと

訓練後に、許容停止時間（RTO）と許容損失（RPO）をユーザーが決める。ここでは数値を決めない。
測った総時間を許容停止時間と比べる。準備済みの範囲や未測定部分も併記する。
データの古さを許容損失と比べる。復旧が速くても、戻せる記録はスナップショット時点までである。
総時間が長すぎる場合の計画上の対応は [M2：予備 Pi5 とストリーミング複製](../plans/fleet-100-scale-gap-execplan.md#progress)である。

## 後片付け

証拠を確認後、[隔離復元確認の削除条件](./google-drive-disaster-recovery.md#isolated-restore-check)どおり、正確なパスと所有者を確認してから隔離復元先だけを削除する。
訓練機のデータを消去するか、停止して管理下に置く。未検証の消去コマンドは使わない。
失敗調査で隔離先を残す場合も停止・保管責任者を記す。本番データ入りの2台目を無人で通電したままにしない。

## 足りないもの

- Pi5 が無いときに、Google Drive のバックアップを読む手順と認証が無い（2026-12-11 の練習で判明）。rclone の共用 client_id に頼らない読み取り専用の経路を決める必要がある。
- Pi5 以外の機械で動く復旧用の compose が無い。2026-12-11 の練習では、手で書いた。
- 既存 DR 文書には、本番名を使わず訓練機だけを選ぶ Ansible 対象・接続設定の具体手順がない。
- 隔離 DB の検証条件はあるが、実データを使う訓練機の DB・アプリ構築、health の接続先、画面の閲覧・認証・外部連携の隔離手順は具体化されていない。
- 代表画面・比較対象と、訓練機の媒体消去・安全な保管の具体手順は、開始前に担当者が確定する必要がある。
- [ローカル Docker 復元テスト](../../scripts/deploy/tests/test-google-drive-dr-postgres-restic-integration.sh)は任意の結合テストであり、実機の OS 準備や業務画面までの復旧時間の測定を代替しない。
