#!/bin/bash
set -euo pipefail
umask 077
# shellcheck source=scripts/server/lib/local-backup.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/local-backup.sh"

# リストアスクリプト
# 使用方法: ./scripts/server/restore.sh <バックアップファイルのパス>

if [ $# -lt 1 ]; then
  echo "使用方法: $0 <バックアップファイルのパス>"
  echo "例: $0 /opt/backups/db_backup_20250101_020000.sql.gz"
  exit 1
fi

BACKUP_FILE="$1"
PROJECT_DIR="/opt/RaspberryPiSystem_002"

if [ ! -f "${BACKUP_FILE}" ]; then
  echo "エラー: バックアップファイルが見つかりません: ${BACKUP_FILE}"
  exit 1
fi

echo "警告: この操作は既存のデータベースを上書きします。"
echo "バックアップファイル: ${BACKUP_FILE}"
read -r -p "続行しますか？ (yes/no): " CONFIRM

if [ "${CONFIRM}" != "yes" ]; then
  echo "リストアをキャンセルしました。"
  exit 0
fi

# データベースをリストア
echo "データベースをリストア中..."
work=$(mktemp -d "${TMPDIR:-/tmp}/restore.XXXXXXXX")
trap 'rm -f -- "$work/dump" "$work/dump.gz" "$work/input.sql"; rmdir "$work"' EXIT
if [ "$(head -c 8 -- "$BACKUP_FILE")" = "RPBKENC1" ]; then
  "$PROJECT_DIR/scripts/server/run-in-active-api.sh" \
    node /app/apps/api/dist/scripts/decrypt-backup.js < "$BACKUP_FILE" | gzip -dc > "$work/input.sql"
else
  gzip -dc -- "$BACKUP_FILE" > "$work/input.sql"
fi
restore_sql_dump "$PROJECT_DIR" "$work/input.sql" borrow_return
echo "リストア完了"
