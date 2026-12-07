import { prisma } from '../../lib/prisma.js';

const key = 'default';

/** No row means enabled, so the 対象 buttons do not vanish right after the table is added. */
export async function getStocktakeEnabled() {
  return (await prisma.stocktakeSetting.findUnique({ where: { key } }))?.enabled ?? true;
}

export async function setStocktakeEnabled(enabled: boolean) {
  return (await prisma.stocktakeSetting.upsert({ where: { key }, create: { key, enabled }, update: { enabled } })).enabled;
}
