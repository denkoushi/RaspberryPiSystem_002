#!/usr/bin/env bash
set +x # Never trace credentials, even when invoked with bash -x.
set -euo pipefail

# クライアントデバイスをサーバーに登録するスクリプト
# Pi5で実行（ansible.cfgのVault設定でcontroller上の変数を解決する）:
#   cd /opt/RaspberryPiSystem_002/infrastructure/ansible
#   REGISTER_CLIENT_HOST=raspi4-assembly-02 DRY_RUN=1 ../../scripts/register-clients.sh
#   REGISTER_CLIENT_HOST=raspi4-assembly-02 ../../scripts/register-clients.sh
# 実行するとユーザー名・パスワード・ワンタイムコード(6桁)を聞かれる（入力は表示されない）。
# 事前にexportする場合は ADMIN_ACCESS_TOKEN、または ADMIN_USERNAME / ADMIN_PASSWORD / ADMIN_TOTP_CODE を使う。
# APIは稼働中のblue/greenスロットのコンテナに自動で接続する。必要時のみAPI_BASE_URLかSERVER_IPを指定する。
# DRY_RUNもVaultの解決は行うが、APIへの接続・登録は行わない。キーは表示しない。

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# APIベースURLは以下の優先順位で決定する：
# 1. 環境変数 API_BASE_URL（最優先）
# 2. 環境変数 SERVER_IP があれば https://SERVER_IP/api（Caddy経由）
# 3. 稼働中のAPIスロット(api-blue/api-green)のコンテナIP:8080（Pi5上。DRY_RUN時は求めない）
PROJECT_DIR="${PROJECT_DIR:-/opt/RaspberryPiSystem_002}"
ACTIVE_GATEWAY_CONFIG="${ACTIVE_GATEWAY_CONFIG:-${PROJECT_DIR}/logs/deploy/bluegreen/Caddyfile}"
ACTIVE_API_RESOLVER="${ACTIVE_API_RESOLVER:-${PROJECT_DIR}/scripts/server/resolve-active-backup-api.py}"
API_BASE_URL="${API_BASE_URL:-}"
if [ -z "${API_BASE_URL}" ] && [ -n "${SERVER_IP:-}" ]; then
  API_BASE_URL="https://${SERVER_IP}/api"
fi

resolve_active_api_base_url() {
  local slot containers container_count container_id ip
  if ! slot="$(python3 "${ACTIVE_API_RESOLVER}" "${ACTIVE_GATEWAY_CONFIG}" 2>/dev/null)"; then
    echo "[ERROR] Could not determine the active API slot. Set API_BASE_URL or SERVER_IP." >&2
    return 1
  fi
  case "${slot}" in
    api-blue|api-green) ;;
    *)
      echo "[ERROR] Unexpected API slot. Set API_BASE_URL or SERVER_IP." >&2
      return 1
      ;;
  esac
  containers="$(docker ps --filter label=com.docker.compose.project=bluegreen \
    --filter "label=com.docker.compose.service=${slot}" -q 2>/dev/null)" || containers=""
  container_count="$(printf '%s\n' "${containers}" | grep -c . || true)"
  if [ "${container_count}" -ne 1 ]; then
    echo "[ERROR] Expected exactly one running ${slot} container, found ${container_count}." >&2
    return 1
  fi
  container_id="$(printf '%s' "${containers}" | head -n 1)"
  ip="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' "${container_id}" 2>/dev/null |
    awk '{print $1}')" || ip=""
  if [ -z "${ip}" ]; then
    echo "[ERROR] Could not read the IP address of the ${slot} container." >&2
    return 1
  fi
  API_BASE_URL="http://${ip}:8080/api"
}

# TLS verification is the default. CURL_INSECURE=1 is an explicit emergency
# override and must never be placed in tracked production configuration.
CURL_INSECURE="${CURL_INSECURE:-0}"

curl_common_opts=(-sS)
if [[ "${CURL_INSECURE}" == "1" ]]; then
  echo "[WARN] TLS certificate verification is explicitly disabled for this run." >&2
  curl_common_opts+=(-k)
fi

ADMIN_ACCESS_TOKEN="${ADMIN_ACCESS_TOKEN:-}"
ADMIN_USERNAME="${ADMIN_USERNAME:-}"
ADMIN_PASSWORD="${ADMIN_PASSWORD:-}"
ADMIN_TOTP_CODE="${ADMIN_TOTP_CODE:-}"
DRY_RUN="${DRY_RUN:-0}"
REGISTER_CLIENT_HOST="${REGISTER_CLIENT_HOST:-}"

is_truthy() {
  local value="${1:-}"
  case "${value}" in
    1|true|TRUE|yes|YES|on|ON) return 0 ;;
    *) return 1 ;;
  esac
}

is_invalid_client_key() {
  local key="${1:-}"
  local compact_key="${key//[[:space:]]/}"

  # 未解決テンプレートや空値を弾いて、誤登録の増殖を防ぐ
  if [ -z "${compact_key}" ]; then
    return 0
  fi
  if [ "${#compact_key}" -lt 8 ]; then
    return 0
  fi
  if needs_resolution "${key}"; then
    return 0
  fi
  return 1
}

needs_resolution() {
  [[ "$1" == *"{{"* || "$1" == *"}}"* || "$1" == *"{%"* || "$1" == *"%}"* ||
     "$1" == *"vault_"* || "$1" == *'$ANSIBLE_VAULT'* || "$1" == *"__ansible_vault"* ]]
}

resolve_inventory_var() {
  local host="$1" variable="$2" output
  # debug is a controller action: no SSH, facts, or remote module execution.
  # Capture its one-line JSON and disable log/callback output that could retain keys.
  if ! output="$(cd "${PROJECT_ROOT}/infrastructure/ansible" &&
    ANSIBLE_LOG_PATH=/dev/null ANSIBLE_DEBUG=0 ANSIBLE_VERBOSITY=0 \
    ANSIBLE_NOCOLOR=1 ANSIBLE_STDOUT_CALLBACK=oneline \
    ANSIBLE_CALLBACKS_ENABLED=ansible.builtin.oneline ANSIBLE_LOAD_CALLBACK_PLUGINS=0 \
    ansible -i "${inventory_path}" "${host}" -c local -o \
      -m ansible.builtin.debug -a "var=${variable}" 2>/dev/null)"; then
    return 1
  fi
  python3 /dev/fd/3 "${host}" "${variable}" 3<<'PY' <<<"${output}" 2>/dev/null
import json
import sys

try:
    host, variable = sys.argv[1:]
    prefix = host + " | SUCCESS => "
    records = [line[len(prefix):] for line in sys.stdin if line.startswith(prefix)]
    if len(records) != 1:
        raise ValueError()
    result = json.loads(records[0])
    value = result[variable]
    if result.get("failed") or not isinstance(value, str) or "VARIABLE IS NOT DEFINED" in value:
        raise ValueError()
    print(value)
except (ValueError, KeyError, TypeError):
    sys.exit(1)
PY
}

if is_truthy "${DRY_RUN}"; then
  TOKEN=""
  echo "[INFO] DRY_RUN is enabled. API login is skipped."
else
  if [ -z "${API_BASE_URL}" ]; then
    resolve_active_api_base_url || exit 1
  fi
  if [ -n "${ADMIN_ACCESS_TOKEN}" ]; then
    TOKEN="${ADMIN_ACCESS_TOKEN}"
    echo "[INFO] Using the explicitly supplied administrator access token."
  else
    have_tty=0
    if { : </dev/tty; } 2>/dev/null; then
      have_tty=1
    fi
    if [ -z "${ADMIN_USERNAME}" ] && [ "${have_tty}" = "1" ]; then
      printf 'ユーザー名: ' >/dev/tty
      IFS= read -r ADMIN_USERNAME </dev/tty || ADMIN_USERNAME=""
    fi
    if [ -z "${ADMIN_PASSWORD}" ] && [ "${have_tty}" = "1" ]; then
      printf 'パスワード: ' >/dev/tty
      IFS= read -rs ADMIN_PASSWORD </dev/tty || ADMIN_PASSWORD=""
      printf '\n' >/dev/tty
    fi
    if [ -z "${ADMIN_USERNAME}" ] || [ -z "${ADMIN_PASSWORD}" ]; then
      echo "[ERROR] Set ADMIN_ACCESS_TOKEN or both ADMIN_USERNAME and ADMIN_PASSWORD." >&2
      exit 1
    fi
    if [ -z "${ADMIN_TOTP_CODE}" ] && [ "${have_tty}" = "1" ]; then
      printf 'ワンタイムコード(6桁): ' >/dev/tty
      IFS= read -rs ADMIN_TOTP_CODE </dev/tty || ADMIN_TOTP_CODE=""
      printf '\n' >/dev/tty
    fi
    echo "[INFO] Logging in to API..."
    # Secrets go through the environment and stdin, never through jq or curl arguments.
    if ! login_payload="$(REGISTER_LOGIN_USERNAME="${ADMIN_USERNAME}" REGISTER_LOGIN_PASSWORD="${ADMIN_PASSWORD}" \
      REGISTER_LOGIN_TOTP="${ADMIN_TOTP_CODE}" jq -cn \
      '{username: env.REGISTER_LOGIN_USERNAME, password: env.REGISTER_LOGIN_PASSWORD}
       + (if env.REGISTER_LOGIN_TOTP != "" then {totpCode: env.REGISTER_LOGIN_TOTP} else {} end)')"; then
      echo "[ERROR] Failed to build the login request" >&2
      exit 1
    fi
    if ! login_response="$(printf '%s' "${login_payload}" | curl "${curl_common_opts[@]}" -X POST "${API_BASE_URL}/auth/login" \
      -H "Content-Type: application/json" \
      --data-binary @- 2>/dev/null)"; then
      echo "[ERROR] Failed to reach the login API" >&2
      exit 1
    fi
    if ! TOKEN="$(printf '%s' "${login_response}" | jq -r '.accessToken // empty' 2>/dev/null)"; then
      TOKEN=""
    fi
    unset login_response login_payload ADMIN_PASSWORD ADMIN_TOTP_CODE
  fi

  if [ -z "$TOKEN" ] || [ "$TOKEN" = "null" ]; then
    echo "[ERROR] Failed to get access token"
    exit 1
  fi

  echo "[INFO] Access token obtained"
fi

# 管理者APIを呼ぶ。本文は標準入力、トークンはcurlの設定(-K)で渡し、どちらもプロセスの引数に載せない。
admin_api_request() {
  local method="$1" url="$2"
  curl "${curl_common_opts[@]}" -X "${method}" "${url}" \
    -K <(printf 'header = "Authorization: Bearer %s"\n' "${TOKEN}") \
    -H "Content-Type: application/json" \
    --data-binary @- 2>/dev/null
}

# クライアントデバイスを登録
register_client() {
  local name="$1"
  local api_key="$2"
  local location="$3"
  local kiosk_initial_route="${4:-}"
  local status_client_id="${5:-}"

  echo "[INFO] Registering client: ${name}"

  case "${kiosk_initial_route}" in
    ""|borrow_tag|borrow_photo|leader_order_board|assembly|self_inspection|production_schedule) ;;
    *)
      echo "[ERROR] Invalid kiosk_initial_route for ${name}: ${kiosk_initial_route}" >&2
      return 1
      ;;
  esac

  if is_truthy "${DRY_RUN}"; then
    echo "[INFO] [DRY-RUN] Skip API call for client=${name}, clientId=${status_client_id}, key: resolved (redacted)"
    return 0
  fi
  
  # クライアントデバイスを登録（管理者専用 POST /clients）
  local response payload
  if ! payload="$(REGISTER_CLIENT_KEY="${api_key}" jq -cn --arg name "${name}" --arg location "${location}" \
    --arg clientId "${status_client_id}" \
    '{apiKey: env.REGISTER_CLIENT_KEY, name: $name, location: $location, statusClientId: $clientId}')"; then
    echo "[ERROR] Failed to build the registration request for ${name}" >&2
    return 1
  fi
  if ! response="$(printf '%s' "${payload}" | admin_api_request POST "${API_BASE_URL}/clients")"; then
    echo "[ERROR] Failed to reach the API while registering ${name}" >&2
    return 1
  fi

  if echo "$response" | jq -e '.error' > /dev/null 2>&1; then
    echo "[ERROR] Failed to register client ${name}" >&2
    return 1
  fi

  if [ -n "${kiosk_initial_route}" ]; then
    local client_id route_response
    client_id="$(echo "$response" | jq -r '.client.id // empty' 2>/dev/null)"
    if [ -z "${client_id}" ]; then
      echo "[ERROR] Registered client ${name} response did not include client.id" >&2
      return 1
    fi
    if ! route_response="$(printf '{"kioskInitialRoute":"%s"}' "${kiosk_initial_route}" |
      admin_api_request PUT "${API_BASE_URL}/clients/${client_id}")"; then
      echo "[ERROR] Failed to reach the API while setting the kiosk initial route for ${name}" >&2
      return 1
    fi
    if ! echo "$route_response" | jq -e --arg route "${kiosk_initial_route}" '.client.kioskInitialRoute == $route' > /dev/null 2>&1; then
      echo "[ERROR] Failed to set kiosk initial route for ${name}" >&2
      return 1
    fi
  fi

  echo "[SUCCESS] Client ${name} registered successfully"
}

inventory_path="${PROJECT_ROOT}/infrastructure/ansible/inventory.yml"

read_hosts_from_inventory() {
  local path="$1"
  local resolved_inventory
  if ! command -v ansible-inventory >/dev/null 2>&1; then
    echo '{"error":"ansible_inventory_missing"}'
    return 2
  fi
  if ! resolved_inventory="$(cd "${PROJECT_ROOT}/infrastructure/ansible" &&
    ANSIBLE_LOG_PATH=/dev/null ANSIBLE_DEBUG=0 ANSIBLE_VERBOSITY=0 \
    ansible-inventory -i "${path}" --list 2>/dev/null)"; then
    echo '{"error":"inventory_resolution_failed"}'
    return 2
  fi
  python3 /dev/fd/3 3<<'PY' <<<"${resolved_inventory}"
import json
import sys

inv = json.load(sys.stdin)
hostvars = inv.get("_meta", {}).get("hostvars", {})
items = []
for host_name, host_vars in hostvars.items():
    if not isinstance(host_vars, dict):
        continue
    client_id = host_vars.get("status_agent_client_id")
    client_key = host_vars.get("status_agent_client_key")
    location = host_vars.get("status_agent_location") or ""
    kiosk_initial_route = host_vars.get("kiosk_initial_route") or ""
    if not client_id or not client_key:
        continue

    # nameは管理画面上の表示名として使われる。まずはホスト名を採用（locationは別項目）
    items.append(
        {
            "host": host_name,
            "name": host_name,
            "clientId": str(client_id),
            "clientKey": str(client_key),
            "location": str(location),
            "kioskInitialRoute": str(kiosk_initial_route),
        }
    )

for item in sorted(items, key=lambda x: x["host"]):
    print(json.dumps(item, ensure_ascii=False))
PY
}

if [ -f "${inventory_path}" ]; then
  echo "[INFO] Reading device information from inventory.yml..."
  inventory_jsonl="$(read_hosts_from_inventory "${inventory_path}" || true)"

  if echo "${inventory_jsonl}" | jq -e 'select(.error)' >/dev/null 2>&1; then
    echo "[ERROR] Could not resolve inventory.yml with ansible-inventory." >&2
    exit 1
  fi

  if [ -n "${inventory_jsonl}" ]; then
    if [ -n "${REGISTER_CLIENT_HOST}" ]; then
      inventory_jsonl="$(printf '%s\n' "${inventory_jsonl}" | jq -c --arg host "${REGISTER_CLIENT_HOST}" 'select(.host == $host)')"
      if [ -z "${inventory_jsonl}" ]; then
        echo "[ERROR] REGISTER_CLIENT_HOST was not found in inventory: ${REGISTER_CLIENT_HOST}" >&2
        exit 1
      fi
    fi
    echo "${inventory_jsonl}" | while IFS= read -r line; do
      [ -z "${line}" ] && continue
      name="$(echo "${line}" | jq -r '.name')"
      status_client_id="$(echo "${line}" | jq -r '.clientId')"
      client_key="$(echo "${line}" | jq -r '.clientKey')"
      location="$(echo "${line}" | jq -r '.location')"
      kiosk_initial_route="$(echo "${line}" | jq -r '.kioskInitialRoute')"
      if needs_resolution "${client_key}"; then
        if ! client_key="$(resolve_inventory_var "${name}" status_agent_client_key)"; then
          echo "[WARN] Skip client ${name}: could not resolve status_agent_client_key on controller" >&2
          continue
        fi
      fi
      if is_invalid_client_key "${client_key}"; then
        echo "[WARN] Skip client ${name}: unresolved/invalid status_agent_client_key" >&2
        continue
      fi
      if needs_resolution "${location}"; then
        if ! location="$(resolve_inventory_var "${name}" status_agent_location)" || needs_resolution "${location}"; then
          echo "[WARN] Skip client ${name}: could not resolve status_agent_location on controller" >&2
          continue
        fi
      fi
      register_client "${name}" "${client_key}" "${location}" "${kiosk_initial_route}" "${status_client_id}"
    done
  else
    if [ -n "${REGISTER_CLIENT_HOST}" ]; then
      echo "[ERROR] Could not select REGISTER_CLIENT_HOST because inventory parsing returned no hosts: ${REGISTER_CLIENT_HOST}" >&2
      exit 1
    fi
    echo "[ERROR] No resolved status-agent hosts were found in inventory.yml." >&2
    exit 1
  fi
else
  if [ -n "${REGISTER_CLIENT_HOST}" ]; then
    echo "[ERROR] inventory.yml not found; cannot select REGISTER_CLIENT_HOST=${REGISTER_CLIENT_HOST}" >&2
    exit 1
  fi
  echo "[ERROR] inventory.yml not found." >&2
  exit 1
fi

echo "[INFO] Client registration completed"
