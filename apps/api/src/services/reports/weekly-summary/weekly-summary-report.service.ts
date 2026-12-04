import { getResourceNameMapByResourceCds } from '../../production-schedule/resource-master.service.js';
import { loadDailyInspections } from './daily-inspection.service.js';
import { buildWeeklySummaryPageData, type WeeklySummaryPageData } from './page-data.js';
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

export async function loadWeeklySummaryPageData(sendDateYmd: string): Promise<WeeklySummaryPageData> {
  const [self, coverage, daily] = await Promise.all([
    loadSelfInspectionSummary(sendDateYmd),
    loadPartCoverage(sendDateYmd),
    loadDailyInspections(sendDateYmd),
  ]);
  const resourceCds = [...new Set(self.parts.map((p) => p.insight.key.resourceCd))];
  const nameMap = await getResourceNameMapByResourceCds(resourceCds);
  const resourceNames = new Map<string, string>();
  for (const cd of resourceCds) {
    const name = toDisplayName(cd, nameMap[cd]);
    if (name) resourceNames.set(cd, name);
  }
  return buildWeeklySummaryPageData({ self, coverage, daily }, sendDateYmd, resourceNames);
}
