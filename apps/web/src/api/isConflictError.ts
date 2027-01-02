/** API レスポンスが 409 Conflict のとき true */
export function isConflictError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  return (error as { response?: { status?: number } }).response?.status === 409;
}
