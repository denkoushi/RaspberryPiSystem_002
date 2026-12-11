import { prisma } from '../../lib/prisma.js';

import { terminalNoticeLabel } from './system-notice-sources.js';
import { deliverSystemNotice, TERMINAL_STALE_MS } from './system-notice.service.js';

export const CLOCK_SKEW_THRESHOLD_MS = 2 * 60 * 1000;
// zero2w-* は試作端末、mac-* は開発用 Mac の見張り（status-agent-macos.py）。
// raspberrypi5-server は Pi5 自身（inventory の status_agent_client_id）。Pi5 の時計と比べるので常に 0 になり、
// 残すと「全端末が同じ向き」が成り立たず Pi5 の時計のずれを見逃す。
const EXCLUDED_CLIENT_ID = /^(zero2w-|mac-|raspberrypi5-server$)/;
export const PI5_CLOCK_SKEW_KEY = 'pi5:clock-skew';

function describeSkew(ms: number): string {
  const seconds = Math.round(Math.abs(ms) / 1000);
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  const amount = minutes === 0 ? `${seconds}秒` : `${minutes}分${rest === 0 ? '' : `${rest}秒`}`;
  return `${amount}${ms > 0 ? '進んで' : '遅れて'}`;
}

// 端末の時計のずれ = (lastBoot + 稼働秒数) - サーバーの受信時刻。正なら端末が進んでいる。
export async function evaluateClientClockSkewNotices(now: Date): Promise<void> {
  const rows = await prisma.clientStatus.findMany({
    where: { lastSeen: { gt: new Date(now.getTime() - TERMINAL_STALE_MS) }, lastBoot: { not: null }, uptimeSeconds: { not: null } },
  });
  const skews = rows.flatMap((row) => {
    if (EXCLUDED_CLIENT_ID.test(row.clientId) || !row.lastBoot || row.uptimeSeconds === null) return [];
    return [{ clientId: row.clientId, skewMs: row.lastBoot.getTime() + row.uptimeSeconds * 1000 - row.lastSeen.getTime() }];
  });
  const over = skews.filter((item) => Math.abs(item.skewMs) > CLOCK_SKEW_THRESHOLD_MS);
  const allSameDirection = skews.length >= 2 && over.length === skews.length
    && (over.every((item) => item.skewMs > 0) || over.every((item) => item.skewMs < 0));

  if (allSameDirection) {
    const sorted = over.map((item) => item.skewMs).sort((a, b) => a - b);
    // 端末が進んで見える = Pi5 が遅れている。
    const typical = -sorted[Math.floor(sorted.length / 2)];
    await deliverSystemNotice({ key: PI5_CLOCK_SKEW_KEY, title: 'Pi5 時計',
      body: `全端末が同じ向きにずれています。Pi5 の時計が約${describeSkew(typical)}いる可能性があります。`, state: 'open' }, now);
  } else {
    await deliverSystemNotice({ key: PI5_CLOCK_SKEW_KEY, title: 'Pi5 時計', body: 'Pi5 の時計は端末とそろっています。', state: 'recovered' }, now);
  }
  for (const item of skews) {
    const open = !allSameDirection && Math.abs(item.skewMs) > CLOCK_SKEW_THRESHOLD_MS;
    await deliverSystemNotice({ key: `status:${item.clientId}:clock-skew`,
      title: `${await terminalNoticeLabel(item.clientId)} 時計`,
      body: `端末の時計が約${describeSkew(item.skewMs)}います。`, state: open ? 'open' : 'recovered' }, now);
  }
}
