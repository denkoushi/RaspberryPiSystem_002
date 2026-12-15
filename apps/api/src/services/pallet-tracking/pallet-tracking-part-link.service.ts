import { z } from 'zod';

import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';

const linkQuery = z.object({
  objectIds: z.string().transform(value => value.split(',')).pipe(z.array(z.uuid()).min(1).max(100)),
});
const displayText = z.string().trim().min(1).max(512).refine(value => !value.includes('\0'));
const linkInput = z.object({
  objectId: z.uuid(),
  partKey: z.string().max(512),
  seiban: displayText,
  partName: displayText,
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
}).strict().refine(({ partKey, seiban }) => {
  const fields = partKey.split('\0');
  return fields.length === 3 && fields[0] === seiban && Boolean(fields[1]?.trim());
}, { path: ['partKey'] });
const linkParams = z.object({ id: z.uuid() });
const select = { id: true, objectId: true, partKey: true, createdAt: true, seiban: true, partName: true, color: true } as const;

function toShelfLink<T extends { partKey: string }>(row: T) {
  return { ...row, partKey: (JSON.parse(row.partKey) as string[]).join('\0') };
}

export async function listPartLinks(siteKey: string, query: unknown) {
  const { objectIds } = linkQuery.parse(query);
  const rows = await prisma.palletTrackingPartLink.findMany({
    where: { siteKey, objectId: { in: objectIds } }, select, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map(toShelfLink);
}

export async function savePartLink(siteKey: string, body: unknown) {
  const { objectId, partKey, ...display } = linkInput.parse(body);
  // 棚のキーの区切り文字 NUL は PostgreSQL の text に入らないので、3要素を配列として保存する。
  const [seiban, code, productNo] = partKey.split('\0');
  const key = { siteKey, objectId, partKey: JSON.stringify([seiban, code!.trim(), productNo]) };
  try {
    const row = await prisma.palletTrackingPartLink.upsert({
      where: { siteKey_objectId_partKey: key }, create: { ...key, ...display }, update: display, select,
    });
    return toShelfLink(row);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'P2003') {
      throw new ApiError(404, 'パレットが見つかりません');
    }
    throw error;
  }
}

export async function deletePartLink(siteKey: string, params: unknown) {
  const { id } = linkParams.parse(params);
  const { count } = await prisma.palletTrackingPartLink.deleteMany({ where: { siteKey, id } });
  if (!count) throw new ApiError(404, '結び付けが見つかりません');
}
