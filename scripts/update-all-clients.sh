#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[ -f "${HOME:-}/.config/pi5-merge-hold" ] && exec bash "${PROJECT_ROOT}/scripts/release-gate/mac/with_merge_hold.sh" "${PROJECT_ROOT}/scripts/deploy/standard-ansible-release.py" "$@"
exec python3 "${PROJECT_ROOT}/scripts/deploy/standard-ansible-release.py" "$@"
