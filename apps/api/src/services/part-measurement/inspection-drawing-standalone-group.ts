import type { Prisma } from '@prisma/client';

import { ApiError } from '../../lib/errors.js';
import { templateSupportsInspectionDrawing } from './part-measurement-inspection-drawing-policy.js';
import { productionPartMeasurementTemplateWhere } from './part-measurement-template-guards.js';
import { partMeasurementTemplateFullInclude } from './part-measurement-template-include.js';
import {
  acquireThreeKeyLineageTransactionLock,
  isProductionThreeKeyLineage
} from './part-measurement-template-lineage-lock.js';

type Normalizers = {
  normalizeResourceCds: (raw: string[]) => string[];
  normalizeFkojun: (raw: string | null | undefined) => string;
};

/**
 * 資源追加のコピー元テンプレートを読み、資源のまとまりが無ければ作って付ける。
 * 呼び出し側のトランザクション内で、コピー元と追加先の系統ロックを取ってから行う。
 */
export async function prepareStandaloneInspectionDrawingSource(
  tx: Prisma.TransactionClient,
  templateId: string,
  resourceCds: string[],
  { normalizeResourceCds, normalizeFkojun }: Normalizers
) {
  const sourceWhere = productionPartMeasurementTemplateWhere({ id: templateId });
  const lineage = await tx.partMeasurementTemplate.findFirst({
    where: sourceWhere,
    select: { fhincd: true, processGroup: true, resourceCd: true }
  });
  if (!lineage) {
    throw new ApiError(404, '検査図面テンプレートが見つかりません');
  }
  for (const resourceCd of normalizeResourceCds([...resourceCds, lineage.resourceCd])) {
    await acquireThreeKeyLineageTransactionLock(tx, lineage.fhincd, lineage.processGroup, resourceCd);
  }
  const source = await tx.partMeasurementTemplate.findFirst({
    where: sourceWhere,
    include: partMeasurementTemplateFullInclude
  });
  if (
    !source?.isActive ||
    !isProductionThreeKeyLineage(source.templateScope, source.processGroup) ||
    source.processGroup !== lineage.processGroup ||
    !templateSupportsInspectionDrawing(source)
  ) {
    throw new ApiError(409, 'コピー元にできる有効な検査図面テンプレートがありません');
  }
  if (!source.siblingGroup && !resourceCds.some((cd) => cd !== source.resourceCd)) {
    throw new ApiError(400, '追加する資源CDを1件以上選択してください');
  }
  const group = source.siblingGroup ?? await tx.partMeasurementTemplateSiblingGroup.create({
    data: {
      displayName: source.name.slice(0, 200),
      fhincd: source.fhincd,
      processGroup: source.processGroup,
      fkojun: normalizeFkojun(source.fkojun)
    }
  });
  if (!source.siblingGroupId) {
    await tx.partMeasurementTemplate.update({
      where: { id: source.id },
      data: { siblingGroupId: group.id }
    });
  }
  return { source, group };
}
