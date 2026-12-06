import type { PartMeasurementProcessGroup, Prisma } from '@prisma/client';

import { prisma } from '../../lib/prisma.js';
import { normalizePartMeasurementResourceCd } from './part-measurement-resource-cd.js';
import { productionPartMeasurementTemplateWhere } from './part-measurement-template-guards.js';
import { isProductionThreeKeyLineage } from './part-measurement-template-lineage-lock.js';
import { normalizeFhincd } from './template-candidate-rules.js';

export function normalizeFkojun(raw: string | null | undefined): string {
  return String(raw ?? '').trim();
}

export function fkojunWhere(fkojun: string): Prisma.PartMeasurementTemplateWhereInput {
  const normalized = normalizeFkojun(fkojun);
  return normalized
    ? { fkojun: normalized }
    : { OR: [{ fkojun: '' }, { fkojun: null }] };
}

export function threeKeyFhincdEqualsFilter(fhincd: string): Prisma.StringFilter {
  return { equals: normalizeFhincd(fhincd), mode: 'insensitive' };
}

function activeTemplateWhere(
  fhincd: string,
  processGroup: PartMeasurementProcessGroup,
  fkojun: string,
  resourceCd?: string
): Prisma.PartMeasurementTemplateWhereInput | null {
  const normalized = normalizeFhincd(fhincd);
  if (!normalized || !isProductionThreeKeyLineage('THREE_KEY', processGroup)) {
    return null;
  }
  return productionPartMeasurementTemplateWhere({
    fhincd: threeKeyFhincdEqualsFilter(normalized),
    processGroup,
    ...(resourceCd === undefined ? {} : { resourceCd: normalizePartMeasurementResourceCd(resourceCd) }),
    AND: [fkojunWhere(fkojun)],
    isActive: true,
    templateScope: 'THREE_KEY'
  });
}

export async function existsActiveProductionThreeKeyTemplate(
  fhincd: string,
  processGroup: PartMeasurementProcessGroup,
  resourceCd: string,
  fkojun = ''
): Promise<boolean> {
  const where = activeTemplateWhere(fhincd, processGroup, fkojun, resourceCd);
  if (!where) return false;
  const row = await prisma.partMeasurementTemplate.findFirst({ where, select: { id: true } });
  return row !== null;
}

export async function listActiveProductionThreeKeyTemplateResourceCds(
  fhincd: string,
  processGroup: PartMeasurementProcessGroup,
  fkojun = ''
): Promise<string[]> {
  const where = activeTemplateWhere(fhincd, processGroup, fkojun);
  if (!where) return [];
  const rows = await prisma.partMeasurementTemplate.findMany({
    where,
    select: { resourceCd: true },
    distinct: ['resourceCd'],
    orderBy: { resourceCd: 'asc' }
  });
  return rows.map(({ resourceCd }) => resourceCd);
}
