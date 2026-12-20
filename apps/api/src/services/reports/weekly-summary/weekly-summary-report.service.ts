import { prisma } from '../../../lib/prisma.js';
import { autoFields, loadClientInventories, networkFields } from '../../clients/network-device.service.js';
import { getResourceNameMapByResourceCds } from '../../production-schedule/resource-master.service.js';
import { loadDailyInspections } from './daily-inspection.service.js';
import { loadInventoryUsage } from './inventory-usage.service.js';
import { buildWeeklySummaryPageData, type DeviceLedger, type WeeklySummaryPageData } from './page-data.js';
import { loadPartCoverage } from './part-coverage.service.js';
import { loadSelfInspectionSummary } from './self-inspection.service.js';

/** 生産日程の設備名は「設備CD 名前」の形のことがある。先頭のコードを外して、最初の名前を使う。 */
const toDisplayName = (resourceCd: string, names: string[] | undefined): string | undefined => {
  const first = names?.[0]?.normalize('NFKC');
  if (!first) return undefined;
  const cd = resourceCd.normalize('NFKC');
  const rest = first.startsWith(cd) ? first.slice(cd.length) : '';
  return /^\s/.test(rest) && rest.trim() ? rest.trim() : first;
};

export async function loadDeviceLedger(): Promise<DeviceLedger> {
  const [devices, byClient, network] = await Promise.all([
    prisma.clientDevice.findMany({
      where: { statusClientId: { not: null } },
      select: { name: true, statusClientId: true, isSignage: true },
      orderBy: { name: 'asc' },
    }),
    loadClientInventories(),
    prisma.networkDevice.findMany({
      where: { included: true }, orderBy: [{ role: 'asc' }, { id: 'asc' }],
      include: { radios: { orderBy: { bssid: 'asc' } } }
    }),
  ]);
  const clients: DeviceLedger['clients'] = [];
  for (const { name, statusClientId, isSignage } of devices) {
    if (!statusClientId) continue;
    const fields = byClient.get(statusClientId);
    if (!fields) continue;
    // Ansible の status_agent_client_id 末尾の用途を参照する。
    const group = isSignage ? 'サイネージ' : statusClientId.endsWith('-server') ? 'サーバー' : 'キオスク';
    clients.push({ group, name, ...fields });
  }
  return { clients, network: network.filter(device => device.role?.trim()).map(device => networkFields(device, autoFields(device.radios))) };
}

export async function loadWeeklySummaryPageData(sendDateYmd: string): Promise<WeeklySummaryPageData> {
  const [self, coverage, daily, inventory, ledger] = await Promise.all([
    loadSelfInspectionSummary(sendDateYmd),
    loadPartCoverage(sendDateYmd),
    loadDailyInspections(sendDateYmd),
    loadInventoryUsage(sendDateYmd),
    loadDeviceLedger(),
  ]);
  const resourceCds = [...new Set([
    ...self.parts.map((p) => p.insight.key.resourceCd),
    ...coverage.machines.flatMap((m) => m.columns.map((c) => c.resourceCd)),
  ])];
  const nameMap = await getResourceNameMapByResourceCds(resourceCds);
  const resourceNames = new Map<string, string>();
  for (const cd of resourceCds) {
    const name = toDisplayName(cd, nameMap[cd]);
    if (name) resourceNames.set(cd, name);
  }
  return buildWeeklySummaryPageData({ self, coverage, daily, inventory, ledger }, sendDateYmd, resourceNames);
}
