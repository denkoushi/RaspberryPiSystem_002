#!/bin/bash
set -euo pipefail
umask 077
# shellcheck source=scripts/server/lib/local-backup.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/local-backup.sh"

# 暗号化バックアップのリストアスクリプト
# 使用方法: ./scripts/server/restore-encrypted.sh <バックアップファイルのパス> [復旧先DB名]
# 
# 環境変数:
#   BACKUP_DECRYPTION_KEY: GPG秘密鍵のIDまたはパス（オプション、デフォルトは環境変数から読み込み）

if (( $# < 1 || $# > 2 )); then
  echo "使用方法: $0 <バックアップファイルのパス> [復旧先DB名]"
  echo "例: $0 /opt/backups/db_backup_20250101_020000.sql.gz.gpg"
  exit 1
fi

BACKUP_FILE="$1"
RESTORE_DB="${2-borrow_return}"
# psql -d には接続文字列を渡さず、DB名だけを受け付ける。
if [[ ! "$RESTORE_DB" =~ ^[a-zA-Z0-9_-]+$ ]]; then
  echo "復旧先DB名が不正です" >&2
  exit 1
fi
PROJECT_DIR="/opt/RaspberryPiSystem_002"

if [ ! -f "${BACKUP_FILE}" ]; then
  echo "エラー: バックアップファイルが見つかりません: ${BACKUP_FILE}"
  exit 1
fi

# GPG鍵の確認
GPG_KEY="${BACKUP_DECRYPTION_KEY:-}"

work=$(mktemp -d "${TMPDIR:-/tmp}/restore.XXXXXXXX")
trap 'rm -f -- "$work/dump" "$work/dump.gz" "$work/input.sql"; rmdir "$work"' EXIT
# 暗号化ファイルかどうかを確認
if [[ "${BACKUP_FILE}" == *.gpg ]]; then
  if [ -z "${GPG_KEY}" ]; then
    echo "エラー: 暗号化されたバックアップファイルです。BACKUP_DECRYPTION_KEYを設定してください。"
    exit 1
  fi
  
  # 復号化
  DECRYPTED_FILE="$work/dump"
  if [[ "$BACKUP_FILE" == *.gz.gpg ]]; then
    DECRYPTED_FILE+=.gz
  fi
  echo "バックアップファイルを復号化中..."
  gpg --decrypt --output "${DECRYPTED_FILE}" -- "${BACKUP_FILE}"
  BACKUP_FILE="${DECRYPTED_FILE}"
  echo "復号化完了: ${BACKUP_FILE}"
fi

echo "警告: この操作は既存のデータベース「$RESTORE_DB」を上書きします。"
echo "バックアップファイル: ${BACKUP_FILE}"
read -r -p "続行しますか？ (yes/no): " CONFIRM

if [ "${CONFIRM}" != "yes" ]; then
  echo "リストアをキャンセルしました。"
  exit 0
fi

# データベースをリストア
echo "データベースをリストア中..."
if [[ "$BACKUP_FILE" == *.gz ]]; then
  gzip -dc -- "$BACKUP_FILE" > "$work/input.sql"
  BACKUP_FILE="$work/input.sql"
fi
restore_sql_dump "$PROJECT_DIR" "$BACKUP_FILE" "$RESTORE_DB"
echo "リストア完了"
