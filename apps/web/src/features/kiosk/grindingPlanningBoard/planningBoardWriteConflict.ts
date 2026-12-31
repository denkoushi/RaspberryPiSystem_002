import { isAxiosError, type AxiosError } from 'axios';

import { getApiErrorMessage } from '../../../api/errors';

import { PieceOperationBlockedError } from './planningBoardPieceOps';

export const planningBoardReadFailedMessage = '最新状態を取得できませんでした。再試行してください。';
export const planningBoardStaleWriteMessage = 'ほかの変更と重なったため保存しませんでした';
export const planningBoardUnreadWriteMessage = '最新状態を取得できなかったため保存しませんでした';
export const planningBoardSwitchedWriteMessage = '表示を切り替えたため保存しませんでした';
export const planningBoardReflectingWriteMessage = '前の変更を反映中のため保存しませんでした';
export const planningBoardPartialWriteMessage = 'ほかの変更と重なったため、一部を保存しませんでした';
export const planningBoardLoadingOrderMessage = '一覧を読み込んでいます。終わってからもう一度操作してください。';

/** The save was held back before it was sent. The board notice says so once, and the input stays as it was. */
export const isPlanningBoardHeldBackMessage = (message: string) =>
  message === planningBoardStaleWriteMessage || message === planningBoardUnreadWriteMessage ||
  message === planningBoardSwitchedWriteMessage || message === planningBoardReflectingWriteMessage;

export function isPlanningBoardWriteConflict(error: unknown): error is AxiosError<{ errorCode?: string; message?: string }> {
  return isAxiosError(error) && error.response?.status === 409;
}

export function planningBoardWriteErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof PieceOperationBlockedError && error.failure) return error.message;
  const conflict = isPlanningBoardWriteConflict(error) ? error.response?.data : undefined;
  if (conflict?.errorCode?.startsWith('STALE_') || conflict?.message?.includes('再読み込みしてください')) return planningBoardStaleWriteMessage;
  // 400 は入力そのものが断られている(過去の日付など)。時間をおいても通らないので、409 と同じくサーバーの理由を出す。
  const status = isAxiosError(error) ? error.response?.status : undefined;
  if (status !== 409 && status !== 400) return fallback;
  return getApiErrorMessage(error, fallback, { responseMessageOnly: true });
}
