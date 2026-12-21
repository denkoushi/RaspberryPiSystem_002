import { JST_OFFSET_MS } from '../../lib/jst-date.js';

import { deliverSystemNotice } from './system-notice.service.js';

// 資源マスタは基幹システムから手で写しており、生産日程と納期個数の RPA も資源CDを直書きしている。
// 加工機が増えても自動では入らないので、毎月1日 9:00 JST に確認を促す。同じスレッドに月1回だけ書き足す。
const CHECK_HOUR_JST = 9;

/** now 以前で最も新しい「1日 9:00 JST」。 */
export function latestMonthlyCheckAt(now: Date): Date {
  const jst = new Date(now.getTime() + JST_OFFSET_MS);
  let year = jst.getUTCFullYear();
  let month = jst.getUTCMonth();
  if (jst.getUTCDate() === 1 && jst.getUTCHours() < CHECK_HOUR_JST) month -= 1;
  if (month < 0) { month = 11; year -= 1; }
  return new Date(Date.UTC(year, month, 1, CHECK_HOUR_JST) - JST_OFFSET_MS);
}

/** 前回の書き込みが今月の確認時刻以後なら出さない間隔。deliverSystemNotice は「経過 < repeatMs」で止めるので +1ms。 */
export function monthlyCheckRepeatMs(now: Date): number {
  return now.getTime() - latestMonthlyCheckAt(now).getTime() + 1;
}

export async function evaluateResourceMasterCheckNotice(now: Date): Promise<void> {
  await deliverSystemNotice({
    key: 'resource-master:monthly-check',
    title: '加工機の登録の確認',
    body: '仙台・三島の基幹システムで加工機が増えていないか確認してください。増えていたら、資源マスタの書き出しを渡し、生産日程と納期個数のクエリに資源CDを足してください。',
    state: 'open',
    repeatMs: monthlyCheckRepeatMs(now),
  }, now);
}
