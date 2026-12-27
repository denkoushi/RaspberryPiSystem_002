#!/usr/bin/env bash
# 検証場の PC 側(site.sh が ssh で呼ぶ)。使い方:
#   remote.sh up <sha> <表示名> [--keep-data] | down | status | memory | data [dump のパス] | run <台本.mjs> [引数…]
# 守っていること: 箱は pod kenshoba(--network none)の中だけ。触るのは ~/kenshoba と、名前が kenshoba で始まる箱・volume・イメージだけ。
# 重い仕事は junban(順番待ち)を通す。up/down/data/run は lock を取り、取れなければ待たずに終わる(run 同士も端末役の口と DB がぶつかる)。
set -euo pipefail

K=$HOME/kenshoba
SELF=$K/bin/remote.sh
POD=kenshoba
STORAGE=$K/moto/storage
DEFAULT_DUMP=$HOME/keisoku/dump/bench_sdc_page_m.dump
BROWSER_IMAGE=localhost/kenshoba-browser:2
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
lap() { echo "[kenshoba] $1 $((SECONDS - LAST))秒"; LAST=$SECONDS; }
take_lock() {
  mkdir -p "$K/log" "$K/sock"
  exec 9>"$K/lock"
  flock -n 9 || die "別の操作(試しの実行や立ち上げ)が動いています。終わってからやり直してください"
}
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

# 写しを戻し、秘密を検証用の値へ替える。最後まで通った物だけを genpon と呼ぶ(途中で落ちた写しを次の up が使わないように)
restore_data() {
  local dump=${1:-$DEFAULT_DUMP}
  [[ -r $dump ]] || die "dump を読めません: $dump"
  ensure_pod
  ensure_pg
  pg -d postgres -c 'drop database if exists genpon_new with (force)' -c 'create database genpon_new'
  podman cp "$dump" kenshoba-pg:/tmp/genpon.dump
  junban karui -n "検証場:写しを戻す" -t 20 \
    podman exec kenshoba-pg pg_restore -U postgres -d genpon_new -j 3 --no-owner --no-privileges /tmp/genpon.dump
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
  pg -d genpon_new -c analyze
  pg -d postgres -c 'drop database if exists genpon with (force)' -c 'alter database genpon_new rename to genpon'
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
}

prepare_storage() { # /app/storage の元(overlay の下側)。API は箱の中の uid 1000 で書く
  podman unshare sh -c 'cd "$1" && shift && mkdir -p "$@" && chown -R 1000:1000 .' _ "$STORAGE" "${STORAGE_DIRS[@]}"
}

# API のメモリの使える量(NODE_OPTIONS)は本番の Pi5(8GB、上限 2240MB)に合わせる。落ちたら本番と同じく始め直す
start_boxes() {
  local sha=$1
  podman run -d --pod $POD "${LOG_OPTS[@]}" --name kenshoba-api --read-only --cap-drop ALL --security-opt no-new-privileges --init \
    --restart always --memory 3g --memory-swap 3g --cpus 2 --env-file "$K/api.env" \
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
  rm -f "$K/log/memory-"*.jsonl "$K/sock/web.sock"
  podman run -d --pod $POD "${LOG_OPTS[@]}" --name kenshoba-terminals --init --memory 2g --memory-swap 2g --cpus 2 \
    --oom-score-adj 500 -v "$K/bin:/pw/k:ro" -v "$K/log:/out" -v "$K/sock:/sock" \
    -e OUT_DIR=/out -w /pw/k "$BROWSER_IMAGE" node terminals.mjs >/dev/null
}

cmd_up() {
  local sha=${1:-} name=${2:-} keep=0
  [[ ${3:-} == --keep-data ]] && keep=1
  [[ $sha =~ ^[0-9a-f]{40}$ ]] || die "使い方: up <40桁のsha> <表示名> [--keep-data]"
  take_lock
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
  prepare_database "$sha" "$keep"
  lap "DB(作り直し・役割・migration)"
  prepare_storage
  start_boxes "$sha"
  wait_health
  start_terminals
  lap "API・画面・端末役の起動"
  python3 - "$sha" "$name" >"$K/state.json" <<'PY'
import datetime, json, sys
print(json.dumps({"sha": sys.argv[1], "name": sys.argv[2], "startedAt": datetime.datetime.now().astimezone().isoformat(timespec="seconds")}, ensure_ascii=False))
PY
  prune_images "$sha"
  echo "[kenshoba] 立ち上がりました: $name ($sha)"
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
  [[ -f $K/state.json ]] && cat "$K/state.json" || echo "state.json なし(立っていません)"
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

cmd_memory() {
  python3 - "$K/log" <<'PY'
import glob, json, sys
for path in sorted(glob.glob(sys.argv[1] + "/memory-*.jsonl")):
    rows = [r for r in (json.loads(l) for l in open(path) if l.strip()) if "jsHeapMb" in r]
    if not rows:
        continue
    if len(rows) > 40:
        step = (len(rows) - 1) / 39
        rows = [rows[round(i * step)] for i in range(40)]
    print(rows[0]["name"])
    print("  時刻                      JS(MB)  DOM数    プロセス(MB)")
    for r in rows:
        print("  %-24s %7.1f %8d %8d" % (r["t"], r["jsHeapMb"], r["domNodes"], r["rssMb"]))
PY
}

cmd_run() {
  local script=${1:-} base stamp out rc=0
  [[ -n $script && -f $K/bin/$script ]] || die "台本が見つかりません: $script"
  shift
  take_lock
  podman pod exists $POD && [[ -f $K/state.json ]] || die "検証場が立っていません(site.sh up)"
  base=$(basename "$script" .mjs)
  stamp=$(date +%Y%m%d-%H%M%S)
  out=$K/log/run-$base-$stamp
  mkdir -p "$out"
  junban karui -n "検証場:$base" -t 20 \
    podman run --rm --pod $POD --name "kenshoba-run-$base-$stamp" --init --memory 5g --memory-swap 5g \
    -v "$K/bin:/pw/k:ro" -v "$out:/out" -e OUT_DIR=/out -w /pw/k "$BROWSER_IMAGE" node "$script" "$@" || rc=$?
  echo "[kenshoba] 記録: $out (終了 $rc)"
  exit "$rc"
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
    data) cmd_data "$@" ;;
    run) cmd_run "$@" ;;
    _view) cmd_view_info ;;
    _build) build_images "$@" ;;
    *) die "使い方: remote.sh up|down|status|memory|data|run" ;;
  esac
}
main "$@"
exit
