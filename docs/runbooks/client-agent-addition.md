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
  - scripts/deploy/terminal-profile-registry.json
  - scripts/deploy/tests/test_client_agent_contract_matrix.py
related_docs:
  - ./torque-usage-lease-cutover.md
  - ./assembly-torque-agent.md
  - ../plans/pi4-peripheral-change-execplan.md
  - ../guides/deployment.md
validation:
  - python3 scripts/deploy/tests/test_client_agent_contract_matrix.py
  - pnpm test:deploy-contracts
open_items:
  - NFC リーダーの別個体への交換は未確認
  - 新しい種類の足し方は M5(部品の種類の一覧を1か所にまとめる)の後に直す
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

部品の種類の名前は今、複数の場所に直書きされている(2026-12-13 に `rg` で確認した、見つけた分だけ)。M5 で1か所にまとめる前なので、足すときは次のすべてと CI・テストを確かめる。M5 が済んだらこの節を直す。

- 反映: `infrastructure/ansible/roles/release_kiosk/vars/main.yml`、`defaults/main.yml`、`tasks/prepare.yml:207`、`templates/client-compose.yml.j2`、`infrastructure/ansible/templates/status-agent.conf.j2`
- 契約: `scripts/deploy/release_artifact_contract.py:44`、`terminal-runtime-manifest.py:95`、`terminal-agent-health-probe.py:19`、`rolling_release/terminal_device_maintenance.py:11`、`terminal-profile-registry.json`、`agent_skip_check.py`、`torque_component_adoption.py`
- 状態報告: `clients/status-agent/terminal_agent_health.py:57`
- Pi5: `apps/api/src/services/clients/client-telemetry-alert-policy.ts:28`、`client-peripheral-state.service.ts:19`
- CI: `scripts/ci/classify_changes.py:99`、`.github/workflows/ci.yml`

登録の流れ(`terminal-profile-registry.json` の `clientAgents`):
1. agent ID、Compose service、`.env` の絶対パス、Ansible の template、component、host selector を定義する。port は `fixed` か `configurable` かを明記する。
2. health の endpoint と検証 ID を、agent、probe、Ansible の readiness で同じにする。
3. Compose に service と `env_file` を足す。Ansible は設定配布と container の起動を分ける。
4. `roles/common/tasks/main.yml` の変更分類、runtime manifest、rollback paths(`.env`)、path mapping を揃える。
5. `python3 scripts/deploy/tests/test_client_agent_contract_matrix.py` と `pnpm test:deploy-contracts` を通す。別の実行器は作らない。
- 受入条件: matrix test が余剰・不足なしを示し、候補の反映の前に exact-SHA の preflight と health を read-only で確認する。
- 旧 `change-detector.sh`・`impact-analyzer.sh` は 2026-10-17 に削除済み。復活させない。
