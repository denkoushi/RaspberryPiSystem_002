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
- [x] (2026-12-12) M1: 端末が今つながっている機器を送り続け、外れたら1回だけ知らせる(決定7・8)。PR #3635(main `a0985539`)を Pi5 と Pi4 8台に反映済み。StoneBase のバーコードの未確認の警報29件は確認済みにした。
- [x] (2026-12-12) M2: 標準の反映で部品を「入れる」「続ける」「外す」を区別する(トルクの「入れる」は M3 まで止め、トルクの「外す」は M3 まで報告だけにする)。実装は下の「M2 の仕様」。試験は `scripts/deploy/tests/test_pi4_agent_lifecycle_m2.py`(実際の roles のタスクを ansible-playbook で動かす)。M0 の試作と試験は、4案を比べた記録として残す。
- [x] (2026-12-12) M2 の本番反映と受入。PR #3625(main `a0b26d84`)を Pi5 run `20261212-074908-a0fa0b`、Pi4 は kensaku-stonebase01 run `20261212-075713-ffd424` と残り7台 run `20261212-080754-27c714` で反映(すべて failed=0)。8台とも agent-plan 行は「continue=今の部品、install=-、remove=-」、agent-record-unwritten と agent-removal-incomplete は無し、コンテナは反映前と同じ。`/etc/raspi-release/installed-agents.json` は8台とも作られ、releaseSha は `a0b26d84`(進捗追跡の会話が確認)。時間: M2 で足した手順の合計は、1台目の回で 4.5 秒、残り7台の回で 20.8 秒(Pi5 の journal で各タスクの開始時刻の差を足した)。回全体は 9.9 分と 31.6 分で、変更前の構成を変えない8台の回(12/09〜12/11 の7回)は 30.7〜60.0 分と回ごとの差が大きい。足した分は約1%で、回ごとの差より小さい。
- [x] (2026-12-13) M3: トルクの端末側の一式を標準の反映で届け、外すときと巻き戻すときの扱いを入れる(決定11)。2本の PR に分ける。
  - [x] (2026-12-12) M3a(届ける・保存と巻き戻し・入れるの解除): 6つのファイル(補助スクリプト、`adapter@` の unit、ガード本体、ガードの unit、udev 規則 90 と 99)を `release_kiosk_files` に載せ、切り替えで控えを取り、巻き戻しで戻す。切り替えの段(`release_kiosk/tasks/torque_host.yml`)は、ファイルが変わった回とトルクを入れる回だけアダプタを OFF にして `--status` で確かめる。変わらない回はガードが動き続けることだけを確かめる。アダプタが0個の端末は通し、2個以上は準備の段(何も変える前)で止める。巻き戻しは、この回で入れたガードを止めてからファイルを戻し、戻した後に udev を読み直してガードを再起動する(失敗しても他の部品の復元は止めず、最後に知らせる)。トルクの「入れる」は通常の反映で許し、`--torque-cutover` の回は残りもの(コンテナ1つ)の復元だけ許す。OFF にする手順は `roles/client/tasks/torque_controller_power_off.yml` に切り出して `roles/client` と共用する。試験は `scripts/deploy/tests/test_pi4_torque_host_m3.py`。
  - [x] (2026-12-13) M3b(外す): 新しい入力を止め、未送信0件、使用権の解放、アダプタの OFF の実測がそろったときだけコンテナと `.env` を消す(`release_kiosk/tasks/torque_removal_quiesce.yml`)。PR #3649(main `9782139a`)を Pi5 run `20261212-212227-c87748`、kensaku-stonebase01 run `20261212-213055-112496`、残り run `20261212-214248-eb7bab` で反映(すべて failed=0)。agent-plan は各台これまでと同じ部品で install=- remove=-、agent-removal-incomplete と agent-record-unwritten は無し。今の inventory にトルクを無効にした端末は無いので、片付けの本番での動きは未発生。raspi4-sessaku-01 は Wi-Fi の自動接続の失敗(KB-454)で外れていたため、#3656 の Pi4 全8台の反映 run `20261213-010007-297c47`(failed=0、agent-plan は continue=nfc-agent install=- remove=-)で一緒に入れた。
- [x] (2026-12-13) M4(自動で使う): バーコードを全台に入れ、つながっているリーダー1台を自動で使う(決定15)。PR #3657(main `23a99874`)を Pi5 run `20261213-014308-78597c`、先行の kensaku-stonebase01 と kensaku-02 run `20261213-015138-f98487`、残り6台 run `20261213-020840-c501db` で反映(すべて failed=0)。agent-plan は stonebase01 が continue、他の7台が install=barcode-agent、全台 remove=-。`installed-agents.json` は8台とも barcode-agent を含む。7072 番は全台 HTTP 200、serialDevice=auto、candidateCount=0、readerConnected=false。新しく入れた7台のうち5台で、立ち上がる前の見張りによる `terminal-agent-health-barcode-endpoint` の警報が1回ずつ出て、30〜70秒後に回復した。原因は、反映の最後に status-agent を1回動かしてからタイマーを起こし直すので、見張りが続けて2回動き、立ち上がり中の部品を「応答なし2回」と数えたこと。(2026-12-14 直した)端末の見張り(`clients/status-agent/terminal_agent_health.py`)は、`TERMINAL_AGENTS_JSON` に初めて現れた部品の応答なしを3分(`STARTUP_GRACE_SECONDS`)数えない。どの種類にも効き、設定項目は増やさない。3分の後も応答しなければ、次の2回で警報になる。本物のリーダーでの確認は、次にリーダーをつないだとき。
- [x] (2026-12-13) M4(移すと機種替え): 移すと機種替えの手順と受入条件を M6 の手順書(`docs/runbooks/client-agent-addition.md`)に書いた(決定9)。
- [x] (2026-12-14) M5: 部品の種類の一覧を1か所(`scripts/deploy/client-agent-catalog.json`)にまとめる(決定12)。テストで固める #3666 の後、#3671・#3672・#3674・#3675・#3676・#3678 の6本と、トルクのポートを固定にそろえる #3683 をマージした(main `e5909539`)。全台反映は Pi5 run `20261213-193713-9342e1`、kensaku-stonebase01 run `20261213-194624-b2cb3c`、Pi4 残り7台 run `20261213-195744-1488cc`、Pi3 run `20261213-202843-60b1e6`(すべて failed=0、Pi5 の / と health は 200)。
- [x] (2026-12-13) M6: 手順書を今の仕組みに合わせる。`docs/runbooks/client-agent-addition.md` を変わり方ごと(抜き差し、バーコード、NFC、入れる・外す、トルク、機種替え、新しい種類)の手順と受入条件に書き直し、`docs/guides/deployment.md` のトルク未設定の台数を6台に直した。「新しい種類」の節は M5 の PR 6 で直した。NFC リーダーの別個体への交換は未確認のまま。

M2 の作業フォルダは `fix/pi4-stop-disabled-agents`(#3625 でマージ済み)。以前の書きかけ(`remove_disabled_agents.yml`、NFC も一時コンテナも消しうる誤りがあった)は M2 で消し、下の仕様で作り直した。

## Surprises & Discoveries

- 観察(2026-12-12 夜、M3a の前の読み取り): トルクの端末2台の6つのファイルは、手元で inventory の値で描いたものと sha256 がすべて同じだった。M3a を反映しても、2台ではファイルは変わらず、アダプタの OFF やガードの再起動は起きない。
  根拠: Pi5 経由で `sha256sum`(読み取りだけ)。描いたのは同じテンプレートと `roles/client/files/torque-bluetooth-guard.py`。

- 観察: 研削 StoneBase01 では今、トルク用の外付けアダプタが見つからない(`--discover` が「found 0」)。ガードは動いている。組立 01 はアダプタ1つで OFF。「毎回アダプタがちょうど1つ」を反映の必須にすると StoneBase01 の反映が止まるので、0個は通す作りにした。挿したときは udev 規則 90 がアダプタの準備とガードの起動を引き継ぐ。
  根拠: Pi5 経由で `/usr/local/libexec/torque-bluetooth-adapter --status` と `systemctl is-active torque-bluetooth-guard.service`。ClientPeripheralState ではトルクは2台とも standby(M1)。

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
  追記(2026-12-13): 数え直すと、種類の名前は22ファイルに書かれていた(#3666 のテストが見る20ファイルと、既存の照合テストが見る2ファイル)。まとめ方は案B とする。種類の一覧(カタログ)を1つのファイルに置き、反映(Ansible)、端末(status-agent)、Pi5(API と管理画面)、CI がすべてそこから読む。テストで直書きのずれを見張るだけの案A は採らない。案A では新しい種類のたびに22ファイルを直す手間が残り、10年の運用で種類が増えるほど直し漏れの機会が増えるため。設計は M5 の節に書く。
  日付/担当: 2026-12-13、ユーザーが案B を指示。

- 決定13: 端末が「どの部品を入れたか」を覚える方法は、M0 で2案(記録ファイル `/etc/raspi-release/installed-agents.json`、部品の `.env` の有無)を試し、親が選ぶ。記録ファイルなら「前の記録 + 入れた − 外した」で書き、今回の対象の集合からは作らない(`--allow-agent-skip` や `--torque-cutover` で縮むため)。`--torque-cutover` の回は書かない。「外す」は記録を先に書き換えてからコンテナを消す。比べる場面は、記録の初回作成、外す途中での中断、記録の書き込み失敗、記録の消失、cutover の回、`--allow-agent-skip` の回。反映が途中で止まっても安全に戻るほうを選ぶ。
  日付/担当: 2026-12-12、ユーザーが了承(選ぶのは親)。
  結果(2026-12-12、親): A2 に決めた。記録ファイルを使い、外すときは記録を先に書き換えてからコンテナと `.env` を消す。加えて、無効の部品にコンテナか `.env` が残っていれば記録に無くても外す。M0 の一覧(8場面×4案、中断の境目ごと)で、すべての行が安全だったのは A2 だけだった。A3(先に消してから記録)と B(`.env` を印にする)は、消した後や `.env` を書いた直後に止まると、次の反映で「続ける」の0個になって止まる(A3 が4件、B が4件)。A1 は上の Surprises のとおり。

- 決定15: バーコードの接続先は by-id の名前で指さず、つながっているシリアル機器がちょうど1台ならそれを使う。2台以上なら使わずに知らせる。決定9の「by-id の名前で指す」を置き換える。
  理由: by-id の名前は個体ごとに違い、リーダーを替えるたびに設定の書き換えと反映が要る。「現場は抜き差しだけ」(決定7)と食い違う。8台を読み取りで調べたところ、ほかのシリアル機器は1つも無かった。
  日付/担当: 2026-12-13、ユーザーが決定。

- 決定14: M1 の細部を次のとおりにする。
  送り方: status-agent は `/clients/status` の任意の項目 `peripherals`(部品ごとに `agent`、`connected`(真・偽・不明の null)、`expected`(今つながっているはずか))で送る。`logs` には載せない(毎分 ClientLog が増え、画面の最新5件が埋まるため)。項目の無い送信(macOS、Pi3、更新前の Pi4)は「変化なし」として扱う。NFC とバーコードの `expected` は常に真。トルクの `expected` は「使用権を持ち、かつ `connectAfter` を過ぎている」で、`connected` は `ready`。部品が応答しないときは `connected` を null にする。
  判定は Pi5 で行う(端末の `/run` は再起動で消えるため)。新しい表 `ClientPeripheralState`(`statusClientId` と部品で1行、確定した状態 connected / disconnected / standby、確定待ちの状態と回数、今の件の Alert の id、変わった日時、最後に受けた日時)に持つ。表は追加だけ。
  確定は今の `FAILURE_THRESHOLD` と同じ連続2回。初めて受けた報告はそのまま確定し、警報は出さない(M1 の反映でリーダーの無い端末と StoneBase が一斉に鳴らないため)。null は前の状態を保つ。disconnected に確定したら Alert(型は今の `terminal-agent-health-<部品>-reader`、トルクは `-runtime` で、送り先の振り分けを変えない)と通知を1回出す。disconnected から connected か standby に確定したら件を閉じる(Alert を確認済みにし、通知を回復にする)。トルクを外れたまま使い終わった場合も閉じる。報告から消えた部品(M2 の「外す」)は行を消し、件を閉じる。
  新しい status-agent は reader と runtime のログを送らない。Pi5 が先に新しくなるので、今の reader のログの受け取り(`terminalDecision`)は変えずに残す。
  画面: 一度もつながっていない機器(警報なしで外れている)は、確認済みと同じ点線の札にする。
  日付/担当: 2026-12-12、親。
  追記(2026-12-12、親。Fable と Astra のレビューの反映): (1) トルクは表示だけにし、警報と通知を出さない。`ready` はレンチの電源オフ・自動オフでも偽になり、使用中の自動オフで警報が鳴るため。実機で自動電源オフの長さを確かめてから警報にするかを決める(M3)。(2) null は確定した状態を保つが、確定待ちの回数は0に戻す(連続2回は途切れずに続いた観測だけ)。(3) 端末・部品ごとに Postgres のロックを取り、状態の読み直し・Alert と配信待ち・通知・状態の保存を1トランザクションで行う。どれかが失敗すれば全部戻り、次の報告でやり直す。先に処理した新しい報告より古い報告は捨てる。1部品の失敗で他の部品を止めない。(4) 旧経路で開いた件は、行を初めて作るときに、外れたままなら引き継ぎ、つながっていれば閉じる。件を閉じるときは、その端末・型の未確認の Alert をすべて確認済みにし、回復の通知を出す(開いた通知が無ければ何もしない)。(5) 端末の報告が止まったときは「機器」列を `-` にし、部品の応答が取れない間は「応答なし」の札にする。どちらも「エラーあり」に数えない。(6) `peripherals` は緩く読み、知らない部品名と重複は捨て、知っている部品の壊れた項目は null として扱う。心拍の POST は落とさない。(7) NFC エージェントは問い合わせのたびにリーダーの有無を調べ直す(抜いたとき、後から挿したとき)。

## Outcomes & Retrospective

- 2026-12-14 時点で M0〜M6 を終えた。端末は今つながっている機器を報告し、標準の反映が部品を入れる・続ける・外すを区別し、バーコードは全台に入れて自動で使う。部品の種類は1つのカタログから反映・端末・Pi5・CI が読む。
- 新しい種類を足す作業は、カタログに1項目足すことと、種類ごとのプログラム(検査、compose の部分など)を決まった場所に置くことになった。足りない所は CI のテストで止まり、カタログだけの変更もキオスクの全台に届く。
- 残り: 本物のバーコードリーダーと別個体の NFC リーダーでの確認は、次につないだとき。部品を入れる回だけ出た立ち上がり前の警報(M4)は 2026-12-14 に直した。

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

M2 の仕様(2026-12-12、親が決めた。M0 の A2 を roles に移したもの):

- 分け方は準備の段の `tasks/agent_lifecycle_classify.yml` で、読み取りだけで行う。1つのシェルで、docker の問い合わせ1回(project と oneoff=False で絞る)、各部品の `.env` の有無、記録ファイルを読む。docker の失敗、記録の壊れ(JSON でない、知らない部品名、重複)は、それぞれの理由を示して止める。0個や2個以上とは別の止まり方にする。
- 前回入れてあった部品(以下「前の集合」)は、記録があれば記録のとおり。記録が無い端末では、inventory で有効な部品と、コンテナが1つ以上ある部品を合わせたものとする。今の8台の最初の反映は、有効な部品がすべて「続ける」になり、今と同じくコンテナがちょうど1つでなければ止まる(トルクが「入れる」になって止まることはない)。
- 記録が無い端末で、有効にしたばかりでコンテナの無い部品は「続ける・0個」として止まる。止まったときの文言で「先に新しい部品なしで1回反映して記録を作る」と示す。記録の新しい中身には、今回確かめていない部品(`--allow-agent-skip` で外れた部品)のうちコンテナの無いものを入れない。記録は `agents` に加えて40桁の `releaseSha` を必須とし、欠ければ壊れとして止める。
- 「続ける」は今回の対象のうち前の集合にあるもの、「入れる」は今回の対象のうち前の集合に無いもの。トルクの「入れる」を止めるのはコンテナが0個のときだけにする。`roles/client` で先にトルクを入れた端末(コンテナ1つ)は、残りものと同じく巻き戻せる「入れる」として通す(cutover の回も同じ)。「外す」の候補は、inventory で無効で、前の集合にあるか、コンテナか `.env` が残っている部品(NFC は除く)。cutover の回は候補を空にする。
- 巻き戻せる部品は「続ける」と、コンテナが1つと `.env` が残っていた「入れる」(`.env` が無いと compose で起こし直せないので、新しく入れた部品と同じく巻き戻しで消す)。札、巻き戻し用の compose、巻き戻しの前提ファイル、`rollback.yml` の起こし直し、巻き戻し後の確認(`release_kiosk_check_services`)はこの集合で動く。巻き戻しでは、新しく入れた部品の通常のコンテナを消す。その `.env` は前提ファイルに入らないので `rollback.yml:46-58` で消える。この削除が失敗しても、前からあった部品の起こし直しと確認は続け、最後の失敗の文言に残る旨を書く(切り替えの中で前からある部品は止められているため、ここで止まると前の状態に戻れない)。
- hardened の準備(`agents_hardened_prep.yml`)のコンテナの数え方にも oneoff=False を付け、分け方と同じ数え方にする。
- 記録の新しい中身は「前の集合 − 外す + 入れる」。今回の対象からは作らないので、`--allow-agent-skip` で外れた部品も記録に残る。中身が変わるときだけ書く(構成を変えない反映では書かない)。
- 確認が通った後、`tasks/agent_lifecycle_finish.yml` を自分の block と rescue の中で行う。記録を先に書き、次に外す部品の通常のコンテナ、最後に `.env` を消す。volume は消さない。記録の書き込みが失敗したら `agent-record-unwritten` を1行出し、その回は何も消さない。消すのが失敗したら `agent-removal-incomplete` を1行出す。どちらも反映は続け、次の反映で残りものとして見つけて消し直す。`.env` は `rm` で(`-r` なしで)消し、ファイル以外(ディレクトリ)なら消さずに失敗にする。記録の有無と中身は `--agent-images` の結果(`installedAgentsRecord`)で読める。
- M2 で実際に消すのはバーコードだけである。トルクは決定11の使用権の解放と OFF の実測が M3 で入るまで消さず、記録にも残し、`agent-removal-deferred` を1行出す。(M3b でこの先送りは外した。トルクも下の M3 の確認を通ったときだけ消す。)バーコードは未送信を端末に残さない(読んだ値はメモリ上の待ち行列だけ)ので、決定4の確認は該当がない。
- 決定6は、`tasks/maintenance_lease_check.yml`(Pi5 の上だけで動く)で、status-agent と同じ解析処理と「無効な部品への期限内の印」の照合を行う。反映前の部品の網羅確認と、準備の段の最初(torque cutover でも通る)の両方から呼び、Pi4 に触る前に止める。今の StoneBase の期限切れの印は通る。
- M0 の試作は4案を比べた記録として残す。M0 は外す・記録の書き込みを確認の前に置いた順序で比べたので、採った A2 を M2 の順序(確認の後に記録→コンテナ→`.env`)で動かす中断の試験は `test_pi4_agent_lifecycle_m2.py` に置く。

反映の前に読み取りで確かめること: 先の実機の読み取りはコンテナだけだった。無効な部品の `.env` が残っている端末では、最初の反映でそれが消える(A2 のとおり)。反映前に各端末の `clients/*/.env` の有無を読み取りだけで確かめ、消えてよいものか見る。

「入れる」を含む最初の反映(決定9のバーコードの全台展開)を出すのは、前回の情報が今の8台すべてで作られた後にする(記録が無い端末の扱いの境目を、構成変更と重ねないため)。

構成を変えない通常の反映の時間を延ばさないため、端末ごとの新しい確認は足さない。記録の読み書きはファイル1つで、今のコンテナの数え方を使い回す。

### M3: トルクの端末側の一式(決定11)

M3a(実装済み、PR #3645): 補助スクリプト、`torque-bluetooth-adapter@.service`、ガード本体と unit、udev 規則 90 と 99 の6つを、標準の反映のファイル一覧(`release_kiosk_files`)に載せる。切り替えで控えを取り、巻き戻しで戻す。ガード本体は描画せず、そのまま置く。トルクを初めて入れる端末のために `/usr/local/libexec` を作る。切り替えの段は `release_kiosk/tasks/torque_host.yml` で、ファイルが変わった回とトルクを入れる回だけ、アダプタを OFF にして確かめる。OFF にする手順は `roles/client` と共用の `roles/client/tasks/torque_controller_power_off.yml`。アダプタ0個は通し(入れる回は `torque-adapter-absent` を1行出す)、2個以上は準備の段で止める。今の2台のファイルは描いたものと同じであることを、反映前に確かめた(Surprises の 2026-12-12 夜)。

巻き戻し: 切り替えの前にガードの LoadState・ActiveState・UnitFileState を控える。この回で入れたガードは、止まったことと、アダプタがあれば OFF であることを確かめてからファイルを消す。確かめられなければファイルを残し、最後に知らせる。前からあるガードは、控えた稼働と自動起動の状態に戻し、動いていたならガードの継続稼働と OFF を確かめる。udev の読み直しとガードの戻しは別々に行い、どちらの失敗も他の部品の復元を止めず、最後に知らせる。

残した点: 同じ SHA を流し直し、その間に端末側のファイルだけが手で変えられていた回は、ガードの再起動で `/run/torque-bluetooth-guard` が作り直され、作り直されないトルクのコンテナが古いものをつかんだままになりうる(通常はイメージ名に SHA が入るので作り直される)。起きたらトルクのコンテナを作り直す。

トルクを「外す」ときは、コンテナと `.env` だけを消す(決定3)。実装(M3b)では、反映の健全性確認が通ったあと、記録を書く前に `release_kiosk/tasks/torque_removal_quiesce.yml` で次を順に確かめる。(1)動いている通常のトルクのコンテナを止める(コンテナが無いのにトルクのデータボリュームが残っているときは、未送信を確かめられないので止める)。(2)全てのトルクのコンテナ(止まっているものも含む)ごとに、同じボリュームを読み取り専用でつなぐ使い捨てコンテナ(ネットワークなし)で `torque_outbox` の未送信が0件であることを確かめる。(3)ガードの意思ファイルを消し、アダプタがあればガードを再起動して `--status` が OFF であることを確かめる。(4)使用権の期限(8秒)と猶予(1秒)を待ち、アダプタがあれば OFF をもう一度確かめ、最後にトルクのコンテナが確かめた時と同じで、どれも動いていないことを確かめる。一つでも確かめられなければトルクは消さず、止める前に動いていたコンテナだけを起動し直し、記録にもトルクを残して `agent-removal-incomplete` を1行出し、次の反映でやり直す(反映自体は成功のまま。同じ反映のバーコードの削除は進む)。ガード・補助スクリプト・規則を消すのは、アダプタを物理的に外した端末に限り、別の手順にする。確かめが通った後に記録の書き込みだけが失敗したときは、止めたトルクのコンテナは止まったまま残る(OFF は確かめ済みで、ボリュームも残る)。次の反映で同じ確かめからやり直して消す。

`--torque-cutover` の回(許可リストが torque だけ、`standard-ansible-release.py:870`)は、「入れる」「外す」と部品の記録の書き換えを行わない。

CI について: `infrastructure/ansible/roles/release_kiosk`、`inventory.yml`、playbook、`standard-ansible-release.py` はトルクの組み合わせの判定対象である(`scripts/ci/classify_changes.py:240-268`)。`clients/torque-agent` に触れなければ新しい採用 PR は要らないが、別の採用 PR が未マージの間は、この計画の M2・M3 と inventory の PR も止まる(`.github/workflows/torque-release.yml:140`)。

### M4: バーコードを全台に入れ、つながっている1台を自動で使う。移すと機種替え(決定9・15)

inventory で8台すべての `barcode_agent_enabled` を有効にし、`barcode_agent_serial_device` は書かない(既定の `auto`)。M2 の「入れる」で、今バーコードが無効の7台へ展開する(これまで有効なのは StoneBase の1台だけ)。

M4 の仕様(2026-12-13、決定15):

- 候補は `/dev/ttyACM*` と `/dev/ttyUSB*` の文字デバイスだけ(コンテナに許している major 166 と 188 に合う範囲)。`SERIAL_DEVICE=auto` のとき、2秒ごとに数え直す。1台ならそれを開く。0台なら待つ。2台以上なら1台も開かない。
- 読んでいる間も、1行読むか1秒の読み取り待ちが切れるたびに数え直し、候補が今のもの1台だけでなくなったら閉じる(挿した順で結果が変わらないようにするため)。1台に戻れば自動で開く。待ち時間は延ばさない(挿してすぐ使えるように)。ログは状態が変わったときだけ出す。
- `SERIAL_DEVICE` にパスを書いたときは今までどおりその機器だけを使う(延びる再接続の待ちも同じ)。
- `/api/agent/status` に `candidateCount`(auto のときの候補の数、パス指定では null)を足す。
- 知らせる: status-agent はバーコードの信号に `multiple` を足し、`candidateCount` が2以上なら異常(WARN)とする。今の endpoint や NFC の queue と同じ道なので、連続2回で警報と通知が1回出て、1台以下に戻ると回復になる。一度もリーダーをつないだことのない端末でも出る。M1 の `connected` は2台以上でも真にする(物はつながっており、「外れた」の警報を重ねて出さないため)。`candidateCount` の無い古い部品は正常とみなす。通知の文言は「バーコードリーダーが2台以上つながっています。1台にしてください。」。管理画面は変えない。
- 反映: 先行の回は StoneBase と、新しくバーコードが入る端末1台にする(StoneBase には既に部品があり、「入れる」を通らないため)。
- 現場にリーダーが無いので、本物のリーダーでの動きは試験で代え、次にリーダーをつないだときに確かめる。

移す: バーコードと NFC は全台に入っているので、差し替えるだけでよい。トルクは使用権で受け渡す。端末の部品の構成を変える(入れる・外す)ときは、変更前と変更後の両方の inventory から対象を選び、その部品を使う全端末を同じ回に含める。移す元を外すのは、移す先で入れて確認が通った後にする。

機種替えは、機器ごとに「何を書き換えるか」「反映が要るか」「戻し方」を手順と受入条件にする。設定だけで済む機種替え(速度、シリアルの場所)と、プログラムの変更が要る機種替えを分ける。対象はバーコード、NFC リーダー(同じ種類の別の個体への交換で何が要るか、未確認)、トルクのレンチ本体とアダプタ(inventory の MAC と製造番号、Pi5 の鍵の登録、ペアリング)。

### M5: 部品の種類の一覧を1か所にまとめる(決定12)

部品の種類の名前が直書きされている22ファイル(反映、状態報告、CI、Pi5 の警報と管理画面)を、1つのカタログから読む形にする(決定12の追記、案B)。区切り直しの決まりに従い、先にテストで今の動きを固め(#3666)、1 PR で1種類の変更にし、各 PR に Fable と Astra のレビューを入れる。

目標: 新しい種類の機器を足す作業が「カタログに1項目足す」と「その種類だけのファイル(プログラム本体、Dockerfile、`.env` の雛形、compose の節)を決まった場所に置く」だけになり、ほかのファイルを直さずに標準の反映で全部の端末と Pi5 に届くこと。

#### カタログに置くものと置かないもの

カタログは `scripts/deploy/client-agent-catalog.json` に新しく置き、今 `terminal-profile-registry.json` にある `clientAgents` をここへ移す。一覧の変更がどこへ届くべきかを、ほかの区分(`pathMappings` など)の変更と分けて判定するため(下の「届け方」)。

カタログの1項目は、種類の名前(`nfc-agent`)をキーにし、次を持つ。今の `clientAgents` の項目(compose のサービス名、`.env` の場所と雛形、ポートの決まり、health の URL、応答の検査の名前、inventory の旗と判定)に加えて、短い名前(`nfc`)、イメージの名前(`raspisys-nfc-agent`)、ポートを変えられる種類の inventory の変数名(`barcode_agent_rest_port` など)、status-agent が見る信号(`endpoint`、`queue` など)、データの volume の有無、表示名2つ(管理画面の札の「NFC」と、通知の題の「社員証リーダー」。今の文言のまま2つに分けて持ち、そろえない)。

カタログに置かないもの: compose の節の中身(デバイス、グループ、強化の設定)、トルクのアダプタまわりのファイル、応答の検査の中身。これらは種類ごとのプログラムなので、JSON に書かず、種類ごとのファイルを決まった場所に置く(compose の節は `roles/release_kiosk/templates/client-compose/<種類>.yml.j2`)。カタログの各種類について決まった場所のファイルがそろっているかを CI のテストで確かめる。

registry の中の重複(`componentHostSelectors`、`componentProfiles` と `pathMappings` の部品の行)もカタログから作る。registry に残るのは部品以外の区分だけになる。

#### 読み手ごとの読み方

- Mac・CI の Python(`release_artifact_contract.py`、`classify_changes.py`、`deploy_impact_contract.py`、`signage-release-artifact.py`、`deploy_impact.py` の端末の選び方、`test_agent_guard_inputs_literal.py`): 読み込み用の小さな部品を1つ作り、全部がそれを使う。
- 反映(Ansible、Pi5 と Mac の checkout で動く): role の vars で `lookup('file', ...) | from_json` でカタログを1回読み、部品の有効の判定、イメージの対応表、巻き戻し用の名前、health の確認、compose の節の読み込み、`status-agent.conf` の行を、カタログを回して作る。有効の判定は、`deploy_impact.py` の端末の選び方と同じ決まり(`non-empty-string` と `true`)を1つの式で持つ。inventory の旗を直書きの値に限る決まり(`test_agent_guard_inputs_literal.py`)は、見る旗の名前をカタログから取って続ける。`watch-cam.yml` と `zero-edge.yml` で全部の旗を false にしている行は、雛形の側で「旗が無ければ無効」と読むようにして消す。
- 端末(status-agent、`terminal_agent_health.py`、`terminal_device_maintenance.py`): カタログのファイルを端末へ配らない。Ansible が `status-agent.conf` に、その端末で有効な種類だけを1行の JSON(名前、health の URL、信号)で書き、プログラムはそれを読む。`TERMINAL_AGENT_MAINTENANCE_LEASES_JSON` と同じ書き方。status-agent.conf は7つの役割(キオスク、サイネージ、Pi5、client、server、watch-cam、zero-edge)が同じ雛形から作るので、どの端末でも同じ形になる。キオスクでは雛形とプログラムが同じ反映の中で入れ替わり、巻き戻しでも一緒に戻る。その行が無い conf(まだ作り直していない端末)は「有効な部品なし」として読み、キオスクの反映の確認で、有効な部品の数と conf の中身が合うことを確かめる。
- Pi5(API と管理画面): カタログから `packages/shared-types` に TypeScript のファイルを作る小さなスクリプトを置き、API の `TERMINAL_AGENTS`、通知の題、管理画面の札の表示名はそこから読む。作ったファイルがカタログと合っているかを CI のテストで確かめる。API と Web のイメージの作成は `packages/` を含むので、今の作り方のまま届く。
- CI のイメージ作成(`ci.yml` の部品のイメージの行列): 短い前段の job がカタログから行列を作り、`fromJSON` で渡す。main の必須チェックは設定されていない(branch protection なし、2026-12-13 確認)ので、job 名が変わっても止まらない。

#### 届け方(標準の反映で全部に届くこと)

今は registry だけを変えても、どの端末も Pi5 も反映の対象にならない(2026-12-13、`classify_changes.py` で確認)。カタログを実行時に読むようにすると、カタログだけの変更が届かない穴になる。そこでカタログのファイルに専用の区分を付け、キオスクの全台(status-agent.conf と compose が変わる)を対象にする。Pi5 には、作った TypeScript のファイル(`packages/` の下なので今の判定で Pi5 の作り直しになる)を通して届く。作り忘れは上の CI のテストで止まる。カタログを変えても部品のプログラムが変わらなければ、部品のイメージは作り直さず、端末では conf と compose の書き直しだけになる。

#### 端末への反映の時間

カタログを読むのは反映を動かす側(Pi5・Mac)で1回だけで、端末に足す作業は無い。conf の行の書き方が変わるだけで、再起動やイメージの取り込みは増えない。各 PR の受入条件で、通常の全台反映の時間が延びていないことを確かめる。

#### 進め方(PR の分け方と順番)

各 PR の受入条件は共通で、inventory の全端末について、変更の前後で作られるもの(有効な部品の一覧、compose のファイル、`status-agent.conf`、イメージの対応表、反映の対象の選び方)が1文字も変わらないことをテストで確かめる。#3666 のテストは、各 PR で直書きが消えた分の確かめを外し、最後はカタログから作れない所と、決まった場所のファイルのそろい具合だけを見る形にする。端末に届く PR は全台の反映が要り、その間は次のマージを止めるので、なるべく少なくまとめる。

1. カタログのファイルを置き、Mac・CI の Python と registry の重複をカタログから読む形にする。端末への反映は不要。
2. CI のイメージ作成の行列をカタログから作る。端末への反映は不要。
3. 反映(Ansible)の直書きをカタログから作る形にし、compose の節を種類ごとのファイルに分ける。作られる中身は変わらないが Ansible の変更なので、キオスクの全台を同じ回で反映する。
   カタログ自身の変更をキオスクの全台に届ける部品(届け方)は、PR 1 では作らず PR 3 で作る。PR 1 にはカタログを実行時に読む反映側の読み手がまだ無いため。
   PR 3 では、カタログだけを変えた場合に、キオスクの `status-agent.conf` と compose が実際に作り直されるようにする。今の標準の反映は、`pi4AgentServices` が空だと設定の配布を飛ばすため、このままだと届かない(Astra のレビュー)。
   結果(2026-12-13): カタログに専用の区分 `client-agent-catalog`(キオスクの全台)を付け、`classify_changes.py` の `PI4_KIOSK_RELEASE_FILES` にカタログを足した。inventory や `status-agent.conf.j2` と同じ既存の仕組みで、カタログだけの変更でも main が全部の部品のイメージを出し、反映が設定を配る。上の「届け方」の「部品のイメージは作り直さない」とは違い、イメージは作り直す(新しい配り方を作らず、既存の仕組みに乗せるため)。カタログには `portVariable`(ポートを変える inventory の変数名。NFC は null)を足した。イメージ名は `raspisys-<種類の名前>`、`.env` の置き場所は `clients/<種類の名前>/.env` の決まりで作り、カタログには足していない。
   PR 3 で直書きのまま残したもの(種類ごとのプログラムに当たるため): トルクの Bluetooth まわりと切り替え(`torque_host.yml`、`torque_removal_quiesce.yml`、cutover の確認、`release_kiosk_torque_image`)、NFC の初回の導入(`pcscd`)と強化のための移行(`agents_hardened_prep.yml`)、`agent_lifecycle_classify.yml` の種類ごとの例外。`status-agent.conf.j2` の有効の旗3行と、`watch-cam.yml`・`zero-edge.yml` の旗を false にする行は、サイネージと Pi5 にも届くので PR 4 で直す。
4. 端末のプログラムと status-agent.conf を1行の JSON の形にする。status-agent の入っている全台(キオスク、サイネージ、Pi5)を同じ回で反映する。
   結果(2026-12-13): カタログに `shortName`(`nfc` など。状態の記録と Pi5 への報告の名前)と `statusSignals` を足した。`status-agent.conf.j2` は有効の旗3行の代わりに `TERMINAL_AGENTS_JSON`(有効な部品だけ。名前、サービス名、health の URL、信号)を書き、雛形の中でカタログを読む(サイネージ・Pi5・watch-cam・zero-edge でも描かれるため)。watch-cam と zero-edge の旗を false にする行は消した。`terminal_device_maintenance.py` の部品の一覧は消し、知っている部品を呼び出し側が渡す(端末は conf の一覧、反映側はカタログ)。キオスクの反映の確認に、conf の一覧と有効な部品が合うことの確かめを足した。inventory の10台で、変更前後に見る部品・URL・信号が同じことを確かめた。
   応答の検査(`evaluate_agent` と `_peripheral_report`)は種類ごとのプログラムなので `terminal_agent_health.py` に残す。新しい種類を足すときはここに検査を足す。検査の無い種類が conf に来たら status-agent は止まる(リースと同じく fail closed)。カタログと検査の種類・信号がそろっていることは CI のテストで確かめる。
   conf にはカタログの全種類のサービス名(`TERMINAL_AGENT_SERVICES_JSON`)も書き、保守のリースは前と同じく全種類を知っている前提で読む(無効にした部品の期限切れのリースで止まらないため。レビューの指摘)。反映と巻き戻しでは、conf とプログラムを入れ替える間だけ status-agent のタイマーを止める(形が変わる回に、途中の1回が Pi5 に「部品なし」を送らないため)。巻き戻しの確認では、conf の一覧と inventory の比較を飛ばす(戻した conf は前の構成のため)。
   動きの小さな違い: 一部の部品を無効にしたとき、その部品の古い記録(状態ファイルの信号)は、前は残り続けたが、今は次の実行で消える(全部を無効にしたときは前と同じく残る)。`scripts/deploy/terminal-agent-health-probe.py` と `agent_skip_check.py` の部品名は反映側の道具なので PR 6 の確かめで扱う。(PR 6 の結果: 前者の表は `test_client_agent_contract_matrix.py` がカタログと突き合わせているので足すものは無い。後者の種類の一覧は PR 1 からカタログを読んでおり、残る `torque-agent` はトルク専用の処理なのでそのままにする)
5. Pi5 の API と管理画面を、作った TypeScript のファイルから読む形にする。Pi5 の反映。
   結果(2026-12-13): カタログに `displayNames`(`adminChip` は管理画面の札、`notice` は通知の題。今の文言のまま)を足した。`scripts/deploy/generate_client_agent_catalog_ts.py` がカタログから `packages/shared-types/src/client-agents/catalog.generated.ts`(`TERMINAL_AGENTS`、`TerminalAgent`、表示名2つ)を作る。API の `TERMINAL_AGENTS`、通知の題、管理画面の札の表示名はそこから読む。生成物とカタログが合っていることは `scripts/ci/tests/test_client_agent_catalog_ts.py` で、3ファイルに種類の名前の直書きが残っていないことは #3666 のテストで確かめる。文言・並び・判定は変えない。
   PR 4 のレビューの指摘で、部品が有効かの判定を `templates/client-agent-enabled-services.j2` の1か所にし、release_kiosk の role vars と `status-agent.conf.j2` の両方がそこを読む形にした(#3675)。
   まだ決めていないこと: トルクのカタログの `portVariable`(`torque_agent_local_port`)と、compose のヘルスチェックの 7073 の直書きの食い違い(今は同じ値)は PR 6 で扱う。(PR 6 の結果: compose のヘルスチェックのポートがカタログの `defaultPort` と同じで、inventory がその変数を別の値にしていないことをテストで止める。`portPolicy: fixed` なのに `portVariable` がある食い違いそのものは、雛形の変更でキオスク全台の反映が要るので、別の小さな PR に控える)
   PR 5 のレビューで見つかった `apps/api/src/services/clients/client-peripheral-state.service.ts` の直書き(外れの警報を出す種類 nfc・barcode と、外れの信号名 torque は runtime・他は reader)も、見守り役の指摘で同じ PR に入れた。カタログに `peripheralDisconnect`(`signal` と `alert`)を足し、生成した `TERMINAL_AGENT_DISCONNECT_SIGNALS` と `TERMINAL_AGENTS_ALERTING_ON_DISCONNECT` から読む。トルクは今までどおり警報を出さない(`alert: false`)。
   覚え書き: 管理画面の札の並びはカタログの項目の順で決まる(`TERMINAL_AGENTS` の順)。表示名だけの変更でもカタログの変更なのでキオスク全台が反映の対象になる(端末の出力は変わらない)。
6. 「直書きを増やさない」確かめ(#3666 のテストの最後の形)と、手順書 `docs/runbooks/client-agent-addition.md` の「新しい種類の機器を足す」節を、カタログに1項目足す形に直す。
   結果(2026-12-13): 端末への反映は不要(テストと文書だけ)。`scripts/ci/tests/test_pi4_agent_kinds_match_registry.py` を最後の形にした。見るのは、カタログから作れない種類ごとのプログラムがそろっていること(status-agent の検査、compose の部分、イメージ作成の判定、client role の設定と起動の読み込み)、カタログを読めない所がカタログと合っていること(トルクの compose のヘルスチェックのポート)、カタログを読む4ファイルに一覧の直書きが戻らないこと。試しの4種類目をカタログに足して、落ちるテストと落ちない所を調べ、落ちない所(機器のグループ、外せない種類、CI の部品のテストの対象、vault、控え、`.gitignore`)は手順書に書いた。
   別の小さな PR に控えること: トルクのカタログの `portPolicy: fixed` と `portVariable` の食い違い(compose のヘルスチェックの 7073 を雛形の変数にするか、`portVariable` を null にするか)。
   結果(2026-12-14、#3683): 画面が 7073 へ直書きでつなぐので固定に寄せた。トルクの `portVariable` を null にし、変数 `torque_agent_local_port` は廃止した(`.env` の雛形とヘルスの確認は 7073 直書き、設定されていれば反映前の確かめで止める)。NFC の `.env` の雛形も同じく 7071 直書きにした。カタログの読み込みは「固定なら変数名は null、可変なら必ず変数名」を止め、契約の表のテストは固定の部品の `.env` の雛形がカタログの `defaultPort` を直書きしていることを確かめる。端末に出る値は変わらない。

#### 別件として控えること

バーコードのポートは、反映の確認が inventory の `barcode_agent_rest_port` を読み、status-agent は 7072 を直書きしている。今は inventory の値も 7072 なので差は出ない。カタログから作ると status-agent も inventory の値を読むようになり、動きが変わり得るので、4の PR の中で黙って変えず、変わることを PR に書いて確かめる。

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

M1 の DB の変更は追加だけにする。戻すときは警報の決まりを元に戻し、status-agent を前の版に戻せばよい。追加した列や表は残してよい。Pi5 だけを前の版に戻すと、新しい status-agent は reader と runtime のログを送らないので、NFC とバーコードの外れの警報が出なくなる。Pi5 を戻すときは Pi4 の status-agent も戻す。

M2 の「部品を入れたか」の情報は、決めた書き方でだけ書き、何度書いても同じ中身になる。壊れていたり読めなかったりしたら、止めて人に知らせる(推測で「入れる」にしない)。中断の各境界からの戻り方は M0 で確かめる。

「外す」で消した `.env` は戻せないが、中身は inventory と vault から次の反映で作り直せる。volume は消さない。

## Artifacts and Notes

調査とレビューの報告は作業フォルダの `.investigation/`(git に入れない)にある。`astra-report.md` と `fable-transcript.jsonl` が調査、`astra-design-review.md` と `fable-design-review.md` が初版のレビューである。

## Interfaces and Dependencies

M1 で Pi5 が持つ「端末ごと・機器ごとの最後の状態」は、status-agent の ID(`statusClientId`)、部品(既存の一覧の名前)、つながっているか、受け取った日時を持つ。置き場所は新しい表 `ClientPeripheralState`(決定14)。

M0 で記録ファイルを選んだ場合、端末に置く `/etc/raspi-release/installed-agents.json` は `{"agents": ["nfc-agent", "barcode-agent"], "releaseSha": "<sha>"}` の形とする。部品の名前は `release_kiosk_known_agent_services` のものに限る。

---

改訂の記録:
- 2026-12-12 初版(設計案)。
- 2026-12-12 第2版。Fable と Astra のレビュー(各1回)の指摘をすべて反映した。主な変更: デプロイ評価の中での位置づけを足した。巻き戻し後の確認・compose・`.env` の条件も「続ける」の集合で動かす。トルクの「外す」ではガード等を消さず、所有権の解放と OFF の実測、未送信0件を必須にした。トルクの「入れる」は M3 まで止める。外側の rescue と版ずれの記述を直した。M1 は過去ログでは判定できないので今の状態を送る形にし、通知も止め、キーを `statusClientId` にした。トルクの runtime の読み違いを直した。決定5(トルクは別経路)、決定6(NFC は外さない)を判断待ちE・F へ移し、判断待ちA・D に組み合わせ案を、判断待ちG(バーコードを全台に入れておく案)を足した。移すと機種替えの受入条件を足した。新しい一覧を直書きしない。「最後の部品を外す」対応は判断待ちF に移した。読み取りの確認コマンドの構文を直した。
- 2026-12-12 第3版。判断待ちの7点を親が見直して提案し、ユーザーが了承した(決定7〜13)。軸は「現場は機器を抜き差しするだけで、画面の操作も PR も反映も要らない」。M1 を自動の判定に、M4 をバーコードの全台展開に、M5 を種類の一覧のまとめに変え、M6 に手順書を移した。
- 2026-12-12 M2 の実装を Fable と Astra に見てもらい(各1回)、指摘を M2 の仕様に反映した(巻き戻しで新しい部品の削除が失敗しても前の部品を起こし直す、cutover でも印を検査する、トルクを roles/client で入れた端末を止めない、記録の書き込み失敗を分けて扱う、`.env` を再帰で消さない、ほか)。
- 2026-12-13 M5 の設計を書いた(決定12の追記)。直書きは22ファイル。案B として、カタログを1つのファイルに置き、反映・端末・Pi5・CI がそこから読む。カタログだけの変更もキオスクの全台に届くよう専用の区分を付ける。PR は6本に分け、各 PR で作られる中身が変わらないことを確かめる。
- 2026-12-14 M5 を全台に反映し、進捗と振り返りを書いた。
