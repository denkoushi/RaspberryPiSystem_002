---
title: 組立手順書 Overlay staging 受入・性能計測 Runbook
status: active
scope: staging-only AssemblyProcedureDocument editor, kiosk view, ROI/Poppler/OCR measurement
last_verified: 2026-08-22
source_of_truth: docs/runbooks/assembly-overlay-staging-hardware-acceptance.md
related_docs:
  - ../guides/deployment.md
  - ./deploy-status-recovery.md
  - ../../scripts/perf/measure-kiosk-perf.mjs
  - ../../scripts/perf/measure-kiosk-documents-api.mjs
---

# 組立手順書 Overlay staging 受入・性能計測 Runbook

このRunbookは、組立手順書（`AssemblyProcedureDocument`）の編集・公開と、公開済み手順書のキオスク表示について、Pi4/Pi5固有の性能を任意の実機受入で確認するための正本である。Mac/Docker、実文書、実PostgreSQL、Playwright、SOPによる一次受入は完了済みであり、専用端末の新規調達は要求しない。実機受入を行える場合だけ、専用stagingまたは通常導入時の承認済みcanaryで本書を使う。

> **実行ゲート:** deploy、rollback、SSH、Docker操作、DB操作、実機への接続、productionへの接続は、別途承認された場合のみ実行する。作成時の作業範囲は末尾の [履歴](#履歴) を参照。

## 0. 境界と前提

- 実機未実施で残る未確認事項は、Pi4/Pi5固有のCPU、memory、温度、描画体感、ROI/Poppler/OCR処理時間である。機能・互換性・DB/API/Web・実文書フローの一次受入とは分離して記録する。
- 専用staging端末が存在しないことを停止条件や端末調達要求にしない。通常導入時にcanaryが承認された場合は、DBや文書を変更しないreadonly表示から開始し、rollback可能性を確認してからtest fixtureに限定したROI/OCRへ進む。
- 専用stagingを利用できる場合は、以下の隔離inventoryとnamespaceをそのまま使う。利用できない場合もproduction値をstagingへ流用しない。

- 対象SHAはCI成功済みの40文字SHAを一つだけ指定する。ローカルのfeature worktreeのHEADや未コミット差分をデプロイ証拠にしない。
- stagingのinventoryは `infrastructure/ansible/inventory-staging.yml`、変数は `infrastructure/ansible/group_vars/staging.yml` と専用private host varsを使う。productionの `inventory.yml`、本番DB/asset path/credentialは使わない。
- 現在コミットされているstaging boundaryは `staging_deploy_enabled: false` と placeholder hostである。専用Pi5/Pi4、private vars、承認済みSHAが揃うまで、実行可能なstaging deployとして扱わない。
- stagingのDB名、Docker compose project、network、storage rootはproductionと別であることをplanで確認する。少しでも一致または未解決なら停止する。
- access password、`x-client-key`、JWT、Vault、API responseのsecretは、approved secret managerまたは既存のキオスク設定からその場で注入する。ファイル、shell history、TSV、screenshotへ保存しない。
- `scripts/ci/run-deploy-contracts-local.sh` はproduction inventoryも構文検証対象にするため、この受入では実行しない。必要なstaging boundary検証だけを下記のコマンドで行う。

受入担当は次の値を承認済みのstaging情報で置き換える。値はfixture専用とし、productionのIDやURLを入れない。

```bash
export STAGING_WEB_BASE='https://<approved-staging-host>'
export STAGING_API_BASE="${STAGING_WEB_BASE}/api"
export STAGING_INVENTORY='infrastructure/ansible/inventory-staging.yml'
export STAGING_LIMIT='staging-pi5:staging-pi4-kiosk01'
export STAGING_CLIENT_KEY='<injected-staging-client-key>'
export TEST_SOURCE_DOCUMENT_ID='<published-staging-source-document-id>'
export TEST_DRAFT_DOCUMENT_ID='<staging-draft-document-id>'
export TEST_WORK_SESSION_ID='<staging-work-session-id>'
export EVIDENCE_DIR="<approved-local-evidence-dir>/<run-id>"
```

`STAGING_ACCESS_PASSWORD` は環境変数へ長時間残さず、承認済みのsecret injectionまたは対話入力で一時利用する。

### 専用stagingを利用できる場合の初回bootstrap情報

| # | ユーザーが指定する情報 | 記録する値 | 未確定のままの扱い |
|---:|---|---|---|
| 1 | 専用stagingにする物理端末 | Pi5/Pi4それぞれの資産識別子・機種・初期状態 | 推測で既存端末へ接続しない |
| 2 | その2台への既存管理経路 | 初回だけ使うlocal IPまたは既存alias、管理user、秘密情報の既存保管場所（秘密本文は記録しない） | bootstrap接続をしない |

専用stagingが既に利用可能な場合だけ、2入力が揃った後に既存Pi Imager/console/初期設定ガイドで一度だけOS、staging専用SSH user/public key、Tailscale参加、`staging-pi5` / `staging-pi4-kiosk01` hostnameを設定する。汎用provisionerは新設しない。以後はMagicDNSとstaging専用鍵だけを使用する。専用Postgres volume、`/opt/RaspberryPiSystem_002-staging/storage`、staging DB/JWT/agent secrets、暗号化private host varsは本Runbookの既存Compose/Ansible/Vault経路で作成し、追加のユーザー入力にはしない。空き端末がない場合はこの節を実行せず、通常導入時canaryへ繰り越す。

release SHA/CI artifact、test fixture ID、approver/window/evidence dir、CPU/memory/temp/RSS閾値は、この4項目とは別の受入前提として全て埋める。

### 接続前 checklist

- [ ] 作業対象は `inventory-staging.yml` と明示されたstaging hostだけで、`inventory.yml` / production URLが混ざっていない。
- [ ] staging専用DB、compose project、Docker network、storage root、client key、access passwordの注入元を確認した。secret本文はMacへ保存していない。
- [ ] exact SHA、CI成功、artifact digest、rollback evidence、approver、window、evidence dir、resource thresholdsを記録した。
- [ ] `git status --short` と `git diff --check` を実施し、feature worktreeの既存変更をdeploy証拠にしないと確認した。
- [ ] staging boundary test、inventory graph/list、playbook syntax-checkがmanaged hostへの接続なしでPASSした（または不足原因を記録した）。
- [ ] このRunbookの作業では実機接続、`--detach`、rollback、merge、commit、pushを実行しないと確認した。

## 1. read-only inventory / plan

### 1.1 ローカル境界確認

Macから次だけを実行する。いずれもmanaged hostへ接続しない。

```bash
python3 -m unittest scripts/ci/tests/test_staging_inventory_boundary.py

ANSIBLE_CONFIG=infrastructure/ansible/ansible.cfg \
ANSIBLE_VAULT_PASSWORD_FILE=infrastructure/ansible/.vault-pass.example \
ansible-inventory -i infrastructure/ansible/inventory-staging.yml --graph

ANSIBLE_CONFIG=infrastructure/ansible/ansible.cfg \
ANSIBLE_VAULT_PASSWORD_FILE=infrastructure/ansible/.vault-pass.example \
ansible-inventory -i infrastructure/ansible/inventory-staging.yml --list \
  | python3 -c 'import json,sys; d=json.load(sys.stdin); print("server=" + ",".join(d.get("server",{}).get("hosts",[]))); print("kiosk=" + ",".join(d.get("kiosk",{}).get("hosts",[])))'

ANSIBLE_CONFIG=infrastructure/ansible/ansible.cfg \
ANSIBLE_VAULT_PASSWORD_FILE=infrastructure/ansible/.vault-pass.example \
ANSIBLE_ROLES_PATH=infrastructure/ansible/roles \
ansible-playbook -i infrastructure/ansible/inventory-staging.yml \
  infrastructure/ansible/playbooks/deploy-release-standard.yml --syntax-check \
  --extra-vars '{"release_sha":"0000000000000000000000000000000000000000","release_run_id":"syntax-check","release_pi5_api_image":"unused:syntax","release_pi5_web_image":"unused-web:syntax","release_signage_artifact_sha256":"0000000000000000000000000000000000000000000000000000000000000000"}'
```

`.vault-pass.example` は、暗号化secretを読むためではなく、repositoryのAnsible configが要求するpassword-fileをredacted validationで満たすためだけに使う。実際のVault passwordやprivate host varsはMacへコピーしない。構文確認で `signage` が見つからないというwarningが出る場合は、staging inventoryがPi5/Pi4専用であることを記録し、managed hostへ接続せず終了する。

### 1.2 print-plan → 承認 → 実行

専用Pi5/Pi4が provision 済みで、private varsの存在を内容非参照で確認でき、かつ別途承認された場合だけ、canonical wrapperのplanを作る。`--print-plan` はinventoryとAnsibleの `--list-hosts` / `--list-tasks` に加え、Pi4を選ぶ場合は判定のplaybookをローカルで実行する。判定のplaybookは端末へ接続せず、remote host/runtimeを変更しない。ただしbranchのexact SHA解決のためGit originへ問い合わせる。

```bash
mkdir -p "$EVIDENCE_DIR"
# errexit が無い shell でも、planが失敗したらハッシュを作らず先へ進まない。
if scripts/update-all-clients.sh <approved-branch> "$STAGING_INVENTORY" \
  --print-plan --limit "$STAGING_LIMIT" > "$EVIDENCE_DIR/print-plan.json"; then
  cat "$EVIDENCE_DIR/print-plan.json"
  shasum -a 256 "$EVIDENCE_DIR/print-plan.json" > "$EVIDENCE_DIR/print-plan.sha256"
else
  echo "plan failed; do not approve or execute" >&2
  rm -f "$EVIDENCE_DIR/print-plan.json" "$EVIDENCE_DIR/print-plan.sha256"
  false  # 失敗コードを返し、後続の手順へ進ませない
fi
```

Pi4を選ぶplanは、有効なagentがリリースセットに無いと判定のplaybookで止まり、JSONを出さず終了コードが0以外になる。その場合はハッシュを作らず、承認にも実行にも進まない。

失敗時は上のブロックが非ゼロを返すので、そこで作業を中止する。次のコマンドや手順へ進まず、貼り付けた複数行の続きも実行しない。

plan JSONの次を、CI artifact manifestと二人以上の承認者が照合する。

| 項目 | 合格条件 |
|---|---|
| `releaseSha` | 承認済みCI成功SHAと完全一致 |
| `inventory` / `limit` | `inventory-staging.yml` と専用Pi5/Pi4だけ。暗黙の全fleetでない |
| `executionOrder` | Pi5/Pi4 profile、host、image identityが想定どおり |
| runtime path | `/opt/RaspberryPiSystem_002-staging`、`raspisys-staging-*`、`borrow_return_staging` 等がproductionと分離 |
| rollback | `release_pi5` / `release_kiosk` のrole内rescue rollbackとhealth確認がplan/CI証跡にある |
| approval | operator、approver、plan hash、SHA、artifact digest、target、時刻を記録 |

現状の `staging_deploy_enabled: false`、placeholder host、未解決private varsのままplanを通そうとしない。別途承認された場合の実行コマンドは次の形で、**承認前には実行しない**。

```bash
# 別途承認された場合のみ実行する。
scripts/update-all-clients.sh <approved-branch> "$STAGING_INVENTORY" \
  --limit "$STAGING_LIMIT" --detach

# 上記が返した同じ runId の状態確認だけを行う。
scripts/update-all-clients.sh --status <run-id> --inventory "$STAGING_INVENTORY"
```

`--detach` は一度だけ起動し、返却されたrun IDをそのまま `--status` に渡す。手入力SSH、個別compose、直接Ansible、別monitor loopを追加しない。終了判定はsystemd raw fields（`ActiveState=active`, `SubState=exited`, `Result=success`, `ExecMainStatus=0`）、Ansible `failed=0` / `unreachable=0`、role health、対象SHA/artifact digestの一致をすべて満たした時だけとする。

## 1.3 staging DB / Vault bootstrap boundary

staging Pi5のPostgresが既に専用Compose project/volumeで存在する場合は、release前に**read-only**で次だけを確認する。DB名は `borrow_return_staging`、Compose projectは `raspisys-staging`、接続先はstagingの `db` serviceであることを記録し、productionの `borrow_return`、project `docker`、共有volumeを使わない。

```bash
# staging Pi5上の承認済みread-only観測。production hostでは実行しない。
docker compose --project-name raspisys-staging \
  --env-file /opt/RaspberryPiSystem_002-staging/infrastructure/docker/.env \
  -f /opt/RaspberryPiSystem_002-staging/infrastructure/docker/docker-compose.server.yml \
  exec -T db psql -X -q -v ON_ERROR_STOP=1 -U postgres -d borrow_return_staging \
  -c "SELECT datname FROM pg_database WHERE datname='borrow_return_staging';"
docker compose --project-name raspisys-staging \
  --env-file /opt/RaspberryPiSystem_002-staging/infrastructure/docker/.env \
  -f /opt/RaspberryPiSystem_002-staging/infrastructure/docker/docker-compose.server.yml \
  exec -T db psql -X -q -v ON_ERROR_STOP=1 -U postgres -d borrow_return_staging \
  -c "SELECT rolname, rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname IN ('raspi_app','raspi_migrator') ORDER BY rolname;"
docker compose --project-name raspisys-staging \
  --env-file /opt/RaspberryPiSystem_002-staging/infrastructure/docker/.env \
  -f /opt/RaspberryPiSystem_002-staging/infrastructure/docker/docker-compose.server.yml \
  exec -T db psql -X -q -v ON_ERROR_STOP=1 -U postgres -d borrow_return_staging \
  -c "SELECT pg_get_userbyid(datdba) AS database_owner FROM pg_database WHERE datname='borrow_return_staging'; SELECT has_database_privilege('raspi_app','borrow_return_staging','CONNECT') AS app_connect, has_schema_privilege('raspi_app','public','USAGE') AS app_schema_usage;"
```

結果はDB owner=`raspi_migrator`、2 roleが非superuser・非createdb・非createrole、`app_connect=t`、`app_schema_usage=t`を必須とする。業務テーブルが既にある場合は、代表テーブルに対する `has_table_privilege('raspi_app', ..., 'SELECT,INSERT,UPDATE,DELETE')` もread-onlyで確認する。

新規または未検証のDBの場合は、次の一回限りのfresh branchを使う。前提は、bootstrapでstaging Pi5へ承認済みSHAのclean checkoutを`/opt/RaspberryPiSystem_002-staging`として配置し、暗号化private host varsを作成済みであること。汎用provisionerは追加せず、既存server roleでstaging `.env`、DB authority file、専用directoryだけを収束させる。

```bash
# 管理Mac。SHA、inventory、Vault、exact limitを記録してからhost configだけを適用する。
export STAGING_RELEASE_SHA='<approved-40-hex-sha>'
export ANSIBLE_VAULT_PASSWORD_FILE='/path/to/RaspberryPiSystem_002/infrastructure/ansible/.vault-pass'
ANSIBLE_REPO_VERSION="$STAGING_RELEASE_SHA" ansible-playbook \
  -i infrastructure/ansible/inventory-staging.yml \
  infrastructure/ansible/playbooks/server-config-release.yml \
  --limit staging-pi5 \
  -e release_orchestrated=true
```

次はstaging Pi5上で実行する。`--project-name`、`--env-file`、Compose file、DB名、backup rootをすべて専用値へ固定する。`config --quiet`が通る前に起動せず、`db` serviceだけを起動する。DBを空から作る初回に限り、`up -d db` の行の先頭に `POSTGRES_MAJOR_UPGRADE_ALLOW_INITDB=1` を付ける（付けないと起動ガードが拒否する）。初回backupは空DBでもrole/owner変更前の復旧点として作り、pathとSHA-256を受入証跡へ記録する。

```bash
set -euo pipefail
umask 077
STAGING_ROOT=/opt/RaspberryPiSystem_002-staging
STAGING_BACKUP_ROOT=/opt/raspisys-staging-backups
STAGING_DB_BACKUP="$STAGING_BACKUP_ROOT/pre-role-bootstrap-$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
COMPOSE=(docker compose --project-name raspisys-staging \
  --env-file "$STAGING_ROOT/infrastructure/docker/.env" \
  -f "$STAGING_ROOT/infrastructure/docker/docker-compose.server.yml")

test -d "$STAGING_ROOT/.git"
test -f "$STAGING_ROOT/infrastructure/docker/.env"
test -d "$STAGING_BACKUP_ROOT"
"${COMPOSE[@]}" config --quiet
"${COMPOSE[@]}" up -d db
for attempt in $(seq 1 30); do
  [ "$("${COMPOSE[@]}" ps --format json db | jq -r 'select(.Health == "healthy") | .Health')" = healthy ] && break
  [ "$attempt" -lt 30 ] || exit 1
  sleep 2
done
"${COMPOSE[@]}" exec -T db pg_dump -U postgres -d borrow_return_staging | gzip -c >"$STAGING_DB_BACKUP"
test -s "$STAGING_DB_BACKUP"
sha256sum "$STAGING_DB_BACKUP"
printf 'STAGING_DB_BACKUP=%s\n' "$STAGING_DB_BACKUP"
```

表示された`STAGING_DB_BACKUP`を管理Macへ記録し、既存のrole bootstrapをexact staging limitで実行する。playbookはbackupが通常file、同じstaging root配下、24時間以内であることを確認する。

```bash
export STAGING_DB_BACKUP='/opt/raspisys-staging-backups/pre-role-bootstrap-<timestamp>.sql.gz'
ansible-playbook \
  -i infrastructure/ansible/inventory-staging.yml \
  infrastructure/ansible/playbooks/prepare-pi5-database-roles.yml \
  --limit staging-pi5 \
  -e pi5_database_role_migration_approved=true \
  -e "pi5_database_role_migration_backup_path=$STAGING_DB_BACKUP"
unset STAGING_DB_BACKUP
```

この後、上記read-only SQLを再実行してowner、2 role、権限を確認してからstandard releaseへ進む。playbookとSQL rendererはproduction既定値を維持しつつ、DB名・Compose project/file/env file・repo/backup pathを変数で受け、app/migration URLのDB名が一致しない場合は停止する。

Vault値は秘密本文を記録せず、既存標準 `.vault-pass` 経路でstaging専用 `host_vars/staging-pi5/vault.yml` / `host_vars/staging-pi4-kiosk01/vault.yml` を作る。新しいsecret managerやgeneratorは導入しない。

```bash
set +x
umask 077
export STANDARD_VAULT_PASS='/path/to/RaspberryPiSystem_002/infrastructure/ansible/.vault-pass'
test -f "$STANDARD_VAULT_PASS"

# exampleを参照し、ansible-vault管理のeditorへ直接入力する。
# 秘密値は既存password managerまたは `openssl rand -base64 48` で個別生成し、
# command引数、shell history、tee、スクリーンショットへ残さない。
ANSIBLE_VAULT_PASSWORD_FILE="$STANDARD_VAULT_PASS" \
  ansible-vault create infrastructure/ansible/host_vars/staging-pi5/vault.yml
ANSIBLE_VAULT_PASSWORD_FILE="$STANDARD_VAULT_PASS" \
  ansible-vault create infrastructure/ansible/host_vars/staging-pi4-kiosk01/vault.yml

ANSIBLE_VAULT_PASSWORD_FILE="$STANDARD_VAULT_PASS" \
  ansible-vault view infrastructure/ansible/host_vars/staging-pi5/vault.yml >/dev/null
ANSIBLE_VAULT_PASSWORD_FILE="$STANDARD_VAULT_PASS" \
  ansible-vault view infrastructure/ansible/host_vars/staging-pi4-kiosk01/vault.yml >/dev/null
unset STANDARD_VAULT_PASS
```

`ansible_host`、`ansible_user`、`deploy_executor_host`、endpoint、DB URL、JWT、agent keyは暗号化host varsへ直接値として置く。`staging_deploy_enabled`はbootstrap/preflight中は`false`を維持し、実値fixtureによるeffective-inventory契約、exact-limit plan、別承認を通過した時だけ両hostで`true`へ変更して再暗号化する。group varsの`.invalid`やJinja間接参照を実行時のSSH identityに使わない。`vault.yml`はignore対象であり、`git status --ignored`で追跡対象外を確認する。

## 2. 失敗時のrescue rollback

rollbackの所有者は標準Ansible roleである。Pi5は `release_pi5` のslot/migration/health/rescue rollback、Pi4は `release_kiosk` のrollback task（旧release file、systemd、agent image、browser/status-agent health）を一次証拠とする。

1. 失敗したrun IDを保持し、`--status` のsystemd raw fields、Ansible recap、roleのrescue rollback、healthだけを読み取る。
2. DBのdown migration、手動release file復元、`docker compose down`、直接SSHによるservice操作は行わない。
3. rollbackがterminal failure、scope逸脱、SHA/digest不一致、health未確認のいずれかなら、同じrunを再起動しない。
4. 原因を修正した後、同じcanonical entrypointで新しいread-only planを作り、改めて承認を得る。

状態の読み分けと復旧記録は [deploy-status-recovery.md](./deploy-status-recovery.md) に従う。`scripts/deploy/verify-phase12-real.sh` はPOST/PUTを含む混在スクリプトなので、readonly受入の証拠として全体実行しない。

## 3. Pi4 キオスク受入

Pi4へMacから直接SSHしない。承認済みのstaging URLと、既存のPi5→Pi4標準観測経路だけを使う。fixtureは公開済みsourceから作った専用draft一つとし、実業務documentを編集しない。

### 3.1 画面・編集シーケンス

| 順序 | 操作 | 合格条件 |
|---:|---|---|
| 1 | staging assembly libraryで `PUBLISHED` sourceを選び、access passwordで認証して改版draftを作成 | sourceは不変、draftに新しいedit versionが付く |
| 2 | TEXTを追加・編集し、選択ROIから候補を取得。候補が空なら手入力 | text、bbox、font/色、ページindexがdraftに保持される。`source` はレスポンスの `poppler` または `coordinate-ocr` として記録 |
| 3 | IMAGEをROIから追加 | `assetId`、`relativeUrl`、`sha256`、`byteSize`、`contentType=image/jpeg` が返り、画像が壊れず表示される |
| 4 | ARROWと、必要ならRECTANGLE/LINE/ELLIPSEを追加・移動・編集 | overlayの座標、線幅、色、向きがページ投影後も可視 |
| 5 | 保存 | save responseのedit versionが増え、保存後reloadでoverlayが一致する |
| 6 | previewから公開確認を行いpublish | publish成功、source/draft状態が期待どおり、公開後のreadonly表示で編集APIが呼ばれない |

### 3.2 viewport / full / crop / scroll

同じfixtureを次のviewportで確認する。pixel screenshotの一致判定は使わず、DOMの状態、画像のnatural size、overlayの投影、overflowだけを判定する。

| viewport | 確認 |
|---|---|
| 1366 x 768 | toolbar、ページ画像、overlay、操作ボタンが重ならず、横overflowがない |
| 1920 x 1080 | contain/fitの余白が過大にならず、overlayが画像と同じ座標系で追従する |
| 900 x 900 | 縦スクロールでページ下部へ到達でき、overlayがずれず、操作可能な幅を保つ |

各viewportで次を一度ずつ行う。

- **full:** ページ全体を表示し、source imageの四隅とTEXT/IMAGE/ARROWを目視する。
- **crop:** crop設定されたtemplate stepを開き、同じoverlay idの位置がcrop投影後も合うことを確認する。
- **scroll:** ページ上端から下端までスクロールし、blank page、横スクロール、画像とoverlayのずれがないことを確認する。

### 3.3 readonly view のROI/OCRゼロ

公開済みtemplate/sequenceを通常のreadonly順序で開いた後、ブラウザのDevTools Consoleで次を実行する。最初に `performance.clearResourceTimings()` を実行してから画面を再読込する。

```js
performance.getEntriesByType('resource')
  .map((entry) => entry.name)
  .filter((url) => /\/regions\/(image|text)|\/ocr(?:\/|\?|$)|\/roi(?:\/|\?|$)/i.test(url))
```

結果は空配列でなければ不合格である。readonlyの許可される通信は sequence/page/asset のGETだけであり、`/regions/image`、`/regions/text`、`/ocr`、`/roi` のPOST/GETを「動作確認のため」に発生させてはならない。可能なら標準のstaging access log/health観測でも同じ時間窓を照合する。

## 4. Pi4 CPU / memory / temperature 観測

次は、承認済みstaging端末の**host-side read-only shell**で実行する観測コマンドである。Macからの直接SSHコマンドとして実行しない。端末名、観測時刻、操作（full/crop/scroll）をTSVへ記録する。Pi4のcontainer名は実機で解決し、未解決ならN/Aを記録する。

```bash
date -Is
uptime
free -m
awk '/^MemTotal:|^MemAvailable:/{print}' /proc/meminfo
vcgencmd measure_temp 2>/dev/null || awk '{printf "temp=%.1fC\n", $1/1000}' /sys/class/thermal/thermal_zone0/temp
docker stats --no-stream --format '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}'
```

full/crop/scrollを操作する前後、および操作中に1秒間隔で60サンプル採る場合は、観測専用の出力先を使う。

```bash
mkdir -p '<approved-local-evidence-dir>/<run-id>/pi4'
printf 'timestamp\thost_cpu_pct\tmem_available_mb\ttemp_c\tcontainer_stats\n' \
  > '<approved-local-evidence-dir>/<run-id>/pi4/host.tsv'

cpu_ticks() { awk '/^cpu / { idle=$5+$6; total=0; for (i=2; i<=NF; i++) total+=$i; print idle, total; exit }' /proc/stat; }
for sample in $(seq 1 60); do
  before=( $(cpu_ticks) )
  sleep 1
  after=( $(cpu_ticks) )
  cpu_pct=$(awk -v i0="${before[1]}" -v t0="${before[2]}" -v i1="${after[1]}" -v t1="${after[2]}" 'BEGIN { d=t1-t0; printf "%.2f", d > 0 ? 100-((i1-i0)*100/d) : 0 }')
  mem_mb=$(awk '/^MemAvailable:/{printf "%.0f", $2/1024; exit}' /proc/meminfo)
  temp_c=$(vcgencmd measure_temp 2>/dev/null | sed -n 's/.*=\([0-9.]*\).*/\1/p')
  if [ -z "$temp_c" ]; then temp_c=$(awk '{printf "%.1f", $1/1000}' /sys/class/thermal/thermal_zone0/temp); fi
  stats=$(docker stats --no-stream --format '{{.Name}}={{.CPUPerc}},{{.MemUsage}},{{.MemPerc}}' 2>/dev/null | tr '\n' ';')
  printf '%s\t%s\t%s\t%s\t%s\n' "$(date -Is)" "$cpu_pct" "$mem_mb" "$temp_c" "$stats" \
    >> '<approved-local-evidence-dir>/<run-id>/pi4/host.tsv'
done
```

承認者が先に閾値を決め、記録表に明記する。最低限、ピークCPU、最低available memory、最高temperature、container memory usage、通信/画面エラー数を記録する。閾値未設定のままPASSにしない。

## 5. Pi5 ROI / Poppler / OCR 性能計測

Pi5のROI endpointはPOSTであり、`regions/image` はassetを作成する。`regions/text` もsource PDFをPopplerで読み、空候補時にOCRへfallbackする計算経路である。したがって、次の計測は**明示承認済みのstaging fixtureだけ**で行い、production document、共有asset dir、既存draftは使わない。

### 5.1 fixtureとAPI共通値

- Poppler path用に、テキストレイヤーを持つstaging PDF fixtureを用意する。
- OCR fallback用に、画像ベースのstaging PDF fixtureを用意する。テキストレイヤーがない実PDFしかない場合、Popplerが空候補になりOCR fallbackへ進んだことをレスポンスの `source` で記録する。
- `PAGE_INDEX` とbboxは同じ正規化座標を使う（例: `xRatio=0.10, yRatio=0.10, widthRatio=0.30, heightRatio=0.20`）。
- warmup 3回後に20サンプル（`n=20`）を直列で採る。各レスポンスのHTTP status、total ms、候補source、assetIdを保存する。
- `regions/image` は20個のtest assetを作るため、同じ専用draftで測定後にそのdraftを通常のdiscard-revision lifecycleで破棄し、asset GCの結果を確認する。途中でdiscardした場合は新しい専用draftを作る。

```bash
export PAGE_INDEX=0
export BBOX_JSON='{"xRatio":0.10,"yRatio":0.10,"widthRatio":0.30,"heightRatio":0.20}'
export SAMPLE_COUNT=20
mkdir -p "$EVIDENCE_DIR/pi5" "$EVIDENCE_DIR/pi5/responses"
printf 'operation\tsample\thttp_status\ttotal_ms\tsources\tasset_id\n' \
  > "$EVIDENCE_DIR/pi5/requests.tsv"
```

secretは次のようにstdin/secret managerから一時注入する。`STAGING_ACCESS_PASSWORD` をecho、log、TSVへ出力しない。

```bash
read -r -s -p 'staging access password: ' STAGING_ACCESS_PASSWORD
printf '\n'
```

### 5.2 readonly sequence baseline

通常表示のzero-ROI証拠と、GETのベースラインを別に採る。次はfixtureを変更しない。

```bash
for sample in $(seq 1 20); do
  curl -sS -o /dev/null \
    -H "x-client-key: ${STAGING_CLIENT_KEY}" \
    -w "sequence_get\t${sample}\t%{http_code}\t%{time_total}\n" \
    "${STAGING_API_BASE}/assembly/work-sessions/${TEST_WORK_SESSION_ID}/procedure-sequence" \
    | awk -F '\t' '{printf "%s\t%s\t%s\t%.3f\t\t\n", $1,$2,$3,$4*1000}' \
    >> "$EVIDENCE_DIR/pi5/requests.tsv"
done
```

readonly browser windowについては、Pi4の §3.3 と同じResource Timingを保存し、ROI/OCR endpointの件数を0とする。GET sequenceの成功率と、ROI/OCRの0件は別の判定列にする。

### 5.3 text candidates（Poppler / OCR）

次の関数はレスポンスをローカルの専用evidence dirに保存し、passwordをstdoutへ出さずにAPIへstdinで渡す。`jq`で候補の `source` を集計する。レスポンスがエラーでもstatusと時間を記録し、そのサンプルを成功p50/p95へ混ぜない。

```bash
measure_text_region() {
  local label="$1" document_id="$2" sample="$3"
  local response="$EVIDENCE_DIR/pi5/responses/${label}-${sample}.json"
  local body result status seconds sources
  body=$(jq -cn \
    --arg password "$STAGING_ACCESS_PASSWORD" \
    --argjson pageIndex "$PAGE_INDEX" \
    --argjson bbox "$BBOX_JSON" \
    '{accessPassword:$password,pageIndex:$pageIndex,bbox:$bbox}')
  result=$(printf '%s' "$body" | curl -sS -o "$response" \
    -H "x-client-key: ${STAGING_CLIENT_KEY}" \
    -H 'Content-Type: application/json' \
    --data-binary @- \
    -w $'\t%{http_code}\t%{time_total}' \
    "${STAGING_API_BASE}/assembly/procedure-documents/${document_id}/regions/text")
  status="${result#*$'\t'}"; status="${status%%$'\t'*}"
  seconds="${result##*$'\t'}"
  sources=$(jq -r '[.candidates[]?.source] | unique | join(",")' "$response" 2>/dev/null || printf 'response-error')
  printf '%s\t%s\t%s\t%.3f\t%s\t\n' "$label" "$sample" "$status" "$(awk -v s="$seconds" 'BEGIN {print s*1000}')" "$sources" \
    >> "$EVIDENCE_DIR/pi5/requests.tsv"
}

for sample in $(seq 1 3); do measure_text_region poppler_warmup "$POPPLER_FIXTURE_DOCUMENT_ID" "$sample"; done
for sample in $(seq 1 "$SAMPLE_COUNT"); do measure_text_region poppler "$POPPLER_FIXTURE_DOCUMENT_ID" "$sample"; done
for sample in $(seq 1 3); do measure_text_region ocr_warmup "$OCR_FIXTURE_DOCUMENT_ID" "$sample"; done
for sample in $(seq 1 "$SAMPLE_COUNT"); do measure_text_region ocr "$OCR_FIXTURE_DOCUMENT_ID" "$sample"; done
```

`poppler` / `coordinate-ocr` の候補sourceがレスポンスにない場合は、その経路を推測しない。サーバーの構造化ログまたはfixtureの候補sourceで確認できた経路だけを表へ記載し、未計測は `not instrumented` とする。

### 5.4 image region（ROI crop）

`regions/image` はassetを作るため、textと同じdraftに混ぜず、専用の `IMAGE_FIXTURE_DOCUMENT_ID` を使う。asset responseの `assetId` と相対URLを保存するが、passwordは保存しない。

```bash
measure_image_region() {
  local label="$1" document_id="$2" sample="$3"
  local response="$EVIDENCE_DIR/pi5/responses/${label}-${sample}.json"
  local body result status seconds asset_id
  body=$(jq -cn \
    --arg password "$STAGING_ACCESS_PASSWORD" \
    --argjson pageIndex "$PAGE_INDEX" \
    --argjson bbox "$BBOX_JSON" \
    '{accessPassword:$password,pageIndex:$pageIndex,bbox:$bbox}')
  result=$(printf '%s' "$body" | curl -sS -o "$response" \
    -H "x-client-key: ${STAGING_CLIENT_KEY}" \
    -H 'Content-Type: application/json' \
    --data-binary @- \
    -w $'\t%{http_code}\t%{time_total}' \
    "${STAGING_API_BASE}/assembly/procedure-documents/${document_id}/regions/image")
  status="${result#*$'\t'}"; status="${status%%$'\t'*}"
  seconds="${result##*$'\t'}"
  asset_id=$(jq -r '.asset.assetId // ""' "$response" 2>/dev/null || true)
  printf '%s\t%s\t%s\t%.3f\t\t%s\n' "$label" "$sample" "$status" "$(awk -v s="$seconds" 'BEGIN {print s*1000}')" "$asset_id" \
    >> "$EVIDENCE_DIR/pi5/requests.tsv"
}

for sample in $(seq 1 3); do measure_image_region image_warmup "$IMAGE_FIXTURE_DOCUMENT_ID" "$sample"; done
for sample in $(seq 1 "$SAMPLE_COUNT"); do measure_image_region image "$IMAGE_FIXTURE_DOCUMENT_ID" "$sample"; done
```

Asset quality is PASS only when the response has `contentType=image/jpeg`, positive `byteSize`, a 64-hex `sha256`, a unique `assetId`, and the returned `relativeUrl` loads with a nonzero `naturalWidth`/`naturalHeight` in the staging browser. Do not infer image quality from HTTP 200 alone.

### 5.5 p50 / p95 集計

次の集計はMac上の保存済みTSVだけを読む。p50/p95はHTTP 2xxのwarm sampleを対象にし、エラー数は別に報告する。

```bash
python3 - "$EVIDENCE_DIR/pi5/requests.tsv" <<'PY'
import csv
import math
import sys
from collections import defaultdict

rows = defaultdict(list)
errors = defaultdict(int)
with open(sys.argv[1], newline='', encoding='utf-8') as handle:
    for row in csv.DictReader(handle, delimiter='\t'):
        operation = row['operation']
        try:
            status = int(row['http_status'])
            ms = float(row['total_ms'])
        except (KeyError, ValueError):
            continue
        if 200 <= status < 300:
            rows[operation].append(ms)
        else:
            errors[operation] += 1

for operation, values in sorted(rows.items()):
    values.sort()
    p50 = values[max(0, math.ceil(len(values) * 0.50) - 1)]
    p95 = values[max(0, math.ceil(len(values) * 0.95) - 1)]
    print(f'{operation}\tn={len(values)}\tp50_ms={p50:.1f}\tp95_ms={p95:.1f}\terrors={errors[operation]}')
for operation, count in sorted(errors.items()):
    if operation not in rows:
        print(f'{operation}\tn=0\tp50_ms=NA\tp95_ms=NA\terrors={count}')
PY
```

`requests.tsv` の operation/sourceを確認し、Poppler/OCRの経路が識別できないときはendpoint全体の値を経路別値として再利用しない。

| operation / path | warmup | n | p50 ms | p95 ms | 2xx/errors | source evidence |
|---|---:|---:|---:|---:|---:|---|
| readonly sequence GET | 0 | 20 |  |  |  | Resource Timing / TSV |
| ROI image crop | 3 | 20 |  |  |  | `assetId`, quality check |
| text candidate / Poppler | 3 | 20 |  |  |  | response `source=poppler` |
| text candidate / OCR fallback | 3 | 20 |  |  |  | response `source=coordinate-ocr` |

## 6. Pi5 CPU / memory / temperature / container RSS

ROI/text計測と同じ時間窓で、承認済みstaging Pi5のhost-side read-only shellから1秒間隔60サンプルを採る。Macから直接SSHしない。container名は実機のstaging composeから読み取り、production project名を使わない。

```bash
mkdir -p '<approved-local-evidence-dir>/<run-id>/pi5'
printf 'timestamp\thost_cpu_pct\tmem_available_mb\ttemp_c\tcontainer_stats\n' \
  > '<approved-local-evidence-dir>/<run-id>/pi5/host.tsv'

cpu_ticks() { awk '/^cpu / { idle=$5+$6; total=0; for (i=2; i<=NF; i++) total+=$i; print idle, total; exit }' /proc/stat; }
for sample in $(seq 1 60); do
  before=( $(cpu_ticks) )
  sleep 1
  after=( $(cpu_ticks) )
  cpu_pct=$(awk -v i0="${before[1]}" -v t0="${before[2]}" -v i1="${after[1]}" -v t1="${after[2]}" 'BEGIN { d=t1-t0; printf "%.2f", d > 0 ? 100-((i1-i0)*100/d) : 0 }')
  mem_mb=$(awk '/^MemAvailable:/{printf "%.0f", $2/1024; exit}' /proc/meminfo)
  temp_c=$(vcgencmd measure_temp 2>/dev/null | sed -n 's/.*=\([0-9.]*\).*/\1/p')
  if [ -z "$temp_c" ]; then temp_c=$(awk '{printf "%.1f", $1/1000}' /sys/class/thermal/thermal_zone0/temp); fi
  stats=$(docker stats --no-stream --format '{{.Name}}={{.CPUPerc}},{{.MemUsage}},{{.MemPerc}}' 2>/dev/null | tr '\n' ';')
  printf '%s\t%s\t%s\t%s\t%s\n' "$(date -Is)" "$cpu_pct" "$mem_mb" "$temp_c" "$stats" \
    >> '<approved-local-evidence-dir>/<run-id>/pi5/host.tsv'
done
```

container RSSを別列で求める場合は、実機で名前を確認したstaging API containerだけを対象にする。下記はPIDと `/proc` のread-only観測である。

```bash
API_CONTAINER='<staging-api-container-name>'
API_PID=$(docker inspect -f '{{.State.Pid}}' "$API_CONTAINER")
printf 'container=%s pid=%s\n' "$API_CONTAINER" "$API_PID"
awk '/^VmRSS:|^VmHWM:/{print}' "/proc/${API_PID}/status"
```

記録表には host CPU平均/最大、available memory最小、temperature最大、API/Web containerのCPU平均/最大、MemUsage/RSS平均/最大、HTTP errorsを記録する。閾値（例: sustained CPU、温度、最低available memory、container memory limit）は実機ownerが計測前に承認し、後から都合よく変更しない。

## 7. 受入終了後のrollback、cleanup と完了判定

受入後にstagingを直前のreleaseへ戻す必要がある場合も、手動でslot、file、container、DBを戻さない。対象を直前の承認済みSHAへ固定し、canonical wrapperで新しいread-only planを作ってから、別の明示承認を得て限定実行する。既存release中の異常は `release_pi5` / `release_kiosk` のrescue rollbackが先に自動実行され、そのrunの `--status` とrole結果を一次証拠にする。

```bash
# 受入終了後にrollbackが必要な場合の承認前plan。
# planが失敗(終了コードが0以外)したら、証拠ファイルを作らず承認にも実行にも進まない。
# Pi4を選ぶplanは、判定のplaybookを端末へ接続せずに実行する。
if scripts/update-all-clients.sh <approved-previous-branch> "$STAGING_INVENTORY" \
  --print-plan --limit "$STAGING_LIMIT" > "$EVIDENCE_DIR/post-acceptance-rollback-plan.json"; then
  cat "$EVIDENCE_DIR/post-acceptance-rollback-plan.json"
else
  echo "plan failed; do not approve or execute" >&2
  rm -f "$EVIDENCE_DIR/post-acceptance-rollback-plan.json"
  false  # 失敗コードを返し、後続の手順へ進ませない
fi
```

失敗時はこのブロックが非ゼロを返すので、そこで作業を中止する。承認にも実行にも進まない。

別途承認を得た後だけ、次を一度だけ実行し、返却された同じrun IDを確認する。

```bash
scripts/update-all-clients.sh <approved-previous-branch> "$STAGING_INVENTORY" \
  --limit "$STAGING_LIMIT" --detach
scripts/update-all-clients.sh --status <rollback-run-id> --inventory "$STAGING_INVENTORY"
```

rollback完了は、`ActiveState=active`、`SubState=exited`、`Result=success`、`ExecMainStatus=0`、Ansible `failed=0` / `unreachable=0`、Pi5/Pi4 health合格、直前SHA一致が揃った時だけとする。`--status` が非終端、rollback terminal failure、health未確認ならstagingを受入完了にせず停止する。DB down migrationは行わず、原因修正後に新しいplanを作る。

1. test draftだけを通常UIのdiscard-revision lifecycleで破棄する。未参照のROI assetがGCされたことを、返却されたasset IDとstagingのbounded GC/read-only reportで確認する。
2. fixture専用で作成したdocumentを削除する場合も、exact IDを指定し、template/markerで使用中なら削除せずownerへ戻す。source published document、既存asset、production storageを削除しない。
3. ローカルevidenceは承認済みの保存先へ移動した後、今回のrun ID配下だけを削除する。`docker system prune`、広域 `rm`、DB truncate、storage tree全消去を行わない。
4. stagingの一時process、browser context、計測ファイル、test assetが残っていないことを確認する。
5. 報告には、run ID、plan hash、SHA、target host、rollback state、Pi4 viewport結果、readonly ROI/OCR request count、Pi5 p50/p95、CPU/memory/temp/RSS、cleanup receipt、未確認事項を含める。

### 受入記録表

| gate | command / evidence | expected | observed | status | operator / time |
|---|---|---|---|---|---|
| inventory boundary | staging boundary test / graph | staging placeholder-only、production参照なし |  |  |  |
| syntax | staging playbook `--syntax-check` | local parse success、remote 0件 |  |  |  |
| plan | print-plan JSON + SHA256 | exact SHA、scope、image、rollback一致 |  |  |  |
| approval | approver record | 二者承認、run ID、digest記録 |  |  |  |
| Pi4 full/crop/scroll | viewport table / evidence | 3 viewportで投影・scroll・overflow合格 |  |  |  |
| Pi4 readonly | Resource Timing / access log | ROI/OCR endpoint 0件 |  |  |  |
| Pi5 API | `requests.tsv` | 2xx/error、asset quality、sourceを記録 |  |  |  |
| Pi5 performance | p50/p95 table | Poppler/OCRを混同せず記録 |  |  |  |
| host resources | `pi4/host.tsv`, `pi5/host.tsv` | owner-approved thresholds内 |  |  |  |
| rollback | `--status` raw fields / role result | successまたはrescue rollbackの一次証拠 |  |  |  |
| cleanup | discard/GC receipt | test asset/document/evidence residue 0 |  |  |  |

次のいずれかは即時停止条件である: exact SHA/digest不一致、inventory host mismatch、production URLまたはpath検出、未承認の`--detach`、rollback証拠欠落、readonly画面でROI/OCR request検出、HTTP error、source path不明、asset quality不合格、owner-approved resource threshold超過、cleanup residue、またはsecretのログ出力。

## 8. 既存計測ツールとの関係

既存の `scripts/perf/measure-kiosk-perf.mjs` はPlaywrightでキオスク画面とassembly first/next pageのブラウザ時間を測れる。`scripts/perf/measure-kiosk-documents-api.mjs` は `procedureSequence` を含むAPIのmedianを測れる。これらはhost CPU/memory/temp、container RSS、ROI endpointのPoppler/OCR path別p50/p95、readonly request countを自動測定しないため、本RunbookのTSV観測を併用する。

実行時は、既存のseed/manifestが参照するfixtureをstaging専用DB・asset dirへ限定し、次のようにbase URLとclient keyだけを注入する。seed scriptはDB/storageを変更するので、実機・productionへ向けない。

```bash
PERF_WEB_BASE_URL="$STAGING_WEB_BASE" \
PERF_API_BASE_URL="$STAGING_API_BASE" \
PERF_CLIENT_KEY="$STAGING_CLIENT_KEY" \
node scripts/perf/measure-kiosk-perf.mjs "$EVIDENCE_DIR/kiosk-perf.json"

PERF_API_BASE_URL="$STAGING_API_BASE" \
PERF_CLIENT_KEY="$STAGING_CLIENT_KEY" \
node scripts/perf/measure-kiosk-documents-api.mjs "$EVIDENCE_DIR/kiosk-documents-api.json"
```

2026-08-22時点ではstaging URLがなく、上記fixture/seed/実機計測は未実行である。これは専用端末の調達要求や一次受入の失敗ではなく、実機固有性能だけの繰越項目である。通常導入時の承認済みcanaryまたは既存の専用stagingで実行する際は、readonly表示から開始し、temporary Docker、DB、asset directoryを専用namespaceで作成して、終了時に同じrun IDのcleanup receiptを残す。

## 履歴

- 2026-08-22（作成時）: 作成作業では deploy、rollback、SSH、Docker操作、DB操作、実機・productionへの接続を行わず、ローカルのinventory境界・構文・契約検証と、この手順書の整備だけを実施した。
