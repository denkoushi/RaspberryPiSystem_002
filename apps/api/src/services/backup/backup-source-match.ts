export const DATABASE_BACKUP_EXTENSION = '.sql.gz';
const databaseExtensions = [DATABASE_BACKUP_EXTENSION, '.sql'];

export function stripDatabaseBackupExtension(filename: string): string {
  const extension = databaseExtensions.find(suffix => filename.endsWith(suffix));
  return extension ? filename.slice(0, -extension.length) : filename;
}

export function dropboxRestoreFallbackPath(kind: string, path: string): string | undefined {
  if (kind !== 'database' || stripDatabaseBackupExtension(path) !== path) return undefined;
  return path + DATABASE_BACKUP_EXTENSION;
}

/** パスの末尾で、バックアップが対象のソースのものかを見分ける（DB/CSVは拡張子まで含めて一致させる） */
export function matchesBackupSource(
  path: string | null | undefined,
  source: string | null | undefined,
  targetKind: string
): boolean {
  if (!source) return true;
  if (!path) return false;
  if (targetKind === 'database') {
    return databaseExtensions.some(extension => path.endsWith(`/${source}${extension}`));
  }
  if (targetKind === 'csv') {
    return path.endsWith(`/${source}.csv`);
  }
  return path.endsWith(`/${source}`);
}
