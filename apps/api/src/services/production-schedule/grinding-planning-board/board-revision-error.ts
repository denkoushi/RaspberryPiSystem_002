import { ApiError } from '../../../lib/errors.js';

export class BoardRevisionError extends ApiError {
  constructor(message: string, code: string, readonly target: string, readonly revision: string) {
    super(409, message, undefined, code);
  }
}

export function stalePiece(target: string, current: string | number): never {
  throw new BoardRevisionError('片が更新されています。再読み込みしてください', 'STALE_SESSAKU_PIECES', target, String(current));
}
