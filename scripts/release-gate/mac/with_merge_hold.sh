#!/usr/bin/env bash
# Runs the release while holding PC merges. Used only when ~/.config/pi5-merge-hold exists.
# usage: with_merge_hold.sh RELEASE_SCRIPT [release arguments...]
set -uo pipefail

release="$1"
shift
for argument in "$@"; do
  case "${argument}" in
    --print-plan | --status | --status=* | --agent-images | --help | -h) exec python3 "${release}" "$@" ;;
  esac
done

host=""
IFS= read -r host <"${HOME}/.config/pi5-merge-hold" || true
if [[ ! "${host}" =~ ^[A-Za-z0-9][A-Za-z0-9._@-]*$ ]]; then
  echo "[WARN] ~/.config/pi5-merge-hold の接続名が使えない。PC のマージを止めずに反映する" >&2
  exec python3 "${release}" "$@"
fi

hold() {
  ssh -o BatchMode=yes -o ConnectTimeout=5 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 "${host}" \
    "python3 ~/repo/RaspberryPiSystem_002/scripts/release-gate/pc/merge_hold.py $1" </dev/null >/dev/null \
    || echo "[WARN] PC のマージ停止の印を $1 できなかった。PC で merge_hold.py show を確かめる" >&2
}

# 中断でも、反映が終わるのを待ってから印を外す。':' なら子は通常どおり中断される。
trap ':' HUP INT TERM
trap 'hold clear' EXIT
hold set
python3 "${release}" "$@"
exit "$?"
