#!/usr/bin/env bash
# Prototype: undo an install. FRESH agents are removed (same order as remove.sh); LEFTOVER and CONTINUE agents are restarted.
set -euo pipefail
here="$(dirname "${BASH_SOURCE[0]}")"
. "$here/lib.sh"
for agent in ${FRESH-}; do "$here/remove.sh" "$agent"; done
for agent in ${LEFTOVER-} ${CONTINUE-}; do
  boundary "rollback:$agent:restart"
  docker compose --project-directory "$PROJECT_DIR" up -d "$agent"
done
