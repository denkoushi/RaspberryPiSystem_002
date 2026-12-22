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
# The override is for one manual run after a person has checked the reason; see KB-416.
MAX_DELETE_PERCENT=${ORACLE_DR_MAX_DELETE_PERCENT:-40}
SRC=google-drive:RaspberryPiSystem_002/business-pi5
DEST=oracle:raspi-dr-business-pi5

for file in "$CONF" "$PASS" "$ORACLE_ENV" "$OCI_CONFIG"; do
  [[ -f "$file" && -r "$file" ]] || fail "required file missing or unreadable: $file"
done
[[ -f "$RCLONE" && -x "$RCLONE" ]] || fail "rclone missing or not executable: $RCLONE"
[[ "$MAX_BYTES" =~ ^(0|[1-9][0-9]*)$ ]] || fail "ORACLE_DR_MAX_BYTES must be a non-negative integer"
[[ "$MAX_DELETE_PERCENT" =~ ^([1-9]?[0-9]|100)$ ]] || fail "ORACLE_DR_MAX_DELETE_PERCENT must be 0 to 100"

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

work=$(mktemp -d) || fail "could not create a work directory"
trap 'rm -rf "$work"' EXIT

# Prints "<bytes> <path>" for each current file.
list_files() {
  "$RCLONE" --config "$CONF" lsf --recursive --files-only --format sp --separator " " \
    --exclude "locks/**" --fast-list --oos-no-check-bucket "$1"
}

# Decide what to delete before copying, so that new files cannot hide how much has disappeared.
list_files "$SRC" >"$work/source" || fail "could not list the source files"
list_files "$DEST" >"$work/bucket" || fail "could not list the Oracle bucket"
totals=$(python3 - "$work" <<'PY'
import sys
from pathlib import Path

work = Path(sys.argv[1])


def read(name):
    lines = (work / name).read_text(encoding="utf-8").splitlines()
    return {path: int(size) for size, path in (line.split(" ", 1) for line in lines)}


source, bucket = read("source"), read("bucket")
gone = {path: size for path, size in bucket.items() if path not in source}
(work / "gone").write_text("".join(f"{path}\n" for path in sorted(gone)), encoding="utf-8")
print(*(number for files in (source, bucket, gone) for number in (len(files), sum(files.values()))))
PY
) || fail "could not compare the source with the Oracle bucket"
read -r source_count source_bytes bucket_count bucket_bytes gone_count gone_bytes <<<"$totals"

[[ "$source_bytes" -le "$MAX_BYTES" ]] || fail "source uses $source_bytes bytes (limit $MAX_BYTES); nothing was copied"
refused=""
if [[ $((gone_count * 100)) -gt $((bucket_count * MAX_DELETE_PERCENT)) ||
  $((gone_bytes * 100)) -gt $((bucket_bytes * MAX_DELETE_PERCENT)) ]]; then
  refused="$gone_count of $bucket_count files ($gone_bytes of $bucket_bytes bytes) are gone from the source, over $MAX_DELETE_PERCENT%"
  # Without the cleanup, a bucket that is too large would keep growing every night.
  [[ "$bucket_bytes" -le "$MAX_BYTES" ]] ||
    fail "$refused, and the Oracle bucket uses $bucket_bytes bytes (limit $MAX_BYTES); nothing was copied or deleted"
fi

"$RCLONE" --config "$CONF" copy "$SRC" "$DEST" --exclude "locks/**" --immutable --size-only \
  --fast-list --oos-no-check-bucket --transfers 4 --checkers 4 --retries 3 --stats-one-line -v \
  || fail "Oracle copy failed"
"$RCLONE" --config "$CONF" check "$SRC" "$DEST" --one-way --size-only --exclude "locks/**" \
  --fast-list --oos-no-check-bucket || fail "Oracle copy verification failed"

[[ -z "$refused" ]] || fail "$refused; nothing was deleted"
if [[ "$gone_count" -gt 0 ]]; then
  "$RCLONE" --config "$CONF" delete "$DEST" --files-from-raw "$work/gone" --max-delete "$gone_count" \
    --oos-no-check-bucket --checkers 4 --retries 3 --stats-one-line -v || fail "Oracle cleanup failed"
fi
echo "Copied from $source_count files, $source_bytes bytes; deleted $gone_count pruned files, $gone_bytes bytes"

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
