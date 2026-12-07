import { ApiError } from '../../lib/errors.js';

/** 社員が有効(ACTIVE)でなければ 403 で止める。 */
export function assertActiveEmployee(
  employee: { status?: string | null } | null | undefined,
  message: string
): void {
  if (employee?.status !== 'ACTIVE') {
    throw new ApiError(403, message);
  }
}
