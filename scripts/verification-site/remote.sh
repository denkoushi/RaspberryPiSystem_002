#!/usr/bin/env bash
# 検証場の PC 側(site.sh が ssh で呼ぶ)。使い方:
#   remote.sh [--site N] up <sha> <表示名> [--keep-data] [--follow] | down | status | memory | memory-compare <始まり1> <終わり1> <始まり2> <終わり2>
#   | import start|once [--every 分] [--changed 行] [--kinds 種類,…] | import stop | data [dump のパス] | run [--pace=名前] <台本.mjs> [引数…]
#   | sites | release | follow-check <本番の sha>(標準入力に本番の設定の JSON) | refresh-apply | _dump-recv | _dump-commit | _dump-abort | _storage-recv | _storage-commit | _storage-abort | _refresh-status | _coverage-log
# 守っていること: 箱は pod kenshoba(--network none)の中だけ。触るのは ~/kenshoba と、名前が kenshoba で始まる箱・volume・イメージだけ。
# --site N(1〜20。無ければ 1)で同じ検証場を並べて立てる。1 は今までと同じ名前と置き場所。2 以上は pod・箱・volume が kenshobaN で始まり、
# 状態・記録・sock・lock・api.env などは ~/kenshoba/sites/N/ に置く。イメージ・組み立ての箱・repo.git・bin・写し・図面の元・設定・秘密は全番号で共有する。
# follow-check・refresh-apply・import・写しと図面の受け取りは 1 だけ。
# 重い仕事は junban(順番待ち)を通す。up/down/data/run は lock を取り、取れなければ待たずに終わる(run 同士も端末役の口と DB がぶつかる)。
set -euo pipefail

SITE=1
if [[ ${1:-} == --site ]]; then
  SITE=${2:-}
  shift 2 || true
fi
MAX_SITE=20
[[ $SITE =~ ^[1-9][0-9]?$ ]] && ((SITE <= MAX_SITE)) || { echo "[kenshoba] --site は 1〜$MAX_SITE です" >&2; exit 1; }
K=$HOME/kenshoba
site_vars() { # 番号の名前の頭 P・置き場所 SK・写しの印 LOADED を決める。1 は今までの名前と置き場所のまま。2 以上は名前の頭が kenshobaN(次の文字は - か終わり)で、置き場所は sites/N
  if [[ $1 == 1 ]]; then
    P=kenshoba SK=$K LOADED=$K/dump/loaded
  else
    P=kenshoba$1 SK=$K/sites/$1 LOADED=$K/sites/$1/dump-loaded
  fi
}
site_vars "$SITE"
BIN=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd) # 台本の置き場所。番号ごとに分かれる(1 は ~/kenshoba/bin)
SELF=$BIN/remote.sh
POD=$P
PG_BOX=$P-pg API_BOX=$P-api WEB_BOX=$P-web TERM_BOX=$P-terminals MIG_BOX=$P-migrate
STORAGE=$K/moto/storage
DEFAULT_DUMP=$HOME/keisoku/dump/bench_sdc_page_m.dump
DUMP_DIR=$K/dump
PROD_SETTINGS=$K/prod-settings.env # 本番の設定のうち、3機能に関わる true|false|数|* の物だけ。秘密は置かない
# shellcheck source=setting-names.sh
. "$BIN/setting-names.sh" # 設定名の接頭辞、除く語、値の形(site.sh と共通)
FOLLOW=0 # 1 のとき(本番に追いつく動き)は、使われていれば何もせず終わる
BROWSER_IMAGE=localhost/kenshoba-browser:2
IMPORTER=$P-importer # 取り込み役の箱。あるあいだは up と follow が立て直さない
SPEC=5   # 箱の作り方を変えたら上げる(古い pod・DB の箱を作り直す印)。/dev/shm は pod の全部の箱で共有(1536m)で、箱ごとの --shm-size は効かない
LOG_OPTS=(--log-driver k8s-file --log-opt max-size=20m) # 記録は ~ の中に置く
KEEP_CACHE_MB=20000 # イメージ作りの作業データの上限。超えた分は、使っていない物から消える
KEEP_DOWN_DBS=3     # 止めてある番号(2〜20)の DB を残す数。1つ 8〜12GB
[[ $SITE == 1 ]] || LOG_OPTS+=(--cpu-shares 128) # 2 以上は、混んだら 1 とほかの仕事に CPU を譲る
STORAGE_DIRS=(photos voice-eval knowledge-assets procedure-materials procedure-videos assembly-check-sheet-sources
  knowledge-git thumbnails pdfs pdf-pages signage-rendered part-measurement-drawings part-measurement-drawings-derivatives
  work-instruction-thumbnails assembly-procedure-images assembly-procedure-assets work-instruction-assets
  measuring-instrument-genres pallet-machine-illustrations jig-placement csv-dashboards reports pallet-tracking
  hermes-search security-review procedure-meeting-spool .integrity)

# 常駐する箱へ lock の fd(9)が引き継がれると、箱が生きている間 lock が解けない。子には渡さない
podman() { command podman "$@" 9>&- 8>&- 7>&-; }
junban() { command junban "$@" 9>&- 7>&-; }

die() { echo "[kenshoba] $*" >&2; exit 1; }
LAST=$SECONDS
# 立て直しの始まりと終わり。PC で測定をしている人が、重なった時刻を後から見分けるための記録
follow_log() { echo "$(date '+%F %T') $*" >>"$SK/log/tatenaoshi.log"; }
lap() { echo "[kenshoba] $1 $((SECONDS - LAST))秒"; LAST=$SECONDS; }
take_lock() {
  mkdir -p "$SK/log" "$SK/sock"
  exec 9>"$SK/lock"
  if ! flock -n 9; then
    [[ $FOLLOW == 1 ]] && { echo "[kenshoba] 待ちます: 別の操作が動いています。次の回に任せます"; exit 0; }
    die "別の操作(試しの実行や立ち上げ)が動いています。終わってからやり直してください"
  fi
}

# ---- 本番に追いつく ----
state_vars() { # state.json をシェルの変数にする(無ければ空)
  python3 - "$SK/state.json" <<'PY'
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
  python3 - "$SK/state.json" "$1" "$2" <<'PY'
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
    # 待つ間は10分おきに触る。30分以上触られていなければ、前の待ちの残り
    [[ -n $(find "$SK/wait-since" -mmin -30 2>/dev/null) ]] || date +%s >"$SK/wait-since"
    touch "$SK/wait-since"
    if (($(date +%s) - $(cat "$SK/wait-since") < 10800)); then
      echo "PC で秒数を比べる測定が動いている・待っています(${others}件。3時間まで待つ)"
      return 0
    fi
  else
    rm -f "$SK/wait-since"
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
# 今ある写しの状態を refresh-status.json に書く(DGX の検証場が、写しを同期してよいかと古さを見る)。引数は変える項目だけ(committed / drawings=… / attempt=…)
# status は loaded・rejected から毎回作る。写しの取り直しの後に、追いつき(follow)で入ることも断られることもあるため
refresh_status() ( # 取り直しの途中に follow が入れ替えることもあるので、鍵を取ってから読んで書く
  local sig status=ok
  mkdir -p "$DUMP_DIR"
  exec 6>"$DUMP_DIR/status.lock"
  flock 6
  sig=$(dump_sig "$DUMP_DIR/latest.dump")
  if [[ -z $sig ]]; then status=none
  elif data_pending; then status=pending
  elif [[ $sig == "$(cat "$DUMP_DIR/rejected" 2>/dev/null)" ]]; then status=rejected
  fi
  python3 - "$DUMP_DIR" "$sig" "$status" "$@" <<'PY' || echo "[kenshoba] refresh-status.json を書けませんでした" >&2
import datetime, hashlib, json, os, sys
folder, sig, status, *changes = sys.argv[1:]
path = os.path.join(folder, "refresh-status.json")
now = datetime.datetime.now().astimezone().isoformat(timespec="seconds")
try:
    old = json.load(open(path))
except (OSError, ValueError):
    old = {}
new = {"status": status, "signature": sig or None}
keep = ("sha256", "size", "dumpCommittedAt", "drawings")
if sig and old.get("signature") == sig:
    new.update({k: old.get(k) for k in keep})
else:  # 写しが替わった
    new.update(dict.fromkeys(keep))
    if sig:
        with open(os.path.join(folder, "latest.dump"), "rb") as f:
            new["sha256"] = hashlib.file_digest(f, "sha256").hexdigest()
        mtime, new["size"] = map(int, sig.split(":"))
        # 確定した時刻の記録が無い写しは、受け取り終えた時刻(ファイルの更新時刻)で古さを見る
        new["dumpCommittedAt"] = datetime.datetime.fromtimestamp(mtime).astimezone().isoformat(timespec="seconds")
new["lastAttempt"] = old.get("lastAttempt")
for change in changes:
    key, _, value = change.partition("=")
    if key == "committed":
        new["dumpCommittedAt"] = now
    elif key == "drawings":
        new["drawings"] = value
    elif key == "attempt":
        new["lastAttempt"] = {"result": value, "finishedAt": now}
os.umask(0o077)
with open(path + ".new", "w") as f:
    json.dump(new, f, ensure_ascii=False)
os.replace(path + ".new", path)
PY
)
data_pending() { # latest.dump が、まだ genpon に戻されていない(断られた物も除く)
  local sig
  [[ -f $DUMP_DIR/latest.dump ]] || return 1
  sig=$(dump_sig "$DUMP_DIR/latest.dump")
  [[ $sig != "$(cat "$LOADED" 2>/dev/null)" && $sig != "$(cat "$DUMP_DIR/rejected" 2>/dev/null)" ]]
}
default_dump() { [[ -r $DUMP_DIR/latest.dump ]] && echo "$DUMP_DIR/latest.dump" || echo "$DEFAULT_DUMP"; }
data_date() { pg -d genpon -Atc 'select coalesce(to_char(max("createdAt") at time zone '"'UTC'"' at time zone '"'Asia/Tokyo'"', '"'YYYY-MM-DD'"'), '"'なし'"') from "CsvDashboardRow"' 2>/dev/null || echo 不明; }
pg() { podman exec -i $PG_BOX psql -X -q -v ON_ERROR_STOP=1 -U postgres "$@"; }
# API の箱は pod の中(127.0.0.1)にいるので、中の node で pod の中へ問い合わせる
pod_fetch() {
  podman exec $API_BOX node -e \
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
  # BuildKit が自分で行う片付けは、組み立ての後すぐ箱を止めるので当てにできない。止める前に毎回ここで上限まで減らす
  podman exec kenshoba-buildkit buildctl prune --keep-storage $KEEP_CACHE_MB >/dev/null || echo "[kenshoba] 作業データを減らせませんでした(イメージはできています)" >&2
}

images_ready() { podman image exists "localhost/kenshoba-api:$1" && podman image exists "localhost/kenshoba-web:$1"; }

ensure_images() {
  local sha=$1 rc=0 try
  images_ready "$sha" && podman image exists "$BROWSER_IMAGE" && return
  # 組み立ては番号が違っても同時に1つだけ(共有の lock)。取れたら、待っている間に作られていないか見直す。follow は待たずに次の回に任せる
  exec 7>"$K/build.lock"
  if [[ $FOLLOW == 1 ]]; then
    flock -n 7 || { echo "[kenshoba] 待ちます: 別の番号がイメージを作っています。次の回に任せます"; exit 0; }
  else
    flock -w 3600 7 || die "別の番号のイメージ作りが1時間たっても終わりません"
  fi
  if ! images_ready "$sha"; then
    # 手で動かした作り直しが BuildKit の箱を使っている間は待つ(止めると相手の作り直しが壊れる)
    for _ in $(seq 1 180); do
      [[ $(podman inspect -f '{{.State.Running}}' kenshoba-buildkit 2>/dev/null || echo false) == true ]] || break
      sleep 10
    done
    for try in 1 2 3; do
      rc=0
      junban karui -n "検証場:イメージ作り" -t 20 bash "$SELF" _build "$sha" || rc=$?
      images_ready "$sha" && break
      # 20分で時間切れなら、同じ命令を流し直せば続きから進む
      [[ $rc == 124 || $rc == 137 || $rc == 143 ]] || die "イメージを作れませんでした(終了 $rc)"
      [[ $try == 3 ]] && die "イメージ作りが3回とも時間切れでした"
    done
  fi
  if ! podman image exists "$BROWSER_IMAGE"; then
    podman build -q -t "$BROWSER_IMAGE" -f "$BIN/browser.Dockerfile" "$BIN" >/dev/null
  fi
  exec 7>&-
}

prune_images() { # 新しい3世代だけ残す(kenshoba-api と kenshoba-web だけが対象)。どの番号の検証場が使っている版(state.json の sha と、箱の元のイメージ)も、立てている途中の版(6時間以内の want.json。止めた番号の古い物は数えない)も消さない
  local sha=$1 repo tag used
  used=$({ cat "$K/state.json" "$K"/sites/*/state.json; find "$K/want.json" "$K"/sites/*/want.json -mmin -360 -exec cat {} +; } 2>/dev/null | grep -o '"sha": "[0-9a-f]*"' | grep -o '[0-9a-f]\{40\}' || true)
  used="$sha $used $(podman ps -a --format '{{.Image}}' 2>/dev/null | grep -o '^localhost/kenshoba-[a-z]*:[0-9a-f]\{40\}$' | cut -d: -f2 || true)"
  for repo in api web; do
    podman images --format '{{.CreatedAt}} {{.Tag}}' "localhost/kenshoba-$repo" | sort -r | awk 'NR>3{print $NF}' |
      while read -r tag; do
        [[ " ${used//$'\n'/ } " == *" $tag "* ]] || podman rmi "localhost/kenshoba-$repo:$tag" >/dev/null 2>&1 || true
      done
  done
}

# 止めてある番号(2 以上)の DB は、最後に使った KEEP_DOWN_DBS 個だけ残す。消した番号の次の up は、写しから作り直す。
# pod がある番号と、lock を取られている番号(立てている途中など)は、数えも消しもしない。箱が使っている volume は podman も断る
prune_volumes() {
  local n t vols kept=0 P SK LOADED
  vols=$(podman volume ls -q)
  while read -r t n; do
    site_vars "$n"
    mkdir -p "$SK"
    exec 8>>"$SK/lock"
    # 自分の番号の lock は、呼び出し元の down が持っている
    if { [[ $n == "$SITE" ]] || flock -n 8; } && ! podman pod exists "$P" && ((++kept > KEEP_DOWN_DBS)); then
      if podman volume rm "$P-pg" >/dev/null; then
        rm -f "$LOADED"
        echo "[kenshoba] 使っていない $n 番の DB を消しました(次の up で写しから作り直します)"
      fi
    fi
    exec 8>&-
  done < <(
    for n in $(seq 2 $MAX_SITE); do
      site_vars "$n"
      grep -qx "$P-pg" <<<"$vols" || continue
      echo "$(stat -c %Y "$SK/lock" 2>/dev/null || echo 0) $n" # lock の時刻 = 最後に up・run・data・down をした時刻
    done | sort -rn
  )
}

# ---- pod と DB ----
ensure_pod() {
  if podman pod exists $POD && [[ $(podman pod inspect $POD --format '{{index .Labels "kenshoba.spec"}}') != "$SPEC" ]]; then
    podman pod rm -f $POD >/dev/null
  fi
  podman pod exists $POD || podman pod create --name $POD --network none --label "kenshoba.spec=$SPEC" \
    --sysctl net.ipv4.ip_unprivileged_port_start=80 --shm-size 1536m >/dev/null
}

# 本番の DB にはメモリの上限が無い。2GB だと、起動直後の重い問い合わせで DB の処理が落とされ、サーバーも止まった(12/29)
ensure_pg() {
  podman volume exists $PG_BOX || podman volume create $PG_BOX >/dev/null
  if podman container exists $PG_BOX && [[ $(podman inspect -f '{{index .Config.Labels "kenshoba.spec"}}' $PG_BOX) != "$SPEC" ]]; then
    podman rm -f -t 30 $PG_BOX >/dev/null
  fi
  if ! podman container exists $PG_BOX; then
    podman run -d --pod $POD "${LOG_OPTS[@]}" --name $PG_BOX --label "kenshoba.spec=$SPEC" --security-opt no-new-privileges \
      --cpus 4 --memory 4g --memory-swap 4g \
      -e POSTGRES_PASSWORD=kenshoba -e POSTGRES_DB=borrow_return -v $PG_BOX:/var/lib/postgresql \
      docker.io/pgvector/pgvector:pg18 -c shared_buffers=1GB -c work_mem=16MB -c max_wal_size=4GB \
      -c shared_preload_libraries=pg_stat_statements >/dev/null
  fi
  podman start $PG_BOX >/dev/null 2>&1 || true
  for _ in $(seq 1 120); do
    podman exec $PG_BOX pg_isready -q -h 127.0.0.1 -U postgres && return
    sleep 1
  done
  die "DB が起動しません"
}

# 囲いが外とつながっていないこと(lo しか無い)を、サーバーを始める前に毎回見る。つながっていたら全部止める
assert_isolated() {
  local nics
  nics=$(podman exec $PG_BOX sh -c 'tail -n +3 /proc/net/dev | cut -d: -f1 | tr -d " "')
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
  local dump=${1:-$(default_dump)} sig
  [[ -r $dump ]] || die "dump を読めません: $dump"
  sig=$(dump_sig "$dump") # 戻している間に次の写しへ替わることがあるので、先に取っておく
  ensure_pod
  ensure_pg
  pg -d postgres -c 'drop database if exists genpon_new with (force)' -c 'create database genpon_new'
  podman cp "$dump" $PG_BOX:/tmp/genpon.dump
  junban karui -n "検証場:写しを戻す" -t 20 \
    podman exec $PG_BOX pg_restore -U postgres -d genpon_new -j 3 --no-owner --no-privileges /tmp/genpon.dump || {
    pg -d postgres -c 'drop database if exists genpon_new with (force)'
    die "写しを戻せませんでした(前の写しのまま)"
  }
  podman exec $PG_BOX rm -f /tmp/genpon.dump
  ensure_secrets
  # shellcheck disable=SC1091
  . "$K/himitsu.env"
  {
    printf "\\\\set admin_password '%s'\n\\\\set due_password '%s'\n" "$ADMIN_PASSWORD" "$DUE_PASSWORD"
    cat "$BIN/sanitize.sql"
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
  if [[ $dump != "$DUMP_DIR/latest.dump" ]]; then
    [[ $SITE == 1 ]] || echo 手 >"$LOADED" # data で選んだ写し。次の up で新しい写しに替えない
  else
    echo "$sig" >"$LOADED"
    if [[ $SITE == 1 ]]; then
      [[ $sig != "$(cat "$DUMP_DIR/rejected" 2>/dev/null)" ]] || rm -f "$DUMP_DIR/rejected" # 断った写しを、手の data で入れた
      refresh_status
    fi
  fi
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
    echo "DATABASE_URL=$migration_url" >"$SK/migrate.env"
    cat >"$SK/api.env" <<EOF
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
      awk -F= 'NR==FNR{skip[$1]=1;next} !($1 in skip)' "$PROD_SETTINGS" "$SK/api.env" >"$SK/api.env.new"
      cat "$PROD_SETTINGS" >>"$SK/api.env.new"
      mv "$SK/api.env.new" "$SK/api.env"
    fi
    settings_hash >"$SK/api-settings.hash" # api.env を作った時点の値。state.json にはこれを書く(follow-check が途中で設定を書き換えても、ずれない)
  )
}

prepare_database() { # borrow_return を写し(genpon)から作り直し、役割と migration をそろえる
  local sha=$1 keep=$2
  if [[ $keep == 1 ]] && pg -d borrow_return -Atc 'select 1 from "ClientDevice" limit 1' >/dev/null 2>&1; then
    echo "[kenshoba] 今の DB を残します(--keep-data)"
  else
    [[ $keep == 0 ]] || echo "[kenshoba] !!!! 残す DB がありません。写しから作り直します(前に試したデータは入っていません)"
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
  podman run --rm --pod $POD --name $MIG_BOX --read-only --tmpfs /tmp:rw,nosuid,nodev,mode=1777,size=256m \
    --memory 1g --env-file "$SK/migrate.env" --entrypoint sh "localhost/kenshoba-api:$sha" \
    -lc 'exec ./node_modules/.bin/prisma migrate deploy' >"$SK/log/migrate.log" 2>&1 || { tail -30 "$SK/log/migrate.log"; die "migration に失敗しました"; }
  # 変更の記録は本番の取引番号を持つ。写しの番号はずっと小さいので、残すと API が「何が変わったか分からない」と見て、製番ボードの控えを一度も使わない。
  # API は止めてあるので、どの作り方(作り直し・--keep-data・新しい写し)でもここで空にしてよい
  pg -d borrow_return -c 'truncate "ProductionSchedulePlanningSourceChange", "ProductionSchedulePlanningSourceCleanup"' >/dev/null
}

prepare_storage() { # /app/storage の元(overlay の下側)。API は箱の中の uid 1000 で書く
  local own=(podman unshare)
  [[ $(id -u) != 0 ]] || own=() # root で動く機械(DGX の箱の中など)では、名前空間を替えずにそのまま持ち主を直す
  ${own[@]+"${own[@]}"} sh -c 'cd "$1" && shift && mkdir -p "$@" && chown -R 1000:1000 .' _ "$STORAGE" "${STORAGE_DIRS[@]}"
}

# API のメモリの使える量(NODE_OPTIONS)は本番の Pi5(8GB、上限 2240MB)に合わせる。落ちたら本番と同じく始め直す
start_boxes() {
  local sha=$1 over=O
  # サーバーは、置き場所の使用率が90%以上だと立ち上がらない。~/kenshoba/ram(tmpfs)がある機械では、書き込み先をそこに置く
  if [[ -d $K/ram ]]; then
    # 前の書き込みは箱の中の利用者の物なので、root でなければ名前空間の中で消す
    if [[ $(id -u) == 0 ]]; then rm -rf "${K:?}/ram/$P"; else podman unshare rm -rf "${K:?}/ram/$P"; fi
    mkdir -p "$K/ram/$P/upper" "$K/ram/$P/work"
    [[ $(id -u) != 0 ]] || chown 1000:1000 "$K/ram/$P/upper"
    over="O,upperdir=$K/ram/$P/upper,workdir=$K/ram/$P/work"
  fi
  podman run -d --pod $POD "${LOG_OPTS[@]}" --name $API_BOX --read-only --cap-drop ALL --security-opt no-new-privileges --init \
    --restart always --memory 3g --memory-swap 3g --cpus 4 --env-file "$SK/api.env" \
    --tmpfs /tmp:rw,nosuid,nodev,mode=1777,size=1g \
    --tmpfs /app/alerts:rw,nosuid,nodev,mode=1777,size=64m --tmpfs /app/power-actions:rw,nosuid,nodev,mode=1777,size=64m \
    --tmpfs /app/config:rw,nosuid,nodev,mode=1777,size=64m --tmpfs /opt/backups:rw,nosuid,nodev,mode=1777,size=256m \
    -v "$STORAGE:/app/storage:$over" "localhost/kenshoba-api:$sha" >/dev/null
  podman run -d --pod $POD "${LOG_OPTS[@]}" --name $WEB_BOX --read-only --cap-drop ALL --security-opt no-new-privileges \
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
  podman logs --tail 30 $API_BOX >&2 || true
  exit 1
}

start_terminals() {
  [[ $SITE == 1 ]] || return 0 # 開きっぱなしの端末役(メモリの記録と view の中継)は 1 だけ
  rm -f "$SK/sock/web.sock" # メモリの記録(memory-*.jsonl)は残す。端末役が始まりの印を書き足すので、立て直しをまたいで比べられる
  podman run -d --pod $POD "${LOG_OPTS[@]}" --name $TERM_BOX --init --memory 2g --memory-swap 2g --cpus 2 \
    --oom-score-adj 500 -v "$BIN:/pw/k:ro" -v "$SK/log:/out" -v "$SK/sock:/sock" \
    -e OUT_DIR=/out -w /pw/k "$BROWSER_IMAGE" node terminals.mjs >/dev/null
}

# 箱を消すとサーバーの記録も消えるので、後から調べられるように10回分残す
keep_api_log() {
  if podman container exists $API_BOX; then podman logs $API_BOX >"$SK/log/api-$(date +%Y%m%d-%H%M%S).log" 2>&1 || true; fi
  find "$SK/log" -maxdepth 1 -name 'api-*.log' | sort -r | tail -n +11 | xargs -r rm -f
}

# 前の箱を消す。PC が混んでいると消し切れないことがあり、残ると同じ名前の箱を作れない(終了コード125)ので、消えるまで3回試す
remove_old_boxes() {
  local try box rc left out=''
  for try in 1 2 3; do
    ((try == 1)) || sleep 10
    out=$(podman rm -f --ignore -t 10 $API_BOX $WEB_BOX $TERM_BOX $MIG_BOX 2>&1 >/dev/null) || true
    left=''
    for box in $API_BOX $WEB_BOX $TERM_BOX $MIG_BOX; do
      rc=0
      podman container exists --external "$box" 2>/dev/null || rc=$?
      ((rc == 1)) || left+=" $box" # 1 だけが「無い」。--external は、podman の一覧に出ず保存領域にだけ残った箱も数える
    done
    [[ -n $left ]] || return 0
    echo "[kenshoba] 前の箱が残っています(${try} 回目):${left}" >&2
  done
  die "前の箱を消せないので、立てられません:${left}。podman の答え: ${out:-なし}"
}

cmd_up() {
  local sha=${1:-} name=${2:-} keep=0 mode=manual arg rc=0 sig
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
  echo "{\"sha\": \"$sha\"}" >"$SK/want.json" # ほかの番号の片付けに、これから使うイメージを消されないように
  ensure_images "$sha"
  lap "イメージ"
  ensure_pod
  keep_api_log
  remove_old_boxes
  ensure_pg
  assert_isolated
  write_env_files
  sig=$(dump_sig "$DUMP_DIR/latest.dump")
  if [[ $FOLLOW == 1 ]] && data_pending; then # 新しい写しが届いている。断られたら前の写しのまま続ける
    if bash "$SELF" _restore "$DUMP_DIR/latest.dump" check; then # 別の bash で流す(if の中だと途中の失敗で止まらないため)
      keep=0
    else
      echo "$sig" >"$DUMP_DIR/rejected"
      refresh_status
      echo "[kenshoba] !!!! 新しい写しは使えませんでした。前の写しのまま動かします(次の新しい写しが届くまで試しません)" >&2
      rc=4
    fi
  elif ((SITE >= 2 && keep == 0)) && [[ -s $LOADED && $(<"$LOADED") != 手 ]] && data_pending; then # 前に立てたときより新しい写しがある
    echo "[kenshoba] !!!! 前より新しい写しがあるので、元のデータを入れ替えます(前の up とは中身が変わります)"
    bash "$SELF" --site "$SITE" _restore "$DUMP_DIR/latest.dump" check || echo "[kenshoba] !!!! 新しい写しは使えませんでした。前の写しのまま立てます" >&2
  fi
  prepare_database "$sha" "$keep"
  lap "DB(作り直し・役割・migration)"
  prepare_storage
  start_boxes "$sha"
  wait_health
  start_terminals
  lap "API・画面・端末役の起動"
  python3 - "$sha" "$name" "$mode" "$(cat "$SK/api-settings.hash")" "$(data_date)" >"$SK/state.json" <<'PY'
import datetime, json, sys
sha, name, mode, shash, ddate = sys.argv[1:]
print(json.dumps({"sha": sha, "name": name, "mode": mode, "settingsHash": shash, "dataDate": ddate,
                  "startedAt": datetime.datetime.now().astimezone().isoformat(timespec="seconds")}, ensure_ascii=False))
PY
  rm -f "$SK/wait-since"
  prune_images "$sha"
  echo "[kenshoba] 立ち上がりました: $name ($sha)"
  [[ $mode == follow ]] || echo "[kenshoba] 手で載せた版です。2時間は本番への追いつきが待ちます。使い終わったら site.sh release"
  return "$rc"
}

cmd_down() {
  take_lock
  local c
  for c in $(podman ps -aq --filter "name=^$P-run-"); do podman rm -f "$c" >/dev/null 2>&1 || true; done
  keep_api_log
  podman pod rm -f $POD >/dev/null 2>&1 || true
  rm -f "$SK/state.json"
  echo "[kenshoba] 箱と pod を消しました(イメージ・写しと、最後に使った${KEEP_DOWN_DBS}つの番号の DB は残します)"
  prune_volumes
}

# ---- 見る ----
cmd_status() {
  local bad=0 res
  [[ $(podman inspect -f '{{.State.Running}}' $API_BOX 2>/dev/null || echo false) == true ]] || die "API の箱が動いていません"
  [[ -f $SK/state.json ]] && echo "$(<"$SK/state.json")" || echo "state.json なし(立っていません)"
  python3 - "$SK/state.json" "$K/prod-read.json" "$(data_date)" <<'PY'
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
  [[ $SITE != 1 || $(dump_sig "$DUMP_DIR/latest.dump") != "$(cat "$DUMP_DIR/rejected" 2>/dev/null || echo -)" ]] || echo "!!!! 最新の写しは使えませんでした。前の写しで動いています"
  podman ps -a --filter "name=^$P(-|\$)" --format '{{.Names}}  {{.Status}}'
  echo "サーバーが落ちて始め直した回数: $(podman inspect -f '{{.RestartCount}}' $API_BOX)"
  podman stats --no-stream --format '{{.Name}}  {{.MemUsage}}' $PG_BOX $API_BOX $WEB_BOX $TERM_BOX 2>/dev/null || true
  echo "health: $(pod_fetch /api/system/health 2>&1 | head -c 200 || echo 'NG')"
  [[ $SITE != 1 ]] || podman exec $TERM_BOX curl -s http://127.0.0.1:4500/status || echo '端末役に問い合わせできません'
  echo
  res=$(podman exec $API_BOX node -e '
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
  podman exec $TERM_BOX curl -s http://127.0.0.1:4500/status | python3 -c '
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
out, _ = load('$SK/log')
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
out, cycles = load('$SK/log')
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
      echo "[kenshoba] 取り込みを止めました(記録は $SK/log/import.jsonl)"
      return
      ;;
    start | once) ;;
    *) die "使い方: import start|once [--every 分] [--changed 行] [--kinds schedule,status,supplement,purchase] | import stop" ;;
  esac
  for arg in "$@"; do [[ $arg == --* || $arg =~ ^[0-9a-z,]+$ ]] || die "引数が読めません: $arg"; done
  take_lock
  podman pod exists $POD && [[ -f $SK/state.json ]] || die "検証場が立っていません(site.sh up)"
  ! podman container exists $IMPORTER || die "取り込みがすでに動いています(止めるのは site.sh import stop)"
  ensure_secrets
  # shellcheck disable=SC1091
  . "$K/himitsu.env"
  (umask 077; echo "ADMIN_PASSWORD=$ADMIN_PASSWORD" >"$SK/import.env")
  mkdir -p "$SK/import"
  site=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["startedAt"])' "$SK/state.json")
  local run=(podman run --pod "$POD" "${LOG_OPTS[@]}" --name "$IMPORTER" --init --memory 1g --memory-swap 1g --cpus 1 --env-file "$SK/import.env"
    -e "SITE_ID=$site" -e OUT_DIR=/out -e NODE_OPTIONS=--max-old-space-size=700 -v "$BIN:/pw/k:ro" -v "$SK/log:/out" -v "$SK/import:/state" -w /pw/k "$BROWSER_IMAGE")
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
    echo "[kenshoba] 取り込みを始めました。止めるのは site.sh import stop。記録: $SK/log/import.jsonl"
  fi
}

run_health() {
  python3 - "$P" "$1" "$API_BOX" "$WEB_BOX" "$PG_BOX" <<'PY'
import json, subprocess, sys
prefix, before, *boxes = sys.argv[1:]
def pod(*args):
    p = subprocess.run(['podman', *args], capture_output=True, text=True)
    return p.stdout.strip() if not p.returncode else None

old = json.loads(before) if before else {}
out = {}
for key, box in zip(('api', 'web', 'db'), boxes):
    count = pod('inspect', '-f', '{{.RestartCount}}', box)
    path = pod('inspect', '-f', '{{.State.CgroupPath}}', box)
    restarts = int(count) if count and count.isdigit() else None
    kills = None
    if path and path.startswith('/'):
        try:
            with open('/sys/fs/cgroup' + path + '/memory.events') as f:
                kills = int(dict(line.split() for line in f)['oom_kill'])
        except (OSError, KeyError, ValueError):
            pass
    if not before:
        out[key] = [path, restarts, kills]
        continue
    prev, n, k = old[key]
    changed = bool(path and prev and path != prev)
    out[key] = dict(running=pod('inspect', '-f', '{{.State.Running}}', box) == 'true',
                    restarts=1 + (restarts or 0) if changed else None if None in (n, restarts) else max(0, restarts-n),
                    oom_kill=kills if changed else None if None in (k, kills) else max(0, kills-k))
if before:
    names = pod('ps', '-a', '--format', '{{.Names}}')
    out['remaining'] = None if names is None else sum(s.startswith(prefix + '-run-') for s in names.splitlines())
print(json.dumps(out))
# 止まっている、始め直した、メモリで落とされた、台本の箱が残った、のどれか。値が読めない(None)ときも合格にしない
if before and (out['remaining'] != 0 or any(not b['running'] or b['restarts'] != 0 or b['oom_kill'] != 0 for b in (out[k] for k in ('api', 'web', 'db')))):
    sys.exit(1)
PY
}

cmd_run() {
  local script pace='' base stamp out before since rc=0
  [[ ${1:-} != --pace=* ]] || { pace=${1#--pace=}; shift; } # 端末役に掛ける速さの名前(中身は pace.json。台本の側で読む)
  [[ $pace =~ ^[a-z0-9_-]*$ ]] || die "--pace の名前が正しくありません"
  script=${1:-}
  [[ -n $script && -f $BIN/$script ]] || die "台本が見つかりません: $script"
  shift
  take_lock
  podman pod exists $POD && [[ -f $SK/state.json ]] || die "検証場が立っていません(site.sh up)"
  base=$(basename "$script" .mjs)
  stamp=$(date +%Y%m%d-%H%M%S)
  out=$SK/log/run-$base-$stamp
  mkdir -p "$out" "$SK/profiles" # profiles: 端末役のブラウザのフォルダの置き場所(up をまたいで残す。控えが次の版でも読めるかを見る台本が使う)
  # どの版(sha)で試したかを残す。up で版が入れ替わると後から分からないため。
  # up が途中で落ちると state.json は前の版のまま残るので、動いている箱と違うときは残さない
  eval "$(state_vars)"
  if [[ $(podman inspect -f '{{.ImageName}}' $API_BOX 2>/dev/null) == *":$S_SHA" ]]; then
    cp "$SK/state.json" "$out/site.json"
  else
    echo "[kenshoba] !!!! 動いている版が state.json と違うため、site.json を残しません(up をやり直してください)"
  fi
  cp -r "$BIN" "$out/bin" # 流している間に別の命令(10分おきの follow など)が bin を入れ替えても、変わらないように
  # all-screens-review は、試す版の画面の一覧(App.tsx)を読む。箱の中の /apps/web/src になる
  git -C "$K/repo.git" archive "$S_SHA" apps/web/src | tar -x -C "$out" || echo "[kenshoba] 画面の一覧(apps/web/src)を取り出せませんでした"
  mkdir -p "$out/apps"
  before=$(run_health '')
  since=$(date -Iseconds)
  ensure_secrets
  # shellcheck disable=SC1091
  . "$K/himitsu.env"
  (umask 077; echo "ADMIN_PASSWORD=$ADMIN_PASSWORD" >"$SK/run.env") # 管理画面へ入る台本のため(検証場だけの値)
  # 台本と同じ名前の .api.mjs があれば、先に API の箱の中で流す(メールで届く写真や、メールに付く PDF など、画面からは作れない物の準備)。
  # /tmp/prepare/ に書いた物が、台本からは /out/prepare/ に見える。落ちたら台本は流さない
  if [[ -f $out/bin/${script%.mjs}.api.mjs ]]; then
    mkdir "$out/prepare"
    podman exec $API_BOX sh -c 'rm -rf /tmp/prepare && mkdir /tmp/prepare'
    timeout 310 podman exec -i $API_BOX timeout 300 node --input-type=module - "$@" <"$out/bin/${script%.mjs}.api.mjs" >"$out/prepare.log" 2>&1 9>&- 7>&- || {
      tail -20 "$out/prepare.log" >&2
      die "台本の準備に失敗しました(記録: $out/prepare.log)"
    }
    podman exec $API_BOX tar -C /tmp/prepare -cf - . | tar -C "$out/prepare" -xf -
  fi
  junban karui -n "検証場:$base" -t 20 \
    podman run --rm --pod $POD --name "$P-run-$base-$stamp" "${LOG_OPTS[@]}" --init --memory 10g --memory-swap 10g \
    -v "$out/bin:/pw/k:ro" -v "$out/apps:/apps:ro" -v "$out:/out" -v "$SK/profiles:/profiles" -e OUT_DIR=/out --env-file "$SK/run.env" ${pace:+-e "PACE=$pace"} -w /pw/k "$BROWSER_IMAGE" node "$script" "$@" || rc=$?
  rm -rf "${out:?}/apps"
  podman rm -f --ignore "$P-run-$base-$stamp" >/dev/null 2>&1 || true # 20分で打ち切っても箱は動き続け、次の台本と端末役の口がぶつかる
  [[ $rc != 124 && $rc != 137 ]] || echo "[kenshoba] 20分の上限で打ち切りました(終了 $rc)。番号を分けて流してください"
  # 落ちても自動で始め直すので、台本だけでは気づけない。台本が合格でも不合格にする
  if ! run_health "$before" >"$out/health.json"; then
    echo "[kenshoba] !!!! 異常: $(cat "$out/health.json")"
    ((rc)) || rc=1
  fi
  # 断られた理由や落ちた所を後から調べられるように、流していた間のサーバーの記録を残す(この PC の中だけ)
  podman logs --since "$since" "$API_BOX" 2>&1 | gzip >"$out/api.log.gz" || true
  [[ ! -f $SK/state.json ]] || state_merge lastRunAt "$(date -Iseconds)"
  echo "[kenshoba] 記録: $out (終了 $rc)"
  exit "$rc"
}

# 立っている番号(pod があり state.json がある物)を1行ずつ: 番号・版・表示名・始めた時刻・流している台本
cmd_sites() {
  local n p sk runs
  for n in $(seq 1 20); do
    if ((n == 1)); then p=kenshoba sk=$K; else p=kenshoba$n sk=$K/sites/$n; fi
    [[ -f $sk/state.json ]] && podman pod exists "$p" || continue
    runs=$(podman ps --format '{{.Names}}' --filter "name=^$p-run-" | sed -E "s/^$p-run-//; s/-[0-9]{8}-[0-9]{6}\$//" | paste -sd, -)
    python3 - "$n" "$sk/state.json" "${runs:--}" <<'PY'
import json, sys
n, path, runs = sys.argv[1:]
s = json.load(open(path))
print("%s  %s  %s  始め %s  台本 %s" % (n, s.get("sha", "")[:7], s.get("name", ""), s.get("startedAt", ""), runs))
PY
  done
}

# ---- 本番に追いつく(Mac の site.sh follow / refresh-data が呼ぶ) ----
cmd_release() { # 使い終わった印。次の follow がすぐ追いつく
  take_lock
  [[ -f $SK/state.json ]] || die "検証場は立っていません"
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
  if ! (flock -n 8) 8>"$SK/lock"; then echo "WAIT 別の操作(試しの実行や立ち上げ)が動いています"; return; fi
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
  podman exec $PG_BOX true 2>/dev/null || { ensure_pod; ensure_pg; }
  # 目次だけでなく全部を読む(切れた写しは目次だけなら通ってしまう)
  if ! junban karui -n "検証場:写しの確かめ" -t 20 sh -c 'podman exec -i "$2" pg_restore -f /dev/null <"$1"' _ "$part" "$PG_BOX"; then
    rm -f "$part"
    die "受け取った写しを最後まで読めませんでした(途中で切れた可能性)。捨てました"
  fi
  rm -f "$DUMP_DIR/previous.dump"
  [[ ! -f $DUMP_DIR/latest.dump ]] || mv "$DUMP_DIR/latest.dump" "$DUMP_DIR/previous.dump"
  mv "$part" "$DUMP_DIR/latest.dump"
  refresh_status committed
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

# 全番号の台本の記録(開いた画面)を、見出し行をつけて流すだけ。lock は取らない
cmd_coverage_log() {
  local f n dir
  shopt -s nullglob
  for f in "$K"/log/run-*/screens.jsonl "$K"/sites/*/log/run-*/screens.jsonl; do
    n=1
    if [[ $f == "$K"/sites/* ]]; then n=${f#"$K"/sites/}; n=${n%%/*}; fi
    dir=${f%/screens.jsonl}
    printf '# %s %s\n' "$n" "${dir##*/}"
    cat "$f"
    echo # 末尾に改行が無くても、次の見出しが崩れないように
  done
  shopt -u nullglob
}

main() {
  local sub=${1:-}
  [[ $# -gt 0 ]] && shift
  mkdir -p "$SK/log" "$SK/sock"
  case $sub in # 本番を追う・取り込み・写しと図面の受け取りは、番号 1 の検証場だけ
    import | follow-check | refresh-apply | _view | _dump-* | _storage-* | _refresh-status) [[ $SITE == 1 ]] || die "$sub は --site 1 だけです" ;;
  esac
  case $sub in
    sites) cmd_sites ;;
    _coverage-log) cmd_coverage_log ;;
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
    _refresh-status) refresh_status "$@" ;;
    _view) cmd_view_info ;;
    _build) build_images "$@" ;;
    *) die "使い方: remote.sh up|down|status|memory|memory-compare|import|data|run|sites" ;;
  esac
}
main "$@"
exit
