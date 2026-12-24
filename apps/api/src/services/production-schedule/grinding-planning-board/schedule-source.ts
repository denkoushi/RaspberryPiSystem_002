import { Prisma } from '@prisma/client';
import type { GrindingPlanningBoardScheduleSource } from '@raspi-system/shared-types';

import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { listDScheduleMinutesKinds } from '../d-schedule-minutes/kind-membership.js';

/** Unknown/manual registrations remain visible; dual memberships match either source. */
export async function readScheduleSourceExcludedFseibans(
  scheduleSource: GrindingPlanningBoardScheduleSource = 'both',
  fseibans?: string[], client?: Prisma.TransactionClient
): Promise<string[]> {
  if (scheduleSource === 'both') return [];
  const memberships = await listDScheduleMinutesKinds({ csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseibans }, client);
  const kind = scheduleSource === 'general' ? 'INTERNAL' : 'D_COMPANY';
  return [...memberships].filter(([, kinds]) => kinds.length > 0 && !kinds.includes(kind)).map(([fseiban]) => fseiban).sort();
}

export function withScheduleSourceWhere(baseWhere: Prisma.Sql, excluded: readonly string[]): Prisma.Sql {
  if (!excluded.length) return baseWhere;
  return Prisma.sql`(${baseWhere}) AND COALESCE(BTRIM("CsvDashboardRow"."rowData"->>'FSEIBAN'), '') NOT IN (${Prisma.join(excluded)})`;
}

/** Fill existing visible slots, then insert each arriving run beside a visible neighbour in its band. */
export function mergeScheduleSourceOrder(fullOrder: readonly string[], requestedOrder: readonly string[],
  arrivedIds?: readonly string[], band?: (id: string) => string | null): string[] {
  if (arrivedIds?.length) {
    const arrived = new Set(arrivedIds);
    const before = new Map<string, string[]>(), after = new Map<string, string[]>();
    const placed = new Set<string>();
    for (let i = 0; i < requestedOrder.length;) {
      const start = i, first = requestedOrder[i++]!;
      if (!arrived.has(first)) continue;
      const group = band?.(first);
      while (i < requestedOrder.length && arrived.has(requestedOrder[i]!) && band?.(requestedOrder[i]!) === group) i++;
      const next = requestedOrder[i], previous = requestedOrder[start - 1];
      const run = requestedOrder.slice(start, i);
      if (next && band?.(next) === group) before.set(next, run);
      else if (previous && band?.(previous) === group) after.set(previous, run);
      else continue; // No visible neighbour in this band. Keep its existing slots.
      for (const id of run) placed.add(id);
    }
    const stays = (id: string) => !placed.has(id);
    return mergeScheduleSourceOrder(fullOrder.filter(stays), requestedOrder.filter(stays))
      .flatMap(id => [...(before.get(id) ?? []), id, ...(after.get(id) ?? [])]);
  }
  const requested = new Set(requestedOrder);
  let index = 0;
  return fullOrder.map((id) => requested.has(id) ? requestedOrder[index++]! : id);
}
