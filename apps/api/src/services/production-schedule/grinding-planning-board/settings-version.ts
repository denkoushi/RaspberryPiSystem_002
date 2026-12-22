import type { Prisma } from '@prisma/client';
import { z } from 'zod';

import { ApiError } from '../../../lib/errors.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { BoardRevisionError } from './board-revision-error.js';
import type { BoardOperation } from './board-transaction.js';

export const expectedSettingsVersion = z.number().int().nonnegative().optional();
type Scope = 'resource_minutes_source' | 'resource_capacity' | 'same_model_resource_groups';
export type VersionClient = Pick<Prisma.TransactionClient, 'productionScheduleGrindingPlanningBoardSettingsVersion'>;
const key = (siteKey: string, settingScope: Scope) => ({ csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey, settingScope });

export async function readSettingsVersion(tx: VersionClient, siteKey: string, scope: Scope) {
  const row = await tx.productionScheduleGrindingPlanningBoardSettingsVersion.findUnique({
    where: { csvDashboardId_siteKey_settingScope: key(siteKey, scope) }
  });
  return row?.version ?? 0;
}

export function assertSettingsVersion(scope: Scope, version: number, expected?: number) {
  if (expected !== undefined && expected !== version) {
    throw new BoardRevisionError('設定が変更されました', 'STALE_PLANNING_BOARD_SETTINGS', 'settings:' + scope, String(version));
  }
}

// This relies on Prisma issuing a native INSERT ... ON CONFLICT DO UPDATE.
// The upsert's UPDATE takes a row lock even on the first concurrent save.
export async function lockSettings(tx: VersionClient, siteKey: string, scope: Scope, operation?: BoardOperation, expected?: number) {
  if (operation && expected === undefined) throw new ApiError(400, '設定版が必要です');
  const create = key(siteKey, scope);
  const { version } = await tx.productionScheduleGrindingPlanningBoardSettingsVersion.upsert({
    where: { csvDashboardId_siteKey_settingScope: create }, create, update: { version: { increment: 0 } }
  });
  assertSettingsVersion(scope, version, expected);
  return version;
}

export async function bumpSettings(tx: VersionClient, siteKey: string, scope: Scope, operation?: BoardOperation) {
  const { version } = await tx.productionScheduleGrindingPlanningBoardSettingsVersion.upsert({
    where: { csvDashboardId_siteKey_settingScope: key(siteKey, scope) },
    create: { ...key(siteKey, scope), version: 1 }, update: { version: { increment: 1 } }
  });
  if (operation) {
    const target = 'settings:' + scope;
    operation.expected[target] = String(version - 1);
    (operation.resultRevisions ??= {})[target] = String(version);
  }
  return version;
}
