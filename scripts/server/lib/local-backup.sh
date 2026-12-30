#!/bin/bash

archive_photos() (
  local source_dir=$1 output=$2 temp part
  local -a parts=()
  for part in photos thumbnails; do
    if [[ -d "$source_dir/$part" ]]; then
      parts+=("$part")
    fi
  done
  temp=$(mktemp "$output.tmp.XXXXXXXX") || return 1
  trap 'rm -f -- "$temp"' EXIT
  tar -czf "$temp" -C "$source_dir" "${parts[@]}" || return 1
  ln -- "$temp" "$output"
)

local_backup_name() {
  case "$1" in
    db) echo "db_backup_$2.sql.gz" ;;
    photos|assembly-procedure-assets|work-instruction-assets) echo "${1}_backup_$2.tar.gz" ;;
    api|web|nfc_agent|docker) echo "${1}_env_$2.env" ;;
    *) return 1 ;;
  esac
}

prune_local_backups() {
  local directory=$1 days=$2 mode=$3 digit='[0-9]' stamp name kind
  stamp="$digit$digit$digit$digit$digit$digit$digit${digit}_$digit$digit$digit$digit$digit$digit"
  local -a kinds=(photos api web nfc_agent) matches=()
  if [[ "$mode" == encrypted ]]; then
    kinds+=(db assembly-procedure-assets work-instruction-assets)
  else
    kinds+=(docker)
  fi
  for kind in "${kinds[@]}"; do
    name=$(local_backup_name "$kind" "$stamp")
    matches+=(-name "$name" -o)
    if [[ "$mode" == encrypted ]]; then
      matches+=(-name "$name.gpg" -o)
    fi
  done
  find "$directory" -maxdepth 1 -type f -mtime "+$days" \( "${matches[@]}" -false \) -delete

  # BackupService.buildPath: kind/ISO timestamp[-label]/source. Only the
  # previously expired extensions, never arbitrary nested files or links.
  local iso="2[0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]T[0-2][0-9]-[0-5][0-9]-[0-5][0-9]-$digit$digit${digit}Z"
  for kind in database file; do
    [[ -d "$directory/$kind" && ! -L "$directory/$kind" ]] || continue
    name='*.sql.gz'
    if [[ "$kind" == file ]]; then name='.env'; fi
    (cd "$directory/$kind" && find . -mindepth 2 -maxdepth 2 -type f -mtime "+$days" \
      \( -path "./$iso/*" -o -path "./$iso-*/*" \) -name "$name" -delete)
  done
}

restore_sql_dump() {
  [[ -s "$2" ]] || { echo "復旧用SQLが空です" >&2; return 1; }
  docker compose -f "$1/infrastructure/docker/docker-compose.server.yml" exec -T db \
    psql -X -U postgres -d "${3:?復旧先DB名が必要です}" --set ON_ERROR_STOP=on --single-transaction --file=- < "$2"
}
