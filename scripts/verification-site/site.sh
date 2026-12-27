#!/bin/bash
# 検証場の入口(Mac から呼ぶ)。使い方:
#   site.sh up [<コミット>|--here] [--keep-data] | down | status | memory | data [<PC 上の dump>] | view | run <台本> [引数…]
# 守っていること: 今の作業フォルダの未コミット分も含めた一時の commit を作るが、本物の index・リポジトリ・作業ツリーは書き換えない。
# .gitignore の物(.env など)と大きいファイル・鍵は送らない。本番の Pi5 や端末へは接続しない。呼ぶたびに本フォルダを PC の ~/kenshoba/bin/ へ送る。
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
HOST=${KENSHOBA_HOST:-gyomu@100.68.202.113}
SSH_OPTS=(-o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=8)
export GIT_SSH_COMMAND="ssh ${SSH_OPTS[*]}"

die() { echo "[kenshoba] $*" >&2; exit 1; }
remote() { # PC の remote.sh を、引数を守ったまま呼ぶ
  local cmd='bash ~/kenshoba/bin/remote.sh' arg
  for arg in "$@"; do cmd="$cmd $(printf '%q' "$arg")"; done
  ssh "${SSH_OPTS[@]}" "$HOST" "$cmd"
}
sync_bin() { rsync -a --delete --exclude .DS_Store -e "ssh ${SSH_OPTS[*]}" "$HERE/" "$HOST:kenshoba/bin/"; }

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
  git push -q "ssh://$HOST/home/gyomu/kenshoba/repo.git" "$sha:refs/kenshoba/$sha" >&2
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
    git push -q "ssh://$HOST/home/gyomu/kenshoba/repo.git" "$sha:refs/kenshoba/$sha"
    name="$target ${sha:0:7}"
  fi
  sync_bin
  remote up "$sha" "$name" ${keep:+"$keep"}
}

cmd_run() {
  local script=${1:-} rel
  [[ -n $script ]] || die "使い方: site.sh run <台本> [引数…]"
  shift
  [[ -f $script ]] || script="$HERE/scenarios/${script%.mjs}.mjs"
  [[ -f $script ]] || die "台本が見つかりません"
  script=$(cd "$(dirname "$script")" && pwd)/$(basename "$script")
  sync_bin
  if [[ $script == "$HERE"/* ]]; then
    rel=${script#"$HERE"/}
  else # 本フォルダの外の台本は scenarios/ へ1本だけ送る
    rel=scenarios/$(basename "$script")
    ssh "${SSH_OPTS[@]}" "$HOST" 'mkdir -p ~/kenshoba/bin/scenarios'
    rsync -a -e "ssh ${SSH_OPTS[*]}" "$script" "$HOST:kenshoba/bin/$rel"
  fi
  remote run "$rel" "$@"
}

cmd_view() {
  sync_bin
  echo "次の2つを Mac のブラウザで開く(別々の枠になるよう、ホスト名を変えてある)。止めるときは Ctrl-C。"
  echo "  仙台01(ローカル運用): http://127.0.0.1:4480/kiosk/production-schedule/planning-board?clientKey=client-key-kenshoba-sendai01"
  echo "  stonebase01(圏外表示): http://localhost:4480/kiosk/production-schedule/planning-board?clientKey=client-key-kenshoba-stonebase01"
  exec ssh "${SSH_OPTS[@]}" -N -o ExitOnForwardFailure=yes -L 127.0.0.1:4480:/home/gyomu/kenshoba/sock/web.sock "$HOST"
}

main() {
  local sub=${1:-}
  [[ $# -gt 0 ]] && shift
  case $sub in
    up) cmd_up "$@" ;;
    run) cmd_run "$@" ;;
    view) cmd_view ;;
    down | status | memory | data) sync_bin; remote "$sub" "$@" ;;
    *) die "使い方: site.sh up|down|status|memory|data|view|run" ;;
  esac
}
main "$@"
