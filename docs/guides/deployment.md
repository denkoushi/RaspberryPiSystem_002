---
id: deployment-guide
title: 標準デプロイ手順
status: active
last_verified: 2026-12-11
---

# デプロイメントガイド

通常の更新は、リポジトリ直下の `scripts/update-all-clients.sh` だけを入口にする。Pi5、Kiosk、Signageを個別に直接更新しない。operatorが対象を明示し、wrapperは標準Ansible playbookへその対象を渡す。

> **2026-08-08更新:** canonical wrapperは標準Ansible routeを起動する。旧Pi5実行入口は削除済みであり、本書は標準Ansibleの操作契約だけを示す。実機canary・時間計測・production実行は別の明示承認を必要とする。

> **2026-08-13更新:** Pi5の安定確認は10秒間隔の5サンプル（観測幅40秒）に限定する。Pi4/Pi3はPi5 executorからSSH portを各1回、3秒上限で確認し、応答しない任意端末を明示記録して対象外にする。Pi5は必須であり除外しない。

このfoundationで固定した境界は次のとおりである。

- Pi5: 稼働中にCI image、資源、migrationをAnsibleが直接確認し、`release_pi5` roleのslot lifecycleと5回の連続health sampleを利用する。
- Pi4: exact `--limit`のhostを`serial: [1, 5, "25%", "100%"]`の波（1台、5台、約25%、残り）で、image pull完了後に`--no-build`で変更serviceだけを切り替える。ある波で1台でも失敗すると、その波の他hostは自分の更新を終え、後続波のhostは準備データを回収し、切り替えずに止まる。最後の波で失敗したときはPi3（signage）に進まずに止まる。最初の1台は指定試験端末 `raspi4-kensaku-stonebase01` が対象ならその端末、それ以外はinventory順で選ぶ。トルク切り替え（`--torque-cutover`）は従来どおり一台ずつ。他hostは停止しない。
- Pi3: controllerから完成tarを転送し、端末で代表SHA-256を一度確認する。固定allowlistを検証してrun-scoped tempへ展開・read-only化後、digest名へatomic renameする。端末固有値はimmutable release外のenv/drop-inに置き、Pi3からGit、GHCR、外部HTTPへ接続しない。

### SSH ホスト鍵の登録・更新

初回デプロイ前に、Pi5 controller で `ssh-keyscan -t ed25519 <接続先IP>` を実行し、
候補鍵を一時ファイルへ保存する。`ssh-keygen -lf <一時ファイル>` の fingerprint を、
端末コンソールで実行した `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` と比較する。
一致を確認してから、候補鍵の先頭のIPを `inventory.yml` のホスト名へ置き換え、
`infrastructure/ansible/known_hosts` にホストごとに1行の `ssh-ed25519` 鍵として登録する。
SSH は接続IPによらず、このホスト名を `HostKeyAlias` として参照する。

再イメージ後も同じ手順で fingerprint を確認し、該当ホストの既存行を新しい鍵へ置き換える。
更新したファイルを controller のデプロイ用リポジトリへ反映してから、デプロイを再開する。

### 標準更新入口

公開CLIは次のとおり。

```text
scripts/update-all-clients.sh <branch> <inventory> --limit PATTERN [--detach]
scripts/update-all-clients.sh <branch> <inventory> --full-fleet [--detach]
scripts/update-all-clients.sh <branch> <inventory> --print-plan [--limit PATTERN]
scripts/update-all-clients.sh --status RUN_ID [--inventory INVENTORY]
scripts/update-all-clients.sh <branch> <inventory> --limit HOST[:HOST...] --first-install [--print-plan | --detach]
scripts/update-all-clients.sh <branch> <inventory> --limit PATTERN --skip-kiosk-notice [--detach]
scripts/update-all-clients.sh <branch> <inventory> --limit HOST[:HOST...] --allow-agent-skip HOST:AGENT:T:PROJECT[,...] --allow-agent-skip-sha SHA [--print-plan | --detach]
scripts/update-all-clients.sh --agent-images --limit HOST[:HOST...] [--inventory INVENTORY]
```

`--first-install` は[空のPi4キオスクへの初回導入](#空のpi4キオスクへの初回導入)、`--skip-kiosk-notice` は[Pi4 キオスクの更新予告](#pi4-キオスクの更新予告)を省く緊急時だけに使う。

### Pi4 agent の更新漏れの停止

Pi4 を選んだデプロイは、有効な Pi4 agent（nfc / barcode / torque）が今回のリリースセットの `agentServices` に入っていないと、Pi5 の本体を始める前に止まる。止まるのは、有効な agent が古いまま残るのを防ぐため。Web だけの SHA で Pi4 を更新するときは、agent の入った SHA を待つ（現行の決まり: Pi4 は部品入りのコミットが最新のときにデプロイする）。`--print-plan` は同じ判定を端末へ接続せずに行い、止まる場合は JSON を出さず終了コードが 0 以外になる。計画と実行には同じ `--limit` を使い、計画の終了コードも見る。

人が版を確かめたうえで、止まる agent だけを通す指定がある。

- `--allow-agent-skip HOST:AGENT:T:PROJECT[,...]` は、その端末の AGENT を今回は更新せず今の版のまま残す、という指定。T は今動いている版の 40 桁 SHA、PROJECT は Compose の project 名（`[a-z0-9][a-z0-9_-]*`）。
- `--allow-agent-skip-sha` には今回のリリース SHA を渡す。両方がそろわないと拒否される。`--full-fleet`、`--first-install`、`--torque-cutover`、Hermes の保守指定、`--status` とは併用できない。`--limit` は端末名の列挙だけにし、グループやパターンは使えない。
- 実行時は Pi5 がロックの中で、指定した各組が「その project で、止まっていない 1 つのコンテナだけが `raspisys-<名前>:T`」であることを読み直す。違えば止まる。応答しない端末が外れたときは、残った端末の組だけを読み直す。
- 指定で通しても外した agent のコンテナは動き続ける。`/etc/raspi-release/client-compose.yml` は今回のセットの agent だけで書き直されるので、外した agent はそのセットからは作り直せない。書き直すのは、その端末で更新する agent が 1 件以上のときだけで、全件を許可で残す場合は既存のファイルをそのまま使う。その agent を含むセットを次にデプロイすると戻る。
- 初回導入では指定は効かず、止まる。
- torque-agent が digest 指定（`--torque-cutover` の直後）や rollback イメージ（`raspi-standard-rollback:...`）で動いている Pi4 では、その agent に対して許可指定は通らない。その agent を含む SHA をデプロイする。

指定を付けてよいかの確認は次のとおり。手順 1〜4 は `python3 scripts/deploy/agent_skip_check.py --sha SHA --inventory INVENTORY HOST:AGENT...` が判定する（手元の HEAD が SHA で作業ツリーが空のときだけ）。

1. 端末の agent のイメージ版 T を `--agent-images` で読む。コンテナが止まっているものを含めてちょうど 1 つで、動いていて、タグが 40 桁の SHA のときだけ T とする。
2. T が SHA の祖先である。
3. CI の分類で、T から SHA までにその agent を作り直す変更が無い（`failClosedReasons` が空。torque は API 側の変更の `torqueComposition` が偽）。
4. T から SHA までに、使う inventory と `group_vars`、`host_vars`、`roles/client_server_cert_pin` の変更が無い。無関係な端末の変更でも不合格になる（広く止める側）。
5. Web と API の agent との通信の契約が変わっていないことを、人が差分で確かめる（スクリプトは名前を含む変更ファイルを候補として並べる）。迷えば付けない。
6. git に無い鍵などを T のデプロイ後に替えていないことを人が確かめる。

全部の組が合格のときだけ、スクリプトは付ける指定を 1 行で出す。不合格が 1 つでもあれば「付けてはいけない」と出し、指定の行は出さない。

`--agent-images --limit HOST[:HOST...]` は読み取り専用で、Pi5 を通して各 Pi4 の agent コンテナ（イメージ名、状態、project）を JSON で出す。何も変更せず、Mac から Pi4 への直接接続もしないので、下の「失敗時」の Pi4 agent 操作の禁止の対象外である。Pi5 の読み直しは、指定した端末名・エージェントについて、project が指定どおりで、通常のサービスコンテナ（`docker compose run` の一時コンテナは数えない）がちょうど 1 つ、その状態が running、イメージが `raspisys-<名前>:T` であることを比べ、1 つでも違えば実行側で止まる。計画・読み取り・実行は同じ inventory を使う前提である。`--agent-images` は Pi5 に今あるチェックアウトの判定用 playbook を使うので、この変更が Pi5 に入るまでは使えない。Pi5 のチェックアウトがこの変更を含む SHA になってから使うこと（古い SHA では playbook が無く読めない）。指定した名前が inventory でグループ名などに広がって別の端末を読むことになる場合は、読み取りの前に失敗する。

`--full-fleet` で部品のそろわない SHA を流すと Pi5 と Pi3 も本体の前で止まる（指定は `--full-fleet` と併用できない）。そのときは `--limit` で Pi5 と Pi3 だけを選ぶ。判定は、止まる前に Ansible の出力を `[agent-guard]` 付きで出し、止めた理由を 1 行の JSON(`[agent-guard] stop {"kind": ...}`)で出す。`--status` の `journal` には、その行が `agent guard stopped the release: <種別>` の形で出る。種別は次のとおり。`check-failed`(有効なエージェントがリリースセットに無い、または判定が失敗した)、`check-result-missing`(判定の結果ファイルが端末の組とそろわない)、`check-launch-failed`(判定を始められない、判定中に想定外の失敗が起きた、または結果ファイルに使えない端末名がある)、`reread-unreadable`(指定付きの実行で Pi4 のエージェントを読み直せない)、`reread-mismatch`(読み直した状態が指定と違う)、`timeout`(判定または読み直しの Ansible が上限時間を超えた)。止まったとき、Pi5 のチェックアウトは既にその SHA に替わっているが、本体は流れず、Pi4 と Pi3 には何も起きない。run の記録は消すことを試みる。

判定の Ansible の呼び出しは 1 回ごとに 300 秒で止め始める。止めるときは先に終了を頼み、最大 10 秒待ってから強制終了し、出力の回収と後片付けにさらに数十秒かかり得る。指定付きの実行では読み直しと判定の 2 回を流すため、合計で約 600 秒を超えることがある。

PR6 より前のブランチはこの判定を持たない。

トルクレンチ所有権契約をAPI/Webと既設agentへ同時に切り替える場合だけ、次の限定モードを使う。現在の本番対象は、torque設定が完成しているStoneBaseとAssembly-01の2台に限る。

```text
scripts/update-all-clients.sh <branch> <inventory> --torque-cutover --limit raspberrypi5:raspi4-kensaku-stonebase01:raspi4-assembly-01 [--detach]
```

`--torque-cutover`はPi5と1台以上のPi4を含む明示的な`--limit`を要求し、`--full-fleet`を許可しない。選択されたPi4はすべて、lease、client key、API/TLS、外付けBluetooth adapter、HID by-id identity、parser profileが完全な`torque_agent_enabled=true` inventoryでなければ、端末停止前に拒否される。したがって今回の実行limitは上記2台を厳守し、未設定の6台は推測・自動生成・有効化しない。将来は外部アンテナとinventoryを正式に整備した端末だけを明示limitへ追加でき、wrapper変更は不要である。

`--torque-cutover`は既存release-set repository・schema・署名経路が公開する`-torque-v2` compositionを要求する。署名済みv2はAPI/Webのexact digestに加え、別のmain commitでbuild済みのtorque-agent multi-arch digest、その元source/run/job、両architectureのTrivy採用証跡、protocol contract version、exact 3-component tupleの組合せrehearsalを一つに束ねる。torque-agentを現在のorchestration SHAから推測したtagへ置換したり、手動retagしたりしない。通常Deployの既存v1 tag/jobはtorque adoptionに依存せず、そのまま維持する。

wrapperはこのv2と参照証跡を一度だけ検証し、exact image、protocol、明示limitのhostをrun-scoped planへ正規化して既存Ansible roleへ渡す。各Pi4は段階結果を一つの構造化resultとして返し、全台判定は各phaseで一度だけ集約する。設定済みPi4の追加にhost名分岐やwrapper改修は不要で、正式なinventory追加と明示limitだけを使う。

停止前に`PREPARED`を完了する。Pi5と全選択Pi4へ候補imageを起動せず事前pullし、期待digest、architecture、空き容量、現在imageの復旧可能性を各hostで確認する。これはservice無停止の非破壊stagingであり、diskは変更するためread-onlyとは呼ばない。一台でも失敗すれば候補とrun-scoped stateだけを清掃し、serviceを止めずに終了する。

`PREPARED`成功後に、選択された全Pi4のbrowser、旧torque-agent、guard intentを停止して外付けBluetooth OFFを確認し、8秒leaseに対して9秒待ってからPi5を更新する。Pi5がexact image IDsに一致する場合は既存settled経路でno-opになる。Pi4では明示allowlistの`torque-agent`だけを停止状態で配置し、NFC/barcodeの稼働imageと環境を変更しない。全選択端末の配置が成功した後だけagentを起動し、全台のhealthとBluetooth OFFを集約確認してからbrowserを再開する。Pi5またはPi4の途中失敗では再開せずOFFを維持し、切替を試みたPi4は`PREPARED`で捕捉した既存rollback imageへ停止状態で戻す。

- mutationにはexact `--limit`または明示的な`--full-fleet`が必須である。暗黙の全fleet更新は行わない。
- 引数なしの通常実行はsystemd unitの終了まで待つ。`--detach`は`runId`を返し、`--status`はsystemd statusとjournalだけを読む。
- `--print-plan`は`ansible-inventory`と`ansible-playbook --list-hosts/--list-tasks`に加え、Pi4を選んだときは判定のplaybookを端末へ接続せずに実行し（上の「Pi4 agent の更新漏れの停止」）、必要な場合は公開署名済みrelease-setをローカルで検証して、選択host、profile、release SHA、GHCR tag、順序を表示する。remote host、runtime、database、inventoryは変更しない。
- CLIの未文書化されたmutation/control引数はfail-closedで拒否される。
- Pi5で公開release-setからAPI/Web digestを解決する。torque cutoverでは署名済みschema v2からtorque-agent digestとprotocol versionも解決し、署名済みadoption predicateと組合せtupleを検証する。Pi3は公開image labelから完成tarのSHA-256を一つだけ得る。Ansibleがprepare、switch、health、rescue rollbackを所有する。
- mutation開始時にPi5 executorが選択済みPi4/Pi3のSSH portを各1回だけ確認する。3秒以内に接続できない任意端末は再試行せず `optional-host-preflight` に記録して除外する。Pi5を含む選択ではPi5を必ず実行し、任意端末だけの選択が全台offlineならmutation前に失敗する。

運用者はSSHのユーザー名・ホスト名・ポートを手入力しない。wrapperがinventoryのPi5 executor (`deploy_executor_host`、`ansible_user`、`ansible_port`) を解決し、Pi5上の標準Ansible/Vault設定を使用する。clean worktreeを開始する時点で、標準運用が指定するcredential pathの存在だけを内容非参照で確認する。解決できない、pathが存在しない、credentialが利用できない、またはinventoryが想定外なら実行せず停止し、CI再実行・依存導入・symlink発明へ進まない。credentialのコピー、権限変更、今回限りの一時symlinkは標準手順にしない。

wrapperの出力は次の契約で扱う。

- `--print-plan`のJSONで `releaseSha`、`inventory`、`limit`/`fullFleet`、`executionOrder[].profile`、`executionOrder[].hosts`、`executionOrder[].images` を希望scopeとして記録する。torque cutoverでは`artifactResolution=signed-release-set-v2-before-service-quiesce`と、`PREPARED`から`BROWSERS_RESUMED`までの`cutoverPhases`も確認する。plan時点のtorque image表示は署名済みv2から実行時に解決するlocatorであり、digestの最終証拠はmutation開始後・Ansible開始前の`release-set-v2-prepared` journal eventである。
- mutationのJSONで返された `runId` と `statusCommand` だけを後続操作へ渡す。別のrun IDを作らず、別のDeployを起動しない。
- `--status RUN_ID`のJSONに含まれるsystemdのraw fields（`ActiveState`、`SubState`、`Result`、`ExecMainStatus`）とjournalを、preflight除外、実行状態、Ansible recap、health、rollbackの一次証拠として読む。systemd oneshotの正常完了は実績上 `ActiveState=active`、`SubState=exited`、`Result=success`、`ExecMainStatus=0` である。`active`/`inactive`だけでDeploy中・完了を判定しない。`SubState=running`等の非終端なら「実行中」、`SubState=exited`かつ上記Result/ExecMainStatusとrecapが合格なら「完了」、runを開始していなければ「未実行」と報告し、raw fieldsを併記する。手書きの監視shellや独自の終了判定を追加しない。
- `--status`のjournalには、到達できず除外したPi4/Pi3が`excluded offline hosts: HOST(PROFILE)`として出る（inventoryに載っている名前だけ）。この行はAnsibleの開始前と終了後に出るため、実行中は末尾200行から外れて見えないことがある。照合には`--status`に渡したinventoryを使うため、デプロイ時と違うinventoryでは表示されない。

### 空のPi4キオスクへの初回導入

新規のChromiumキオスクだけ、exact host名（複数なら `:` または `,` 区切り）と `--first-install` を指定する。Pi5・Signage・group・pattern・`--full-fleet` は不可。OS Desktop、Chromium(`chromium` と `rpi-chromium-mods`。初回導入は入れず、無ければ `resolve-browser.yml` で止まる)、Docker Compose、SSH/sudo、ネットワーク、端末登録とinventoryの認証情報は事前に整え、`raspi-config` で対象ユーザーのDesktop Autologinを有効にしてlabwcへログインしておく。

画面を専用ユーザーで動かす設定(`kiosk_unprivileged_session_enabled: true`)は初回導入では使えず、preflightで止まる。新しい端末は次の2段階で入れる。

1. inventoryに `kiosk_unprivileged_session_enabled: false` で載せてマージし、初回導入する。`scripts/deploy/tests/test_kiosk_gui_session.py` の `TRIAL_HOSTS` からも外しておく。
2. 初回導入の成功後、`true` に戻して `TRIAL_HOSTS` へ加える別PRをマージし、`--first-install` を外した通常実行で反映する。

例: `raspi4-sendai-01` は #3804 で `false` にして初回導入し、#3807 で `true` に戻した。

先にPi5で対象端末を登録する。`status_agent_client_key` は `client-key-` で始まる値にし(preflightで確認する)、Pi5の `ClientDevice.apiKey` に存在する必要がある。管理者資格情報は安全な方法で環境変数へ事前設定し、値をコマンド履歴へ書かない。

```bash
cd /opt/RaspberryPiSystem_002/infrastructure/ansible
REGISTER_CLIENT_HOST=raspi4-assembly-02 DRY_RUN=1 ../../scripts/register-clients.sh
# host・clientId・key: resolved (redacted) を確認し、警告がなければ登録
REGISTER_CLIENT_HOST=raspi4-assembly-02 ../../scripts/register-clients.sh
```

登録の実行ではユーザー名・パスワード・ワンタイムコード(6桁)を聞かれる(入力は表示されない)。APIは稼働中のblue/greenのコンテナへ自動で接続する(`API_BASE_URL` で上書き可)。key/locationのVaultテンプレートは、このcwdの `ansible.cfg` 設定でcontroller上で解決する。DRY_RUNはAPI接続なしで解決だけを確認する。`[SUCCESS]` を確認後、リポジトリルートで初回導入を実行する。preflightはstatus-agentと同じAPI URL・TLS設定で読み取り専用の `GET /api/kiosk/sites` を呼び、未登録・API接続失敗なら導入開始前に停止する。

```bash
cd /opt/RaspberryPiSystem_002
scripts/update-all-clients.sh main infrastructure/ansible/inventory.yml --print-plan --limit raspi4-assembly-02 --first-install
scripts/update-all-clients.sh main infrastructure/ansible/inventory.yml --limit raspi4-assembly-02 --first-install
```

planの `firstInstall.hosts` と `rollbackTarget=empty` を確認する。実行時は停止済みを含むCompose project `docker` のcontainer/volume、既存project・status設定・kiosk unit・標準release状態がないことを検証し、既設端末なら通常実行を案内して拒否する。最小ディレクトリ、IBus/Mozc、jq、NFC用PC/SC、agent設定、browser/status/storage unitを導入する。Git clone、Docker group追加、ユーザーlabwc autostart追加は不要。Torque/BluetoothとFirefoxの初回構築は未対応でpreflight拒否となる。

失敗時は候補containerと新規runtimeファイル/unitを撤去し、元のdesktop設定へ戻す（OSパッケージは残す）。完了後の次回更新は **`--first-install` を外した通常実行** とし、既存imageのrollback保護を使う。復旧条件は [初回導入の失敗後](../runbooks/deploy-status-recovery.md#pi4初回導入の失敗後) を参照。

Pi4キオスクでは `wf-panel-pi` が `kiosk-hotcorner.service` からログインセッション外で起動するため、Wi-Fi切替には従来のclient roleと同じ `/etc/NetworkManager/NetworkManager.conf` の `[main]` 内の `auth-polkit=false` が必要。通常更新・初回導入の両方で設定し、変更時だけNetworkManagerを再起動する（未導入ならスキップ）。失敗時は通常・初回とも元のファイルへ復元し、元がなければ削除する。

## 事故を防ぐ標準順序

1. **exact SHAと成果物を確定する**: 対象SHA、required CI/CodeQL/gitleaksの成功、対象profileに必要なAPI/Webまたは端末artifactのdigest/manifestを確認する。成功済みCIをMacで全再実行したり、`pnpm install`でlockfileを変更したりしない。
2. **read-only planを作る**: 次の`--print-plan`を実行し、JSONの対象host、profile、release SHA、image tag、実行順を保存する。executorはinventoryとwrapperの解決結果を正本とし、手入力値で補わない。

   ```bash
   scripts/update-all-clients.sh <branch> infrastructure/ansible/inventory.yml --print-plan --limit PATTERN
   ```

   全fleetが明示的に承認された場合だけ、`--limit`の代わりに`--full-fleet`を使う。
3. **照合して承認する**: planの`releaseSha`、希望host/profile、image tagとCI artifact manifestのSHA/digestを照合する。実行時に許容するscope縮小は、1回のpreflightでofflineと判定されたPi4/Pi3の除外だけである。Ansible roleが保持するrollback経路と、既存runがないことを確認できない場合はDeployしない。
4. **canonical `--detach`を一度だけ起動する**: planと同じbranch・inventory・limitを使い、返却されたJSONの`runId`を記録する。

   ```bash
   scripts/update-all-clients.sh <branch> infrastructure/ansible/inventory.yml --limit PATTERN --detach
   ```

5. **返却されたrunだけを監視する**: 出力の`runId`をそのまま使い、必要な時に同じcanonical `--status`を実行する。アドホックなmonitor loop、別shellの`ssh`/`systemctl`、新しいrunの二重起動は行わない。

   ```bash
   scripts/update-all-clients.sh --status RUN_ID --inventory infrastructure/ansible/inventory.yml
   ```

6. **影響相応の非破壊post-checkを行う**: roleのhealth/rollback結果をまず確認する。`scripts/deploy/verify-phase12-real.sh`全体はglobal-rank auto-generate等のPOST/PUTを含むため、非破壊post-checkとして無条件実行しない。非破壊の承認がある場合だけ、既存スクリプト内で明示されたGET/service-only部分を使う。標準経路で分離できない項目は未確認として停止し、Pi4確認が必要なら既存のPi5→Pi4 inventory/executor経路に限定する。Mac→Pi4直SSH、物理screen captureの追加、DB/Vault操作、Pi4 agent image再配布は行わない。
7. **cleanupとfinal auditを行う**: 一時credential、symlink、検証process、Docker資源を残さず、対象worktreeがcleanであること、元repoの保護WIPが不変であること、runのsystemdが終端状態であることを報告する。

## 標準経路の責務

標準経路は次の一方向だけを使う。

```text
scripts/update-all-clients.sh
  -> scripts/deploy/standard-ansible-release.py
  -> infrastructure/ansible/playbooks/deploy-release-standard.yml
  -> release_pi5 | release_kiosk | release_signage
```

- `standard-ansible-release.py` は対象SHA、inventory、対象host、systemd実行単位を解決する。
- `deploy-release-standard.yml` は Pi5 更新後、通常の Pi4 全選択端末を `strategy: free`（最大 forks=5 の task 並列）で先に prepare し、全台成功後だけ切り替えの波へ進む。失敗・到達不能なら到達可能な端末の候補と run データを回収し、Pi4 の切り替えと Pi3 を停止する。到達不能端末の未回収データは復旧後に確認する。波は linear を維持し、`max_fail_percentage: 0` による停止を有効にする。通常波の第1台は `release_pi4_canary_host`（既定 `raspi4-kensaku-stonebase01`）が選択対象ならその端末、それ以外は inventory 順。前の波の失敗は明示ゲートで後続波の準備データを回収して止める。トルク経路は既存の PREPARED 集約・linear・`serial: 1`、初回導入は role 内の prepare を維持する。実fleetでの時間計測は未実施。
- `release_pi5` はPi5のimage、migration、health、slot切替、失敗時rollbackをAnsible role内で確認する。
通常Pi4リリースのAnsibleが非ゼロで終了した場合、entry scriptは同じinventory・実効limit・run IDで一度だけ後処理を実行する（上限40分）。`prepared.json` があり `switch-attempted` がない端末だけ、このrunのrollback tag、新規pull候補、backup、run directoryを回収する。切り替え開始済み端末の復旧証跡は保持し、後処理の失敗はWARNINGとして元の終了コードを維持する。entry script自体がsignalで終了した場合は後処理が実行されないことがあり、到達不能端末とあわせて復旧後に残存データを確認する。

- `release_kiosk` はPi4のimage/configと有効agentのhealthを端末ごとに確認する。
- `release_signage` はPi3の検証済み配布artifactをatomicにstageし、端末側のGitや外部HTTP取得を行わない。

旧control planeや削除済みentrypointを標準手順の入力や操作として使用しない。

機能を足すときは、`standard-ansible-release.py` に機能ごとの引数や分岐を足さない。Pi5 の試行用スイッチは `release_pi5/files/hermes-trial-settings.json` の一覧に、API・Web に渡す値は `release_pi5` の環境の束ね(下の「標準の反映で届かない変更」の 7)に足す。入口が機能を知るほど、機能が増えるたびに入口の変更と確認が増えるため。

## Pi4 キオスクの更新予告

通常更新では、prepare 成功後に各キオスクへ60秒の保存予告を出し、メンテナンス中画面へ移ってからブラウザを再起動する。
成功・ロールバック後は表示を解除し、リリース終了時にもrun単位で一括解除する。torque cutoverは対象外。
予告とメンテナンスのackをそれぞれ最大30秒確認する。ackがない端末は警告を出して次へ進み、予告の60秒待機は省略する。
1台あたり追加時間は最大約2分（scheduledAtの待機上限の余裕を含め約125秒）。client ID未設定の端末も警告して従来どおり進む。
緊急時は `--skip-kiosk-notice` を付けると、その実行だけ予告とメンテナンス表示を出さずに再起動する（入力中の内容は消える。既定は予告あり）。
予告の表示に失敗した場合は警告を出して予告なしで更新を続け、表示の解除は必ず試みる。
表示が残っても、開始時刻から30分を超えるとAPIが期限切れと判定し、次のポーリングで通常画面へ戻る。
それより早い解除と確認は[デプロイ停止・復旧Runbook](../runbooks/deploy-status-recovery.md#キオスクがメンテナンス中のまま)に従う。

## 実行前確認

1. 対象branchが指す40文字SHAをCIの成功結果と照合し、inventoryを確定する。公開CLIはbranchを受け取り、plan出力の`releaseSha`で実値を確認する。
2. 対象SHAのrequired CI、CodeQL、gitleaksと、対象profileのrelease artifact manifest/digestが成功・存在することを確認する。
3. Deploy専用のclean worktreeを使い、保護対象の未コミットWIPを含めない。開始時に標準credential pathの存在だけを内容非参照で確認し、無ければ即停止する。credentialがprimary worktreeの既存標準pathにだけ存在する場合は、Ansible標準の`ANSIBLE_VAULT_PASSWORD_FILE`でその既存ファイルを読み取り参照する。秘密のコピー、symlink、新規保存は行わない。元repoのWIPをcheckout、stash、reset、clean、編集で動かさない。
4. read-onlyの対象確認を実行する。

```bash
scripts/update-all-clients.sh main infrastructure/ansible/inventory.yml --print-plan
```

`--print-plan` はinventoryとAnsibleのlist-hosts/list-tasksを確認し、必要な場合は公開署名済みrelease-setをローカル検証するだけで、remote host、service、database、inventory、stateを変更しない。planに出たイメージ（API/Web、Pi4 agent、Pi3 Signage）がレジストリに存在するかも確認し、無ければ実行前にエラーで止まる。対象にPi4が含まれる場合は `pi4ReleaseFiles` を出力する。`skipped:` のときは、そのrelease setがPi4 agentを1つも含まないため、ランチャー、ブラウザunit、status-agentのファイルはPi4へ配られない（`release_kiosk` はagentと一緒の時だけこれらをstageする）。対象を限定する場合は `--limit PATTERN`、全fleetを明示する場合だけ `--full-fleet` を使う。
Pi3を含む通常更新では、headのサイネージimageが未公開の場合に[運用手順の条件](../runbooks/deploy-status-recovery.md#docs-only-headでrelease-setがない場合)を満たす最寄りの祖先のimageを選び、planに使用するSHAと選択理由を表示する。

### 反映の直前の検証場

2026-12-28 にユーザーが決めた。

- 対象: Pi5 のサーバーか画面が変わる反映の全部。文書だけの変更と、読み取り機など検証場で試せない物は外す。
- 流す人と時期: 反映の担当が、反映の直前に、反映する版(SHA)で次を流す。新しい不合格が出たら反映を止める。

```bash
scripts/verification-site/site.sh up <SHA>
scripts/verification-site/site.sh run three-screens
scripts/verification-site/site.sh run offline-recovery
scripts/verification-site/site.sh run two-terminals
scripts/verification-site/site.sh status   # 版が <SHA> のままか
```

- 反映する SHA を取り出した、未コミットの変更が無い作業フォルダから流す。サーバーと画面は指定した版になるが、台本は手元の作業フォルダの物が使われる。
- 3本の後の `status` で、版が反映する SHA のままで、立ち上げの時刻も変わっていないことを見る。途中でほかの人が載せ替えていたら、流し直す。
- 分かっている不合格は、今は無い(2026-12-28)。落ちたときは、今の本番の版でも同じ台本を流し、そちらでも落ちるなら前からの物とみて、ここに書き足す。

- 例外: 急ぎの復旧や、PC が使えないときは、理由を、反映する PR のコメントに残して進める。反映の道具に、自動で止める仕組みは入れていない。
- 検証場の合格は、仙台01 か stonebase01 での確かめを省く理由にならない。速さと読み取り機は実機で見る。
- 上の命令が使う1番の検証場は、`up` すると前の版と入れ替わる。使う前に `site.sh status` でだれの版かを見る。使い方は[検証場の使い方](pc-verification-site.md)にある。

#### 操作の組み合わせ点検(gate)

上の3本と同じ時に、同じ対象で流す。本番の版から変わったファイルに関係する機能の操作を、反映する版で組み合わせて流し(機能を決められない変更は全機能、試験・文書・道具だけなら飛ばす)、本番の版には無い不合格があれば反映を止める。

- 本番の版は、`site.sh status` の「本番の版」を使う(横に読んだ時刻が出る。古ければ `site.sh follow` で読み直す。`follow` は検証場を本番の版に立て直すことがあるので、`up <SHA>` より先に読む)。
- PC で流す。Mac からは次の形で呼ぶ。`<PC>` は連絡箱の `~/tools/renraku/renraku.py` の `PC` と同じ接続先。`<SHA>` と `<本番の版>` を置き換える。全機能を流すと30分ほどかかるので、裏で流して終わりを待つ。

```bash
ssh <PC> 'export PATH=$HOME/.local/bin:$HOME/.local/opt/pnpm/bin:/usr/local/bin:/usr/bin:/bin
d=$(mktemp -d) && git -C ~/repo/RaspberryPiSystem_002 fetch -q origin &&
git -C ~/repo/RaspberryPiSystem_002 archive <SHA> scripts/operation_sequences | tar -x -C "$d" &&
cd "$d" && python3 -m scripts.operation_sequences.cli gate --ref <SHA> --base <本番の版> --minutes 8
rc=$?; rm -rf "$d"; exit $rc'
```

- 終了コードは合格=0、不合格=1、流せなかった=2。1と2は反映しない。最後の「判定:」の行と、終了コードの両方を見る。ssh が切れた時(255)は合格にしない。
- 「流せなかった」の理由と、上の「例外」の扱いは反映の担当が判断し、理由を反映する PR のコメントに残す。結果の読み方と限界は[操作の組み合わせ点検](operation-sequence-check.md#反映の直前の点検gate)。

## 標準実行

```bash
scripts/update-all-clients.sh main infrastructure/ansible/inventory.yml --limit PATTERN
scripts/update-all-clients.sh main infrastructure/ansible/inventory.yml --full-fleet
```

非同期実行は `--detach` でrun IDを受け取り、`--status RUN_ID` でsystemd unitとjournalのraw fieldsを読み取る。正常完了は `ActiveState=active`、`SubState=exited`、`Result=success`、`ExecMainStatus=0`、Ansible recap合格が揃った状態であり、`active`/`inactive`単独では判定しない。Pi5、Pi4、Pi3を個別のSSH、container、Ansible playbook、旧deploy scriptで操作しない(例外は[標準の反映で届かない変更](#標準の反映で届かない変更)だけ)。

実行結果では、preflightで除外された任意端末と実行対象を区別し、実行対象に対するAnsible recapのfailed/unreachableが0であること、各roleのhealth確認が成功したこと、対象SHAが一致したことを確認する。Pi5のmigrationとrollback判定は `release_pi5` の結果を正本とし、DBを手で巻き戻さない。

目安は、`--print-plan`が数分、detach開始が1分未満、実行本体が対象host数とartifact pull/health待ちに応じて数分から数十分である。固定時間で打ち切らず、返却されたrunの`--status`が終端状態になるまで確認する。

### Pi5 gatewayの一度限りの再作成

既存gatewayへ現在のCompose定義（json-fileログ上限10m × 3）を適用する場合は、対象Pi5だけをexact patternで指定し、次の標準更新を一度だけ実行する。既定はOFF（未指定・空文字・`false`）で、`true` / `false` / 空文字以外は拒否する。

```bash
PI5_GATEWAY_RECREATE=true scripts/update-all-clients.sh <branch> infrastructure/ansible/inventory.yml --limit <pi5 exact pattern>
```

commitとcleanupの成功後に、同じgatewayイメージと確定済みCaddyfileで再作成する。APIへのアクセスが数秒間停止するため、営業時間外に実施する。完了後はフラグを外し、常設の環境変数にしない。再作成前のCaddyfile検証に失敗した場合は再作成しない。さらに、現在のCompose補間結果と稼働中gatewayのbind mount（source・target・read_only）、公開ポート、user、image、ネットワークを比較し、差異があれば一覧を表示して再作成前に停止する。失敗メッセージは再作成の未実行と実行開始後を区別する。再作成後の稼働・ログ上限・ネットワーク・API確認の失敗はplayを失敗にし、自動rollbackは行わない。staging inventoryも同じroleとフラグを使用する。

### 停止条件と完了条件

次のいずれかに該当したら、Deployを開始・再起動せずに停止する。

- exact SHA、required CI、artifact manifest/digest、planの対象host/profile/imageが一致しない。
- inventoryからexecutorまたは標準credentialを解決できない、別runが非終端、またはrollbackの一次証拠がない。
- `--status`のjournalで失敗原因が未確定、記録済みのoffline Pi4/Pi3除外以外で対象scopeがplanから変化、または成功済みCIの反復でしか説明できない。

完了は、返却されたrunのsystemdが `SubState=exited`、`Result=success`、`ExecMainStatus=0` で、実行対象に対するAnsibleのfailed/unreachableが0、対象SHA/artifact digest/rollback結果が一致し、必要な非破壊post-checkとcleanup/final auditが完了した時だけとする。報告にはrun ID、判定（「実行中」/「完了」/「未実行」）、`ActiveState`/`SubState`/`Result`/`ExecMainStatus`のraw fields、対象SHA、実行したprofile、preflightで除外した任意端末、未確認項目を含める。

## 共有application smoke

`scripts/deploy/verify-phase12-real.sh` はGETだけでなくglobal-rank auto-generate等のPOST/PUTを含む混在スクリプトである。全体を非破壊post-checkとして無条件実行せず、非破壊承認時に既存の明示GET/service-only部分だけを使う。標準経路で安全に分離できない場合は未確認として停止する。Pi5のmigration、container discovery、runtime log判定を追加せず、Deployの成功判定を重複実装しない。

## 失敗時

同じSHAとinventoryの標準実行結果を確認し、Ansible roleの失敗箇所とCI成果物を調査する。手動container操作、SSH先のcheckout、database down migration、stateファイルの編集で成功状態を作らない。再実行が必要な場合は原因修正後に同じcanonical entrypointから新しいplanを確認する。

既成功CIのローカル全再実行、手入力SSH user/host、Mac→Pi4直SSH、アドホック監視loop、新規Deployの二重起動、`pnpm install`・lockfile変更、credentialのコピー・権限変更、scope外のDB/Vault/Pi4 agent操作は、原因調査や復旧であっても禁止する。物理画面のscreenshot/remote-debugging機構はこの標準経路へ追加しない。

## 標準の反映で届かない変更

マージして標準の反映を流しても、次の変更は本番に届かない。届け方の正本はこの節とし、各 KB には経緯だけを書いてここを指す。ここに挙げる手順は、上の「個別の SSH、container、Ansible playbook で操作しない」決まりの例外で、どれも実行の前にユーザーの明示承認が要る。Pi5 の checkout が対象のコミットにあることを先に確かめる(専用 playbook はその checkout のテンプレートとファイルを使う)。

PR がこの種類の変更を含むときは、デプロイ影響の表の `Required files/artifacts` に「標準の反映では届かない。別の手順が要る」と手順名を書き、反映の報告ではその手順を実施して効いたことまで確かめる。

### 種類と届け方

1. Pi5 の `db` サービス(`infrastructure/docker/docker-compose.server.yml` と `docker-compose.replication-primary.yml` の `db` の `command`、`image`、`logging` など)
   - 届かない理由: `release_pi5` は `docker-compose.phase3.yml` だけを使い、`db` を作り直さない。
   - 届け方: 業務の外の時間に `db` だけを作り直す([KB-459 の手順](../knowledge-base/KB-459-postgres-memory-settings.md#本番に効かせる方法標準の反映とは別))。作り直しの間(KB-459 の見込みは数十秒、2026-11 の実績は約8〜13秒)、API は DB につながらない。コマンドと前提は KB-459 を正本とする。複製の印 `config/pi5-replication-primary` があるときは複製用の重ね書きも使う。
2. Pi5 の server ロール(`infrastructure/ansible/roles/server/`)
   - 届かない理由: 標準の経路は server ロールを通らない。`server-config-release.yml`(host-config-only)も標準の入口からは呼ばれない。
   - 届け方: 変えた task ファイルに合う専用 playbook を、Pi5 の checkout で `--limit raspberrypi5` を付け、まず `--check --diff`、次に本適用する(形は [夜間セキュリティレビュー Runbook](../runbooks/nightly-security-review.md) の例と同じ)。
     - `malware-files.yml`(スキャンのスクリプト、cron、logrotate)は例外。`monitoring.yml` と同じく、標準反映の最後に届く。`malware.yml` の導入部分(ClamAV・Trivy の apt とダウンロード、サービスの停止): `prepare-pi5-security-scans.yml`
     - `monitoring.yml`(security-monitor、storage-maintenance、backup-verify)は例外。Pi5 を含む通常の標準反映で、Pi5 の更新成功後、対象の Pi4・Pi3 の play に続いて反映される。
     - `security.yml`(UFW、fail2ban、sshd、不要サービスの停止): `harden-server-ports.yml`。`monitoring.yml` も一緒に当たる。UFW の `ufw default` などは `command` で、`--check` では飛ばされて差分に出ないが、本適用では毎回 inventory の値どおりに流れ直す。`--check --diff` で確かめられるのはテンプレートのファイルの差分だけである。
     - `security-review.yml`: `prepare-pi5-security-review.yml`
     - `jpcert-advisories.yml`: `prepare-pi5-jpcert-advisories.yml`
     - `power-dispatcher.yml`: `prepare-pi5-power-dispatcher.yml`(`-e pi5_power_dispatcher_delivery_approved=true`)
     - `wifi-reconnect.yml`: `prepare-pi5-wifi-reconnect.yml`(`-e pi5_wifi_reconnect_delivery_approved=true`)
     - `time-server.yml`(chrony と UDP 123): `prepare-pi5-time-server.yml`(`-e pi5_time_server_delivery_approved=true`)。監視の許可ポートの 123 は `harden-server-ports.yml` で届くので先に流す
     - `hang-record.yml`(固まったときのカーネルの記録): `prepare-pi5-hang-record.yml`(`-e pi5_hang_record_delivery_approved=true`)。手順は[固まったときのカーネルの記録](#固まったときのカーネルの記録pi5)
     - `status-agent.yml` のサービス定義(`status-agent-service.yml`): #3524 から `release_pi5` が呼ぶので、標準の反映で届く。単独では `deploy-pi5-status-agent-service.yml` でも届く。
     - `status-agent.yml` の残り(設定ファイル、timer)、`ssh-loopback-authorized.yml`: 今は本番へ届ける手段が無い。専用 playbook が無く、server ロールを full で流す playbook も無い(`server-config-release.yml` は host-config-only で、これらを飛ばす)。届けるには専用 playbook を足す PR が要る。
     - `main.yml` の `.env` の書き出しなど host-config-only の部分: `server-config-release.yml` で届く。標準の入口からは呼ばれない。
3. Pi5 の一度きりの準備: `prepare-pi5-database-roles.yml`、`prepare-pi5-runtime-permissions.yml`、`prepare-pi5-admin-network-policy.yml`(それぞれ承認の変数 `-e ..._migration_approved=true` が要る)、DR の写しは `deploy-google-drive-disaster-recovery.yml`。手順は各 Runbook に従う。
4. Pi5 の gateway の Compose 定義: [Pi5 gatewayの一度限りの再作成](#pi5-gatewayの一度限りの再作成)(`PI5_GATEWAY_RECREATE=true`)。API が数秒止まる。
5. Pi5 の起動設定(メモリ cgroup): [ホストの調整](#ホストの調整メモリ-cgroupswap)(`PI5_CGROUP_MEMORY_ENABLE=true` と手での再起動)。
6. Pi4・Pi3 の kiosk / client / signage / common ロール
   - common は `distrusted-intermediates` と `restore-mptcp`、signage は `kms-preflight` と `display-mode` だけが標準の経路から呼ばれる。client ロール(`haizen-agent.yml`、`nfc-agent.yml`、`barcode-agent.yml`、`network.yml` など)と、signage・common のほかの task は標準の経路から呼ばれない。
   - kiosk ロールで届くのは、`release_kiosk` が `tasks_from` で呼ぶ task(`clamav`、`package-integrity`、`display-self-heal`、`wifi-self-heal`、`usb-audio-input`、`rpi-swap-upgrade`、`resolve-browser`、`ssh-hardening`、`vnc-disable`。`ibus` は `--first-install` のときだけ)。`ssh-hardening` は `release_signage` からも呼ぶので signage にも届く。`roles/kiosk/tasks/main.yml` が直接持つ物(`firefox-chrome.yml`、`diagnose-ime.yml` など)は今の入口から動かない。
   - 届け方: 手で当てず、`release_kiosk` から呼ぶように直す(#2386、#2408 の方式)。
7. Pi5 の API・Web に渡す inventory の値: `release_pi5` の環境の束ね(`business-hermes-chat-prepare.yml` など)に足した値だけが届く。新しい値はそこへ足す(#2963 の方式)。`business-hermes-chat-prepare.yml` は、新しい版を入れる反映(`release_pi5_route == 'fresh'`)で、`business_hermes_chat_enabled` が有効なときだけ流れる。
   - vault(`host_vars/raspberrypi5/vault.yml`)の値だけを変えるときは、暗号化した vault を PR で main に入れ、その commit を標準の反映で流す。image を変えるためだけの変更は要らない。vault だけの commit でも main の CI が API・Web の image を作り直し、image ID が変わるので、反映は `settled` ではなく `fresh` になり、API は新しい側で作り直されて束ねた値を読む。
   - 実例: 2026-12-14 09:02 JST の反映(#3690)。直前に反映した commit との差は vault と文書だけで、`fresh` の切り替えが行われた。
   - 手元で vault を書き換えただけで同じ commit を流し直しても届かない。vault は git で配るので Pi5 には古い値のままあり、反映も `settled` になって API を作り直さない。
   - 反映の後は、API コンテナの env でその値を確かめる(秘密の値は表示しない)。値が無いときは、環境の束ねにその値があるかを先に見る。

### 今の本番の状態(2026-12-12 確認、読み取りだけ)

- 効いている(12/12 確認): Pi5 の `/usr/local/bin/security-monitor.sh` に #1828(fail2ban の新しい行に Ban が無いと、その回の残りの点検を飛ばして失敗する不具合の修正)が入った。#3585 から 2 の `monitoring.yml` が標準の反映で届き、12/12 の Pi5 の反映で入った。その後の回の `security-monitor.service` は `Result=success`。
- 効いている(12/12 確認): Pi5 の `/etc/systemd/system/status-agent.service` に #3081 の書き込み先の制限が入った(`systemctl show -p NoNewPrivileges,ProtectSystem status-agent.service` が `yes` と `strict`)。#3524 から標準の反映で届く。同じ task の `/etc/raspi-status-agent.conf` の `0600`(KB-417)は 12/11 に入っていることを確かめた。
- 未適用(12/11 確認): Pi5 の `docker-db-1` にログの上限が無い(`docker inspect -f '{{json .HostConfig.LogConfig}}' docker-db-1` の `Config` が空。12/11 のログは約1.1MB)。Compose の上限は #3522 で書いた。`db` は標準の反映で作り直されないので、効かせるには 1 の作り直しが要る。
- 効いている: KB-459 の `db` の設定(`pg_settings` の `source` が `command line`)と image の digest、#1786、#1792(backup-verify の unit と logrotate)、#2429(logrotate)、#2805(clamd の停止)、gateway のログ上限(json-file 10m × 3)、#2963(API の環境に `ASSEMBLY_PROCEDURE_MAIL_DOMAIN` がある)。server ロールの監視・スキャン・Wi-Fi・電源・JPCERT のファイルは、12/11 に差のあった上の2件を除き、テンプレートと一致した(wayvnc の設定や `.env` など、秘密を含むファイルは比べていない)。
- 効いている(Pi4 は `raspi4-kensaku-stonebase01` だけ確認): #2386(rkhunter が無く、週次の改ざん検査が 12/06 に完了)、#2408(週次の ClamAV 検査が 12/06 に完了)。

## ホストの調整(メモリ cgroup・swap)

- Pi5 のメモリ cgroup(`cgroup_enable=memory`)は、標準デプロイのコマンドに `PI5_CGROUP_MEMORY_ENABLE=true` を付けたときだけ `/boot/firmware/cmdline.txt` に足す。付けなければ何もしない。
- 書き換える前に `/var/backups/cmdline.txt.<epoch>` へ控えを取る。書いた後の確認に失敗したら、控えを戻して報告だけする(リリースは戻さない)。
- 再起動は Ansible では行わない。反映されたあとに、操作する人が Pi5 を手で再起動する。
- 再起動後の確認: `/sys/fs/cgroup/cgroup.controllers` に `memory` が含まれること、`docker stats` に各コンテナの上限が出ること。
- 同じ反映で、Pi3 のサイネージは `vm.swappiness=100` を設定し、Pi4 のキオスクは `rpi-swap` が 1.2.4 より古いときだけ `rpi-swap` 1つを更新する(他のパッケージが動くなら更新せず報告)。どちらも失敗してもリリースは戻さない。

### 固まったときのカーネルの記録(Pi5)

- 目的: Pi5 が固まり、1分の見張り(systemd の `RuntimeWatchdogSec`)で強制再起動したときに、直前のカーネルの記録を次の起動で読めるようにする。
- 入る設定(`roles/server/tasks/hang-record.yml`、値は `roles/server/defaults/main.yml`)
  - `/boot/firmware/config.txt` の `[all]` に `dtoverlay=ramoops-pi5,total-size=0x40000,console-size=0x20000`。メモリの 256KiB を取り置き、半分をふだんのコンソールの記録、残りを異常停止の記録に使う。効くのは次の起動から。
  - `/etc/sysctl.d/99-raspi-hang-record.conf` に `kernel.hung_task_timeout_secs=20`、`kernel.hung_task_check_interval_secs=5`、`kernel.hung_task_warnings=-1`。すぐ効く。待ったまま進まない処理を約25秒までに記録する。見張りへの合図は30秒ごとなので、固まってから最短で約30秒で再起動がありうる。間隔を指定しないと検査は20秒ごとになり、記録は最長で約40秒後になる。回数の既定は起動ごとに10回で、使い切ると以後は出ないので `-1`(無制限)にする。見つけても自動では再起動しない(`hung_task_panic` は入れない)。
  - 同じファイルに `kernel.printk=4 4 1 3`。待ったままの処理の行(ERR)をコンソールの記録に残す。OS 標準の `/etc/sysctl.d/98-rpi.conf` が先頭を 3 にするので、それより後に読まれる `99-` の名前にする。
- 適用: Pi5 で `prepare-pi5-hang-record.yml` を `-e pi5_hang_record_delivery_approved=true --limit raspberrypi5` で、まず `--check --diff`、次に本適用する。Ansible は再起動しない。config.txt の控えは `/var/backups/config.txt.<epoch>`。
- 導入前の実機(2026-12-23): カーネル 6.18.60、`overlays/README` に上の項目があり、`dtmerge` の試しで値が正しく入った。config.txt は `[all]` で終わり ramoops の行は無し。3つの値は既定(120、0、10)。`systemd-pstore` は有効化済みなので設定は足していない。
- 1回目の再起動(2026-12-23): 記録の置き場所と3つの値は有効。printk は 3 で不合格。このときの設定に printk が無く、`98-rpi.conf` の値になったため。値を足して名前を `90-` から `99-` に変え、2回目の再起動は見送った。
- 再起動後の確認
  - `cat /sys/module/pstore/parameters/backend` が `ramoops`。
  - `sysctl kernel.hung_task_timeout_secs kernel.hung_task_check_interval_secs kernel.hung_task_warnings` が 20、5、-1。
  - `cat /proc/sys/kernel/printk` の先頭が 4。3 だと、待ったままの処理の行がコンソールの記録に残らない。
  - 正常な再起動をまたいで残るか: 置き場所は1回目の再起動でできるので、2回目の再起動で確かめる。直前に `echo '<3>hang-record marker' | sudo tee /dev/kmsg` で目印を1行書き、起動後に `sudo grep marker /var/lib/systemd/pstore/console-ramoops-0` で見る。
- 記録の読み方: 標準の `systemd-pstore` が、起動時に `/var/lib/systemd/pstore/` へ移す(`console-ramoops-0` は毎回上書き)。過去の分は `sudo journalctl -u systemd-pstore -o verbose` で読む。
- 残るのは ERR 以上の行だけ。待ったままの処理の名前は残り、呼び出し経路は残らない。カーネル全体が止まったときは、約15秒でハードウェアが再起動するので、待ったままの処理の記録は出ない。
- 強制再起動でもメモリの記録が残るかは未確認(わざと固まらせる試験はしていない)。
- 戻し方: 同じ playbook に `-e pi5_hang_record_state=absent` を足して流す。config.txt の1行と drop-in を消し、値を導入前(120、0、10、printk は `98-rpi.conf` の `3 4 1 3`)に戻す。メモリの取り置きは次の再起動で外れる。

## 履歴

旧設計、過去の実績、ADR、ExecPlanは履歴として保持する。現行手順の判断にはこのガイドと、[デプロイ停止・復旧Runbook](../runbooks/deploy-status-recovery.md)だけを使用する。

## Client server certificate pin

対象ホストの inventory で `client_server_cert_pin_enabled: true` を設定すると、
status-agent / haizen-agent / torque-agent / signage は Pi5 証明書の pin を使用する。
既定は無効。配布元は `client_server_cert_source`（既定:
`{{ playbook_dir }}/../../../certs/cert.pem`）、配布先は
`/etc/raspi-client/server-cert.pem`。controller 上の PEM の SHA-256 が
`client_server_cert_sha256` と一致しない場合、配布を停止する。
承認済みの標準リリース手順で対象ホストへ反映する。

Pi5 証明書を更新する際は、公開 PEM の SHA-256 (`client_server_cert_sha256`) と
公開鍵の base64 SHA-256 SPKI (`kiosk_server_cert_spki_sha256`) を同時に更新し、
対象 clients へ配布する。kiosk の個別 override も同じ値へ揃える。
切替中は旧証明書を pin した clients が新証明書へ接続できないため、サーバーと
clients の切替順序・保守時間を事前に調整する。
配布した証明書はリリースの切り戻し対象に含まれない。リリースが途中で失敗して
旧版へ戻っても、端末には新しい証明書が残る。証明書の入れ替えは他の変更と混ぜず
単独のリリースで行い、失敗したときは旧証明書の値へ戻すリリースを流す。
