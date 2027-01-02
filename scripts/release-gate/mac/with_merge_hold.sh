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

stop() {
  echo "[ERROR] $1。反映しない。PC に届かないまま反映するときは、PC でマージしていないことを確かめてから ~/.config/pi5-merge-hold を消す" >&2
  exit 1
}

host=""
IFS= read -r host <"${HOME}/.config/pi5-merge-hold" || true
if [[ ! "${host}" =~ ^[A-Za-z0-9][A-Za-z0-9._@-]*$ ]]; then
  stop "~/.config/pi5-merge-hold の接続名が使えない"
fi

hold() {
  ssh -o BatchMode=yes -o ConnectTimeout=5 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 "${host}" \
    "python3 ~/repo/RaspberryPiSystem_002/scripts/release-gate/pc/merge_hold.py $1" </dev/null >/dev/null
}

clear_hold() {
  hold clear || echo "[WARN] PC のマージ停止の印を外せなかった。PC で merge_hold.py show を確かめる" >&2
}

# 中断は記録するだけにして、反映中なら終わるのを待ってから印を外す。子は通常どおり中断される。
interrupted=0
trap 'interrupted=129' HUP
trap 'interrupted=130' INT
trap 'interrupted=143' TERM
trap clear_hold EXIT
held=1
hold set || held=0
# ssh は中断されても普通に終わることがあるので、記録を見て反映を始めない。
[ "${interrupted}" -eq 0 ] || exit "${interrupted}"
[ "${held}" -eq 1 ] || stop "PC のマージを止められなかった"
python3 "${release}" "$@"
exit "$?"
