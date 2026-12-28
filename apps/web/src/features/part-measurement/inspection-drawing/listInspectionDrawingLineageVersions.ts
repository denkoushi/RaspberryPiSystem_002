import { listKioskInspectionDrawingTemplates } from '../../../api/client';

import { inspectionDrawingLineageGroupKey } from './inspectionDrawingLineageGroupKey';

import type { KioskInspectionDrawingTemplateSummaryDto } from '../types';

type Summary = KioskInspectionDrawingTemplateSummaryDto;
type Lineage = Pick<Summary, 'fhincd' | 'fkojun' | 'processGroup' | 'resourceCd' | 'siblingGroupId'>;

const lineageKey = (row: Lineage) => JSON.stringify([row.fhincd, row.processGroup, row.resourceCd, row.fkojun?.trim() ?? '']);

/** 一覧の1行(まとめた図面なら今の全部の資源)の履歴。まとめる前の版も、品番・工程・資源・工順が同じなら含む。まとまりから外した資源は、外す前の版だけを出す。 */
export function selectInspectionDrawingHistory(rows: Summary[], current: Lineage): Summary[] {
  const group = inspectionDrawingLineageGroupKey(current);
  const members = rows.filter((row) => inspectionDrawingLineageGroupKey(row) === group);
  const active = members.filter((row) => row.isActive);
  const lineages = new Set([current, ...(active.length > 0 ? active : members)].map(lineageKey));
  return rows.filter((row) => lineages.has(lineageKey(row)) || inspectionDrawingLineageGroupKey(row) === group);
}

/** 検査図面の履歴: 無効版を含む全ての版を、版の新しい順で返す。 */
export async function listInspectionDrawingLineageVersions(current: Lineage, clientKey?: string): Promise<Summary[]> {
  const rows = await listKioskInspectionDrawingTemplates({
    fhincd: current.fhincd, fkojun: current.fkojun, includeInactive: true
  }, clientKey);
  return selectInspectionDrawingHistory(rows, current).sort((left, right) => right.version - left.version);
}
