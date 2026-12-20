#!/usr/bin/env bash
set -euo pipefail

WORKER_MARKER="${BLUE_REMOTE_WORKER_MARKER_PATH:-/srv/dgx/system-prod/state/blue-remote-worker.json}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ -f "${WORKER_MARKER}" ]]; then
  ADAPTER="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("adapter", ""))' "${WORKER_MARKER}")"
  case "${ADAPTER}" in
    ds41f_1214_tp2)
      [[ -x "${SCRIPT_DIR}/ds41f-1214-adapter.sh" ]] || { echo "ds41f-1214-adapter.sh missing: install it with DGXSparkControlPlane infra/dgx-manual/ds41f-1214" >&2; exit 1; }
      exec "${SCRIPT_DIR}/ds41f-1214-adapter.sh" stop ;;
    business_spark_ds41f_1214) exec python3 "${SCRIPT_DIR}/business_ds41f_1214.py" stop ;;
  esac
fi
if [[ "${BUSINESS_DEEPSEEK_SWITCH_ENABLED:-false}" == true || "${BUSINESS_DEEPSEEK_SWITCH_ENABLED:-0}" == 1 ]]; then
  MARKER_VERIFIED=false
  if [[ -f "${WORKER_MARKER}" ]] && python3 -c 'import json,sys; sys.exit(0 if json.load(open(sys.argv[1])).get("business") is True else 1)' "${WORKER_MARKER}"; then
    DGX_BUSINESS_GENERATION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["generation"])' "${WORKER_MARKER}")" \
      python3 "${SCRIPT_DIR}/business_tensorfold.py" stop
    rm -f -- "${WORKER_MARKER}"
    exit 0
  fi
fi

CONTAINER_NAME="${BLUE_CONTAINER_NAME:-${TRTLLM_CONTAINER_NAME:-system-prod-trtllm}}"
MODE="${BLUE_SERVER_MODE:-${TRTLLM_SERVER_MODE:-container}}"
PID_PATH="${BLUE_SERVER_PID_PATH:-${TRTLLM_SERVER_PID_PATH:-/srv/dgx/system-prod/logs/trtllm-server.pid}}"

if [[ "${MODE}" == "host" ]]; then
  if [[ ! -e "${WORKER_MARKER}" && "${BUSINESS_DEEPSEEK_SWITCH_ENABLED:-}" =~ ^(true|1)$ && "${BUSINESS_DS41F_1214_SWITCH_ENABLED:-}" =~ ^(true|1)$ ]]; then
    python3 "${SCRIPT_DIR}/business_ds41f_1214.py" verify-empty
  fi
  if [[ ! -f "${PID_PATH}" ]]; then
    echo "pid file not found: ${PID_PATH}"
    exit 0
  fi
  PID="$(tr -d '\n' < "${PID_PATH}")"
  if [[ -n "${PID}" ]] && kill -0 "${PID}" 2>/dev/null; then
    kill "${PID}" 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      if ! kill -0 "${PID}" 2>/dev/null; then
        break
      fi
      sleep 1
    done
    kill -9 "${PID}" 2>/dev/null || true
    sleep 1
  fi
  if [[ -n "${PID}" ]] && kill -0 "${PID}" 2>/dev/null; then
    echo "failed to stop pid=${PID}" >&2
    rm -f "${PID_PATH}"
    exit 1
  fi
  rm -f "${PID_PATH}"
  echo "stopped pid=${PID:-unknown}"
  exit 0
fi

EXISTING_NAME="$(docker ps -a --filter "name=^/${CONTAINER_NAME}$" --format '{{.Names}}' | tr -d '\r')"
if [[ "${EXISTING_NAME}" != "${CONTAINER_NAME}" ]]; then
  echo "container not found: ${CONTAINER_NAME}"
elif ! docker rm -f "${CONTAINER_NAME}" >/dev/null; then
  echo "docker rm failed for container=${CONTAINER_NAME}" >&2
  exit 1
else
  echo "stopped container=${CONTAINER_NAME}"
fi

WORKER_MARKER="${BLUE_REMOTE_WORKER_MARKER_PATH:-/srv/dgx/system-prod/state/blue-remote-worker.json}"
if [[ -f "${WORKER_MARKER}" ]]; then
  WORKER_DATA="$(python3 - "${WORKER_MARKER}" <<'PY'
import json
import re
import shlex
import sys
from pathlib import Path

marker = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
target = marker["sshTarget"]
if not isinstance(target, str) or not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]*@[a-zA-Z0-9_][a-zA-Z0-9_.-]*", target):
    raise SystemExit("invalid worker sshTarget in marker")
if "adapter" not in marker:
    name = marker["containerName"]
    if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", name):
        raise SystemExit("invalid worker containerName in marker")
    command = ["docker", "rm", "-f", name]
elif marker["adapter"] in ("dsv41_tensorfold_2x", "glm53_tensorfold_2x"):
    for key in ("cloneDir", "venvBin"):
        if key == "venvBin" and key not in marker:
            continue
        path = marker.get(key)
        if not isinstance(path, str) or not path.startswith("/") or ":" in path or "\n" in path:
            raise SystemExit(f"invalid {key} in marker")
    command = [
        "sh", "-eu", "-c",
        'cd "$1"; if [ -n "$2" ]; then export PATH="$2:$PATH"; fi; exec ./stop.sh',
        "sh", marker["cloneDir"], marker.get("venvBin", ""),
    ]
else:
    raise SystemExit("unsupported adapter in worker marker")
print(target)
print(shlex.join(command))
PY
  )"
  WORKER_TARGET="${WORKER_DATA%%$'\n'*}"
  WORKER_COMMAND="${WORKER_DATA#*$'\n'}"
  if ! ssh -o BatchMode=yes -o ConnectTimeout=10 -- "${WORKER_TARGET}" "${WORKER_COMMAND}"; then
    echo "failed to stop remote worker at ${WORKER_TARGET}; retaining marker ${WORKER_MARKER}" >&2
    exit 1
  fi
  if [[ "${BUSINESS_DEEPSEEK_SWITCH_ENABLED:-false}" == true || "${BUSINESS_DEEPSEEK_SWITCH_ENABLED:-0}" == 1 ]]; then
    python3 "${SCRIPT_DIR}/resource_state.py" verify-stop "${WORKER_MARKER}" "${CONTAINER_NAME}"
    MARKER_VERIFIED=true
  fi
  rm -f -- "${WORKER_MARKER}"
fi

if [[ "${BUSINESS_DEEPSEEK_SWITCH_ENABLED:-false}" == true || "${BUSINESS_DEEPSEEK_SWITCH_ENABLED:-0}" == 1 ]]; then
  if [[ "${MARKER_VERIFIED}" != true ]]; then
    python3 "${SCRIPT_DIR}/resource_state.py" verify-empty "${CONTAINER_NAME}"
  fi
fi
