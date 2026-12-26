import { ApiError } from '../../lib/errors.js';
import { InferenceDeferredError } from './ports/text-completion.port.js';

/** DGX が別の用途で使用中のときの断り(503 business_waiting_turn)だけを「待てば戻る失敗」にする。 */
export function businessWaitingTurn(status: number, body: string): InferenceDeferredError | null {
  if (status !== 503) return null;
  try {
    const parsed = JSON.parse(body) as { error?: unknown; resumeAt?: unknown } | null;
    if (parsed?.error !== 'business_waiting_turn') return null;
    const resumeAt = typeof parsed.resumeAt === 'string' ? new Date(parsed.resumeAt) : null;
    return new InferenceDeferredError(resumeAt && !Number.isNaN(resumeAt.getTime()) ? resumeAt : null);
  } catch {
    return null;
  }
}

export function otherUseMessage(resumeAt: Date | null): string {
  const when = resumeAt && resumeAt.getTime() > Date.now()
    ? `${resumeAt.toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })} ごろ`
    : 'まもなく';
  return `AI は別の用途で使用中です。${when}再開します。`;
}

/** 使用中の断りを画面へ返す形。 */
export function otherUseApiError(error: InferenceDeferredError): ApiError {
  return new ApiError(503, otherUseMessage(error.resumeAt), undefined, 'DGX_IN_OTHER_USE');
}
