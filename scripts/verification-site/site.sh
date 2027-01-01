#!/bin/bash
# 検証場の入口(Mac から呼ぶ)。使い方:
# 全部の命令の前に --site N(1〜20。無ければ 1)を付けると、N 番の検証場を使う(例: site.sh --site 3 up <コミット>)。
#   N が 2 以上のときの名前は kenshobaN、PC の置き場所は ~/kenshoba/sites/N/。follow・refresh-data・import・view は 1 番だけ。
#   N が 2 以上の up・run・down などは、PC が混んでいるときは自動で DGX へ回る(Mac の kenshoba-auto があれば)。
#   PC に固定するなら環境変数 KENSHOBA_ROUTE=pc を付ける。
#   site.sh sites で、立っている番号・版・始めた時刻・流している台本を1行ずつ出す。DGX に立っている番号も続けて出す。
#   site.sh coverage [--json] [<フォルダ>…] で、台本が開いた画面と開いていない画面を出す(PC の全番号の記録を集める)。
#   site.sh up [<コミット>|--here] [--keep-data] | down | status | memory | memory-compare <始まり1> <終わり1> <始まり2> <終わり2> | data [<PC 上の dump>] | view [<端末名> [--yoko]] | run [--pace=<home|factory>] <台本> [引数…]
#   | import start|once [--every 分] [--changed 行] [--kinds …] | import stop(写しの行から作った CSV を本番と同じ取り込み口へ流す)
#   | follow(本番の版・設定に追いつく) | release(手で載せた版の使い終わり) | refresh-data(本番の新しい写しへ替える)
# follow と refresh-data だけは本番の Pi5 を読む(名前は環境変数 VERIFICATION_PROD_HOST か ~/.config/verification-site-prod-host)。
# 守っていること: 今の作業フォルダの未コミット分も含めた一時の commit を作るが、本物の index・リポジトリ・作業ツリーは書き換えない。
# .gitignore の物(.env など)と大きいファイル・鍵は送らない。本番の Pi5 や端末へは接続しない。呼ぶたびに本フォルダを PC の ~/kenshoba/bin/ へ送る。
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
HOST_FILE=$HOME/.config/verification-site-host # PC の接続先(利用者@住所)を1行。リポジトリには書かない
HOST=${KENSHOBA_HOST:-$(cat "$HOST_FILE" 2>/dev/null || true)}
PROD_HOST=${VERIFICATION_PROD_HOST:-$(cat "$HOME/.config/verification-site-prod-host" 2>/dev/null || true)}
SSH_OPTS=(-o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=8)
export GIT_SSH_COMMAND="ssh ${SSH_OPTS[*]}"

SITE=1 # --site N で替わる。N=1 のときは remote.sh へ何も足さない(今までと同じ呼び方)
die() { echo "[kenshoba] $*" >&2; exit 1; }
# 台本の置き場所は番号ごとに分ける(同じ所だと、別の番号の命令が流している途中の台本を入れ替える)
bin_dir() { [[ $SITE == 1 ]] && echo kenshoba/bin || echo "kenshoba/sites/$SITE/bin"; }
remote() { # PC の remote.sh を、引数を守ったまま呼ぶ
  local cmd="bash ~/$(bin_dir)/remote.sh" arg
  [[ $SITE == 1 ]] || cmd="$cmd --site $SITE"
  for arg in "$@"; do cmd="$cmd $(printf '%q' "$arg")"; done
  ssh "${SSH_OPTS[@]}" "$HOST" "$cmd"
}
# 本番を読む ssh は20秒で切る(macOS に timeout が無いので perl の alarm)
tmo() { local sec=$1; shift; perl -e 'alarm shift; exec @ARGV' "$sec" "$@"; }
prod() { tmo 20 ssh "${SSH_OPTS[@]}" "$PROD_HOST" "$@"; }
fail3() { echo "[kenshoba] $*" >&2; exit 3; }
# 同じ命令が重ならないようにする(macOS に flock が無いので mkdir)。残った印は、持ち主のプロセスが居なければ外す
ON_EXIT=''
once() {
  ONCE_DIR=$HOME/Library/Caches/verification-site/$1.lock # ~/.cache は外付けのことがあり、launchd から書けない
  mkdir -p "$(dirname "$ONCE_DIR")"
  if ! mkdir "$ONCE_DIR" 2>/dev/null; then
    [[ -s $ONCE_DIR/pid ]] || sleep 1
    if kill -0 "$(cat "$ONCE_DIR/pid" 2>/dev/null)" 2>/dev/null; then
      echo "[kenshoba] 前の $1 がまだ動いています。次の回に任せます"
      exit 0
    fi
    rm -rf "$ONCE_DIR"
    mkdir "$ONCE_DIR" || die "$1 の印を作れません"
  fi
  echo $$ >"$ONCE_DIR/pid"
  trap 'trap - EXIT; [[ -z $ON_EXIT ]] || $ON_EXIT; rm -rf "$ONCE_DIR"' EXIT
  trap 'exit 130' INT TERM HUP
}
sync_bin() {
  [[ $SITE == 1 ]] || ssh "${SSH_OPTS[@]}" "$HOST" "mkdir -p ~/$(bin_dir)"
  rsync -a --delete --exclude .DS_Store -e "ssh ${SSH_OPTS[*]}" "$HERE/" "$HOST:$(bin_dir)/"
}

# 今の中身を一時の commit にして PC の repo.git へ送り、sha を返す(HEAD と同じ中身なら HEAD)
snapshot() {
  set -e # $(snapshot) の中には呼んだ側の set -e が引き継がれない。途中で落ちたら HEAD を立てずに終わる
  local real idx sha head_tree tree
  cd "$(git rev-parse --show-toplevel)"
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/kenshoba.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  real=$(cd "$(git rev-parse --git-path objects)" && pwd)
  idx=$(git rev-parse --git-path index)
  mkdir "$tmp/obj"
  [[ ! -f $idx ]] || cp -p "$idx" "$tmp/index" # 時刻を保たないと全部読み直しになる
  export GIT_INDEX_FILE="$tmp/index" GIT_OBJECT_DIRECTORY="$tmp/obj" GIT_ALTERNATE_OBJECT_DIRECTORIES="$real"
  git ls-files -o --exclude-standard -z >"$tmp/new"
  git -c core.splitIndex=false add -A >&2
  git rm -r --cached -f -q --ignore-unmatch -- ':(glob)**/node_modules' >&2 # リンクの node_modules は .gitignore に掛からない
  python3 - "$tmp/new" >"$tmp/drop" <<'PY'
import os, sys
for p in open(sys.argv[1], "rb").read().split(b"\0"):
    if not p or not os.path.lexists(p):
        continue
    low = p.lower()
    if os.lstat(p).st_size > 5 * 1024 * 1024 or low.endswith((b".dump", b".sql.gz", b".sqlite", b".db", b".pem", b".key")):
        sys.stdout.buffer.write(p + b"\0")
PY
  if [[ -s $tmp/drop ]]; then
    git --literal-pathspecs rm --cached -f -q --ignore-unmatch --pathspec-from-file="$tmp/drop" --pathspec-file-nul >&2
    echo "[kenshoba] 送らないファイル: $(tr '\0' ' ' <"$tmp/drop")" >&2
  fi
  tree=$(git write-tree)
  head_tree=$(git rev-parse 'HEAD^{tree}')
  if [[ $tree == "$head_tree" ]]; then
    sha=$(git rev-parse HEAD)
  else # 名前と日時を HEAD のものに固定する。同じ中身なら同じ sha になる
    local info
    info=$(git log -1 --format='%an%n%ae%n%aI%n%cn%n%ce%n%cI')
    sha=$(
      {
        IFS= read -r an; IFS= read -r ae; IFS= read -r ad; IFS= read -r cn; IFS= read -r ce; IFS= read -r cdate
        GIT_AUTHOR_NAME=$an GIT_AUTHOR_EMAIL=$ae GIT_AUTHOR_DATE=$ad GIT_COMMITTER_NAME=$cn GIT_COMMITTER_EMAIL=$ce GIT_COMMITTER_DATE=$cdate \
          git commit-tree "$tree" -p HEAD -m kenshoba-snapshot
      } <<<"$info"
    )
  fi
  git push -q "ssh://$HOST/~/kenshoba/repo.git" "$sha:refs/kenshoba/$sha" >&2
  echo "$sha"
}

cmd_up() {
  local target=--here keep='' arg sha name
  for arg in "$@"; do
    case $arg in
      --here) target=--here ;;
      --keep-data) keep=--keep-data ;;
      *) target=$arg ;;
    esac
  done
  if [[ $target == --here ]]; then
    sha=$(snapshot)
    name="$(git rev-parse --abbrev-ref HEAD) ${sha:0:7}"
    [[ $sha == "$(git rev-parse HEAD)" ]] || name="$name(未コミット込み)"
  else
    sha=$(git rev-parse --verify "$target^{commit}")
    git push -q "ssh://$HOST/~/kenshoba/repo.git" "$sha:refs/kenshoba/$sha"
    name="$target ${sha:0:7}"
  fi
  sync_bin
  remote up "$sha" "$name" ${keep:+"$keep"}
}

cmd_run() {
  local script pace='' rel arg rest=()
  for arg in "$@"; do # --pace=名前 は台本へ渡さず、端末役の設定にする(名前は pace.json の profiles)
    if [[ $arg == --pace=* ]]; then pace=${arg#--pace=}; else rest+=("$arg"); fi
  done
  set -- ${rest[@]+"${rest[@]}"}
  script=${1:-}
  [[ -n $script ]] || die "使い方: site.sh run [--pace=<home|factory>] <台本> [引数…]"
  shift
  if [[ -n $pace ]]; then
    python3 - "$HERE/pace.json" "$pace" <<'PY' || exit 1
import json, sys
names = list(json.load(open(sys.argv[1]))["profiles"])
if sys.argv[2] not in names:
    sys.exit("[kenshoba] --pace=%s は知らない名前です(使えるのは %s)" % (sys.argv[2], " / ".join(names)))
PY
  fi
  [[ -f $script ]] || script="$HERE/scenarios/${script%.mjs}.mjs"
  [[ -f $script ]] || die "台本が見つかりません"
  script=$(cd "$(dirname "$script")" && pwd)/$(basename "$script")
  sync_bin
  if [[ $script == "$HERE"/* ]]; then
    rel=${script#"$HERE"/}
  else # 本フォルダの外の台本は scenarios/ へ1本だけ送る
    rel=scenarios/$(basename "$script")
    ssh "${SSH_OPTS[@]}" "$HOST" "mkdir -p ~/$(bin_dir)/scenarios"
    rsync -a -e "ssh ${SSH_OPTS[*]}" "$script" "$HOST:$(bin_dir)/$rel"
    if [[ -f ${script%.mjs}.api.mjs ]]; then # 先に API の箱の中で流す準備も一緒に
      rsync -a -e "ssh ${SSH_OPTS[*]}" "${script%.mjs}.api.mjs" "$HOST:$(bin_dir)/${rel%.mjs}.api.mjs"
    fi
  fi
  remote run ${pace:+"--pace=$pace"} "$rel" "$@"
}

# 端末の形(devices.json)に名前があれば、その入口の path を出す。無ければ使える名前を示して断る
device_path() {
  python3 - "$HERE/devices.json" "$1" <<'PY'
import json, sys
devices = json.load(open(sys.argv[1]))["devices"]
if sys.argv[2] not in devices:
    sys.exit("[kenshoba] %s は知らない端末です(使えるのは %s)" % (sys.argv[2], " / ".join(devices)))
print(devices[sys.argv[2]]["path"])
PY
}

# 引数なし: Mac のブラウザで見る口を作る。<端末名>: 加えて、その端末の大きさと指の操作をまねた Chrome の窓を開く(--yoko は横向き)
cmd_view() {
  [[ $SITE == 1 ]] || die "view は 1 番の検証場だけです"
  local name='' yoko='' arg path='' sock
  for arg in "$@"; do
    case $arg in
      --yoko) yoko=--yoko ;;
      -*) die "使い方: site.sh view [<端末名> [--yoko]]" ;;
      *) [[ -z $name ]] || die "使い方: site.sh view [<端末名> [--yoko]]"; name=$arg ;;
    esac
  done
  [[ -z $yoko || -n $name ]] || die "--yoko は端末名と一緒に使います(例: site.sh view aiwa --yoko)"
  if [[ -n $name ]]; then
    path=$(device_path "$name") || exit 1
    command -v node >/dev/null || die "Mac に node がありません"
  fi
  sync_bin
  remote _view # 開く URL と、検証用のパスワードを出す
  sock=$(ssh "${SSH_OPTS[@]}" "$HOST" 'echo ~/kenshoba/sock/web.sock')
  if [[ -z $name ]]; then
    exec ssh "${SSH_OPTS[@]}" -N -o ExitOnForwardFailure=yes -L "127.0.0.1:4480:$sock" "$HOST"
  fi
  ! nc -z 127.0.0.1 4480 2>/dev/null || die "4480 番はすでに使われています(別の view が動いていませんか)"
  ssh "${SSH_OPTS[@]}" -N -o ExitOnForwardFailure=yes -L "127.0.0.1:4480:$sock" "$HOST" &
  VIEW_SSH_PID=$! # local にすると、関数を抜けた後の trap から見えず、口が残る
  trap 'kill "$VIEW_SSH_PID" 2>/dev/null || true' EXIT # 窓を閉じても Ctrl-C でも、ssh の口を残さない
  trap 'exit 130' INT TERM HUP
  until nc -z 127.0.0.1 4480 2>/dev/null; do
    kill -0 "$VIEW_SSH_PID" 2>/dev/null || die "ssh の口を作れませんでした"
    sleep 0.3
  done
  node "$HERE/view-device.mjs" --name "$name" --url "http://127.0.0.1:4480$path?clientKey=client-key-kenshoba-$name" ${yoko:+"$yoko"}
}

# ---- 本番に追いつく ----
# shellcheck source=setting-names.sh
. "$HERE/setting-names.sh" # 設定名の接頭辞、除く語、値の形(remote.sh と共通)
# 本番の API の箱の中の node で動かす。名前(\$1 の JSON)の環境変数のうち、値が true・false・数の物だけと、メンテナンス中かを返す
prod_probe() {
  local js
  js="const N=$1,v={};for(const n of N){const x=process.env[n];if(x!==undefined&&/^($SETTING_VALUE)\$/.test(x))v[n]=x}
let m=false;try{const j=JSON.parse(require('fs').readFileSync(process.env.DEPLOY_STATUS_FILE_PATH||'/app/config/deploy-status.json','utf8'));
for(const e of Object.values(j.kioskByClient||{})){if(e&&e.maintenance===true){const t=Date.parse(e.startedAt||e.noticeStartedAt||'');
if(!(['notice','preparing','deploying','failed'].includes(e.phase)&&isFinite(t)&&Date.now()-t>1800000))m=true}}}catch(e){}
console.log(JSON.stringify({values:v,maintenance:m}))"
  prod 'docker exec -i $(docker ps -q --filter "name=^bluegreen-api-(blue|green)" | head -n 1) node -' <<<"$js"
}
# 本番の版を読む。PROD_SHA に入れる。箱が2つ・無い・起動から10分未満(反映の途中)は何もせず終了コード 3
read_prod_sha() {
  local rows rc=0 n started age
  [[ -n $PROD_HOST ]] || die "本番の接続名を環境変数 VERIFICATION_PROD_HOST か ~/.config/verification-site-prod-host に書いてください"
  rows=$(prod 'ids=$(docker ps -q --filter "name=^bluegreen-api-(blue|green)"); [ -n "$ids" ] && docker inspect --format "{{.Name}} {{index .Config.Labels \"org.opencontainers.image.revision\"}} {{.State.StartedAt}}" $ids') || rc=$?
  ((rc != 255 && rc != 142)) || fail3 "本番につながりません"
  n=$(grep -c . <<<"$rows" || true)
  [[ $rc == 0 && $n == 1 ]] || fail3 "本番の API の箱が $n 個見えます(反映の途中とみて、何もしません)"
  read -r _ PROD_SHA started <<<"$rows"
  [[ $PROD_SHA =~ ^[0-9a-f]{40}$ ]] || fail3 "本番の版の印(ラベル)が40桁ではありません"
  age=$(python3 -c 'import sys,datetime as d;print(int((d.datetime.now(d.timezone.utc)-d.datetime.fromisoformat(sys.argv[1][:19]+"+00:00")).total_seconds()))' "$started")
  ((age >= 600)) || fail3 "本番の API は起動から10分たっていません(反映の途中とみて、何もしません)"
}
setting_names() { # 本番の版の API のコードと docker.env.j2 に出てくる、3機能に関わる名前(秘密らしい物を除く)を JSON にする
  git -C "$HERE" grep -hE "($SETTING_PREFIX)" "$1" -- ':(top)apps/api/src' ':(top)infrastructure/ansible/templates/docker.env.j2' ':(exclude,top,glob)**/__tests__/**' |
    grep -oE "(^|[^A-Z0-9_])($SETTING_PREFIX)[A-Z0-9_]*[A-Z0-9]" | sed -E 's/^[^A-Z]*//' | grep -vE "$SETTING_SECRET" |
    sort -u | python3 -c 'import json,sys;print(json.dumps(sys.stdin.read().split()))'
}
have_commit() { git -C "$HERE" cat-file -e "$1^{commit}" 2>/dev/null || { git -C "$HERE" fetch -q origin 2>/dev/null; git -C "$HERE" cat-file -e "$1^{commit}" 2>/dev/null; }; }

cmd_follow() {
  local json out sha names kind flag=''
  once follow
  ssh "${SSH_OPTS[@]}" "$HOST" true 2>/dev/null || fail3 "PC につながりません。検証場は触りません"
  read_prod_sha
  sha=$PROD_SHA
  have_commit "$sha" || fail3 "本番の版 ${sha:0:7} が手元のリポジトリに無く、取得もできません"
  names=$(setting_names "$sha") || fail3 "設定の名前を読めません"
  json=$(prod_probe "$names") || fail3 "本番の設定を読めません"
  [[ $json == *'"maintenance":false'* ]] || fail3 "本番はメンテナンス中です(反映の途中とみて、何もしません)"
  sync_bin
  out=$(remote follow-check "$sha" <<<"$json") || fail3 "検証場の状態を確かめられません"
  case $out in
    SAME) echo "[kenshoba] 本番と同じです(${sha:0:7}、設定も同じ)" ;;
    WAIT*) echo "[kenshoba] 待ちます: ${out#WAIT }。次の回に任せます(本番 ${sha:0:7})" ;;
    GO*)
      kind=${out#GO }
      [[ $kind != settings ]] || flag=--keep-data # 設定だけの変わりなら DB は残す
      echo "[kenshoba] 本番 ${sha:0:7} に追いつきます(理由: $kind)"
      git -C "$HERE" push -q "ssh://$HOST/~/kenshoba/repo.git" "$sha:refs/kenshoba/$sha"
      remote up "$sha" "本番 ${sha:0:7}" --follow ${flag:+"$flag"}
      ;;
    *) fail3 "検証場から想定外の答え: $out" ;;
  esac
}

cmd_release() { sync_bin; remote release; }

# ---- 本番の写しへ替える(毎晩 21:30 JST) ----
# 送り元の命令。VERIFICATION_DUMP_SOURCE があればそれ(試し用)。本番の pg_dump は、$1 秒で止め、$2 を application_name にする
dump_source() {
  if [[ -n ${VERIFICATION_DUMP_SOURCE:-} ]]; then
    bash -c "$VERIFICATION_DUMP_SOURCE"
    return
  fi
  ssh "${SSH_OPTS[@]}" "$PROD_HOST" "timeout -k 20 $1 docker exec -e PGAPPNAME=$2 docker-db-1 nice -n 19 pg_dump -U postgres --lock-wait-timeout=30s -Fc -Z zstd:1 borrow_return"
}
# 送る速さの上限(KB/秒)。VERIFICATION_DUMP_RATE_KB が無ければ上限なし
throttle() {
  [[ -n ${VERIFICATION_DUMP_RATE_KB:-} ]] || { cat; return; }
  python3 -c '
import sys, time
rate = float(sys.argv[1]) * 1024
t0, sent = time.time(), 0
while True:
    b = sys.stdin.buffer.read(65536)
    if not b:
        break
    sys.stdout.buffer.write(b)
    sent += len(b)
    ahead = sent / rate - (time.time() - t0)
    if ahead > 0:
        time.sleep(ahead)' "$VERIFICATION_DUMP_RATE_KB"
}
# 終わり方に関わらず、別の ssh で自分の接続(application_name)が残っていないかを見て止める。ほかの接続には触らない
dump_cleanup() {
  [[ -z ${VERIFICATION_DUMP_SOURCE:-} ]] || return 0
  tmo 45 ssh "${SSH_OPTS[@]}" "$PROD_HOST" "q() { docker exec docker-db-1 psql -U postgres -Atc \"\$1\"; }
w=\"application_name='$1'\"; q \"select pg_cancel_backend(pid) from pg_stat_activity where \$w\" >/dev/null; sleep 4
[ \"\$(q \"select count(*) from pg_stat_activity where \$w\")\" = 0 ] || q \"select pg_terminate_backend(pid) from pg_stat_activity where \$w\" >/dev/null" ||
    echo "[kenshoba] !!!! 本番の pg_dump の接続を止められたか確かめられませんでした($1)" >&2
}
part_abort() { remote _dump-abort || true; attempt_failed; }
refresh_exit() { dump_cleanup "$APP_NAME"; part_abort; }
attempt_failed() { remote _refresh-status attempt=failed || true; }
DRAWINGS=skipped
attempt_ok() { remote _refresh-status "drawings=$DRAWINGS" attempt=ok || true; } # 写しは受け取れた
jst_secs() { local t; t=$(TZ=Asia/Tokyo date +%H:%M:%S); echo $((10#${t:0:2} * 3600 + 10#${t:3:2} * 60 + 10#${t:6:2})); }

# 検査図面の画像2フォルダを、PC に無いファイルだけ送る。$1 秒以内
sync_drawings() {
  local dirs='part-measurement-drawings part-measurement-drawings-derivatives' d miss
  d=$(mktemp -d "${TMPDIR:-/tmp}/kenshoba-draw.XXXXXX")
  ssh "${SSH_OPTS[@]}" "$HOST" "cd ~/kenshoba/moto/storage 2>/dev/null && find $dirs -type f 2>/dev/null | LC_ALL=C sort" >"$d/pc" || true
  tmo 120 ssh "${SSH_OPTS[@]}" "$PROD_HOST" "docker exec -i \$(docker ps -q --filter 'name=^bluegreen-api-(blue|green)' | head -n 1) sh -c 'cd /app/storage && find $dirs -type f 2>/dev/null' | LC_ALL=C sort" >"$d/prod" || { rm -rf "$d"; return 1; }
  LC_ALL=C comm -23 "$d/prod" "$d/pc" >"$d/miss"
  miss=$(grep -c . "$d/miss" || true)
  echo "[kenshoba] 図面の画像: 送るファイル $miss 個"
  if ((miss > 0)); then
    local rcs
    set +e
    tmo "$1" ssh "${SSH_OPTS[@]}" "$PROD_HOST" "docker exec -i \$(docker ps -q --filter 'name=^bluegreen-api-(blue|green)' | head -n 1) sh -c 'cd /app/storage && exec nice -n 19 \$(command -v ionice >/dev/null && echo ionice -c3) tar -cf - -T -'" <"$d/miss" |
      remote _storage-recv
    rcs=("${PIPESTATUS[@]}")
    set -e
    # 送る側の失敗(時間切れを含む)は受ける側の tar には見えないので、両方の成功を確かめてから置く
    if ((rcs[0] != 0 || rcs[1] != 0)) || ! remote _storage-commit </dev/null; then
      remote _storage-abort </dev/null || true
      rm -rf "$d"
      return 1
    fi
  fi
  rm -rf "$d"
}

cmd_refresh() {
  local secs left rc rcs
  once refresh-data
  secs=$(jst_secs)
  ((secs < 22 * 3600 + 40 * 60)) || fail3 "22:40 JST を過ぎているので、始めません"
  left=$((23 * 3600 - secs))
  ((left > 2400)) && left=2400 # 上限は40分。23:00 JST までには必ず終える
  APP_NAME=kenshoba-refresh-$(date +%s)-$$
  ssh "${SSH_OPTS[@]}" "$HOST" true 2>/dev/null || fail3 "PC につながりません"
  sync_bin
  ON_EXIT=attempt_failed # ここから先で終われば、取り直しの失敗として残す
  if [[ -z ${VERIFICATION_DUMP_SOURCE:-} ]]; then
    [[ -n $PROD_HOST ]] || die "本番の接続名を環境変数 VERIFICATION_PROD_HOST か ~/.config/verification-site-prod-host に書いてください"
    local stat load cpus clam dump
    stat=$(prod 'read l _ </proc/loadavg; echo $l $(nproc) $(pgrep -cx clamscan) $(pgrep -cx pg_dump)') || fail3 "本番につながりません"
    read -r load cpus clam dump <<<"$stat"
    awk -v l="$load" -v c="$cpus" 'BEGIN{exit !(l > c / 2)}' && fail3 "本番の load($load)が高いので、今回は流しません"
    ((clam == 0 && dump == 0)) || fail3 "本番で clamscan か pg_dump が動いているので、今回は流しません"
    [[ $(prod_probe '[]') == *'"maintenance":false'* ]] || fail3 "本番はメンテナンス中なので、今回は流しません"
  fi
  echo "[kenshoba] 本番の写しを受け取ります(上限 $((left / 60))分)"
  ON_EXIT=refresh_exit
  set +e
  dump_source "$left" "$APP_NAME" | throttle | remote _dump-recv
  rcs=("${PIPESTATUS[@]}")
  set -e
  dump_cleanup "$APP_NAME"
  ON_EXIT=part_abort
  if ((rcs[0] != 0 || rcs[1] != 0 || rcs[2] != 0)); then
    remote _dump-abort || true
    ((rcs[0] == 124)) && fail3 "時間切れ(上限)で止めました。前の写しを使い続けます"
    fail3 "写しを受け取れませんでした(終了 ${rcs[*]})。前の写しを使い続けます"
  fi
  remote _dump-commit || fail3 "受け取った写しは使えません。前の写しを使い続けます"
  ON_EXIT=attempt_ok
  if [[ -z ${VERIFICATION_DUMP_SOURCE:-} ]]; then
    left=$((23 * 3600 - $(jst_secs)))
    if ((left > 60)); then
      DRAWINGS=failed # 途中で止められたときも、送れなかったと残す
      if sync_drawings "$left"; then DRAWINGS=ok; else
        echo "[kenshoba] 図面の画像は送れませんでした(写しは受け取り済み)" >&2
      fi
    fi
  fi
  ON_EXIT=''
  attempt_ok
  rc=0
  remote refresh-apply || rc=$?
  return "$rc"
}

# 台本が開いた画面を App.tsx の一覧と突き合わせる。PC の全番号の記録と、Mac にある DGX の記録の写しを数える
cmd_coverage() {
  command -v node >/dev/null || die "Mac に node がありません"
  local log rc=0 dgx=$HOME/tools/verification-site/auto/dgx-log extra=()
  sync_bin
  log=$(mktemp "${TMPDIR:-/tmp}/kenshoba-coverage.XXXXXX")
  # 取りきれなかった記録で結果を出さないように、いったん受けてから渡す
  if ! remote _coverage-log >"$log"; then
    rm -f "$log"
    die "PC の記録を読めませんでした"
  fi
  [[ ! -d $dgx ]] || extra=("$dgx")
  node "$HERE/coverage.mjs" --stdin "$@" ${extra[@]+"${extra[@]}"} <"$log" || rc=$?
  rm -f "$log"
  return "$rc"
}

main() {
  [[ -n $HOST ]] || die "PC の接続先を $HOST_FILE に1行で書いてください(利用者@住所)"
  if [[ ${1:-} == --site ]]; then
    SITE=${2:-}
    [[ $SITE =~ ^([1-9]|1[0-9]|20)$ ]] || die "--site は 1〜20 です"
    shift 2
  fi
  local sub=${1:-}
  [[ $# -gt 0 ]] && shift
  case $sub in
    follow | refresh-data | import) [[ $SITE == 1 ]] || die "$sub は --site 1 だけです(本番を追う検証場は 1 番)" ;;
  esac
  # PC が混んだら DGX へ回す(振り分けは kenshoba-auto)。1 番は渡さない
  local auto=${KENSHOBA_AUTO:-$HOME/tools/verification-site/auto/kenshoba-auto}
  [[ -z ${KENSHOBA_HOST:-} && -x $auto ]] || auto= # 接続先を名指ししたときと、道具が無い Mac では使わない
  case $sub in
    up | run | down | status | memory | memory-compare | data)
      if ((SITE >= 2)) && [[ -n $auto && ${KENSHOBA_ROUTE:-} != pc ]]; then
        exec "$auto" _site "$HERE/site.sh" "$SITE" "$sub" "$@"
      fi
      ;;
  esac
  case $sub in
    up)
      cmd_up "$@"
      # PC に立った番号は、前に DGX へ回した記録を消す(続く run などが DGX の古い版へ行かないように)
      if [[ -n $auto ]] && ((SITE >= 2)); then "$auto" _forget "$SITE" || true; fi
      ;;
    run) cmd_run "$@" ;;
    view) cmd_view "$@" ;;
    down | status | memory | memory-compare | import | data) sync_bin; remote "$sub" "$@" ;;
    sites)
      sync_bin
      remote sites "$@"
      # DGX に立っている番号。PC に固定していても出す(空いていると思って重ねて立てないように)
      [[ -z $auto ]] || "$auto" _sites || echo "[kenshoba] DGX に立っている番号は確かめられませんでした" >&2
      ;;
    follow) cmd_follow ;;
    release) cmd_release ;;
    coverage) cmd_coverage "$@" ;;
    refresh-data) cmd_refresh ;;
    *) die "使い方: site.sh [--site N] up|down|status|sites|memory|memory-compare|import|data|view|run|follow|release|refresh-data|coverage" ;;
  esac
}
main "$@"
