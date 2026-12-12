#!/usr/bin/env bash
# Prototype: remove one agent. Order by scheme: A1/A2 record, containers, .env; A3 containers, .env, record; B containers, .env (marker last).
# Every mutation is preceded by `boundary`, so FAIL_AT can interrupt between any two steps.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
agent="$1"
drop_record() { if [[ "$SCHEME" != B ]] && in_record "$agent"; then boundary "remove:$agent:record"; record_remove "$agent"; fi; }
drop_containers() {
  local ids id; ids="$(container_ids "$agent")"
  for id in $ids; do boundary "remove:$agent:container"; docker rm --force "$id"; done
}
drop_env() { if has_env "$agent"; then boundary "remove:$agent:env"; rm -f "$(env_file "$agent")"; fi; }
case "$SCHEME" in
  A1|A2) drop_record; drop_containers; drop_env ;;
  A3) drop_containers; drop_env; drop_record ;;
  B) drop_containers; drop_env ;;
  *) echo "unknown SCHEME" >&2; exit 2 ;;
esac
