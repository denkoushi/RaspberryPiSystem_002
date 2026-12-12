# Pi4 に付く機器の変化に標準の反映で追従する

この ExecPlan は生きた文書である。Progress、Surprises & Discoveries、Decision Log、Outcomes & Retrospective を作業のたびに更新する。`.agent/PLANS.md` に従い、この文書だけで初見の作業者が実行できるように書く。コードで確かめた事実は「確認済み」、読み切れていない点は「未確認」と書く。

この文書は設計案の第3版である。判断待ちだった7点は 2026-12-12 に決めた(Decision Log の決定7〜13)。

## デプロイ評価の中での位置づけ

この計画は、デプロイの仕組みの評価(`docs/plans/deploy-pipeline-hardening-execplan.md`)の途中で出た課題の1つである。評価で決めた次の改善は決定9「標準の反映で届かない変更を減らす」で、これまでに Pi5 の監視(#3585)とウイルス対策のファイル(#3604)を標準の反映に入れ、反映済みである。決定9の残りには「Pi4 の部品の入れ忘れで止まった回数(#3008)を Pi5 の記録から数え、全面の作り直しの要否を決める」がある。

Pi4 の機器の付け外しは、決定9が減らそうとしている「標準の反映で届かない変更」の典型である。付けると標準の反映が止まる。外しても片付かない。トルクの外付けアダプタの udev 規則と補助スクリプトは `roles/client` にしかなく標準の反映で届かない。一時外しのたびに PR と全台の反映が要る。ユーザーの目標の順(安全→正確→スケーラビリティ=機能追加に耐える→速さ)では、機器の種類が増えても手作業が増えない形にすることが「機能追加に耐える」そのものに当たる。

## Purpose / Big Picture

現場の Pi4 キオスク(Raspberry Pi 4 の端末)に付く機器は、時期や事情で変わる。NFC リーダー、USB シリアルのバーコードリーダー、Bluetooth のトルクレンチ(と外付けの USB Bluetooth アダプタ)が、付けられ、外され、別の端末へ移され、一時的に外され、機種や接続を替えられ、ときには新しい種類が加わる。2026 年は新しい種類が2つ加わった(4月にバーコード、7月にトルク)。

今の仕組みは「どの端末にどの部品があるか」を表すことはできるが、「昨日の構成から今日の構成へ」安全に移る道が欠けている。この計画は、次の変わり方のどれもを、標準の反映(またはそれより軽い操作)で安全に通せるようにする。範囲は削らない。

1. 一時的に外す・戻す。外している間は「読めない」の警報と通知を出さず、戻したときにまだ読めなければ分かる。
2. 既にある端末に部品を新しく入れる。今は準備の段で止まり、Pi4 全台と Pi3 の反映が止まる。
3. 端末から部品を外す。今は何も片付かず、監視からだけ外れる。
4. 別の端末へ移す。移す元と移す先の両方がそろって初めて成功とする。
5. 機種や接続を替える(同じ種類の別の機種、接続の場所が変わる場合)。
6. 新しい種類の機器を足す。

どれも、失敗したときに端末を元の状態(機器が使える状態)に戻せることを崩さない。構成を変えない通常の反映の時間も延ばさない。

## Progress

- [x] (2026-12-12 04:15Z) 調査。Fable と Codex Astra 6.3 が別々に読み取りだけで調べ、親がコードで主な点を確かめた。
- [x] (2026-12-12 午後) 実機の読み取り。Pi4 8台の部品のコンテナは inventory どおり(余り・不足なし)。StoneBase のバーコードは 2026-08-02 から読めないまま、警報41件(未確認29件)。ユーザーから「バーコードリーダーは外したままです」と回答。
- [x] (2026-12-12) 設計案の初版を書いた。
- [x] (2026-12-12) 初版を Fable と Astra に見てもらった(各1回)。指摘はこの第2版にすべて反映した(Revision の記録)。
- [x] (2026-12-12) 第2版に書き直した。デプロイ評価の中での位置づけを加えた。
- [x] (2026-12-12) 判断待ちの7点を親が見直して提案し、ユーザーが了承した(決定7〜13)。
- [x] (2026-12-12) M0: 試作。偽の docker で今の停止、分け方、入れるの巻き戻し、8場面×4案の中断と再実行を試した(`scripts/deploy/tests/test_pi4_agent_lifecycle_m0.py`、13件合格)。結果で決定13を A2 に決めた。
- [ ] M2: 試作(`scripts/deploy/tests/fixtures/pi4_agent_lifecycle/`)を `roles/release_kiosk` へ移す。
- [ ] M1: 端末が今つながっている機器を送り続け、外れたら1回だけ知らせる(決定7・8)。
- [ ] M2: 標準の反映で部品を「入れる」「続ける」「外す」を区別する(トルクの「入れる」は M3 まで止める)。
- [ ] M3: トルクの端末側の一式を標準の反映で届け、外すときと巻き戻すときの扱いを入れる(決定11)。
- [ ] M4: バーコードを全台に入れ、by-id で指す。移すと機種替えの手順と受入条件(決定9)。
- [ ] M5: 部品の種類の一覧を1か所にまとめる(決定12)。
- [ ] M6: 手順書を今の仕組みに合わせる。

作業フォルダは `/Users/tsudatakashi/Library/Cursor-SSD/RaspberryPiSystem_002-worktrees/fix--pi4-stop-disabled-agents`(branch `fix/pi4-stop-disabled-agents`、base `dd7e7ef7`、未コミット)。ここには「無効にした部品を health の後に消す」書きかけがある(`infrastructure/ansible/roles/release_kiosk/tasks/remove_disabled_agents.yml`、`tasks/main.yml` の import、`scripts/deploy/tests/test_ansible_standard_release.py` のテスト1件)。この書きかけは次の2点で誤っており、単独では出さない。消す対象が「既知 − 有効」なので NFC も消しうる。`agent_images.yml` が除く一時コンテナまで消しうる。M2 で作り直す。

## Surprises & Discoveries

- 観察: 決定13の元の書き方(記録を先に書き換えてから消す、無効の部品の残りものは見ない=A1)は、外す途中で止まると次の反映で片付かない。記録が消えたときも残りものが残る。
  根拠: M0 の一覧で A1 は場面3で2件、場面5で5件が安全でない。

- 観察: 今の巻き戻し札のシェル(`prepare.yml` の capture)は compose の一時コンテナ(`com.docker.compose.oneoff=True`)を除かずに数えるので、一時コンテナが残ると「2個以上」で止まりうる。M2 で数え方を試作と同じ1回の問い合わせ(oneoff=False)に替える。
  根拠: M0 の試作は `agent_images.yml` と同じラベルで除いた。

- 観察: 前の会話で「付けるは今でもできる」と言ったのは誤りだった。
  根拠: `roles/release_kiosk/tasks/prepare.yml:197-240` は、今回の対象の部品ごとにコンテナがちょうど1つあることを要求し、無ければ止まる(確認済み)。

- 観察: 今、部品を無効にしてから有効に戻すと通るのは、古いコンテナが消えずに残っているからである。
  根拠: `tasks/switch.yml:111-120` は `up -d --no-build <有効な部品>` だけで、無効にした部品のコンテナを消さない(確認済み)。したがって「外す」直しだけを出すと、外した部品を付け直すたびに全台の反映が止まる。

- 観察: 「入れる」で止まるとき、Pi5 は既に新しい版に切り替わっている。
  根拠: Pi5 の切り替え(`deploy-release-standard.yml:193-213`)は Pi4 の準備(`:215-305`)より前に走る。準備が1台でも失敗すると全台の準備物を掃除して止まり、Pi5 だけ新しい版のまま終わる(確認済み)。

- 観察: 通常の反映で Pi4 の確認の後の手順が失敗しても、端末は巻き戻らない。初版の「外側の rescue が巻き戻す」は誤りだった。
  根拠: `roles/release_kiosk/tasks/main.yml:164-169` の外側の rescue が `rollback.yml` を呼ぶのは初回導入のときだけで、通常の反映ではその端末が失敗になる(`:171-173`)。すると後の波の Pi4 と Pi3 は切り替えずに止まり(`deploy-release-standard.yml:315,330-356,414-423`)、新しい版と古い版の端末が混ざる(確認済み、Fable と Astra の一致)。

- 観察: 巻き戻しの後の確認も、今回の対象の部品の集合で動く。
  根拠: `rollback.yml:222-228` は `health_checks.yml` を呼び、`health_checks.yml:52-88` は `release_kiosk_services` の部品のポートに HTTP 200 を求める。巻き戻し用の compose(`templates/client-compose.yml.j2:8,43,70,110-114`)と `.env` を消さない条件(`rollback.yml:46-58`)も同じ集合を使う(確認済み)。

- 観察: NFC だけで初回導入した端末には、ほかの部品の `clients/<agent>/` のディレクトリが無い。
  根拠: `first_install.yml:85-92` は初回に有効だった部品のディレクトリだけを作り、`switch.yml:11-21,72-83` は作らずにその下へ `.env` を写す。`--first-install` はトルクが有効な端末を拒む(`first_install_preflight.yml:9-25`)(Astra の指摘、親が読みで確認)。

- 観察: 一時外しの印は、期限切れなら無視されるが、ほかにも status-agent を落とす条件がある。初版の「期限内の印が無効の部品を指すときだけ落ちる」は狭すぎた。
  根拠: 未知の部品名、書式の誤り、理由コードの誤り、7日を超える期限でも例外になる(`scripts/deploy/rolling_release/terminal_device_maintenance.py:58-89`、`clients/status-agent/terminal_agent_health.py:248-260`、`clients/status-agent/status-agent.py:382-404`)。

- 観察: StoneBase のバーコードは inventory では有効のまま、実物は外してある。一時外しの印(`terminal_agent_maintenance_leases`)は 2026-08-11 に期限が切れ、それから約4か月、警報が出続けている。
  根拠: inventory の StoneBase の項目、Pi5 の ClientLog と Alert(12/12 に読み取りだけで確認)、ユーザーの回答。

- 観察: Pi4 の status-agent の異常の状態は `/run` にあり、再起動で消える。消えると次の異常は新しい episodeId になり、古い異常の回復は送られない。
  根拠: `terminal_agent_health.py:30,274-311`、`templates/status-agent.service.j2:20-21`。したがって、Pi5 のログで「回復が来ていない異常」を探しても、今も異常だとは言えない(Fable と Astra の一致)。

- 観察: Pi5 は「読めない」の異常を受けると、Alert のほかに通知(`deliverTelemetryNotice`)も出す。テレメトリは status-agent の ID(`statusClientId`)で届き、端末の DB の id(`ClientDevice.id`)ではない。
  根拠: `apps/api/src/services/clients/client-telemetry.service.ts:66-89,311-324,350-370`、`apps/api/prisma/schema.prisma:533`(`statusClientId` は null 可)。

- 観察: トルクの「runtime」の状態は、レンチが読めないことを表していない。
  根拠: torque-agent の `snapshot()` は `ok: True` を固定で返す。実際の状態は `ready`、`leaseOwned`、`bluetoothPowered`、`hidExclusive` にあり、リースが無いときの `ready=false` は正常である(`clients/status-agent/terminal_agent_health.py:175-177`、`clients/torque-agent/torque_agent/connection_lease.py:181-195`)。

- 観察: トルクにも未送信の記録がある。
  根拠: torque-agent は SQLite に先に保存してから Pi5 へ送り、`/health` は `queuedEvents` と `localAuditEvents` を返す(`clients/torque-agent/torque_agent/main.py:95-103`、`docs/runbooks/assembly-torque-agent.md:5,184-195`)。データは volume `torque-agent-data` にある。

- 観察: 外付け Bluetooth アダプタを OFF に保っているのは、ガードが補助スクリプトを呼び続ける動きだけである。
  根拠: `roles/client/files/torque-bluetooth-guard.py:98-139`、アダプタを挿したときにガードを起こすのは `roles/client/templates/90-torque-bluetooth-adapter.rules.j2`。ガードや規則を消すと、アダプタが ON になりうる(レンチがキーボードとして入力しうる)。ガードの状態ファイルの `powered: false` だけでは OFF の証明にならない(補助スクリプトが失敗したときも書かれる)。

## Decision Log

- 決定1: 「この端末に部品が入っているか(入れてある)」と「その機器が今付いている予定か(付いている予定)」を分けて扱う。
  理由: 今は両方を inventory の1つの値で表しているため、一時外しのたびに PR と全台の反映が要り、外す・付け直すがそのまま部品の入れ外しになって上の穴に当たる。トルクレンチの端末間の受け渡しは今もこの形(入れてあるが、使うかは実行時のリースで決まる)で、反映なしで動いている。
  日付/担当: 2026-12-12、親(Opus)。

- 決定2: 「外す」は「入れる」と同じ PR か、その後にだけ出す。
  理由: Surprises の2つめ。
  日付/担当: 2026-12-12、親。

- 決定3: 「外す」で端末から消すのは、管理下の通常のコンテナと鍵入りの `.env` だけにする。volume は消さない。トルクのガード・補助スクリプト・udev 規則は「外す」では消さない。
  理由: ガードを消すとアダプタが ON になりうる(Surprises)。volume を残せば未送信の記録が失われない。消すコンテナは compose の project と service に加え、`agent_images.yml` が除く一時コンテナを除いた通常のものに限る。
  日付/担当: 2026-12-12、親。

- 決定4: 「外す」の前に、その部品の未送信が0件であることを確かめる。0件でなければ消さずに「外すのは未完了」として記録し、次の反映でまた試す。NFC とトルクに同じ条件を使う。
  理由: 初版は NFC だけを「キューがあるので外さない」としていたが、トルクにも未送信がある。条件をそろえる。
  日付/担当: 2026-12-12、親。

- 決定5: 新しく足す一覧は直書きしない。部品の種類は既存の一覧(`roles/release_kiosk/vars/main.yml:14-17` の `release_kiosk_known_agent_services`、`apps/api/src/services/clients/client-telemetry-alert-policy.ts:28`)を読む。
  理由: 初版の M1 の表と M2 の記録は、直書きの場所を2か所増やしていた。M5 でまとめるまでの間も増やさない。
  日付/担当: 2026-12-12、親。

- 決定6: 一時外しの印の事前検査は、無効の部品との照合だけでなく、既存の解析処理(`terminal_device_maintenance.py`)を丸ごと使い、Pi4 に触る前に止める。
  理由: Surprises の印の項。status-agent が落ちる条件をすべて反映の前に見つける。
  日付/担当: 2026-12-12、親。

- 決定7: 一時的に外す・戻すは、人の操作なしで追従する。端末は各機器の「今つながっているか」(部品の `/health` の `readerConnected`、既にある)を Pi5 に送り続ける。つながっていた機器が外れたら警報と通知を1回だけ出す(うっかり抜けたことに気づくため)。意図して外したときは、その警報を既存の「確認済み」にすれば、外している間は黙る。期限は付けない。付け直してつながれば自動で普段の状態に戻る。新しい切り替えの画面と表は作らない。今つながっている機器は管理画面の端末一覧(`apps/web/src/pages/admin/ClientsPage.tsx`)で見られるようにする。
  理由: 現場の人は機器を抜き差しするだけで、画面の操作も PR も反映も要らない形にする(2026-12-12 ユーザーが合意)。初版の案(管理画面で切り替える、inventory の印を使う)はどちらも人の操作が要り、印は実際に期限切れのまま約4か月残った。
  限界: 付け直したのにつながらない場合は、外れたままと見分けがつかない(`readerConnected` は抜けたと壊れたを区別しない)。そのときは現場がスキャンの効かないことで気づく。
  トルク: 待機中の OFF は正常なので、使用権を持っている(使用中)のにつながらないときだけ警報にする。
  日付/担当: 2026-12-12、親の提案をユーザーが了承。

- 決定8: StoneBase のバーコードは、ユーザーの回答「外したまま」どおり、決定7の仕組みで「外れている」として扱う。inventory の期限切れの一時外しの印は消す。未確認の警報29件は同じ件なので、M1 の反映のときに確認済みにする(本番のデータの変更なので先に試行する)。
  日付/担当: 2026-12-12、ユーザーが了承。

- 決定9: バーコードの部品は全台に入れておく。リーダーを別の端末へ移すのも差し替えるだけで済む。接続先は `/dev/ttyACM0` の番号ではなく `/dev/serial/by-id/` の名前で指す(番号のずれを防ぐ)。費用は端末ごとにコンテナ1つと、反映ごとのイメージ取得1つ。全台への展開は M2 の「入れる」を使う最初の実例になる。
  日付/担当: 2026-12-12、ユーザーが了承。

- 決定10: NFC は全台に入れたままにし、端末から外す道は作らない。リーダーの無い端末は決定7で「外れている」として扱える。有効な部品が0個になる端末は生じないので、「最後の部品を外す」ための変更はしない。
  日付/担当: 2026-12-12、ユーザーが了承。

- 決定11: トルクは今と同じく、使う可能性のある端末に入れておき、使用権(リース)で受け渡す。新しい端末に足すのが標準の反映で通るよう、アダプタまわりのファイルとコントローラーの特定・OFF の確認を標準の反映で届ける(M3)。端末から外すのはほかの部品と同じ道に載せ、使用権の解放、アダプタが実際に OFF であることの確認、未送信0件がそろったときだけ外す。`--torque-cutover` の回は入れる・外すと記録の書き換えを行わない。
  日付/担当: 2026-12-12、ユーザーが了承。

- 決定12: 部品の種類の名前が書かれている約12か所を1か所にまとめる(M5)。2026 年は2種類増え、そのたびにこの12か所を直した。ADR-20261116 の「測ってよく直していると分かった所だけ小さく整える」に当たる。区切り直しの決まり(テストで今の動きを固める、1 PR 1種類、Fable と Astra のレビュー)に従う。時期は M2 の後、次の機器が来る前。
  日付/担当: 2026-12-12、ユーザーが了承。

- 決定13: 端末が「どの部品を入れたか」を覚える方法は、M0 で2案(記録ファイル `/etc/raspi-release/installed-agents.json`、部品の `.env` の有無)を試し、親が選ぶ。記録ファイルなら「前の記録 + 入れた − 外した」で書き、今回の対象の集合からは作らない(`--allow-agent-skip` や `--torque-cutover` で縮むため)。`--torque-cutover` の回は書かない。「外す」は記録を先に書き換えてからコンテナを消す。比べる場面は、記録の初回作成、外す途中での中断、記録の書き込み失敗、記録の消失、cutover の回、`--allow-agent-skip` の回。反映が途中で止まっても安全に戻るほうを選ぶ。
  日付/担当: 2026-12-12、ユーザーが了承(選ぶのは親)。
  結果(2026-12-12、親): A2 に決めた。記録ファイルを使い、外すときは記録を先に書き換えてからコンテナと `.env` を消す。加えて、無効の部品にコンテナか `.env` が残っていれば記録に無くても外す。M0 の一覧(8場面×4案、中断の境目ごと)で、すべての行が安全だったのは A2 だけだった。A3(先に消してから記録)と B(`.env` を印にする)は、消した後や `.env` を書いた直後に止まると、次の反映で「続ける」の0個になって止まる(A3 が4件、B が4件)。A1 は上の Surprises のとおり。

## Outcomes & Retrospective

まだ実装していない。

## Context and Orientation

### 登場するもの

Pi5 はサーバー(API、Web、DB)。Pi4 は現場のキオスク端末で8台ある。Pi3 はサイネージ。標準の反映とは、Mac で `scripts/update-all-clients.sh <branch> infrastructure/ansible/inventory.yml` を動かし、Pi5 上で Ansible の `infrastructure/ansible/playbooks/deploy-release-standard.yml` を流す一連の流れである。Pi4 には `infrastructure/ansible/roles/release_kiosk` の役割(ロール)だけが当たる。`infrastructure/ansible/roles/client` は今の標準の反映では Pi4 に当たらない。

部品(agent)とは、機器を読むために Pi4 の Docker で動く小さなプログラムで、`clients/nfc-agent`、`clients/barcode-agent`、`clients/torque-agent` がある。各部品は `127.0.0.1` の決まったポート(7071、7072、7073)で待ち、キオスクの画面(Chromium)がそこへつなぐ。status-agent(`clients/status-agent`)は1分ほどごとに各部品の状態を見て、異常と回復を Pi5 に送る。Pi5 はそれを ClientLog に残し、決まりに合えば Alert(警報)と通知を出す(`apps/api/src/services/clients/client-telemetry-alert-policy.ts`、`client-telemetry.service.ts`)。警報は端末・部品・signal・episodeId で重なりを判定し、確認済みの警報も重なりとみなす(`client-telemetry-alert-policy.ts:188-218`)。

inventory(`infrastructure/ansible/inventory.yml`)が端末ごとの設定の正本である。部品が入っているかは、NFC は `nfc_agent_client_id` があるか、バーコードは `barcode_agent_enabled`、トルクは `torque_agent_enabled` で決まる。その式は `roles/release_kiosk/vars/main.yml` の `release_kiosk_enabled_agent_services` にあり、反映前の検査と反映の両方が同じ式を読む。値は直書きに限る(`scripts/ci/tests/test_agent_guard_inputs_literal.py`)。

### 反映が Pi4 1台でたどる流れ(確認済み)

`roles/release_kiosk/tasks/main.yml` が入口である。準備(`prepare.yml`)で、有効な部品のうち今回の公開物に入っていて許可リストにある部品を `release_kiosk_services` に選ぶ(`prepare.yml:50-57`)。その部品ごとに、今動いているコンテナのイメージを巻き戻し用の札として残し、新しいイメージを取り込み、新しい compose と巻き戻し用の compose を作り、設定を一時置き場に置く。Pi4 全台の準備が済んでから、1台、5台、25%、残りの順に切り替える(`switch.yml` で compose の `up -d`)。最初の1台は StoneBase である。切り替えの後に確認(`health.yml`、`health_checks.yml`)をし、失敗すれば `rollback.yml` で巻き戻す。巻き戻しは、巻き戻し用の compose で同じ部品の集合を前のイメージで起こし直し、同じ集合で確認する。

確認が通った後にも、OS の更新方針などの手順が続く。それぞれ自分の block と rescue を持つ。外側の block の rescue は、初回導入のときだけ巻き戻す。通常の反映ではその端末が失敗になり、後の波が止まる(Surprises)。

トルクのガード、HID 規則、データ用 volume は、切り替えの中で `agents_hardened_prep.yml:95-116,186-227` が直接置く。これは通常のファイルの保存対象(`release_kiosk_files`)の外にあり、`rollback.yml` は戻さない。

### 今の仕組みで、変わり方ごとに起きること

一時的に外して戻す: 反映は通る(部品は機器が無くても HTTP 200 を返す)。status-agent が「読めない」を送り、警報と通知が出る。止めるには inventory に一時外しの印を書く PR と反映が要り、印は最長7日(`terminal_device_maintenance.py` の `MAX_REMAINING`)。印の書き方を誤ると status-agent が落ち、反映の確認が落ちる。トルクは「読めない」を表す値が無い(Surprises)。

入れる(既にある端末で、バーコードかトルクを新しく有効にする): 準備の段でコンテナが0個のため止まり、Pi4 全台と Pi3 の反映が止まる。Pi5 だけ新しい版になる。端末は切り替え前なので壊れない。止める所を直しても、NFC だけで初回導入した端末では部品のディレクトリが無く、巻き戻しの確認も新しい部品のポートを見て落ちる。トルクは補助スクリプト、アダプタの規則、コントローラーの特定と OFF の確認(`roles/client/tasks/torque-agent.yml:33-78,112-206`)が標準の反映に無い。

外す(有効を外す): compose と status-agent の設定から外れるだけで、古いコンテナ(`restart: unless-stopped`)、鍵入りの `.env`、トルクなら udev の規則とガードが残る。監視からは外れるので気づけない。

別の端末へ移す: 移す元は「外す」、移す先は「入れる」に当たる。トルクレンチだけは、2台とも inventory に載せておき、実行時のリースで受け渡すので反映が要らない(`docs/runbooks/assembly-torque-agent.md`)。部品を更新するときはその部品を使う全端末を同じ回に含める決まりがある(`docs/guides/operator-handbook.md:90-94`)が、通常の反映は届かない端末を除外でき(`scripts/deploy/standard-ansible-release.py:2032-2054`)、先の波で成功した端末を後の波の失敗で戻す仕組みは無い。移す元の片付けだけ済み、移す先が失敗・除外されると、どちらでも使えない状態になりうる。

機種や接続を替える: 速度やシリアルの場所は `.env` に入り、反映で届く。バーコードは `/dev/ttyACM0` の番号で指しており、ACM の機器が増えると番号がずれうる。バーコードのコンテナが開ける機器の番号は compose で限られている(`templates/client-compose.yml.j2:48-66`、`clients/barcode-agent/barcode_agent/serial_reader.py:52-55`)。NFC リーダー、レンチ本体(`inventory.yml:416-426` の MAC と製造番号)、アダプタ(`:413-415`)の交換の道筋は書かれていない。

新しい種類を足す: 約12か所の直書き、CI、テストに手が入る。手順書 `docs/runbooks/client-agent-addition.md` は古い。

USB 音声とカメラ: 全台に同じ設定を配り、付け外しに何も要らない。この計画では変えない。Pi4 本体の交換は `docs/runbooks/pi4-spare-swap.md` の範囲で、この計画では扱わない。

## Plan of Work

順番は M0 → M2 → M3 → M4、並行して M1、その後に M5 と M6。M1 は Pi5 と status-agent の変更で、M2〜M4 の反映の仕組みの変更とは別の PR にする。

### M0: 試作(偽の docker で確かめる)

`scripts/deploy/tests/` に、`docker` を偽物に差し替えて準備・切り替え・確認・巻き戻しのシェルを動かす試験を置く。偽の docker は引数を記録し、決めた数のコンテナ ID と決めた終了コードを返す。示すことは次のとおり。

今のコードで、有効な部品のコンテナが0個なら準備で止まる。M2 の形では止まらず、「入れる」の部品を巻き戻すとその部品のコンテナと `.env` が消え、巻き戻し後の確認が「続ける」の部品だけで通る。NFC だけで初回導入した端末にバーコードを入れると、ディレクトリが作られる。「部品を入れたか」を覚える2案(Decision Log の未決)について、記録の初回作成、外す途中での中断、記録の書き込み失敗、記録の消失、cutover の回、`--allow-agent-skip` の回で中断・再実行し、どちらが安全に戻るかを比べる。

この段では本番のファイルは変えない。試験で示せなければ M2 の設計を見直す。

M0 の仕様(2026-12-12、親が決めた。試験はこの仕様を確かめるもので、仕様を作り直さない):

置き場所は新しいファイル `scripts/deploy/tests/test_pi4_agent_lifecycle_m0.py` と `scripts/deploy/tests/fixtures/pi4_agent_lifecycle/` だけにする。M2 で `roles/release_kiosk` へそのまま移せるよう、試作の分け方と外し方は bash で書く。

今の動きの試験は、`prepare.yml` の「Capture current Pi4 agent images as temporary rollback tags」のシェルを名前で取り出し、Jinja を埋めて偽の docker で動かす(写しを使わない)。続く assert の式も評価し、コンテナ0個・2個以上・docker の失敗の3つが、どれも同じ形で準備を止めることを示す。

分け方(部品ごと。E=inventory で有効、Q=今回の対象(`--allow-agent-skip` で縮む)、M=「入れた」の印、C=その部品の通常のコンテナの数。docker の失敗は数と区別する):
- E かつ Q かつ M: 続ける。C が1でなければ止める。
- E かつ Q かつ M でない: 入れる。C が0なら札を作らない。C が1なら残りものとして札を作り、巻き戻しではそれを起こし直す。C が2以上なら止める。トルクの入れるは M3 まで止める。
- E かつ Q でない: 触らない。印も変えない。
- E でない: 外す(印がある、またはコンテナか `.env` が残っているとき)。NFC は外さない。
- docker の失敗: 止める。0個と同じ扱いにしない。
- `--torque-cutover` の回: 入れるがあれば切り替え前に止める。外すは行わない。印も書かない。

比べる4案:
- A1: 記録ファイル。外すときは記録を先に書き換えてから消す。無効の部品の残りものは見ない。
- A2: A1 に加え、無効の部品のコンテナか `.env` が残っていれば外す。
- A3: 記録ファイル。コンテナと `.env` を先に消してから記録を書き換える。
- B: `.env` があることを印とする。外すときはコンテナを先に消し、`.env` を最後に消す。

場面(各案で動かし、途中で止める所はすべての境目を試す):
1. 記録が無い今の端末の最初の反映。
2. NFC だけの端末にバーコードを入れる(ディレクトリが作られる)。確認が落ちて巻き戻すと、バーコードのコンテナと `.env` が消え、巻き戻し後の確認は NFC だけを見る(`health_checks.yml` の when を、続けるの集合で評価する)。
3. 外す途中で止まり、もう一度流す。
4. 入れた後に記録の書き込みが失敗し、もう一度流す。
5. 記録が消えたまま、無効の部品の残りものがある状態で流す。
6. cutover の回。
7. `--allow-agent-skip` でバーコードが対象から外れた回。
8. 外す途中で止まった後、その部品を有効に戻して流す。

安全な終わり方の条件(もう一度流した後): 無効の部品にはコンテナも `.env` も無い。有効な部品はちょうど1つのコンテナで動く。止まるのは本当の異常(2個以上、docker の失敗、続けるの0個)のときだけ。試験は、場面ごと・案ごとに安全か、安全でないならその理由を一覧で出す。親はその一覧で案を選び、選んだ案がすべての場面で安全であることを試験で固定する。

### M1: 今つながっている機器を送り、外れたら1回だけ知らせる(決定7・8)

status-agent は今、異常になったときと回復したときだけ Pi5 に送り、状態を `/run` に置く(再起動で消える)。これを、各機器の「今つながっているか」を定期的に送る形に変える(既存の送り先と認証を使う)。Pi5 は端末ごと・機器ごとに最後に受け取った状態を持つ。端末の対応づけは status-agent の ID(`statusClientId`、null 可)で行い、端末の交換・再登録のときの扱いを決める。

Pi5 の警報の決まり(`client-telemetry-alert-policy.ts`、`client-telemetry.service.ts`)を、「つながっていた → 外れた」に変わったときに Alert と通知(`deliverTelemetryNotice`)を1回だけ出す形にする。その警報が確認済みの間は、同じ機器が外れたままでも何も出さない。つながったら、その件は閉じる。次に外れたら、また1回出す。部品が応答しない(`endpoint`)異常や NFC のキューの異常は今までどおり出す。既存の重なりの判定(episodeId)と衝突しないことを試験する。

トルクは、使用権を持っているのにつながらないときだけ警報にする。今の `runtime` は `ok: True` 固定で使えないので、`ready`、`leaseOwned`、`bluetoothPowered` から判定する。

管理画面の端末一覧に、端末ごとの今つながっている機器を出す。説明文や補助ラベルは足さない。画面は先にモックを Artifact で作り、ユーザーと合わせてから実装する。

inventory の一時外しの印(`terminal_agent_maintenance_leases`)は、M1 の反映の後は使わない。読み取りの仕組みは既存の設定を壊さないため残す。StoneBase の期限切れの印は M1 の PR で消す。StoneBase の未確認の警報29件は、M1 の反映のときに確認済みにする(先に件数と対象を読み取りで確かめ、変えるのはその行だけ)。

受入条件: 開発機の DB と偽の status-agent で、(1) つながっている機器を抜くと警報と通知が1回だけ出る、(2) 確認済みにすると、端末を再起動しても出ない、(3) 付け直すと件が閉じ、また抜くと1回出る、(4) NFC の部品が止まったら警報が出る、(5) トルクは使用権が無いときの OFF で警報が出ない、を確かめる。

### M2: 標準の反映で部品を「入れる」「続ける」「外す」を区別する

準備の段で、今回の対象の部品を3つに分ける。「続ける」は前回入れてあり今も有効な部品で、今と同じくコンテナがちょうど1つあることを要求し、巻き戻しの札を作る。「入れる」は前回入れていなかった部品で、札を作らない。古いコンテナがちょうど1つ残っていれば「続ける」と同じく札を作り、2つ以上なら止める。「外す」は前回入れてあり今は無効の部品である。前回の情報が無い端末(今の8台の最初の反映)は、有効な部品をすべて「続ける」とみなし、今と同じ動きにする。

「続ける」の集合で動かす所は、札を作る手順、札の中身の確かめ、巻き戻し用の compose、巻き戻しの前提ファイル、`rollback.yml` の起こし直し、巻き戻しで `.env` を消さない条件(`rollback.yml:46-58`)、巻き戻し後の確認(`rollback.yml:222-228` から呼ぶ `health_checks.yml`)である。docker の失敗と「0個」「2つ以上」を見分けられるよう、`failed_when: false` で一緒くたにしている今の書き方を分ける。

「入れる」の部品には、無ければ `clients/<agent>/` のディレクトリを作る。巻き戻しでは、その部品のコンテナと今回置いた `.env` を消す。トルクの「入れる」は M3 が済むまで止める(準備の段で、トルクが「入れる」に当たれば理由を示して止める)。

「外す」は、確認がすべて通った後、自分の block と rescue の中で行う。順序は、未送信0件の確認(決定4)、「部品を入れたか」の印の書き換え、コンテナと `.env` の削除。消す対象は決定3のとおり。NFC は対象にしない(決定10)。失敗したら、その端末を「外すのは未完了」として結果に残し、反映全体は止めない。次の反映で同じ手順をもう一度行う。

反映前に、Pi5 側の検査で一時外しの印を既存の解析処理で丸ごと確かめる(決定6)。

「入れる」を含む最初の反映(決定9のバーコードの全台展開)を出すのは、前回の情報が今の8台すべてで作られた後にする(記録が無い端末の扱いの境目を、構成変更と重ねないため)。

構成を変えない通常の反映の時間を延ばさないため、端末ごとの新しい確認は足さない。記録の読み書きはファイル1つで、今のコンテナの数え方を使い回す。

### M3: トルクの端末側の一式(決定11)

`roles/client/tasks/torque-agent.yml` にだけある外付けアダプタの udev 規則(`/etc/udev/rules.d/90-torque-bluetooth-adapter.rules`)、補助スクリプト(`/usr/local/libexec/torque-bluetooth-adapter`)、`torque-bluetooth-adapter@.service` に加え、対象コントローラーの特定と OFF になったことの確認(`:112-206`)を、`release_kiosk` の `agents_hardened_prep.yml` から行う。今の2台では中身が同じはずなので変化は出ないはずだが、反映の前に2台の今のファイルと突き合わせる(未確認)。

トルクの端末側のファイルとサービスの状態は、切り替えの前に保存し、巻き戻しのときに戻す。今は通常のファイルの保存対象の外にあり、巻き戻しても新しい規則やガードが残って、前に使えていたレンチが使えなくなりうる。

トルクを「外す」ときは、コンテナと `.env` だけを消す(決定3)。その前に、新しい入力を止め、未送信0件(決定4)、所有権の解放、アダプタの OFF の実測(状態ファイルではなく実際のコントローラーの状態、`release_torque_cutover/tasks/quiesce.yml:42-87` と同じ考え方)を必須にする。確かめられなければ外さずに止める。ガード・補助スクリプト・規則を消すのは、アダプタを物理的に外した端末に限り、別の手順にする。

`--torque-cutover` の回(許可リストが torque だけ、`standard-ansible-release.py:870`)は、「入れる」「外す」と部品の記録の書き換えを行わない。

CI について: `infrastructure/ansible/roles/release_kiosk`、`inventory.yml`、playbook、`standard-ansible-release.py` はトルクの組み合わせの判定対象である(`scripts/ci/classify_changes.py:240-268`)。`clients/torque-agent` に触れなければ新しい採用 PR は要らないが、別の採用 PR が未マージの間は、この計画の M2・M3 と inventory の PR も止まる(`.github/workflows/torque-release.yml:140`)。

### M4: バーコードを全台に入れ、by-id で指す。移すと機種替え(決定9)

inventory で8台すべての `barcode_agent_enabled` を有効にし、`barcode_agent_serial_device` を `/dev/serial/by-id/` の名前で指す形にする。リーダーの無い端末でも部品が正常に起動し(`readerConnected` が false で HTTP 200)、M1 で「外れている」になることを確かめる。コンテナが開ける機器の範囲(`templates/client-compose.yml.j2:48-66`、`serial_reader.py:52-55`)が by-id の名前で開けるかを確かめ、必要なら直す。M2 の「入れる」で6台へ展開する。

移す: バーコードと NFC は全台に入っているので、差し替えるだけでよい。トルクは使用権で受け渡す。端末の部品の構成を変える(入れる・外す)ときは、変更前と変更後の両方の inventory から対象を選び、その部品を使う全端末を同じ回に含める。移す元を外すのは、移す先で入れて確認が通った後にする。

機種替えは、機器ごとに「何を書き換えるか」「反映が要るか」「戻し方」を手順と受入条件にする。設定だけで済む機種替え(速度、シリアルの場所)と、プログラムの変更が要る機種替えを分ける。対象はバーコード、NFC リーダー(同じ種類の別の個体への交換で何が要るか、未確認)、トルクのレンチ本体とアダプタ(inventory の MAC と製造番号、Pi5 の鍵の登録、ペアリング)。

### M5: 部品の種類の一覧を1か所にまとめる(決定12)

部品の種類の名前が直書きされている約12か所(反映、状態報告、CI、Pi5 の警報など)を洗い出し、1か所の一覧から読む形にする。区切り直しの決まりに従い、先にテストで今の動きを固め、1 PR で1種類の変更にし、各 PR に Fable と Astra のレビューを入れる。Ansible の値の直書きの決まり(`test_agent_guard_inputs_literal.py`)と両立させる。

### M6: 手順書

`docs/runbooks/client-agent-addition.md` を今の `release_kiosk` と M5 の形に直し、変わり方ごとの手順(抜き差し、入れる・外す、移す、機種替え、新しい種類、トルクの新しい端末)と受入条件を書く。`docs/guides/deployment.md` の、トルクが未設定の端末の台数の古い記載(4台、今は6台)を直す。

## Concrete Steps

作業はすべて上の作業フォルダで行う。メインの checkout では作業しない。

M0 と M2 の試験:

    cd /Users/tsudatakashi/Library/Cursor-SSD/RaspberryPiSystem_002-worktrees/fix--pi4-stop-disabled-agents
    python3 -m pytest scripts/deploy/tests/test_ansible_standard_release.py -q

M1 の API と Web(対象のテストだけ):

    pnpm --filter api test -- client-telemetry
    pnpm --filter web test -- ClientsPage

反映の前の対象の確かめ(読み取りだけ)。`--print-plan` は実際の反映と同じ対象を指定する。`--agent-images` は branch と inventory を付けない:

    scripts/update-all-clients.sh <branch> infrastructure/ansible/inventory.yml --print-plan --limit <実際と同じ対象>
    scripts/update-all-clients.sh --agent-images --limit <端末>

## Validation and Acceptance

M0: 偽の docker で、今のコードが「コンテナ0個」で止まる試験と、M2 の形で止まらずに「入れる」を巻き戻すとその部品が消えて巻き戻し後の確認が通る試験が、それぞれ期待どおりに動く。中断の各境界で、再実行すれば安全な状態に戻る。

M1: 上の M1 の受入条件。

M2: 今の8台の最初の反映で動きが変わらないこと(全部が「続ける」になり、前回の情報が作られる)を、反映の記録(recap)と端末の情報で確かめる。最初の実際の入れ外しのときに `--agent-images` で前後のコンテナを読み、前回の情報と一致することを確かめる。構成を変えない通常の全台反映の時間(準備、各波、全体)を、この変更の前後で同じ条件で比べ、延びていないこと。

M3: 2台のトルクの端末で、反映の前後に該当ファイルの中身が変わらないこと、ガードが動き続けアダプタが OFF であることを、実際のコントローラーの状態で確かめる。

M4・M5: 上のそれぞれの受入条件。

## Idempotence and Recovery

M1 の DB の変更は追加だけにする。戻すときは警報の決まりを元に戻し、status-agent を前の版に戻せばよい。追加した列や表は残してよい。

M2 の「部品を入れたか」の情報は、決めた書き方でだけ書き、何度書いても同じ中身になる。壊れていたり読めなかったりしたら、止めて人に知らせる(推測で「入れる」にしない)。中断の各境界からの戻り方は M0 で確かめる。

「外す」で消した `.env` は戻せないが、中身は inventory と vault から次の反映で作り直せる。volume は消さない。

## Artifacts and Notes

調査とレビューの報告は作業フォルダの `.investigation/`(git に入れない)にある。`astra-report.md` と `fable-transcript.jsonl` が調査、`astra-design-review.md` と `fable-design-review.md` が初版のレビューである。

## Interfaces and Dependencies

M1 で Pi5 が持つ「端末ごと・機器ごとの最後の状態」は、status-agent の ID(`statusClientId`)、部品(既存の一覧の名前)、つながっているか、受け取った日時を持つ。置き場所(既存の表に足すか新しい表か)は M1 で決める。

M0 で記録ファイルを選んだ場合、端末に置く `/etc/raspi-release/installed-agents.json` は `{"agents": ["nfc-agent", "barcode-agent"], "releaseSha": "<sha>"}` の形とする。部品の名前は `release_kiosk_known_agent_services` のものに限る。

---

改訂の記録:
- 2026-12-12 初版(設計案)。
- 2026-12-12 第2版。Fable と Astra のレビュー(各1回)の指摘をすべて反映した。主な変更: デプロイ評価の中での位置づけを足した。巻き戻し後の確認・compose・`.env` の条件も「続ける」の集合で動かす。トルクの「外す」ではガード等を消さず、所有権の解放と OFF の実測、未送信0件を必須にした。トルクの「入れる」は M3 まで止める。外側の rescue と版ずれの記述を直した。M1 は過去ログでは判定できないので今の状態を送る形にし、通知も止め、キーを `statusClientId` にした。トルクの runtime の読み違いを直した。決定5(トルクは別経路)、決定6(NFC は外さない)を判断待ちE・F へ移し、判断待ちA・D に組み合わせ案を、判断待ちG(バーコードを全台に入れておく案)を足した。移すと機種替えの受入条件を足した。新しい一覧を直書きしない。「最後の部品を外す」対応は判断待ちF に移した。読み取りの確認コマンドの構文を直した。
- 2026-12-12 第3版。判断待ちの7点を親が見直して提案し、ユーザーが了承した(決定7〜13)。軸は「現場は機器を抜き差しするだけで、画面の操作も PR も反映も要らない」。M1 を自動の判定に、M4 をバーコードの全台展開に、M5 を種類の一覧のまとめに変え、M6 に手順書を移した。
