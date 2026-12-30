#!/bin/bash
set -euo pipefail
umask 077
# shellcheck source=scripts/server/lib/local-backup.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/local-backup.sh"

# 暗号化バックアップスクリプト
# 使用方法: ./scripts/server/backup-encrypted.sh
# 
# 環境変数:
#   BACKUP_ENCRYPTION_KEY: GPG公開鍵のIDまたはパス（オプション、デフォルトは環境変数から読み込み）
#   BACKUP_OFFLINE_MOUNT: オフライン保存用のマウントポイント（オプション、例: /mnt/backup-usb）
#   BACKUP_RETENTION_DAYS: バックアップ保持日数（デフォルト: 30日）

BACKUP_DIR="/opt/backups"
PROJECT_DIR="/opt/RaspberryPiSystem_002"
DATE=$(date +%Y%m%d_%H%M%S)
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"
OFFLINE_MOUNT="${BACKUP_OFFLINE_MOUNT:-/mnt/backup-usb}"

# GPG公開鍵のIDまたはパス（環境変数から読み込み、またはデフォルト値）
GPG_RECIPIENT="${BACKUP_ENCRYPTION_KEY:-}"

# バックアップディレクトリを作成
mkdir -p "${BACKUP_DIR}"

# GPG鍵の確認
if [ -z "${GPG_RECIPIENT}" ]; then
  echo "警告: BACKUP_ENCRYPTION_KEYが設定されていません。"
  echo "暗号化なしでバックアップを続行しますか？ (yes/no): "
  read -r CONFIRM
  if [ "${CONFIRM}" != "yes" ]; then
    echo "バックアップをキャンセルしました。"
    exit 1
  fi
  ENCRYPT_ENABLED=false
else
  # GPG鍵の存在確認
  if ! gpg --list-keys "${GPG_RECIPIENT}" >/dev/null 2>&1; then
    echo "エラー: GPG鍵が見つかりません。"
    echo "暗号化なしでバックアップを続行しますか？ (yes/no): "
    read -r CONFIRM
    if [ "${CONFIRM}" != "yes" ]; then
      echo "バックアップをキャンセルしました。"
      exit 1
    fi
    ENCRYPT_ENABLED=false
  else
    ENCRYPT_ENABLED=true
  fi
fi

[[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] || { echo "保持日数が不正です" >&2; exit 1; }
STAGE=$(mktemp -d "$BACKUP_DIR/.backup.XXXXXXXX")
trap 'rm -f -- "$STAGE"/*; rmdir "$STAGE"' EXIT

# データベースバックアップ
echo "データベースバックアップを開始..."
DB_BACKUP_FILE="${STAGE}/$(local_backup_name db "$DATE")"
docker compose -f "${PROJECT_DIR}/infrastructure/docker/docker-compose.server.yml" exec -T db \
  pg_dump -U postgres --clean --if-exists borrow_return | gzip > "${DB_BACKUP_FILE}"
dump_bytes=$(gzip -dc -- "$DB_BACKUP_FILE" | wc -c)
if (( dump_bytes == 0 )); then
  echo "データベースバックアップが空です" >&2
  exit 1
fi

# 暗号化（GPG鍵が設定されている場合）
if [ "${ENCRYPT_ENABLED}" = true ]; then
  echo "バックアップファイルを暗号化中..."
  gpg --encrypt --recipient "${GPG_RECIPIENT}" --trust-model always --output "${DB_BACKUP_FILE}.gpg" "${DB_BACKUP_FILE}"
  rm -f "${DB_BACKUP_FILE}"  # 暗号化後、元のファイルを削除
  DB_BACKUP_FILE="${DB_BACKUP_FILE}.gpg"
  echo "暗号化完了: ${DB_BACKUP_FILE##*/}"
else
  echo "警告: 暗号化なしでバックアップを作成しました。"
fi

# 環境変数ファイルのバックアップ
if [ -f "${PROJECT_DIR}/apps/api/.env" ]; then
  ENV_FILE="${STAGE}/$(local_backup_name api "$DATE")"
  cp "${PROJECT_DIR}/apps/api/.env" "${ENV_FILE}"
  if [ "${ENCRYPT_ENABLED}" = true ]; then
    gpg --encrypt --recipient "${GPG_RECIPIENT}" --trust-model always --output "${ENV_FILE}.gpg" "${ENV_FILE}"
    rm -f "${ENV_FILE}"
  fi
fi

if [ -f "${PROJECT_DIR}/apps/web/.env" ]; then
  ENV_FILE="${STAGE}/$(local_backup_name web "$DATE")"
  cp "${PROJECT_DIR}/apps/web/.env" "${ENV_FILE}"
  if [ "${ENCRYPT_ENABLED}" = true ]; then
    gpg --encrypt --recipient "${GPG_RECIPIENT}" --trust-model always --output "${ENV_FILE}.gpg" "${ENV_FILE}"
    rm -f "${ENV_FILE}"
  fi
fi

if [ -f "${PROJECT_DIR}/clients/nfc-agent/.env" ]; then
  ENV_FILE="${STAGE}/$(local_backup_name nfc_agent "$DATE")"
  cp "${PROJECT_DIR}/clients/nfc-agent/.env" "${ENV_FILE}"
  if [ "${ENCRYPT_ENABLED}" = true ]; then
    gpg --encrypt --recipient "${GPG_RECIPIENT}" --trust-model always --output "${ENV_FILE}.gpg" "${ENV_FILE}"
    rm -f "${ENV_FILE}"
  fi
fi

PHOTO_STORAGE_DIR="$PROJECT_DIR/storage"
archive_failed=0
for part in photos assembly-procedure-assets work-instruction-assets; do
  archive="$STAGE/$(local_backup_name "$part" "$DATE")"
  if [[ "$part" == photos ]]; then
    [[ -d "$PHOTO_STORAGE_DIR/photos" || -d "$PHOTO_STORAGE_DIR/thumbnails" ]] || continue
    if ! archive_photos "$PHOTO_STORAGE_DIR" "$archive"; then
      echo "写真バックアップ失敗" >&2
      archive_failed=1
      continue
    fi
  else
    [[ -d "$PHOTO_STORAGE_DIR/$part" ]] || continue
    if ! tar -czf "$archive" -C "$PHOTO_STORAGE_DIR" "$part"; then
      rm -f -- "$archive"
      echo "$part バックアップ失敗" >&2
      archive_failed=1
      continue
    fi
  fi
  if [[ "$ENCRYPT_ENABLED" == true ]]; then
    if ! gpg --encrypt --recipient "$GPG_RECIPIENT" --trust-model always --output "$archive.gpg" "$archive"; then
      rm -f -- "$archive" "$archive.gpg"
      echo "$part 暗号化失敗" >&2
      archive_failed=1
      continue
    fi
    rm -f -- "$archive"
  fi
  echo "$part バックアップ完了"
done

# 成功した控えを公開する。同名の既存世代は上書きしない。
for file in "$STAGE"/*; do
  ln -- "$file" "$BACKUP_DIR/"
done
DB_BACKUP_FILE="$BACKUP_DIR/${DB_BACKUP_FILE##*/}"

OFFLINE_BACKUP_DIR=""
# オフライン保存用のUSBメモリ/外部HDDへのコピー
if [ -d "${OFFLINE_MOUNT}" ] && mountpoint -q "${OFFLINE_MOUNT}"; then
  echo "オフライン保存先へのコピーを開始..."
  OFFLINE_BACKUP_DIR="${OFFLINE_MOUNT}/backups"
  mkdir -p "${OFFLINE_BACKUP_DIR}"
  
  cp "$STAGE"/* "$OFFLINE_BACKUP_DIR/"
  echo "オフライン保存完了: ${OFFLINE_BACKUP_DIR}"
else
  echo "警告: オフライン保存先（${OFFLINE_MOUNT}）がマウントされていません。スキップします。"
fi

(( archive_failed == 0 )) || exit 1

# 古いバックアップを削除（保持日数を超えたもの）
echo "古いバックアップを削除中..."
prune_local_backups "$BACKUP_DIR" "$RETENTION_DAYS" encrypted
if [[ -n "${OFFLINE_BACKUP_DIR:-}" ]] && mountpoint -q "$OFFLINE_MOUNT"; then
  prune_local_backups "$OFFLINE_BACKUP_DIR" "$RETENTION_DAYS" encrypted
fi

echo "バックアップ完了: ${DB_BACKUP_FILE}"
echo "バックアップサイズ: $(du -h "${DB_BACKUP_FILE}" | cut -f1)"
if [ "${ENCRYPT_ENABLED}" = true ]; then
  echo "暗号化: 有効"
else
  echo "暗号化: 無効"
fi
