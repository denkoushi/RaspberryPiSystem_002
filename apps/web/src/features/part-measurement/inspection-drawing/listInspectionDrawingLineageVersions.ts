import { listKioskInspectionDrawingTemplates } from '../../../api/client';

import { inspectionDrawingLineageGroupKey } from './inspectionDrawingLineageGroupKey';

import type { KioskInspectionDrawingTemplateSummaryDto } from '../types';

type Summary = KioskInspectionDrawingTemplateSummaryDto;
type Lineage = Pick<Summary, 'fhincd' | 'fkojun' | 'processGroup' | 'resourceCd' | 'siblingGroupId'>;

const lineageKey = (row: Lineage) => JSON.stringify([row.fhincd, row.processGroup, row.resourceCd, row.fkojun?.trim() ?? '']);

/** 一覧の1行(まとめた図面なら全部の資源)の履歴。まとめる前や、まとまりから外す前の版も、品番・工程・資源・工順が同じなら含む。 */
export function selectInspectionDrawingHistory(rows: Summary[], current: Lineage): Summary[] {
  const group = inspectionDrawingLineageGroupKey(current);
  const lineages = new Set([lineageKey(current), ...rows.filter((row) => inspectionDrawingLineageGroupKey(row) === group).map(lineageKey)]);
  return rows.filter((row) => lineages.has(lineageKey(row)));
}

/** 検査図面の履歴: 無効版を含む全ての版を、版の新しい順で返す。 */
export async function listInspectionDrawingLineageVersions(current: Lineage, clientKey?: string): Promise<Summary[]> {
  const rows = await listKioskInspectionDrawingTemplates({
    fhincd: current.fhincd, fkojun: current.fkojun, includeInactive: true
  }, clientKey);
  return selectInspectionDrawingHistory(rows, current).sort((left, right) => right.version - left.version);
}
