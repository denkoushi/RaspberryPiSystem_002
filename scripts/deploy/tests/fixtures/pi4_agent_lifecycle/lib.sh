#!/usr/bin/env bash
# Shared helpers for the M0 Pi4 agent lifecycle prototypes (written to be lifted into Ansible shell tasks).
# Env: STATE (fake-docker state + boundary counter), PROJECT_DIR, RECORD_PATH, COMPOSE_PROJECT,
#      SCHEME (A1|A2|A3|B), FAIL_AT (interrupt before the Nth mutation; 0 = never).
set -euo pipefail

# Call before every mutation. Numbers the mutations of one run; FAIL_AT=n stops the run before mutation n.
boundary() {
  local n=0
  [[ -f "$STATE/boundary_n" ]] && n="$(cat "$STATE/boundary_n")"
  n=$((n + 1))
  echo "$n" > "$STATE/boundary_n"
  echo "$1" >> "$STATE/boundary_log"
  if [[ "${FAIL_AT:-0}" -eq "$n" ]]; then
    echo "interrupted before: $1" >&2
    exit 75
  fi
}

arr() { local s="" x; for x in "$@"; do s="${s:+$s, }\"$x\""; done; printf '[%s]' "$s"; }
in_list() { case " $2 " in *" $1 "*) return 0;; esac; return 1; }

# One query for the whole project; the one-off containers of agent_images.yml are labelled oneoff=True.
# Prints one service name per normal container. A docker failure is a non-zero exit, never "0 containers".
list_services() {
  docker ps --all \
    --filter "label=com.docker.compose.project=${COMPOSE_PROJECT}" \
    --filter "label=com.docker.compose.oneoff=False" \
    --format '{{.Label "com.docker.compose.service"}}'
}
container_ids() {
  docker ps --all \
    --filter "label=com.docker.compose.project=${COMPOSE_PROJECT}" \
    --filter "label=com.docker.compose.service=$1" \
    --filter "label=com.docker.compose.oneoff=False" \
    --quiet
}

env_file() { echo "$PROJECT_DIR/clients/$1/.env"; }
has_env() { [[ -f "$(env_file "$1")" ]]; }
in_record() { [[ -f "$RECORD_PATH" ]] && grep -qx "$1" "$RECORD_PATH"; }

# The "installed" mark M: the record file (A1/A2/A3) or the .env file (B).
marker_set() {
  if [[ "$SCHEME" == B ]]; then has_env "$1"; else in_record "$1"; fi
}
record_add() {
  { [[ -f "$RECORD_PATH" ]] && cat "$RECORD_PATH"; echo "$1"; } > "$RECORD_PATH.tmp"
  mv "$RECORD_PATH.tmp" "$RECORD_PATH"
}
record_remove() {
  grep -vx "$1" "$RECORD_PATH" > "$RECORD_PATH.tmp" || true
  mv "$RECORD_PATH.tmp" "$RECORD_PATH"
}
