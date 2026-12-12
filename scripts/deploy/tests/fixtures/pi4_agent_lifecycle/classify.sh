#!/usr/bin/env bash
# Prototype: split the Pi4 agents into continue / install / untouched / remove (JSON on stdout, no mutation).
# Env: KNOWN, ENABLED (E), REQUESTED (Q), CUTOVER (0|1), COMPOSE_PROJECT, PROJECT_DIR, RECORD_PATH, SCHEME.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
: "${KNOWN:?}" "${CUTOVER:=0}"
cont="" inst="" untouched="" remove="" stop=""
note_stop() { [[ -n "$stop" ]] || stop="$1"; }
emit() {
  if [[ -n "$stop" ]]; then cont="" inst="" untouched="" remove=""; fi
  local reason=null; [[ -n "$stop" ]] && reason="\"$stop\""
  printf '{"continue": %s, "install": %s, "untouched": %s, "remove": %s, "stop_reason": %s}\n' \
    "$(arr $cont)" "$(arr $inst)" "$(arr $untouched)" "$(arr $remove)" "$reason"
}
# A1 does not look at leftovers of disabled agents; the other schemes do.
leftover_check=1; [[ "$SCHEME" == A1 ]] && leftover_check=0

services="$(list_services)" || { note_stop docker_error; emit; exit 0; }
for svc in $KNOWN; do
  count="$(printf '%s\n' "$services" | grep -cx "$svc" || true)"
  if in_list "$svc" "${ENABLED-}" && in_list "$svc" "${REQUESTED-}"; then
    if marker_set "$svc"; then
      if [[ "$count" -eq 0 ]]; then note_stop "continue_zero_containers:$svc"
      elif [[ "$count" -ge 2 ]]; then note_stop "multiple_containers:$svc"
      else cont="$cont $svc"; fi
    elif [[ "$svc" == torque-agent ]]; then note_stop "torque_install_unsupported:$svc"
    elif [[ "$count" -ge 2 ]]; then note_stop "multiple_containers:$svc"
    else inst="$inst $svc"; fi
  elif in_list "$svc" "${ENABLED-}"; then
    untouched="$untouched $svc"
  elif [[ "$svc" == nfc-agent ]]; then
    untouched="$untouched $svc"   # NFC is never removed
  elif marker_set "$svc" || { [[ "$leftover_check" -eq 1 ]] && { [[ "$count" -gt 0 ]] || has_env "$svc"; }; }; then
    if [[ "$CUTOVER" -eq 1 ]]; then untouched="$untouched $svc"; else remove="$remove $svc"; fi
  fi
done
if [[ "$CUTOVER" -eq 1 && -n "$inst" ]]; then note_stop "install_in_cutover:${inst# }"; fi
emit
