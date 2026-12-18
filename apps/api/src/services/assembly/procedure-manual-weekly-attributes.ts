import { uniqueNonEmpty } from '@raspi-system/shared-types';
import { Prisma } from '@prisma/client';
import type { ProcedureManualPrintPayload } from '@raspi-system/shared-types';

import { prisma } from '../../lib/prisma.js';
import { normalizeMachineNameForCompare } from '../production-schedule/machine-name-compare.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID, SEIBAN_MACHINE_NAME_UNREGISTERED_LABEL } from '../production-schedule/constants.js';
import { STRING_TRIM_CHARACTERS } from '../production-schedule/grinding-planning-board/shared.js';
import {
  DEFAULT_CUTTING_EXCLUDED_RESOURCE_CDS,
  STATIC_GRINDING_RESOURCE_CDS,
  isProductionScheduleCuttingResourceCd,
  isProductionScheduleGrindingResourceCd,
  normalizeProductionScheduleResourceCd,
} from '../production-schedule/policies/resource-category-policy.service.js';
import { getResourceNameMapByResourceCds } from '../production-schedule/resource-master.service.js';
import { resolveSeibanMachineDisplayNamesBatched } from '../production-schedule/seiban-machine-display-names.service.js';

const resourcePolicy = {
  grindingResourceCds: [...STATIC_GRINDING_RESOURCE_CDS],
  cuttingExcludedResourceCds: [...DEFAULT_CUTTING_EXCLUDED_RESOURCE_CDS],
};

function summarize(values: string[]) {
  const names = uniqueNonEmpty(values)
    .sort((a, b) => a.localeCompare(b, 'ja'));
  return (names.length > 3 ? [...names.slice(0, 3), 'ほか'] : names).join('・');
}

export async function loadWeeklyProcedureManualAttributes(
  revisionRootId: string,
  db: Pick<typeof prisma, 'procedureManualAssignment' | '$queryRaw'>,
): Promise<NonNullable<ProcedureManualPrintPayload['frame']>['attributes']> {
  const assignments = await db.procedureManualAssignment.findMany({
    where: { assemblyProcedureDocumentId: revisionRootId },
    select: {
      modelCode: true, modelCodeKey: true,
      process: { select: {
        id: true, name: true, subjectKind: true, resourceCd: true,
        parent: { select: { name: true } },
      } },
    },
  });
  const parts = assignments.filter(({ process }) => process.subjectKind === 'PART');
  const modelNames = assignments
    .filter(({ process }) => process.subjectKind === 'MODEL')
    .map(({ modelCode }) => modelCode);
  const partNames: string[] = [];
  const resourceNames: string[] = [];
  const partKeys = [...new Set(parts.map(({ modelCodeKey }) => modelCodeKey).filter(Boolean))];

  if (partKeys.length) {
    const partKey = Prisma.sql`UPPER(BTRIM(NORMALIZE("rowData"->>'FHINCD', NFKC), ${STRING_TRIM_CHARACTERS}))`;
    const seiban = Prisma.sql`BTRIM("rowData"->>'FSEIBAN', ${STRING_TRIM_CHARACTERS})`;
    const schedule = await db.$queryRaw<{
      partKey: string; seiban: string | null; name: string | null; resourceCd: string | null;
    }[]>`
      SELECT DISTINCT ${partKey} AS "partKey", ${seiban} AS "seiban",
        "rowData"->>'FHINMEI' AS "name", "rowData"->>'FSIGENCD' AS "resourceCd"
      FROM "CsvDashboardRow"
      WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
        AND ${partKey} IN (${Prisma.join(partKeys)})
    `;
    const seibans = [...new Set(schedule.flatMap((row) => row.seiban ? [row.seiban] : []))];
    if (seibans.length) {
      const { machineNames } = await resolveSeibanMachineDisplayNamesBatched(seibans);
      for (const name of Object.values(machineNames)) {
        if (name && name !== SEIBAN_MACHINE_NAME_UNREGISTERED_LABEL) modelNames.push(normalizeMachineNameForCompare(name));
      }
    }
    const resourceCds = new Set<string>();
    for (const row of schedule) {
      if (row.name) partNames.push(row.name);
      const code = normalizeProductionScheduleResourceCd(row.resourceCd ?? '');
      if (!code) continue;
      const matches = parts.some(({ modelCodeKey, process }) => {
        if (modelCodeKey !== row.partKey) return false;
        if (process.resourceCd?.trim()) return code === normalizeProductionScheduleResourceCd(process.resourceCd);
        if (process.id === 'procedure-manual-machining-grinding') return isProductionScheduleGrindingResourceCd(code, resourcePolicy);
        if (process.id === 'procedure-manual-machining-cutting') return isProductionScheduleCuttingResourceCd(code, resourcePolicy);
        return false;
      });
      if (matches) resourceCds.add(code);
    }
    const namesByCode = await getResourceNameMapByResourceCds([...resourceCds]);
    for (const code of resourceCds) resourceNames.push(...(namesByCode[code] ?? []));
  }

  const processes = assignments.map(({ process }) =>
    [process.parent?.name, process.name].filter(Boolean).join('・')
  );
  return [
    { label: '機種名', value: summarize(modelNames) },
    { label: '品名', value: summarize(partNames) },
    { label: '品番', value: summarize(parts.map(({ modelCode }) => modelCode)) },
    { label: '加工機', value: summarize(resourceNames) },
    { label: '工程', value: summarize(processes) },
  ].filter(({ value }) => value.length > 0);
}
