# shellcheck shell=bash
# 稼働中(Caddyfileが指す)APIスロットを求める共通関数。呼び出し側が先に PROJECT_DIR を決めてから source する。
# 設定値は環境変数で上書きさせない。resolver の stderr は握りつぶさず、呼び出し側で扱いを決める。
ACTIVE_GATEWAY_CONFIG="${PROJECT_DIR}/logs/deploy/bluegreen/Caddyfile"
ACTIVE_API_RESOLVER="${PROJECT_DIR}/scripts/server/resolve-active-backup-api.py"

resolve_active_api_slot() {
  local slot
  slot="$(python3 "${ACTIVE_API_RESOLVER}" "${ACTIVE_GATEWAY_CONFIG}")" || return 1
  case "${slot}" in
    api-blue|api-green) printf '%s\n' "${slot}" ;;
    *) return 1 ;;
  esac
}
