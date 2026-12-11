import { prisma } from '../../lib/prisma.js';
import { isMonitoredClient, loadHeartbeatAlertConfig } from '../clients/client-heartbeat-alert-policy.js';

import { terminalNoticeLabel } from './system-notice-sources.js';
import { deliverSystemNotice, TERMINAL_STALE_MS } from './system-notice.service.js';

export const CLOCK_SKEW_THRESHOLD_MS = 2 * 60 * 1000;
// 見張り対象(isMonitoredClient)だけを見る。対象外のお知らせは resolveUnmonitoredTerminalNotices が閉じるので、
// 含めると5分ごとに開いて閉じるを繰り返す。zero2w-* は試作端末、mac-* は開発用 Mac の見張り。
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
export async function evaluateClientClockSkewNotices(now: Date, config = loadHeartbeatAlertConfig()): Promise<void> {
  const rows = await prisma.clientStatus.findMany({
    where: { lastSeen: { gt: new Date(now.getTime() - TERMINAL_STALE_MS) }, lastBoot: { not: null }, uptimeSeconds: { not: null } },
  });
  const skews = rows.flatMap((row) => {
    if (EXCLUDED_CLIENT_ID.test(row.clientId) || !isMonitoredClient(row.clientId, config) || !row.lastBoot || row.uptimeSeconds === null) return [];
    return [{ clientId: row.clientId, skewMs: row.lastBoot.getTime() + row.uptimeSeconds * 1000 - row.lastSeen.getTime() }];
  });
  const over = skews.filter((item) => Math.abs(item.skewMs) > CLOCK_SKEW_THRESHOLD_MS);
  const overMs = over.map((item) => item.skewMs);
  // 全端末が同じ向き・ほぼ同じ量でずれているときだけ Pi5 の時計を疑う(停電明けに端末がばらばらに遅れたときは端末ごとに知らせる)。
  const allSameDirection = skews.length >= 2 && over.length === skews.length
    && (overMs.every((ms) => ms > 0) || overMs.every((ms) => ms < 0))
    && Math.max(...overMs) - Math.min(...overMs) <= CLOCK_SKEW_THRESHOLD_MS;

  if (allSameDirection) {
    const sorted = over.map((item) => item.skewMs).sort((a, b) => a - b);
    // 端末が進んで見える = Pi5 が遅れている。
    const typical = -sorted[Math.floor(sorted.length / 2)];
    await deliverSystemNotice({ key: PI5_CLOCK_SKEW_KEY, title: 'Pi5 時計',
      body: `全端末が同じ向きにずれています。Pi5 の時計が約${describeSkew(typical)}いる可能性があります。`, state: 'open' }, now);
  } else {
    await deliverSystemNotice({ key: PI5_CLOCK_SKEW_KEY, title: 'Pi5 時計', body: 'Pi5 の時計は端末とそろっています。', state: 'recovered' }, now);
  }
  // Pi5 の時計を疑うときは、端末ごとのお知らせに触らない(直っていないのに「復旧」と出さない)。
  if (allSameDirection) return;
  for (const item of skews) {
    const open = Math.abs(item.skewMs) > CLOCK_SKEW_THRESHOLD_MS;
    await deliverSystemNotice({ key: `status:${item.clientId}:clock-skew`,
      title: `${await terminalNoticeLabel(item.clientId)} 時計`,
      body: `端末の時計が約${describeSkew(item.skewMs)}います。`, state: open ? 'open' : 'recovered' }, now);
  }
}
