import type { PartMeasurementTemplate, Prisma } from '@prisma/client';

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

/**
 * 資源ごとの今の組(単独なら null)。組から外した版は組より後に、組を作る前からある版は組より先にできているので、
 * 所属がいちばん後に決まった版(同点なら版番号の大きい方)が今の所属を示す。
 */
export async function findCurrentSiblingGroupByResource(
  tx: Prisma.TransactionClient,
  where: Prisma.PartMeasurementTemplateWhereInput
) {
  const versions = await tx.partMeasurementTemplate.findMany({
    where,
    select: { resourceCd: true, createdAt: true, siblingGroup: { select: { id: true, processGroup: true, createdAt: true } } },
    orderBy: { version: 'desc' }
  });
  const decidedAt = ({ createdAt, siblingGroup }: (typeof versions)[number]) =>
    Math.max(createdAt.getTime(), siblingGroup?.createdAt.getTime() ?? 0);
  const latest = new Map<string, (typeof versions)[number]>();
  for (const row of versions) {
    const current = latest.get(row.resourceCd);
    if (!current || decidedAt(row) > decidedAt(current)) latest.set(row.resourceCd, row);
  }
  return new Map([...latest].map(([resourceCd, row]) => [resourceCd, row.siblingGroup]));
}

/**
 * 有効に戻す版が入る組のID(単独の図面なら null)。系譜(品番・工程・資源・工順)のロックを取った後に呼ぶ。
 * 組から外した後の古い版は組の改版や工程変更に付いていかないので単独の図面にし、
 * 組を作る前からある版は、検査図面として使えれば今の組に入れる。
 */
export async function resolveSiblingGroupIdOnActivate(
  tx: Prisma.TransactionClient,
  template: Pick<PartMeasurementTemplate, 'id' | 'processGroup' | 'resourceCd' | 'templateScope'>,
  lineage: Prisma.PartMeasurementTemplateWhereInput
) {
  // 工程変更は系譜のロックを取らないので、行を押さえてから読み直す。
  await tx.$queryRaw`SELECT "id" FROM "PartMeasurementTemplate" WHERE "id" = ${template.id} FOR UPDATE`;
  const { siblingGroupId, processGroup } = await tx.partMeasurementTemplate.findUniqueOrThrow({
    where: { id: template.id },
    select: { siblingGroupId: true, processGroup: true }
  });
  if (processGroup !== template.processGroup) {
    throw new ApiError(409, '同時に変更されました。図面を再読み込みしてください');
  }
  const groups = await findCurrentSiblingGroupByResource(tx, { ...lineage, templateScope: template.templateScope });
  const group = groups.get(template.resourceCd);
  // この版が単独の間に、組の工程だけが変わっていることがある。
  if (!group || group.processGroup !== processGroup) return null;
  if (siblingGroupId) return siblingGroupId === group.id ? siblingGroupId : null;
  const drawing = await tx.partMeasurementTemplate.findUniqueOrThrow({
    where: { id: template.id },
    select: { items: true, visualTemplate: { select: { drawingImageRelativePath: true } } }
  });
  return templateSupportsInspectionDrawing(drawing) ? group.id : null;
}
