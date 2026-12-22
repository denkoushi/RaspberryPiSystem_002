#!/bin/bash
# Mirror the encrypted Google Drive DR repository to Oracle Object Storage.
# Files that restic pruned from Google Drive are deleted from the bucket too. The bucket must keep
# deleted files as previous versions (versioning plus a 7-day lifecycle rule); see KB-416.
set -euo pipefail
export LC_ALL=C

fail() { echo "RESULT=FAILED: $*"; exit 1; }

CONF=${ORACLE_DR_RCLONE_CONFIG:-/etc/raspi-google-drive-dr/rclone.conf}
PASS=${ORACLE_DR_RESTIC_PASSWORD_FILE:-/etc/raspi-google-drive-dr/restic-password}
ORACLE_ENV=${ORACLE_DR_ENV_FILE:-/etc/raspi-google-drive-dr/oci/oracle.env}
OCI_CONFIG=${ORACLE_DR_OCI_CONFIG:-/etc/raspi-google-drive-dr/oci/config}
RCLONE=${ORACLE_DR_RCLONE:-/opt/raspi-google-drive-dr/bin/rclone-v1.76.0/rclone}
SYSTEMCTL=${ORACLE_DR_SYSTEMCTL:-systemctl}
# Current files only. The rest of the 20 GB free tier is for the previous versions kept for 7 days.
MAX_BYTES=${ORACLE_DR_MAX_BYTES:-$((14 * 1024 * 1024 * 1024))}
# Weekly pruning removes about a quarter of the bucket. A larger share means the source looks wrong.
MAX_DELETE_PERCENT=40
SRC=google-drive:RaspberryPiSystem_002/business-pi5
DEST=oracle:raspi-dr-business-pi5

for file in "$CONF" "$PASS" "$ORACLE_ENV" "$OCI_CONFIG"; do
  [[ -f "$file" && -r "$file" ]] || fail "required file missing or unreadable: $file"
done
[[ -f "$RCLONE" && -x "$RCLONE" ]] || fail "rclone missing or not executable: $RCLONE"
[[ "$MAX_BYTES" =~ ^(0|[1-9][0-9]*)$ ]] || fail "ORACLE_DR_MAX_BYTES must be a non-negative integer"

# A oneshot backup reports "activating" while it runs, which is-active treats as not active.
backup_state=$("$SYSTEMCTL" show -p ActiveState --value raspi-google-drive-dr.service) \
  || fail "could not read Google Drive DR backup state"
case "$backup_state" in
  inactive | failed) ;;
  *) fail "Google Drive DR backup is running (state: $backup_state)" ;;
esac

unset ORACLE_DR_NAMESPACE ORACLE_DR_COMPARTMENT ORACLE_DR_REGION
source "$ORACLE_ENV" || fail "could not load oracle.env"
for variable in ORACLE_DR_NAMESPACE ORACLE_DR_COMPARTMENT ORACLE_DR_REGION; do
  [[ -n "${!variable:-}" ]] || fail "$variable is empty or missing in oracle.env"
done

source_top=$("$RCLONE" --config "$CONF" lsf "$SRC") || fail "could not list the source"
grep -qx config <<<"$source_top" || fail "source has no restic config file"
RCLONE_CONFIG="$CONF" timeout 300 restic -r "rclone:$SRC" --password-file "$PASS" --no-cache --no-lock cat config >/dev/null \
  || fail "our password does not open the source"

export RCLONE_CONFIG_ORACLE_TYPE=oracleobjectstorage
export RCLONE_CONFIG_ORACLE_PROVIDER=user_principal_auth
export RCLONE_CONFIG_ORACLE_NAMESPACE="$ORACLE_DR_NAMESPACE"
export RCLONE_CONFIG_ORACLE_COMPARTMENT="$ORACLE_DR_COMPARTMENT"
export RCLONE_CONFIG_ORACLE_REGION="$ORACLE_DR_REGION"
export RCLONE_CONFIG_ORACLE_CONFIG_FILE="$OCI_CONFIG"
export RCLONE_CONFIG_ORACLE_CONFIG_PROFILE=DEFAULT

# Prints "<file count> <bytes>" of the current files.
measure() {
  "$RCLONE" --config "$CONF" size --json --exclude "locks/**" --fast-list --oos-no-check-bucket "$1" |
    python3 -c 'import json, sys; d = json.load(sys.stdin); print(int(d["count"]), int(d["bytes"]))'
}

# Stop before uploading, so that a bucket that is too large does not keep growing every night.
totals=$(measure "$SRC") || fail "could not measure the source size"
read -r source_count source_bytes <<<"$totals"
[[ "$source_bytes" -le "$MAX_BYTES" ]] || fail "source uses $source_bytes bytes (limit $MAX_BYTES); nothing was copied"
totals=$(measure "$DEST") || fail "could not measure Oracle bucket size"
read -r bucket_count bucket_bytes <<<"$totals"
[[ "$bucket_bytes" -le "$MAX_BYTES" ]] ||
  fail "Oracle bucket uses $bucket_bytes bytes (limit $MAX_BYTES); nothing was copied"

"$RCLONE" --config "$CONF" copy "$SRC" "$DEST" --exclude "locks/**" --immutable --size-only \
  --fast-list --oos-no-check-bucket --transfers 4 --checkers 4 --retries 3 --stats-one-line -v \
  || fail "Oracle copy failed"
"$RCLONE" --config "$CONF" check "$SRC" "$DEST" --one-way --size-only --exclude "locks/**" \
  --fast-list --oos-no-check-bucket || fail "Oracle copy verification failed"

# The bucket now holds every source file, so whatever it has beyond the source was pruned there.
# Count first: --max-delete alone would delete up to the limit before it stops.
totals=$(measure "$DEST") || fail "could not measure Oracle bucket size"
read -r bucket_count bucket_bytes <<<"$totals"
extra_count=$((bucket_count - source_count))
extra_bytes=$((bucket_bytes - source_bytes))
[[ "$extra_count" -ge 0 && "$extra_bytes" -ge 0 ]] || fail "source changed during the copy; nothing was deleted"
if [[ $((extra_count * 100)) -gt $((bucket_count * MAX_DELETE_PERCENT)) ||
  $((extra_bytes * 100)) -gt $((bucket_bytes * MAX_DELETE_PERCENT)) ]]; then
  fail "$extra_count of $bucket_count files ($extra_bytes of $bucket_bytes bytes) are gone from the source, over $MAX_DELETE_PERCENT%; nothing was deleted"
fi
if [[ "$extra_count" -gt 0 ]]; then
  "$RCLONE" --config "$CONF" sync "$SRC" "$DEST" --exclude "locks/**" --immutable --size-only \
    --delete-after --max-delete "$extra_count" --fast-list --oos-no-check-bucket --transfers 4 --checkers 4 \
    --retries 3 --stats-one-line -v || fail "Oracle cleanup failed"
fi
echo "Oracle bucket: $source_count files, $source_bytes bytes; $extra_count pruned files deleted"

record_success() {
  local dir="${ORACLE_DR_STATUS_DIR:-/opt/RaspberryPiSystem_002/alerts}"
  local tmp stamp
  stamp=$(python3 -c 'from datetime import datetime, timezone; print(datetime.now(timezone.utc).isoformat(timespec="seconds"))') ||
    return 1
  mkdir -p "$dir" || return 1
  tmp=$(mktemp "$dir/.backup-status-oracle.XXXXXX") || return 1
  if ! printf '{"contractVersion":1,"lastSuccessAt":"%s"}' "$stamp" >"$tmp" ||
    ! chmod 644 "$tmp" || ! mv -f "$tmp" "$dir/backup-status-oracle-dr-copy.json"; then
    rm -f "$tmp"
    return 1
  fi
}
record_success || echo "WARN: could not write the Oracle copy success marker"

echo "RESULT=OK"
