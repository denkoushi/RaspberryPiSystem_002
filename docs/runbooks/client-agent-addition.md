---
id: client-agent-addition
title: Pi4 周辺機器の付け替え Runbook
status: active
scope: Pi4 キオスクの機器(バーコード、NFC、トルク)の抜き差し・入れ外し・移動・機種替え・新種追加
date: 2026-12-13
source_of_truth: docs/runbooks/client-agent-addition.md
related_code:
  - infrastructure/ansible/roles/release_kiosk
  - infrastructure/ansible/inventory.yml
  - clients/barcode-agent
  - clients/status-agent
  - scripts/deploy/client-agent-catalog.json
  - scripts/deploy/tests/test_client_agent_contract_matrix.py
  - scripts/ci/tests/test_pi4_agent_kinds_match_registry.py
related_docs:
  - ./torque-usage-lease-cutover.md
  - ./assembly-torque-agent.md
  - ../plans/pi4-peripheral-change-execplan.md
  - ../guides/deployment.md
validation:
  - python3 scripts/deploy/generate_client_agent_catalog_ts.py --check
  - python3 -m unittest discover -s scripts/ci/tests
  - python3 -m unittest scripts.deploy.tests.test_client_agent_contract_matrix
  - pnpm test:deploy-contracts
open_items:
  - NFC リーダーの別個体への交換は未確認
supersedes: null
superseded_by: null
---

# Pi4 周辺機器の付け替え Runbook

## Purpose

Pi4 キオスク(8台)につなぐ機器の変わり方ごとに、何をするか・反映が要るか・済んだと言える証拠・戻し方を示す。決定の理由は `docs/plans/pi4-peripheral-change-execplan.md` の Decision Log(決定1〜15)を正本とする。反映そのものの手順と承認は `docs/guides/deployment.md` に従い、ここへ写さない。

## 抜き差し(一時的に外す・戻す)

- 何をするか: 抜くか挿すだけ。画面操作・PR・反映は要らない。
- 反映: 不要。
- 受入条件: 外れると警報と通知が1回出る(決定7)。意図した外しなら、その警報を既存の「確認済み」にすると外している間は黙る。付け直してつながれば自動で普段に戻る。
- 戻し方: 付け直すだけ。付け直しても `readerConnected` が偽のままなら、外れたままと区別できない(決定7の限界)。現場のスキャンが効くかで見る。
- トルクは表示だけで警報を出さない(決定14追記)。

## バーコード(全台に部品あり)

- 現状: `inventory.yml` の8台すべてで `barcode_agent_enabled: true`。`barcode_agent_serial_device` は書かず既定の `auto` を使う(`templates/barcode-agent.env.j2:4`)。
- つないだリーダー1台を自動で使う。候補は `/dev/ttyACM*` と `/dev/ttyUSB*` の文字デバイスだけ。0台は待ち、2台以上は1台も開かず通知する(決定15、`clients/barcode-agent/barcode_agent/serial_reader.py:20-31`)。
- 別の端末へ移す: 移す元から抜き、移す先に挿すだけ。反映は不要。
- 受入条件: 端末で `curl -s http://127.0.0.1:7072/api/agent/status` を見て、`candidateCount` が1、`readerConnected` が真。2以上なら1台にする(2台以上の警報は1台に戻ると回復する)。
- 戻し方: 抜いて元の端末に挿す。

## NFC

- 全台に入れたままにする。外す道は作らない(決定10)。リーダーの無い端末は抜き差しと同じ「外れている」扱い。
- 反映: 不要(抜き差しのみ)。

## 部品を入れる・外す(標準の反映)

- 何をするか: `inventory.yml` の `barcode_agent_enabled` / `torque_agent_enabled`(NFC は `nfc_agent_client_id`)を変え、`docs/guides/deployment.md` の標準の反映を行う。有効な部品は `roles/release_kiosk/vars/main.yml:5-10` の式で決まる。
- 端末の記録: 入れた部品は `/etc/raspi-release/installed-agents.json` に残る(`roles/release_kiosk/defaults/main.yml:16`)。「前の記録 + 入れた − 外した」で書き、`--allow-agent-skip` や `--torque-cutover` の回の対象からは作らない(決定13)。記録が無い端末の最初の反映は、有効な部品をすべて「続ける」とみなす(`tasks/agent_lifecycle_classify.yml`)。
- 入れる: 反映が通ると部品の `.env` とコンテナができる。巻き戻しでは入れたコンテナと `.env` が消える。
- 外す: 入れるのと同じ PR か、その後にだけ出す(決定2)。確認が通った後に、記録を先に書き換え、通常のコンテナと `.env` を消す。volume・ガード・補助スクリプト・udev 規則は消さない(決定3)。無効の部品のコンテナか `.env` が残っていれば、記録に無くても外す(決定13 の A2)。未送信が0件でなければ消さず `agent-removal-incomplete` を出し、次の反映でやり直す(決定4)。記録を書けなければ `agent-record-unwritten` を出し、その回は何も消さない。NFC は外せない。
- 対象の選び方(移す場合を含む): 変更前と変更後の両方の inventory から対象を選び、その部品を使う全端末を同じ回に含める。移す元を外すのは、移す先で入れて確認が通った後。
- 受入条件: 反映の recap と health が通る。入れた端末は記録の `agents` に部品が入り、外した端末はコンテナと `.env` が無く記録からも消える。
- 戻し方: 反映の rollback(`docs/runbooks/deploy-status-recovery.md`)。外すのが未完了なら次の反映で自動で再試行される。

## トルク

- 受け渡し: 使う可能性のある端末すべてに入れておき、使用権(リース)で渡す。端末間の移動に反映は要らない(決定11)。切り替えの手順は `torque-usage-lease-cutover.md` と `assembly-torque-agent.md` を見る。ここへは写さない。
- 新しい端末へ足す: `inventory.yml` の稼働中の2台(`raspi4-kensaku-stonebase01`、`raspi4-assembly-01`)と同じ項目を書く。`torque_agent_enabled`、`torque_connection_lease_enabled`、API の URL・鍵(vault)・TLS、`torque_agent_bluetooth_adapter`(USB の vendor/product)、`torque_agent_hid_links`(MAC の `uniq`、レンチ名)、`torque_agent_hid_devices`(by-id のパス、parserProfile、製造番号)。加えて Pi5 側でクライアントキーを登録し、管理画面でレンチを登録し、初回ペアリングを行う(`assembly-torque-agent.md`)。トルクの設定が揃った端末は今2台で、残り6台は未設定。
- 外す条件: 使用権の解放、アダプタが OFF であること、未送信0件がそろったときだけ消える(`tasks/torque_removal_quiesce.yml`)。そろわなければ消さず、記録にもトルクを残し、次の反映でやり直す。
- 受入条件: 入れた端末でトルクのコンテナが動き health が通り、アダプタが OFF で待機する。
- 戻し方: 反映の rollback。ガードとアダプタの OFF 確認は rollback が行う。

## 機種替え

設定だけで済むもの(`.env` の値を inventory で変えて標準の反映):
- バーコードの通信速度 `barcode_agent_serial_baud`、機器を決め打ちする `barcode_agent_serial_device`(パスを書くとその機器だけを使う)。
- 受入: `/api/agent/status` で `readerConnected` が真。戻し: inventory の値を戻して再反映。

プログラムの変更が要るもの(部品の変更は別の PR):
- 候補の範囲(`/dev/ttyACM*`、`/dev/ttyUSB*`、コンテナの許可 `c 166:*` と `c 188:*`、`client-compose.yml.j2:56-58`)に入らない機器。
- キーボードとして働くリーダー(シリアルとして見えない)。
- 別の通信方式。

トルクのレンチ本体・アダプタの交換は inventory の MAC、製造番号、USB の ID の書き換えと Pi5 の登録、ペアリングが要る(`assembly-torque-agent.md`)。NFC リーダーの同じ種類の別個体への交換は未確認。

## 新しい種類の機器を足す

部品の種類の一覧は `scripts/deploy/client-agent-catalog.json` の1か所にある(M5)。反映(Ansible)、`status-agent.conf`、CI のイメージ作成の行列、Pi5 の API と管理画面の札・通知の題は、ここから作られる。種類の名前を別の場所に書き足さない。

1. カタログに1項目足す。項目の順が管理画面の札の並びになる。
   - `composeService`・`component`(種類の名前。`<名前>-agent`)、`runtimeEnvPath`、`envTemplate`
   - ポート: `portPolicy`(`fixed` か `configurable`)、`defaultPort`、`portEnvironment`、`portVariable`(inventory で変えられるときの変数名。変えられないなら null)
   - `healthEndpoint`、`responseValidator`
   - `hostSelector`(どの inventory の値で有効にするか)
   - `shortName`(状態の記録と Pi5 への報告の名前)、`statusSignals`、`peripheralDisconnect`(外れの信号名と、警報を出すか)
   - `displayNames`(`adminChip` は管理画面の札、`notice` は通知の題)
2. 生成物を作り直す: `python3 scripts/deploy/generate_client_agent_catalog_ts.py`(`packages/shared-types/src/client-agents/catalog.generated.ts` が変わる)。
3. 種類ごとのプログラムを足す。足し忘れはテストが場所の名前付きで落ちる。
   - 部品の本体: `clients/<名前>/` と `infrastructure/docker/Dockerfile.<名前>`
   - 反映: `infrastructure/ansible/templates/<名前>.env.j2`、`roles/client/tasks/<名前>.yml` と `<名前>-lifecycle.yml`(`roles/client/tasks/main.yml` から hostSelector の値で読む)、compose の部分 `roles/release_kiosk/templates/client-compose/<名前>.yml.j2`、`roles/common/tasks/main.yml` のイメージ作成と作り直しの判定(`<短い名前>_agent_image_build_needed`、`<短い名前>_agent_runtime_recreate_needed`)、`infrastructure/docker/docker-compose.client.yml`
   - 反映の後の確認: `scripts/deploy/terminal-agent-health-probe.py` の表(カタログを読まない。カタログとの食い違いは `test_client_agent_contract_matrix.py` が止める)と、同じファイルの応答の検査(`responseValidator` の ID ごとの処理。表だけ足すと知らない ID として拒否される。テストでは落ちない)、`terminal-runtime-manifest.py` の `ALLOWED_DOCKER_SERVICES`
   - compose の部分の期待値: `scripts/deploy/tests/test_client_agent_contract_matrix.py` の `legacy_mounts` と `hardened_contract`(マウント、グループ、許可する機器)。ここに足さないと新しい種類の compose は確かめられない(テストでは落ちない)。
   - 期待値に今の3種類を書いているテスト: `scripts/ci/tests/test_classify_changes.py`、`test_classify_event_changes.py`、`test_staging_inventory_boundary.py`。新しい種類を足すと落ちるので、期待値に足す。
   - 状態報告: `clients/status-agent/terminal_agent_health.py` の `EVALUATED_AGENTS` と応答の検査(`evaluate_agent` と `_peripheral_report`)。検査の無い種類が conf に来ると status-agent は止まる。
4. テストで落ちない所を自分で確かめる(2026-12-13 に、試しの4種類目をカタログに足して確かめた)。
   - 使う機器のグループ(`roles/release_kiosk/tasks/agents_hardened_prep.yml` の plugdev・dialout・input)
   - 外せない種類にする場合(今は NFC だけ。`tasks/agent_lifecycle_classify.yml`)
   - CI の部品のテストの実行(`.github/workflows/ci.yml` の pytest の対象と `PYTHONPATH`)
   - 秘密の値が要るなら vault と `infrastructure/ansible/normal-factory-vault-placeholders.yml`
   - `.env` を控えに含めるか(`scripts/server/backup*.sh`、`scripts/google_drive_dr/source_policy.py`。今は NFC だけ)と `.gitignore`
   - 画面(ブラウザ)が部品に直接つなぐ場合の URL の配線(バーコードの例: `web_barcode_agent_ws_url` → `VITE_BARCODE_AGENT_WS_URL`。`templates/docker.env.j2`、`web.env.j2`、`release-build-contract.json.j2`、`scripts/deploy/production_config_contract.py`)
   - ポートの扱い: 画面や compose のヘルスチェックが番号を直書きでつなぐなら `portPolicy: fixed`、`portVariable: null` にし、`.env` の雛形にも番号をそのまま書く(変数を通さない。テストが止める)。端末ごとに変えられるなら `configurable` と変数名を書く。固定と変数名の組み合わせはカタログの読み込みで止まる。
5. 確かめる: `python3 scripts/deploy/generate_client_agent_catalog_ts.py --check`、`python3 -m unittest discover -s scripts/ci/tests`、`python3 -m unittest scripts.deploy.tests.test_client_agent_contract_matrix`、`pnpm test:deploy-contracts`。
- 反映: カタログの変更はキオスクの全台が対象になる(`terminal-profile-registry.json` の区分 `client-agent-catalog`。`classify_changes.py` の `PI4_KIOSK_RELEASE_FILES` にもカタログが入っている)。Pi5 は生成物を通して作り直しになる。新しい部品は「部品を入れる」と同じく inventory で有効にした端末にだけ入る。
- 受入条件: 上のテストがすべて通る。入れた端末で部品のコンテナが動いて health が通り、管理画面の札と status-agent の報告に新しい種類が出る。
- 戻し方: 入れた端末は反映の rollback。種類そのものを消すときは、先に全端末で無効にして外してから、カタログの項目と種類ごとのプログラムを消す。
