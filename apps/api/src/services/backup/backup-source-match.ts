/** パスの末尾で、バックアップが対象のソースのものかを見分ける（DB/CSVは拡張子まで含めて一致させる） */
export function matchesBackupSource(
  path: string | null | undefined,
  source: string | null | undefined,
  targetKind: string
): boolean {
  if (!source) return true;
  if (!path) return false;
  if (targetKind === 'database') {
    return path.endsWith(`/${source}.sql.gz`) || path.endsWith(`/${source}.sql`);
  }
  if (targetKind === 'csv') {
    return path.endsWith(`/${source}.csv`);
  }
  return path.endsWith(`/${source}`);
}
