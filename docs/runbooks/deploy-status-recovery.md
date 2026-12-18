---
id: deploy-status-recovery
title: デプロイ停止・復旧Runbook
status: active
last_verified: 2026-08-18
---

# デプロイ停止・復旧Runbook

このRunbookは、canonical standard Ansible routeの実行が停止、失敗、または長時間進まない場合に使う。入口は `scripts/update-all-clients.sh`、実行経路は `standard-ansible-release.py` → `deploy-release-standard.yml` → profile roleで固定する。

## 1. 状態を確認する

```bash
scripts/update-all-clients.sh --status RUN_ID --inventory infrastructure/ansible/inventory.yml
```

次を読み取り専用で確認する。

- systemd unitの終了状態とjournalの最初の失敗
- 対象SHA、inventory、対象host
- `deploy-release-standard.yml` のplay順序と実行role
- `release_pi5`、`release_kiosk`、`release_signage` のhealth/rollback結果
- Ansible recapのfailed/unreachable

torque cutoverではjournalの最終到達境界を確認する。`PREPARED`失敗は全serviceが変更前のままなので、候補清掃結果を確認してから新しいcanonical runで再試行できる。`QUIESCED`以降の失敗は、選択Pi4すべてでbrowser、agent、BluetoothがOFFであり、切替を試みたimageが捕捉済みprevious imageへ戻ったことを確認する。片側だけを手動再開しない。Pi5がhealthyなら対称性だけを理由に戻さず、exact main release-setを用いる次のcanonical runで復旧する。

Pi5の`release_pi5`がCompose環境の捕捉前（例: `prepare.yml`のpost-pull load待ち）に失敗した場合、rollbackはCompose環境の復元と切替系stepをskipし、`Preserve the original Pi5 candidate failure after rollback`で元の失敗を報告する。traffic切替は未実施で本番は変更前のままなので、原因（負荷など）を解消してから新しいcanonical runで再試行する（run `20260929-021529-37439f` で観測した`release_pi5_compose_environment is undefined`は修正済み）。

実行中のrunへ別のmutationを重ねない。既存runの終了結果を確認してから次を判断する。

## 2. 失敗後の再実行

原因を修正し、対象SHAのCI成功を確認したうえでread-only planを作る。

```bash
scripts/update-all-clients.sh main infrastructure/ansible/inventory.yml --print-plan
```

planの対象hostとroleを確認し、明示承認後にcanonical entrypointから新しいrunを開始する。途中taskだけの再開、個別hostへの直接Ansible、SSH先のcheckoutは行わない。

### docs-only headでrelease setがない場合

Pi5のみの通常更新では、headのrelease setが`manifest unknown` / `not found`ならfirst-parentを最大20コミット（headを含む）確認し、累積差分がimage-freeである最寄りのrelease setを使う。planの`releaseSha`はcheckoutするhead、`releaseArtifactSha`は署名検証するimageのSHAであり、fallback時は`releaseArtifactFallback`に理由・候補数・変更pathを表示する。remoteでも祖先関係と累積差分を再検証する。認証・通信エラー、image入力に影響する差分、候補不足は停止する。Pi4/Pi3を含む選択、torque cutover、first-installではrelease setのfallbackを行わない。

Pi3を含む通常更新でheadのサイネージimageが未公開の場合は、first-parentの最大20コミット（headを含む）で見つかった最寄りの公開済みimageを、累積差分にサイネージの配布物に影響するパスがない場合に限り使用する（planは`signageArtifactSha`と`signageArtifactFallback`を表示し、remoteは祖先関係と累積差分を再検証する）。

### Pi4初回導入の失敗後

登録確認のpreflightが失敗した場合は、まだ初期導入を開始していないためempty rollbackは実行しない。API接続とinventoryの資格情報を確認し、[Pi5での端末登録手順](../guides/deployment.md#空のpi4キオスクへの初回導入) をDRY_RUNから実施する。登録確認は `GET /api/kiosk/sites`（登録済み200、未登録401）で、`lastSeenAt` やstatusを更新しない。

`--first-install` の復旧先は空のキオスクであり、以前のimageを復元しない。prepare段階の失敗も含め、候補unitを停止・無効化してcontainerと新規volumeを除去し、配置ファイルとIBus/labwc設定を復元する。aptで導入したOSパッケージはアンインストールしない。既存desktopの無関係なデータは保持する。

journalで `Fail the release after verified empty rollback` と、元の失敗理由、recapを確認する。復旧検証に失敗した場合はstagingを保持するため、途中のtaskだけを再実行せず原因を調査する。接続断・電源断ではrescueが完走できない場合もある。既存状態を削除してpreflightを迂回しない。初回成功は `/var/lib/raspi-release/standard/completed-<inventory_hostname>.json` に残り、次回は通常更新を使う。旧来の標準releaseには完了markerがないため、既存 `/etc/raspi-release`・project・status設定・unitも初回導入を拒否する証拠として扱う。

### Pi4 agent の判定で止まった場合

Pi4 の agent（nfc / barcode / torque）のイメージが今回の SHA にそろっていないと、Pi5 の本体の前で止まる。止まった時点では本体は流れず、Pi4 と Pi3 には何も起きていない。止まる理由と `--allow-agent-skip` の付け方は [Pi4 agent の更新漏れの停止](../guides/deployment.md#pi4-agent-の更新漏れの停止) が正本で、ここでは見分け方と戻し方だけを書く。

まず `--status RUN_ID` の `journal` で `agent guard stopped the release: <種別>` を読む。詳しい出力は launcher の標準エラーに `[agent-guard]` 付きで出る。

- `check-failed`（`agent coverage check failed (exit N)`）: 有効な agent が今回のリリースセットに入っていない、または判定が失敗した。同じ `--limit` で `--print-plan` を流して止まる端末と agent を確かめ、agent の入った SHA でデプロイし直す。版を確かめたうえで古い版のまま残すなら `--allow-agent-skip` を付ける。
- `check-result-missing`（`did not report exactly the selected Pi4 hosts`）: 判定の結果が選んだ Pi4 とそろわない。Ansible の出力で結果を返さなかった端末を探し、直してから新しい run でやり直す。
- `check-launch-failed`（`could not be started` / `could not run` / `is not usable for the agent guard result files`）: 判定を始められない、または結果ファイルに使えない端末名がある。Ansible の出力と `--limit` の端末名を確かめる。
- `timeout`（`exceeded 300 seconds`）: 判定か読み直しの Ansible が上限時間を超えた。端末の応答を確かめてから新しい run でやり直す。
- `reread-unreadable`（`could not read the running agents`）と `reread-mismatch`（`is not the single running container of project`）: `--allow-agent-skip` で指定した版と、Pi5 が読み直した動作中の版が合わない。`--agent-images --limit HOST` で今の版を読み直し、deployment.md の確認手順をやり直して指定を作り直す。

どの場合も、直したあとは新しい run を標準入口から始める。途中からの再開、Pi4 への直接接続はしない。

## 3. 復旧できたことを確認する

- 全対象roleが正常終了し、failed/unreachableが0である。
- Pi5は `release_pi5` のmigration、API/Web health、rollback結果が整合している。
- Pi5はcheckoutが`releaseSha`、image identity（`release_pi5_api_image` / `release_pi5_web_image`）と保持記録が`releaseArtifactSha`（`release_pi5_image_sha`）に一致している。
- Pi4は `release_kiosk` のenabled agent healthとservice確認が成功している。
- Pi3は `release_signage` のartifact SHA、atomic activation、service healthが成功している。
- 共有application smokeが必要な場合だけ `scripts/deploy/verify-phase12-real.sh` を実行する。

## キオスクがメンテナンス中のまま

まず `--status RUN_ID` のjournal・recapでrun終了を確認する。実行中の表示は解除しない。
端末の有効な `x-client-key` で `GET /api/system/deploy-status` を読み、`isMaintenance`、`preNotice`、`runId`を確認する（キーをログへ出さない）。
Pi5の `<project>/config/deploy-status.json` の `kioskByClient[status_agent_client_id]` を読み取り、同じrun IDか照合する。
noticeは `noticeStartedAt`、preparing/deploying/failedは `startedAt` から30分を超えるとAPIが表示を解除する。時刻欠落・不正やverifyingには期限を適用しない。
早期解除が必要な場合、運用承認済みのPi5実行環境で、状態ファイル所有者（本番uid 1000）のユーザーとして次を実行する。

```bash
python3 <project>/scripts/deploy/deploy-status-state.py --file <project>/config/deploy-status.json remove-run --run-id <RUN>
```

このヘルパ経由の表示解除は可。状態ファイルやlock・run情報の手編集・直接削除は不可。
解除後、同じAPIで `isMaintenance: false` と `preNotice` 不在を確認し、次のポーリングで画面が戻ることを確認する。
これは表示の復旧だけであり、リリース成功を示さない。health/rollbackとrecapの結果は別に確認する。

## API を戻せる下限(共有ファイル)

棚の写真を要領書へ置くとき、同じ棚の写真は1つのファイルを共有する。API を戻せる下限は `cdbb4057b8dd1ea716428bb29400fbffef6e91c3` で、それより前の版へ戻すと、共有中のファイルを消すおそれがある。

ネットワーク機器の古い列を消す migration(`20261218200000_network_device_drop_columns`)が入ったあとは、`f9f0a896`(#3833)より前の API へ戻さない。それより前の API は消した列を読み書きし、端末の機器報告の保存・ネットワーク機器タブ・週次台帳が失敗する。

## 禁止事項

- 個別container、gateway、serviceを操作して成功状態を作る
- SSH先でfetch/checkoutする
- databaseをdown migrationする
- 上記の表示解除ヘルパを除き、internal deploy scriptや個別Ansible playbookを直接実行する
- lock、run情報、migration台帳を手で編集または削除する
