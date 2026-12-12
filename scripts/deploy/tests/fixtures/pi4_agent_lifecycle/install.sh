#!/usr/bin/env bash
# Prototype: install one agent (dir, .env, container, then the mark for A schemes). Prints "fresh <agent>" or
# "leftover <agent>" (one container existed: a rollback tag is made and rollback restarts it instead of removing it).
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
agent="$1"
count="$(list_services | grep -cx "$agent" || true)"
kind=fresh
if [[ "$count" -eq 1 ]]; then
  kind=leftover
  boundary "install:$agent:tag"
  docker image tag "$(docker inspect --format '{{.Image}}' "$(container_ids "$agent")")" "raspi-standard-rollback:run-$agent"
fi
if [[ ! -d "$PROJECT_DIR/clients/$agent" ]]; then boundary "install:$agent:mkdir"; mkdir -p "$PROJECT_DIR/clients/$agent"; fi
boundary "install:$agent:env"
printf 'AGENT=%s\n' "$agent" > "$(env_file "$agent").tmp"; mv "$(env_file "$agent").tmp" "$(env_file "$agent")"
boundary "install:$agent:up"
docker compose --project-directory "$PROJECT_DIR" up -d "$agent"
if [[ "$SCHEME" != B ]]; then boundary "install:$agent:record"; record_add "$agent"; fi
echo "$kind $agent"
