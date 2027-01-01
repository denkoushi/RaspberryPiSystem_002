import { isAxiosError, type AxiosError } from 'axios';

import { getApiErrorMessage } from '../../../api/errors';

import { PieceOperationBlockedError } from './planningBoardPieceOps';

import type { OrderRefusal } from './planningBoardWriteRecovery';

export const planningBoardReadFailedMessage = '最新状態を取得できませんでした。再試行してください。';
export const planningBoardStaleWriteMessage = 'ほかの変更と重なったため保存しませんでした';
export const planningBoardUnreadWriteMessage = '最新状態を取得できなかったため保存しませんでした';
export const planningBoardSwitchedWriteMessage = '表示を切り替えたため保存しませんでした';
export const planningBoardReflectingWriteMessage = '前の変更を反映中のため保存しませんでした';
export const planningBoardPartialWriteMessage = 'ほかの変更と重なったため、一部を保存しませんでした';
export const planningBoardLoadingOrderMessage = '一覧を読み込んでいます。終わってからもう一度操作してください。';

export function orderLimitMessage(limit: number, action: 'move' | 'sort' | 'drag' | 'undo') {
  return `${action === 'move' ? '移動する' : '並べ替える'}対象は資源ごとに${limit}件までです。${action === 'drag' ? '' : '表示を確認してください。'}`;
}

/** Why an order change was refused. `loading`: the board is still being read and nothing is waiting to be read again. */
export function planningBoardOrderRefusalMessage(result: Exclude<OrderRefusal, 'reported'>, action: 'drag' | 'sort' | 'move' | 'undo' | 'restore', loading: boolean) {
  const verb = action === 'move' ? '移動でき' : action === 'undo' ? '順番を戻せ' : action === 'restore' ? '移動を戻せ' : '並べ替えでき';
  const retry = action === 'move' ? '移動してください。' : action === 'undo' || action === 'restore' ? '戻してください。' : '並べ替えてください。';
  return typeof result === 'object' ? orderLimitMessage(result.limit, action === 'restore' ? 'undo' : action)
    : result === 'blocked' && loading ? planningBoardLoadingOrderMessage
    : result === 'blocked' ? `最新の表示を読み込めていません。画面を開き直してから${retry}`
    : result === 'busy' ? `前の変更を反映しています。終わってから${retry}`
    : result === 'seiban' ? `この製番の変更を反映しています。終わってから${retry}`
    : `対象の工程が変わったため${verb}ません。表示を確認してください。`;
}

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
