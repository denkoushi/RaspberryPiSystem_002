import { isAxiosError, type AxiosError } from 'axios';

export const planningBoardStaleWriteMessage = 'ほかの変更と重なったため保存しませんでした';

export function isPlanningBoardWriteConflict(error: unknown): error is AxiosError<{ errorCode?: string; message?: string }> {
  return isAxiosError(error) && error.response?.status === 409;
}

export function planningBoardWriteErrorMessage(error: unknown, fallback: string): string {
  const conflict = isPlanningBoardWriteConflict(error) ? error.response?.data : undefined;
  if (conflict?.errorCode?.startsWith('STALE_') || conflict?.message?.includes('再読み込みしてください')) return planningBoardStaleWriteMessage;
  return conflict?.message ?? fallback;
}
