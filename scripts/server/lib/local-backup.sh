#!/bin/bash

archive_photos() (
  set -e
  local source_dir=$1 output=$2 temp part
  local -a parts=()
  for part in photos thumbnails; do
    if [[ -d "$source_dir/$part" ]]; then
      parts+=("$part")
    fi
  done
  temp=$(mktemp "$output.tmp.XXXXXXXX")
  trap 'rm -f -- "$temp"' EXIT
  tar -czf "$temp" -C "$source_dir" "${parts[@]}"
  ln -- "$temp" "$output"
)

prune_local_backups() {
  local directory=$1 days=$2 mode=$3 digit='[0-9]' stamp name
  stamp="$digit$digit$digit$digit$digit$digit$digit${digit}_$digit$digit$digit$digit$digit$digit"
  local -a names=("photos_backup_$stamp.tar.gz" "api_env_$stamp.env" "web_env_$stamp.env" "nfc_agent_env_$stamp.env")
  if [[ "$mode" == encrypted ]]; then
    names+=("db_backup_$stamp.sql.gz" "assembly-procedure-assets_backup_$stamp.tar.gz"
            "work-instruction-assets_backup_$stamp.tar.gz")
    names+=("${names[@]/%/.gpg}")
  else
    names+=("docker_env_$stamp.env")
  fi
  local -a matches=()
  for name in "${names[@]}"; do
    matches+=(-name "$name" -o)
  done
  find "$directory" -maxdepth 1 -type f -mtime "+$days" \( "${matches[@]}" -false \) -delete
}
