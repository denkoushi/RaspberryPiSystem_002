#!/bin/sh
set -eu

# 空のPGDATAは、明示の許可がなければ初期化しない。手順はRunbookを参照する。
if [ ! -f "${PGDATA:?PGDATA is required}/PG_VERSION" ] &&
   [ "${POSTGRES_MAJOR_UPGRADE_ALLOW_INITDB:-0}" != 1 ]; then
  echo 'ERROR: PGDATAにDBがありません。空のDBの初期化を拒否します。意図した新規作成だけ POSTGRES_MAJOR_UPGRADE_ALLOW_INITDB=1 を指定してください。docs/runbooks/postgres-15-to-18-upgrade.md を確認してください。' >&2
  exit 1
fi

# Dockerなしのテストでは実行先だけを差し替える。
exec "${DB_START_GUARD_ENTRYPOINT:-docker-entrypoint.sh}" "$@"
