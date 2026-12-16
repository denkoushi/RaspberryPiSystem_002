import { isAxiosError, type AxiosError } from 'axios';

import { PieceOperationBlockedError } from './planningBoardPieceOps';

export const planningBoardStaleWriteMessage = 'ほかの変更と重なったため保存しませんでした';

export function isPlanningBoardWriteConflict(error: unknown): error is AxiosError<{ errorCode?: string; message?: string }> {
  return isAxiosError(error) && error.response?.status === 409;
}

export function planningBoardWriteErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof PieceOperationBlockedError && error.failure) return error.message;
  const conflict = isPlanningBoardWriteConflict(error) ? error.response?.data : undefined;
  if (conflict?.errorCode?.startsWith('STALE_') || conflict?.message?.includes('再読み込みしてください')) return planningBoardStaleWriteMessage;
  // 400 は入力そのものが断られている(過去の日付など)。時間をおいても通らないので、サーバーの理由を出す。
  const rejected = isAxiosError<{ message?: string }>(error) && error.response?.status === 400 ? error.response.data : undefined;
  return conflict?.message ?? rejected?.message ?? fallback;
}
