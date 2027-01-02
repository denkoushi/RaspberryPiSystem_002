import { databaseNameFromSource } from './backup-database-source.js';
import type { BackupConfig } from './backup-config.js';
import type { BackupKind } from './backup-types.js';

/** 指定した対象の設定。データベースは、書き方が違っても同じ DB 名なら同じ対象とみなす。 */
export function findBackupTargetConfig(
  config: BackupConfig,
  kind: BackupKind,
  source: string
): BackupConfig['targets'][number] | undefined {
  const exact = config.targets.find((t) => t.kind === kind && t.source === source);
  if (exact) return exact;

  if (kind !== 'database') return undefined;

  const sourceDbName = databaseNameFromSource(source);
  if (!sourceDbName) return undefined;

  return config.targets.find(
    (t) => t.kind === 'database' && databaseNameFromSource(t.source) === sourceDbName
  );
}
