import { databaseNameFromSource } from './backup-database-source.js';
import { BackupHistoryService } from './backup-history.service.js';
import { matchesBackupSource } from './backup-source-match.js';
import { BackupTargetFactory } from './backup-target-factory.js';
import type { BackupConfig } from './backup-config.js';
import type { BackupKind, BackupResult } from './backup-types.js';

/**
 * 控えの一覧から、世代整理や容量回復で消してよい「この対象の控え」だけを選ぶ。
 *
 * 保存先名は元ファイルの名前だけなので、同じ名前の対象が複数あると名前では見分けられない。
 * 実行履歴に持ち主がある控えはそれに従う。持ち主の記録がない控えは、同じ名前の別の対象が
 * 見当たらないときだけこの対象の物とみなす（判断できない控えは消さない）。
 */
export async function selectOwnBackups(params: {
  config: BackupConfig;
  targetKind: BackupKind;
  targetSource: string;
  /** 保存先名に使う名前（BackupTarget.info.source） */
  sourceName: string;
  backups: BackupResult[];
}): Promise<BackupResult[]> {
  const { config, targetKind, targetSource, sourceName, backups } = params;
  const sameName = backups.filter((b) => matchesBackupSource(b.path, sourceName, targetKind));
  if (sameName.length === 0) return [];

  const targets = config.targets ?? [];

  /** 設定上の書き方が違っても同じ対象を指すものは、同じ持ち主にする */
  const identity = (source: string): string => {
    if (targetKind === 'database') {
      const name = databaseNameFromSource(source);
      const configured =
        targets.find((t) => t.kind === 'database' && t.source === source) ??
        targets.find((t) => t.kind === 'database' && !!name && databaseNameFromSource(t.source) === name);
      return configured?.source ?? source;
    }
    if (targetKind === 'file') {
      return BackupTargetFactory.convertHostPathToContainerPath(source, config.pathMappings);
    }
    return source;
  };
  const self = identity(targetSource);

  const ownersByPath = new Map<string, Set<string>>();
  let hasRival = targets.some((t) => {
    if (t.kind !== targetKind || identity(t.source) === self) return false;
    try {
      return BackupTargetFactory.createFromConfig(config, t.kind, t.source, t.metadata).info.source === sourceName;
    } catch {
      return false; // 作れない対象は控えも作れない
    }
  });
  for (const record of await new BackupHistoryService().listBackupPathOwners(targetKind)) {
    const owner = identity(record.targetSource);
    // 保存先によって一覧のパスには前置きが付き、大文字小文字が変わることもある
    const key = record.backupPath.toLowerCase();
    ownersByPath.set(key, (ownersByPath.get(key) ?? new Set()).add(owner));
    if (owner !== self && matchesBackupSource(record.backupPath, sourceName, targetKind)) hasRival = true;
  }

  return sameName.filter((backup) => {
    const segments = backup.path!.toLowerCase().split('/');
    const owners = segments
      .map((_, index) => ownersByPath.get(segments.slice(index).join('/')))
      .find((found) => found !== undefined);
    return owners ? [...owners].every((owner) => owner === self) : !hasRival;
  });
}
