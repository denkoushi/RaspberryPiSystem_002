#!/usr/bin/env bash
# 検証場の PC 側(site.sh が ssh で呼ぶ)。使い方:
#   remote.sh up <sha> <表示名> [--keep-data] [--follow] | down | status | memory | memory-compare <始まり1> <終わり1> <始まり2> <終わり2>
#   | import start|once [--every 分] [--changed 行] [--kinds 種類,…] | import stop | data [dump のパス] | run [--pace=名前] <台本.mjs> [引数…]
#   | release | follow-check <本番の sha>(標準入力に本番の設定の JSON) | refresh-apply | _dump-recv | _dump-commit | _dump-abort | _storage-recv | _storage-commit | _storage-abort
# 守っていること: 箱は pod kenshoba(--network none)の中だけ。触るのは ~/kenshoba と、名前が kenshoba で始まる箱・volume・イメージだけ。
# 重い仕事は junban(順番待ち)を通す。up/down/data/run は lock を取り、取れなければ待たずに終わる(run 同士も端末役の口と DB がぶつかる)。
set -euo pipefail

K=$HOME/kenshoba
SELF=$K/bin/remote.sh
POD=kenshoba
STORAGE=$K/moto/storage
DEFAULT_DUMP=$HOME/keisoku/dump/bench_sdc_page_m.dump
DUMP_DIR=$K/dump
PROD_SETTINGS=$K/prod-settings.env # 本番の設定のうち、3機能に関わる true|false|数|* の物だけ。秘密は置かない
# shellcheck source=setting-names.sh
. "$(dirname "${BASH_SOURCE[0]}")/setting-names.sh" # 設定名の接頭辞、除く語、値の形(site.sh と共通)
FOLLOW=0 # 1 のとき(本番に追いつく動き)は、使われていれば何もせず終わる
BROWSER_IMAGE=localhost/kenshoba-browser:2
IMPORTER=kenshoba-importer # 取り込み役の箱。あるあいだは up と follow が立て直さない
SPEC=4   # 箱の作り方を変えたら上げる(古い pod・DB の箱を作り直す印)。/dev/shm は pod の全部の箱で共有(1536m)で、箱ごとの --shm-size は効かない
LOG_OPTS=(--log-driver k8s-file --log-opt max-size=20m) # 記録は ~ の中に置く
STORAGE_DIRS=(photos voice-eval knowledge-assets procedure-materials procedure-videos assembly-check-sheet-sources
  knowledge-git thumbnails pdfs pdf-pages signage-rendered part-measurement-drawings part-measurement-drawings-derivatives
  work-instruction-thumbnails assembly-procedure-images assembly-procedure-assets work-instruction-assets
  measuring-instrument-genres pallet-machine-illustrations jig-placement csv-dashboards reports pallet-tracking
  hermes-search security-review procedure-meeting-spool .integrity)

# 常駐する箱へ lock の fd(9)が引き継がれると、箱が生きている間 lock が解けない。子には渡さない
podman() { command podman "$@" 9>&-; }
junban() { command junban "$@" 9>&-; }

die() { echo "[kenshoba] $*" >&2; exit 1; }
LAST=$SECONDS
# 立て直しの始まりと終わり。PC で測定をしている人が、重なった時刻を後から見分けるための記録
follow_log() { echo "$(date '+%F %T') $*" >>"$K/log/tatenaoshi.log"; }
lap() { echo "[kenshoba] $1 $((SECONDS - LAST))秒"; LAST=$SECONDS; }
take_lock() {
  mkdir -p "$K/log" "$K/sock"
  exec 9>"$K/lock"
  if ! flock -n 9; then
    [[ $FOLLOW == 1 ]] && { echo "[kenshoba] 待ちます: 別の操作が動いています。次の回に任せます"; exit 0; }
    die "別の操作(試しの実行や立ち上げ)が動いています。終わってからやり直してください"
  fi
}

# ---- 本番に追いつく ----
state_vars() { # state.json をシェルの変数にする(無ければ空)
  python3 - "$K/state.json" <<'PY'
import datetime, json, shlex, sys
try:
    s = json.load(open(sys.argv[1]))
except Exception:
    s = {}
def t(k):
    try:
        return int(datetime.datetime.fromisoformat(s[k]).timestamp())
    except Exception:
        return 0
for k, v in (("S_SHA", s.get("sha", "")), ("S_NAME", s.get("name", "")), ("S_MODE", s.get("mode", "manual")),
             ("S_RELEASED", "1" if s.get("released") else "0"), ("S_HASH", s.get("settingsHash", "")),
             ("S_UP", t("startedAt")), ("S_RUN", t("lastRunAt"))):
    print("%s=%s" % (k, shlex.quote(str(v))))
PY
}
state_merge() { # state.json に1つ書き足す(true は真偽値)
  python3 - "$K/state.json" "$1" "$2" <<'PY'
import json, sys, os
p, k, v = sys.argv[1:]
s = json.load(open(p))
s[k] = True if v == "true" else v
json.dump(s, open(p + ".new", "w"), ensure_ascii=False)
os.replace(p + ".new", p)
PY
}
# 使っている人がいれば、理由を1行出して 0 を返す
busy_reason() {
  local last others
  if podman container exists $IMPORTER 2>/dev/null; then
    echo "取り込みを流しています(止めるのは site.sh import stop)"
    return 0
  fi
  eval "$(state_vars)"
  if [[ -n $S_SHA && $S_MODE == manual && $S_RELEASED == 0 ]]; then
    last=$S_UP
    ((S_RUN > last)) && last=$S_RUN
    if (($(date +%s) - last < 7200)); then
      echo "手で載せた版が2時間以内に使われています(使い終わったら site.sh release)"
      return 0
    fi
  fi
  # 秒数を比べる測定は、重なった間の値が乱れるので3時間まで待つ。メモリを長く測る仕事(lab-l…)は待たない
  others=$(squeue -h -o '%j' 2>/dev/null | grep -cvE '検証場|^kensa-|^lab-l' || true)
  if [[ ${others:-0} -gt 0 ]]; then
    [[ -f $K/wait-since ]] || date +%s >"$K/wait-since"
    if (($(date +%s) - $(cat "$K/wait-since") < 10800)); then
      echo "PC で秒数を比べる測定が動いている・待っています(${others}件。3時間まで待つ)"
      return 0
    fi
  else
    rm -f "$K/wait-since"
  fi
  return 1
}
setting_line_ok() { [[ $1 =~ ^($SETTING_PREFIX)[A-Z0-9_]*=($SETTING_VALUE)$ ]] && ! [[ ${1%%=*} =~ ($SETTING_SECRET) ]]; }
valid_settings() { # 全部の行が正しければ 0。違う行があれば理由(行の番号だけ)を出して 1
  [[ -s $PROD_SETTINGS ]] || return 0
  local line n=0
  while IFS= read -r line || [[ -n $line ]]; do
    n=$((n + 1))
    [[ -z $line ]] || setting_line_ok "$line" || { echo "[kenshoba] prod-settings.env の $n 行目の形が違うので、本番の設定は使いません" >&2; return 1; }
  done <"$PROD_SETTINGS"
}
settings_hash() { { { valid_settings 2>/dev/null && cat "$PROD_SETTINGS" 2>/dev/null; } || true; } | sha256sum | cut -c1-16; }
dump_sig() { stat -c '%Y:%s' "$1" 2>/dev/null || true; }
data_pending() { # latest.dump が、まだ genpon に戻されていない(断られた物も除く)
  local sig
  [[ -f $DUMP_DIR/latest.dump ]] || return 1
  sig=$(dump_sig "$DUMP_DIR/latest.dump")
  [[ $sig != "$(cat "$DUMP_DIR/loaded" 2>/dev/null)" && $sig != "$(cat "$DUMP_DIR/rejected" 2>/dev/null)" ]]
}
default_dump() { [[ -r $DUMP_DIR/latest.dump ]] && echo "$DUMP_DIR/latest.dump" || echo "$DEFAULT_DUMP"; }
data_date() { pg -d genpon -Atc 'select coalesce(to_char(max("createdAt") at time zone '"'UTC'"' at time zone '"'Asia/Tokyo'"', '"'YYYY-MM-DD'"'), '"'なし'"') from "CsvDashboardRow"' 2>/dev/null || echo 不明; }
pg() { podman exec -i kenshoba-pg psql -X -q -v ON_ERROR_STOP=1 -U postgres "$@"; }
# API の箱は pod の中(127.0.0.1)にいるので、中の node で pod の中へ問い合わせる
pod_fetch() {
  podman exec kenshoba-api node -e \
    "fetch('http://127.0.0.1'+process.argv[1],{signal:AbortSignal.timeout(5000)}).then(async r=>{process.stdout.write(await r.text());process.exit(r.ok?0:1)}).catch(()=>process.exit(1))" "$1"
}

ensure_secrets() {
  local n
  (
    umask 077
    touch "$K/himitsu.env"
    for n in JWT_ACCESS_SECRET JWT_REFRESH_SECRET MIGRATION_PASSWORD APP_PASSWORD ADMIN_PASSWORD DUE_PASSWORD; do
      grep -q "^$n=" "$K/himitsu.env" || echo "$n=$(openssl rand -hex 24)" >>"$K/himitsu.env"
    done
  )
}

# ---- イメージ ----
build_images() { # junban の中で動く。tsukuru.sh と同じ作り方(本番と同じ Dockerfile を BuildKit で)
  local sha=$1 k t
  git -C "$K/repo.git" cat-file -e "$sha^{commit}" || die "コミット $sha が PC の repo.git にありません"
  mkdir -p "$K/src" "$K/out"
  rm -rf "${K:?}/src/$sha"
  mkdir "$K/src/$sha"
  git -C "$K/repo.git" archive "$sha" | tar -x -C "$K/src/$sha"
  podman container exists kenshoba-buildkit || podman run -d --name kenshoba-buildkit --privileged --memory 6g --cpus 2 \
    -v kenshoba-buildkit:/var/lib/buildkit -v "$K/src:/src:ro" -v "$K/out:/out" docker.io/moby/buildkit:v0.27.1 >/dev/null
  podman start kenshoba-buildkit >/dev/null
  trap 'podman stop -t 20 kenshoba-buildkit >/dev/null' EXIT
  until podman exec kenshoba-buildkit buildctl debug workers >/dev/null 2>&1; do sleep 0.5; done
  for k in web api; do
    podman image exists "localhost/kenshoba-$k:$sha" && continue
    t=$SECONDS
    podman exec kenshoba-buildkit buildctl build --progress plain --frontend dockerfile.v0 \
      --local "context=/src/$sha" --local "dockerfile=/src/$sha/infrastructure/docker" --opt "filename=Dockerfile.$k" \
      --opt "build-arg:BUILD_COMMIT=$sha" --opt build-arg:BUILD_CONFIG_HASH=kenshoba --opt "build-arg:VITE_RELEASE_SHA=$sha" \
      --output "type=docker,name=localhost/kenshoba-$k:$sha,dest=/out/$k.tar" >"$K/out/$k.log" 2>&1 || { tail -30 "$K/out/$k.log"; exit 1; }
    podman load -q -i "$K/out/$k.tar"
    rm -f "$K/out/$k.tar"
    echo "$k $((SECONDS - t))秒"
  done
  rm -rf "${K:?}/src/$sha"
}

ensure_images() {
  local sha=$1 rc=0 try
  if ! podman image exists "localhost/kenshoba-api:$sha" || ! podman image exists "localhost/kenshoba-web:$sha"; then
    # 手で動かした作り直しが BuildKit の箱を使っている間は待つ(止めると相手の作り直しが壊れる)
    for _ in $(seq 1 180); do
      [[ $(podman inspect -f '{{.State.Running}}' kenshoba-buildkit 2>/dev/null || echo false) == true ]] || break
      sleep 10
    done
    for try in 1 2 3; do
      rc=0
      junban karui -n "検証場:イメージ作り" -t 20 bash "$SELF" _build "$sha" || rc=$?
      podman image exists "localhost/kenshoba-api:$sha" && podman image exists "localhost/kenshoba-web:$sha" && break
      # 20分で時間切れなら、同じ命令を流し直せば続きから進む
      [[ $rc == 124 || $rc == 137 || $rc == 143 ]] || die "イメージを作れませんでした(終了 $rc)"
      [[ $try == 3 ]] && die "イメージ作りが3回とも時間切れでした"
    done
  fi
  if ! podman image exists "$BROWSER_IMAGE"; then
    podman build -q -t "$BROWSER_IMAGE" -f "$K/bin/browser.Dockerfile" "$K/bin" >/dev/null
  fi
}

prune_images() { # 新しい3世代だけ残す(kenshoba-api と kenshoba-web だけが対象)
  local sha=$1 repo tag
  for repo in api web; do
    podman images --format '{{.CreatedAt}} {{.Tag}}' "localhost/kenshoba-$repo" | sort -r | awk 'NR>3{print $NF}' |
      while read -r tag; do
        [[ $tag == "$sha" ]] || podman rmi "localhost/kenshoba-$repo:$tag" >/dev/null 2>&1 || true
      done
  done
}

# ---- pod と DB ----
ensure_pod() {
  if podman pod exists $POD && [[ $(podman pod inspect $POD --format '{{index .Labels "kenshoba.spec"}}') != "$SPEC" ]]; then
    podman pod rm -f $POD >/dev/null
  fi
  podman pod exists $POD || podman pod create --name $POD --network none --label "kenshoba.spec=$SPEC" \
    --sysctl net.ipv4.ip_unprivileged_port_start=80 --shm-size 1536m >/dev/null
}

ensure_pg() {
  podman volume exists kenshoba-pg || podman volume create kenshoba-pg >/dev/null
  if podman container exists kenshoba-pg && [[ $(podman inspect -f '{{index .Config.Labels "kenshoba.spec"}}' kenshoba-pg) != "$SPEC" ]]; then
    podman rm -f -t 30 kenshoba-pg >/dev/null
  fi
  if ! podman container exists kenshoba-pg; then
    podman run -d --pod $POD "${LOG_OPTS[@]}" --name kenshoba-pg --label "kenshoba.spec=$SPEC" --security-opt no-new-privileges \
      --cpus 4 --memory 2g --memory-swap 2g \
      -e POSTGRES_PASSWORD=kenshoba -e POSTGRES_DB=borrow_return -v kenshoba-pg:/var/lib/postgresql \
      docker.io/pgvector/pgvector:pg18 -c shared_buffers=1GB -c work_mem=16MB -c max_wal_size=4GB \
      -c shared_preload_libraries=pg_stat_statements >/dev/null
  fi
  podman start kenshoba-pg >/dev/null 2>&1 || true
  for _ in $(seq 1 120); do
    podman exec kenshoba-pg pg_isready -q -h 127.0.0.1 -U postgres && return
    sleep 1
  done
  die "DB が起動しません"
}

# 囲いが外とつながっていないこと(lo しか無い)を、サーバーを始める前に毎回見る。つながっていたら全部止める
assert_isolated() {
  local nics
  nics=$(podman exec kenshoba-pg sh -c 'tail -n +3 /proc/net/dev | cut -d: -f1 | tr -d " "')
  [[ $nics == lo ]] && return
  podman pod rm -f $POD >/dev/null 2>&1 || true
  die "囲いの中に外とつながる口があります($nics)。検証場を止めました"
}

check_counts() { # 戻した写し(genpon_new)の主な表の行が、今の genpon の7割より少なければ失敗にする
  local t new old bad=''
  for t in CsvDashboardRow ClientDevice Employee PartMeasurementTemplate SelfInspectionSession; do
    new=$(pg -d genpon_new -Atc "select count(*) from \"$t\"")
    old=$(pg -d genpon -Atc "select count(*) from \"$t\"" 2>/dev/null || echo 0)
    { ((new > 0 || old == 0)) && ((new * 10 >= old * 7)); } || bad="$bad $t($old→$new)"
  done
  [[ -z $bad ]] || { echo "[kenshoba] 行の数(今→新):$bad" >&2; return 1; }
}

# 写しを戻し、秘密を検証用の値へ替える。最後まで通った物だけを genpon と呼ぶ(途中で落ちた写しを次の up が使わないように)
restore_data() { # restore_data [dump] [check]: check のとき、入れ替える前に行の数を今の genpon と比べる
  local dump=${1:-$(default_dump)}
  [[ -r $dump ]] || die "dump を読めません: $dump"
  ensure_pod
  ensure_pg
  pg -d postgres -c 'drop database if exists genpon_new with (force)' -c 'create database genpon_new'
  podman cp "$dump" kenshoba-pg:/tmp/genpon.dump
  junban karui -n "検証場:写しを戻す" -t 20 \
    podman exec kenshoba-pg pg_restore -U postgres -d genpon_new -j 3 --no-owner --no-privileges /tmp/genpon.dump || {
    pg -d postgres -c 'drop database if exists genpon_new with (force)'
    die "写しを戻せませんでした(前の写しのまま)"
  }
  podman exec kenshoba-pg rm -f /tmp/genpon.dump
  ensure_secrets
  # shellcheck disable=SC1091
  . "$K/himitsu.env"
  {
    printf "\\\\set admin_password '%s'\n\\\\set due_password '%s'\n" "$ADMIN_PASSWORD" "$DUE_PASSWORD"
    cat "$K/bin/sanitize.sql"
  } | pg -d genpon_new -f - || {
    pg -d postgres -c 'drop database genpon_new with (force)'
    die "秘密の値を替えられなかったので、この写しは消しました"
  }
  if [[ ${2:-} == check ]] && ! check_counts; then
    pg -d postgres -c 'drop database genpon_new with (force)'
    die "新しい写しは主な表の行が少ない(今の7割より少ないか0)ので、入れ替えません"
  fi
  pg -d genpon_new -c analyze
  pg -d postgres -c 'drop database if exists genpon with (force)' -c 'alter database genpon_new rename to genpon'
  [[ $dump != "$DUMP_DIR/latest.dump" ]] || dump_sig "$dump" >"$DUMP_DIR/loaded"
}

cmd_data() {
  take_lock
  restore_data "$@"
  lap "写しを戻した"
}

# ---- up ----
write_env_files() {
  local migration_url app_url
  # shellcheck disable=SC1091
  . "$K/himitsu.env"
  migration_url="postgresql://raspi_migrator:${MIGRATION_PASSWORD}@127.0.0.1:5432/borrow_return"
  app_url="postgresql://raspi_app:${APP_PASSWORD}@127.0.0.1:5432/borrow_return"
  (
    umask 077
    echo "DATABASE_URL=$migration_url" >"$K/migrate.env"
    cat >"$K/api.env" <<EOF
NODE_ENV=production
DATABASE_URL=$app_url
JWT_ACCESS_SECRET=$JWT_ACCESS_SECRET
JWT_REFRESH_SECRET=$JWT_REFRESH_SECRET
PORT=8080
HOST=0.0.0.0
CAMERA_TYPE=mock
FILE_STORAGE_ROOT=/app/storage
PHOTO_STORAGE_DIR=/app/storage
PDF_STORAGE_DIR=/app/storage
CSV_DASHBOARD_STORAGE_DIR=/app/storage
SIGNAGE_RENDER_DIR=/app/storage/signage-rendered
ALERTS_DIR=/app/alerts
POWER_ACTIONS_DIR=/app/power-actions
BACKUP_STORAGE_DIR=/opt/backups
PI5_SCHEDULER_LEADER_ENABLED=1
PI5_SCHEDULER_LEASE_FILE=/app/alerts/.pi5-scheduler-leader
BACKUP_CONFIG_PATH=/app/config/backup.json
TZ=Asia/Tokyo
ADMIN_MFA_REQUIRED=false
SESSAKU_PIECES_CREATE_ENABLED=true
ACTUAL_HOURS_SHARED_FALLBACK_ENABLED=true
KIOSK_MANUAL_ORDER_DEVICE_SCOPE_V2_ENABLED=true
KIOSK_PRODUCTION_SCHEDULE_ORDER_SPLIT_ENABLED=false
PART_MEASUREMENT_DRAWING_DIMENSION_MAP_ENABLED=true
WEBRTC_ENABLED=true
ALERTS_DISPATCHER_ENABLED=false
NODE_OPTIONS=--max-old-space-size=2048
EOF
    if [[ -s $PROD_SETTINGS ]] && valid_settings; then # 本番の値で上書き(同じ名前は本番が勝つ)
      awk -F= 'NR==FNR{skip[$1]=1;next} !($1 in skip)' "$PROD_SETTINGS" "$K/api.env" >"$K/api.env.new"
      cat "$PROD_SETTINGS" >>"$K/api.env.new"
      mv "$K/api.env.new" "$K/api.env"
    fi
    settings_hash >"$K/api-settings.hash" # api.env を作った時点の値。state.json にはこれを書く(follow-check が途中で設定を書き換えても、ずれない)
  )
}

prepare_database() { # borrow_return を写し(genpon)から作り直し、役割と migration をそろえる
  local sha=$1 keep=$2
  if [[ $keep == 1 ]] && pg -d borrow_return -Atc 'select 1 from "ClientDevice" limit 1' >/dev/null 2>&1; then
    echo "[kenshoba] 今の DB を残します(--keep-data)"
  else
    [[ -n $(pg -d postgres -Atc "select 1 from pg_database where datname='genpon'") ]] || restore_data
    pg -d postgres -c 'drop database if exists borrow_return with (force)' \
      -c 'create database borrow_return template genpon strategy file_copy'
  fi
  # shellcheck disable=SC1091
  . "$K/himitsu.env"
  {
    printf "\\\\set migration_password '%s'\n\\\\set app_password '%s'\n" "$MIGRATION_PASSWORD" "$APP_PASSWORD"
    git -C "$K/repo.git" show "$sha:scripts/deploy/postgres-role-bootstrap.sql"
  } | pg -d borrow_return -f - >/dev/null
  podman run --rm --pod $POD --name kenshoba-migrate --read-only --tmpfs /tmp:rw,nosuid,nodev,mode=1777,size=256m \
    --memory 1g --env-file "$K/migrate.env" --entrypoint sh "localhost/kenshoba-api:$sha" \
    -lc 'exec ./node_modules/.bin/prisma migrate deploy' >"$K/log/migrate.log" 2>&1 || { tail -30 "$K/log/migrate.log"; die "migration に失敗しました"; }
  # 変更の記録は本番の取引番号を持つ。写しの番号はずっと小さいので、残すと API が「何が変わったか分からない」と見て、製番ボードの控えを一度も使わない。
  # API は止めてあるので、どの作り方(作り直し・--keep-data・新しい写し)でもここで空にしてよい
  pg -d borrow_return -c 'truncate "ProductionSchedulePlanningSourceChange", "ProductionSchedulePlanningSourceCleanup"' >/dev/null
}

prepare_storage() { # /app/storage の元(overlay の下側)。API は箱の中の uid 1000 で書く
  podman unshare sh -c 'cd "$1" && shift && mkdir -p "$@" && chown -R 1000:1000 .' _ "$STORAGE" "${STORAGE_DIRS[@]}"
}

# API のメモリの使える量(NODE_OPTIONS)は本番の Pi5(8GB、上限 2240MB)に合わせる。落ちたら本番と同じく始め直す
start_boxes() {
  local sha=$1
  podman run -d --pod $POD "${LOG_OPTS[@]}" --name kenshoba-api --read-only --cap-drop ALL --security-opt no-new-privileges --init \
    --restart always --memory 3g --memory-swap 3g --cpus 4 --env-file "$K/api.env" \
    --tmpfs /tmp:rw,nosuid,nodev,mode=1777,size=1g \
    --tmpfs /app/alerts:rw,nosuid,nodev,mode=1777,size=64m --tmpfs /app/power-actions:rw,nosuid,nodev,mode=1777,size=64m \
    --tmpfs /app/config:rw,nosuid,nodev,mode=1777,size=64m --tmpfs /opt/backups:rw,nosuid,nodev,mode=1777,size=256m \
    -v "$STORAGE:/app/storage:O" "localhost/kenshoba-api:$sha" >/dev/null
  podman run -d --pod $POD "${LOG_OPTS[@]}" --name kenshoba-web --read-only --cap-drop ALL --security-opt no-new-privileges \
    --memory 256m --memory-swap 256m -e SLOT_API_UPSTREAM=127.0.0.1:8080 \
    --tmpfs /tmp:rw,nosuid,nodev,mode=1777,size=64m \
    --tmpfs /config:rw,nosuid,nodev,mode=1777,size=16m \
    --tmpfs /data:rw,nosuid,nodev,mode=1777,size=64m \
    --tmpfs /var/log/caddy:rw,nosuid,nodev,mode=1777,size=64m \
    "localhost/kenshoba-web:$sha" >/dev/null
}

wait_health() {
  for _ in $(seq 1 90); do
    pod_fetch /api/system/health >/dev/null 2>&1 && return
    sleep 2
  done
  podman logs --tail 30 kenshoba-api >&2 || true
  exit 1
}

start_terminals() {
  rm -f "$K/sock/web.sock" # メモリの記録(memory-*.jsonl)は残す。端末役が始まりの印を書き足すので、立て直しをまたいで比べられる
  podman run -d --pod $POD "${LOG_OPTS[@]}" --name kenshoba-terminals --init --memory 2g --memory-swap 2g --cpus 2 \
    --oom-score-adj 500 -v "$K/bin:/pw/k:ro" -v "$K/log:/out" -v "$K/sock:/sock" \
    -e OUT_DIR=/out -w /pw/k "$BROWSER_IMAGE" node terminals.mjs >/dev/null
}

cmd_up() {
  local sha=${1:-} name=${2:-} keep=0 mode=manual arg rc=0
  shift 2 || true
  for arg in "$@"; do
    case $arg in
      --keep-data) keep=1 ;;
      --follow) mode=follow FOLLOW=1 ;;
    esac
  done
  [[ $sha =~ ^[0-9a-f]{40}$ ]] || die "使い方: up <40桁のsha> <表示名> [--keep-data] [--follow]"
  take_lock
  if [[ $FOLLOW == 1 ]] && reason=$(busy_reason); then
    echo "[kenshoba] 待ちます: $reason。次の回に任せます"
    exit 0
  fi
  ! podman container exists $IMPORTER 2>/dev/null || die "取り込みを流しているので、立て直しません。先に site.sh import stop を流してください"
  follow_log "始まり $mode ${sha:0:8}"
  trap 'follow_log "終わり $? '"${sha:0:8}"'"' EXIT
  ensure_secrets
  ensure_images "$sha"
  lap "イメージ"
  ensure_pod
  # 入れ替えると記録も消えるので、後から調べられるように前のサーバーの記録を10回分残す
  if podman container exists kenshoba-api; then podman logs kenshoba-api >"$K/log/api-$(date +%Y%m%d-%H%M%S).log" 2>&1 || true; fi
  find "$K/log" -maxdepth 1 -name 'api-*.log' | sort -r | tail -n +11 | xargs -r rm -f
  podman rm -f --ignore -t 10 kenshoba-api kenshoba-web kenshoba-terminals kenshoba-migrate >/dev/null 2>&1 || true
  ensure_pg
  assert_isolated
  write_env_files
  if [[ $FOLLOW == 1 ]] && data_pending; then # 新しい写しが届いている。断られたら前の写しのまま続ける
    if bash "$SELF" _restore "$DUMP_DIR/latest.dump" check; then # 別の bash で流す(if の中だと途中の失敗で止まらないため)
      keep=0
    else
      dump_sig "$DUMP_DIR/latest.dump" >"$DUMP_DIR/rejected"
      echo "[kenshoba] !!!! 新しい写しは使えませんでした。前の写しのまま動かします(次の新しい写しが届くまで試しません)" >&2
      rc=4
    fi
  fi
  prepare_database "$sha" "$keep"
  lap "DB(作り直し・役割・migration)"
  prepare_storage
  start_boxes "$sha"
  wait_health
  start_terminals
  lap "API・画面・端末役の起動"
  python3 - "$sha" "$name" "$mode" "$(cat "$K/api-settings.hash")" "$(data_date)" >"$K/state.json" <<'PY'
import datetime, json, sys
sha, name, mode, shash, ddate = sys.argv[1:]
print(json.dumps({"sha": sha, "name": name, "mode": mode, "settingsHash": shash, "dataDate": ddate,
                  "startedAt": datetime.datetime.now().astimezone().isoformat(timespec="seconds")}, ensure_ascii=False))
PY
  rm -f "$K/wait-since"
  prune_images "$sha"
  echo "[kenshoba] 立ち上がりました: $name ($sha)"
  [[ $mode == follow ]] || echo "[kenshoba] 手で載せた版です。2時間は本番への追いつきが待ちます。使い終わったら site.sh release"
  return "$rc"
}

cmd_down() {
  take_lock
  local c
  for c in $(podman ps -aq --filter name='^kenshoba-run-'); do podman rm -f "$c" >/dev/null 2>&1 || true; done
  podman pod rm -f $POD >/dev/null 2>&1 || true
  rm -f "$K/state.json"
  echo "[kenshoba] 箱と pod を消しました(volume・イメージ・写しは残してあります)"
}

# ---- 見る ----
cmd_status() {
  local bad=0 res
  [[ $(podman inspect -f '{{.State.Running}}' kenshoba-api 2>/dev/null || echo false) == true ]] || die "API の箱が動いていません"
  [[ -f $K/state.json ]] && echo "$(<"$K/state.json")" || echo "state.json なし(立っていません)"
  python3 - "$K/state.json" "$K/prod-read.json" "$(data_date)" <<'PY'
import json, sys
def load(p):
    try:
        return json.load(open(p))
    except Exception:
        return {}
s, r = load(sys.argv[1]), load(sys.argv[2])
if r:
    print("本番の版: %s(%s に読んだ)" % (r["sha"][:7], r["readAt"]))
    print("検証場は本番と同じ版か: " + ("同じ(%s)" % s.get("mode", "manual") if s.get("sha") == r["sha"] else "違う(検証場 %s)" % s.get("sha", "-")[:7]))
else:
    print("本番の版: まだ読んでいません(site.sh follow)")
print("写しのデータの日付: " + sys.argv[3])
PY
  [[ $(dump_sig "$DUMP_DIR/latest.dump") != "$(cat "$DUMP_DIR/rejected" 2>/dev/null || echo -)" ]] || echo "!!!! 最新の写しは使えませんでした。前の写しで動いています"
  podman ps -a --filter name='^kenshoba' --format '{{.Names}}  {{.Status}}'
  echo "サーバーが落ちて始め直した回数: $(podman inspect -f '{{.RestartCount}}' kenshoba-api)"
  podman stats --no-stream --format '{{.Name}}  {{.MemUsage}}' kenshoba-pg kenshoba-api kenshoba-web kenshoba-terminals 2>/dev/null || true
  echo "health: $(pod_fetch /api/system/health 2>&1 | head -c 200 || echo 'NG')"
  podman exec kenshoba-terminals curl -s http://127.0.0.1:4500/status || echo '端末役に問い合わせできません'
  echo
  res=$(podman exec kenshoba-api node -e '
const net = require("net");
const web = (u) => fetch(u, { signal: AbortSignal.timeout(4000) }).then(() => true, () => false);
const tcp = (h, p) => new Promise((ok) => {
  const s = net.connect({ host: h, port: p, timeout: 4000 });
  s.on("connect", () => { s.destroy(); ok(true); });
  s.on("error", () => ok(false));
  s.on("timeout", () => { s.destroy(); ok(false); });
});
(async () => {
  const r = { "https://1.1.1.1": await web("https://1.1.1.1"), "https://www.google.com": await web("https://www.google.com"), "1.1.1.1:53": await tcp("1.1.1.1", 53) };
  console.log(JSON.stringify(r));
  process.exit(Object.values(r).some(Boolean) ? 1 : 0);
})();') || bad=1
  if ((bad)); then
    echo "!!!!!! NG: 囲いの中から外へつながりました $res !!!!!!"
    exit 1
  fi
  echo "囲いの確認: 外へつながらない(成功=true の接続が無い) $res"
}

# view の案内。端末役が今開いている URL から、Mac で開く URL を作る(ホスト名を変えて、別々の枠になるようにする)
cmd_view_info() {
  # shellcheck disable=SC1091
  . "$K/himitsu.env"
  podman exec kenshoba-terminals curl -s http://127.0.0.1:4500/status | python3 -c '
import json, sys
for host, t in zip(("127.0.0.1", "localhost"), json.load(sys.stdin)):
    print("  %s: http://%s:4480/%s" % (t["name"], host, t["url"].split("/", 3)[3]))'
  echo "  管理画面: admin / $ADMIN_PASSWORD  納期の管理: $DUE_PASSWORD(検証場だけの値)"
  echo "止めるときは Ctrl-C"
}

# メモリの記録(5分ごと)と、取り込みの記録(import.jsonl)を読む共通の部品。列: 時刻・端末・JS・DOM・プロセス・その5分の取り込み回数と足された行
MEMORY_PY='
import datetime, glob, json, os
def when(s):
    d = datetime.datetime.fromisoformat(s.replace("Z", "+00:00"))
    return d if d.tzinfo else d.astimezone()
def load(log):
    cycles = []
    try:
        cycles = [(when(r["t"]), r.get("rowsAdded", 0)) for r in (json.loads(l) for l in open(log + "/import.jsonl") if l.strip()) if r.get("event") == "cycle"]
    except OSError:
        pass
    out = {}
    for path in sorted(glob.glob(log + "/memory-*.jsonl")):
        rows, gen = [], 0
        for l in open(path):
            if not l.strip():
                continue
            r = json.loads(l)
            if r.get("event") == "start":
                gen += 1  # 立て直しの印。全部の行を返し、memory の表示だけが最後の立て直しからに絞る
            elif "jsHeapMb" in r:
                r["at"], r["gen"] = when(r["t"]), gen
                prev = rows[-1]["at"] if rows and rows[-1]["gen"] == gen else r["at"] - datetime.timedelta(minutes=5)
                hit = [a for t, a in cycles if prev < t <= r["at"]]
                r["imports"], r["changed"] = len(hit), sum(hit)
                rows.append(r)
        if rows:
            out[rows[0]["name"]] = rows
    return out, cycles
'
cmd_memory() {
  python3 -c "$MEMORY_PY
out, _ = load('$K/log')
for name, rows in out.items():
    rows = [r for r in rows if r['gen'] == rows[-1]['gen']]  # 最後の立て直しから
    if len(rows) > 40:
        step = (len(rows) - 1) / 39
        rows = [rows[round(i * step)] for i in range(40)]
    print(name)
    print('  時刻(JST)         JS(MB)  DOM数    プロセス(MB)  取込(回) 変更行')
    for r in rows:
        print('  %-16s %7.1f %8d %8d %8s %8s' % (r['at'].astimezone().strftime('%Y-%m-%dT%H:%M'), r['jsHeapMb'], r['domNodes'], r['rssMb'], r['imports'] or '', r['changed'] or ''))
"
}

# 2つの時間帯(取り込みなし・あり)のメモリを、端末ごとに並べる。時刻は PC の時刻(JST)で 2026-12-28T10:30 の形。始まりから10分以内は、開いた直後なので使わない
cmd_memory_compare() {
  [[ $# == 4 ]] || die "使い方: memory-compare <始まり1> <終わり1> <始まり2> <終わり2>(例 2026-12-28T10:30)"
  python3 -c "$MEMORY_PY
import sys
out, cycles = load('$K/log')
wins = [(when(sys.argv[1]), when(sys.argv[2])), (when(sys.argv[3]), when(sys.argv[4]))]
if not out:
    print('メモリの記録がありません')
for name, rows in out.items():
    print(name)
    print('  時間帯  記録数 取込  変更行   JS(MB) 始め→終わり(増え, MB/時)    プロセス(MB) 始め→終わり(増え, MB/時)   DOM数 始め→終わり')
    for i, (s, e) in enumerate(wins, 1):
        inside = [r for r in rows if s <= r['at'] <= e]
        use = [r for r in inside if r['at'] >= s + datetime.timedelta(minutes=10)]
        hit = [a for t, a in cycles if s <= t <= e]
        if len(use) < 2:
            print('  %-6d 数字なし(10分より後の記録が%d個。2個要る)  取込 %d' % (i, len(use), len(hit)))
            continue
        a, b = use[0], use[-1]
        h = (b['at'] - a['at']).total_seconds() / 3600
        f = lambda k: '%7.1f→%-7.1f (%+6.1f, %+7.1f)' % (a[k], b[k], b[k] - a[k], (b[k] - a[k]) / h)
        print('  %-6d %6d %4d %7d   %s   %s   %d→%d' % (i, len(use), len(hit), sum(hit), f('jsHeapMb'), f('rssMb'), a['domNodes'], b['domNodes']))
" "$@"
}

# ---- 取り込みを流す ----
# 本番と同じ取り込み口へ、写しの行から作った CSV を送る。箱(IMPORTER)があるあいだ、up と follow は立て直さない
cmd_import() {
  local act=${1:-} arg site
  [[ $# -gt 0 ]] && shift
  case $act in
    stop)
      podman container exists $IMPORTER || { echo "[kenshoba] 取り込みは動いていません"; return; }
      podman stop -t 30 $IMPORTER >/dev/null 2>&1 || true
      podman rm -f $IMPORTER >/dev/null
      echo "[kenshoba] 取り込みを止めました(記録は $K/log/import.jsonl)"
      return
      ;;
    start | once) ;;
    *) die "使い方: import start|once [--every 分] [--changed 行] [--kinds schedule,status,supplement,purchase] | import stop" ;;
  esac
  for arg in "$@"; do [[ $arg == --* || $arg =~ ^[0-9a-z,]+$ ]] || die "引数が読めません: $arg"; done
  take_lock
  podman pod exists $POD && [[ -f $K/state.json ]] || die "検証場が立っていません(site.sh up)"
  ! podman container exists $IMPORTER || die "取り込みがすでに動いています(止めるのは site.sh import stop)"
  ensure_secrets
  # shellcheck disable=SC1091
  . "$K/himitsu.env"
  (umask 077; echo "ADMIN_PASSWORD=$ADMIN_PASSWORD" >"$K/import.env")
  mkdir -p "$K/import"
  site=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["startedAt"])' "$K/state.json")
  local run=(podman run --pod "$POD" "${LOG_OPTS[@]}" --name "$IMPORTER" --init --memory 1g --memory-swap 1g --cpus 1 --env-file "$K/import.env"
    -e "SITE_ID=$site" -e OUT_DIR=/out -e NODE_OPTIONS=--max-old-space-size=700 -v "$K/bin:/pw/k:ro" -v "$K/log:/out" -v "$K/import:/state" -w /pw/k "$BROWSER_IMAGE")
  if [[ $act == once ]]; then
    "${run[@]:0:2}" --rm "${run[@]:2}" node importer.mjs once "$@"
  else
    "${run[@]:0:2}" -d "${run[@]:2}" node importer.mjs loop "$@" >/dev/null
    sleep 5
    if [[ $(podman inspect -f '{{.State.Running}}' $IMPORTER 2>/dev/null) != true ]]; then # 起動直後に落ちた箱は残さない
      podman logs --tail 10 $IMPORTER >&2 2>&1 || true
      podman rm -f $IMPORTER >/dev/null 2>&1 || true
      die "取り込みが起動直後に止まりました(記録の終わりを上に出しました)"
    fi
    echo "[kenshoba] 取り込みを始めました。止めるのは site.sh import stop。記録: $K/log/import.jsonl"
  fi
}

cmd_run() {
  local script pace='' base stamp out rc=0
  [[ ${1:-} != --pace=* ]] || { pace=${1#--pace=}; shift; } # 端末役に掛ける速さの名前(中身は pace.json。台本の側で読む)
  [[ $pace =~ ^[a-z0-9_-]*$ ]] || die "--pace の名前が正しくありません"
  script=${1:-}
  [[ -n $script && -f $K/bin/$script ]] || die "台本が見つかりません: $script"
  shift
  take_lock
  podman pod exists $POD && [[ -f $K/state.json ]] || die "検証場が立っていません(site.sh up)"
  base=$(basename "$script" .mjs)
  stamp=$(date +%Y%m%d-%H%M%S)
  out=$K/log/run-$base-$stamp
  mkdir -p "$out" "$K/profiles" # profiles: 端末役のブラウザのフォルダの置き場所(up をまたいで残す。控えが次の版でも読めるかを見る台本が使う)
  cp -r "$K/bin" "$out/bin" # 流している間に別の命令(10分おきの follow など)が bin を入れ替えても、変わらないように
  junban karui -n "検証場:$base" -t 20 \
    podman run --rm --pod $POD --name "kenshoba-run-$base-$stamp" --init --memory 5g --memory-swap 5g \
    -v "$out/bin:/pw/k:ro" -v "$out:/out" -v "$K/profiles:/profiles" -e OUT_DIR=/out ${pace:+-e "PACE=$pace"} -w /pw/k "$BROWSER_IMAGE" node "$script" "$@" || rc=$?
  [[ ! -f $K/state.json ]] || state_merge lastRunAt "$(date -Iseconds)"
  echo "[kenshoba] 記録: $out (終了 $rc)"
  exit "$rc"
}

# ---- 本番に追いつく(Mac の site.sh follow / refresh-data が呼ぶ) ----
cmd_release() { # 使い終わった印。次の follow がすぐ追いつく
  take_lock
  [[ -f $K/state.json ]] || die "検証場は立っていません"
  state_merge released true
  echo "[kenshoba] 使い終わりの印を付けました。次の follow が本番の版に立て直します"
}

# 本番の設定(標準入力の JSON)を prod-settings.env に置き、何を・どうするかを1行で出す: GO version|data|settings / SAME / WAIT 理由
cmd_follow_check() {
  local prod=${1:-} want kind='' reason json
  [[ $prod =~ ^[0-9a-f]{40}$ ]] || die "使い方: follow-check <40桁のsha>(標準入力に設定の JSON)"
  json=$(cat)
  SETTINGS_JSON=$json python3 - "$PROD_SETTINGS" "$K/prod-read.json" "$prod" "$SETTING_PREFIX" "$SETTING_SECRET" "$SETTING_VALUE" <<'PY' || die "本番の設定を読めませんでした(形が違います)"
import datetime, json, os, re, sys
path, readf, sha, pre, sec, val = sys.argv[1:]
vals = json.loads(os.environ["SETTINGS_JSON"])["values"]
lines = []
for k in sorted(vals):  # 箱の中で絞ってあるが、こちらでももう一度絞る
    if re.fullmatch("(%s)[A-Z0-9_]*" % pre, k) and not re.search(sec, k) and re.fullmatch(val, str(vals[k])):
        lines.append("%s=%s\n" % (k, vals[k]))
os.umask(0o077)
open(path + ".new", "w").write("".join(lines))
os.replace(path + ".new", path)
json.dump({"sha": sha, "readAt": datetime.datetime.now().astimezone().isoformat(timespec="seconds")}, open(readf, "w"))
PY
  eval "$(state_vars)"
  want=$(settings_hash)
  if [[ $S_SHA != "$prod" ]]; then kind=version
  elif data_pending; then kind=data
  elif [[ $S_HASH != "$want" ]]; then kind=settings
  fi
  [[ -n $kind ]] || { echo SAME; return; }
  if ! (flock -n 8) 8>"$K/lock"; then echo "WAIT 別の操作(試しの実行や立ち上げ)が動いています"; return; fi
  if reason=$(busy_reason); then echo "WAIT $reason"; return; fi
  echo "GO $kind"
}

# 新しい写しが届いたあと、今の版のまま入れ替える。使われていれば、次の follow に任せる
cmd_refresh_apply() {
  FOLLOW=1
  eval "$(state_vars)"
  [[ -n $S_SHA ]] || { echo "[kenshoba] 検証場は立っていません。写しは次の立ち上げで使います"; return; }
  cmd_up "$S_SHA" "$S_NAME" --follow
}

# 写しの受け取り。~/kenshoba/dump/new.dump.part に書き、全部読めたときだけ latest.dump にする。前の1つを previous.dump に残す
dump_lock() { mkdir -p "$DUMP_DIR"; exec 8>"$DUMP_DIR/lock"; flock -n 8 || die "別の写しの受け取りが動いています"; }
cmd_dump_recv() { dump_lock; cat >"$DUMP_DIR/new.dump.part"; }
cmd_dump_abort() { (flock -n 8 && rm -f "$DUMP_DIR/new.dump.part") 8>"$DUMP_DIR/lock" || true; }
cmd_dump_commit() {
  local part=$DUMP_DIR/new.dump.part
  dump_lock
  [[ -s $part ]] || die "受け取った写しが空です"
  podman exec kenshoba-pg true 2>/dev/null || { ensure_pod; ensure_pg; }
  # 目次だけでなく全部を読む(切れた写しは目次だけなら通ってしまう)
  if ! junban karui -n "検証場:写しの確かめ" -t 20 sh -c 'podman exec -i kenshoba-pg pg_restore -f /dev/null <"$1"' _ "$part"; then
    rm -f "$part"
    die "受け取った写しを最後まで読めませんでした(途中で切れた可能性)。捨てました"
  fi
  rm -f "$DUMP_DIR/previous.dump"
  [[ ! -f $DUMP_DIR/latest.dump ]] || mv "$DUMP_DIR/latest.dump" "$DUMP_DIR/previous.dump"
  mv "$part" "$DUMP_DIR/latest.dump"
  echo "[kenshoba] 新しい写しを置きました($(du -h "$DUMP_DIR/latest.dump" | cut -f1))"
}
# 検査図面の画像(標準入力は tar)。一時のフォルダ(~/kenshoba/moto の中)へ展開し、tar が最後まで正しく終わったときだけ残す。
# 送る側の失敗は tar からは見えないので、置くのは Mac が両方の成功を確かめて呼ぶ _storage-commit だけ。失敗したら _storage-abort で消す。持ち主は prepare_storage に合わせる
DRAW_TMP=$K/moto/draw-recv.tmp
draw_guard() { [[ -n $K && $DRAW_TMP == "$K/moto/draw-recv.tmp" ]] || die "一時のフォルダの名前が正しくありません"; }
cmd_storage_abort() { draw_guard; podman unshare rm -rf "$DRAW_TMP"; }
cmd_storage_recv() {
  cmd_storage_abort # 前回の残りを消す
  podman unshare sh -c 'mkdir -p "$1" && cd "$1" && tar -x --no-same-owner -f - && chown -R 1000:1000 .' _ "$DRAW_TMP" || { cmd_storage_abort; return 1; }
}
cmd_storage_commit() {
  draw_guard
  [[ -d $DRAW_TMP ]] || die "届いた画像がありません"
  podman unshare sh -c 'mkdir -p "$2" && cp -al --update=none "$1"/. "$2"/ && rm -rf "$1"' _ "$DRAW_TMP" "$STORAGE" || { cmd_storage_abort; return 1; }
}

main() {
  local sub=${1:-}
  [[ $# -gt 0 ]] && shift
  mkdir -p "$K/log" "$K/sock"
  case $sub in
    up) cmd_up "$@" ;;
    down) cmd_down ;;
    status) cmd_status ;;
    memory) cmd_memory ;;
    memory-compare) cmd_memory_compare "$@" ;;
    import) cmd_import "$@" ;;
    data) cmd_data "$@" ;;
    run) cmd_run "$@" ;;
    release) cmd_release ;;
    follow-check) cmd_follow_check "$@" ;;
    refresh-apply) cmd_refresh_apply ;;
    _restore) restore_data "$@" ;;
    _dump-recv) cmd_dump_recv ;;
    _dump-commit) cmd_dump_commit ;;
    _dump-abort) cmd_dump_abort ;;
    _storage-recv) cmd_storage_recv ;;
    _storage-commit) cmd_storage_commit ;;
    _storage-abort) cmd_storage_abort ;;
    _view) cmd_view_info ;;
    _build) build_images "$@" ;;
    *) die "使い方: remote.sh up|down|status|memory|memory-compare|import|data|run" ;;
  esac
}
main "$@"
exit
