import { listKioskInspectionDrawingTemplates } from '../../../api/client';

import { inspectionDrawingLineageGroupKey } from './inspectionDrawingLineageGroupKey';

import type { KioskInspectionDrawingTemplateSummaryDto } from '../types';

/** 検査図面の履歴: 同じ系列の全ての版（無効版を含む）を、版の新しい順で返す。 */
export async function listInspectionDrawingLineageVersions(
  current: Pick<KioskInspectionDrawingTemplateSummaryDto, 'fhincd' | 'fkojun' | 'siblingGroupId' | 'processGroup' | 'resourceCd'>,
  clientKey?: string
): Promise<KioskInspectionDrawingTemplateSummaryDto[]> {
  const rows = await listKioskInspectionDrawingTemplates({
    fhincd: current.fhincd, fkojun: current.fkojun, includeInactive: true
  }, clientKey);
  return rows
    .filter((row) => inspectionDrawingLineageGroupKey(row) === inspectionDrawingLineageGroupKey(current))
    .sort((left, right) => right.version - left.version);
}
