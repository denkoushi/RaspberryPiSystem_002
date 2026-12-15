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
const select = { id: true, objectId: true, seiban: true, partName: true, color: true } as const;

export async function listPartLinks(query: unknown) {
  const { objectIds } = linkQuery.parse(query);
  return prisma.palletTrackingPartLink.findMany({
    where: { objectId: { in: objectIds } }, select, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
}

export async function savePartLink(body: unknown) {
  const { objectId, partKey, ...display } = linkInput.parse(body);
  // 棚のキーの区切り文字 NUL は PostgreSQL の text に入らないので、3要素を配列として保存する。
  const key = { objectId, partKey: JSON.stringify(partKey.split('\0')) };
  try {
    return await prisma.palletTrackingPartLink.upsert({
      where: { objectId_partKey: key }, create: { ...key, ...display }, update: display, select,
    });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'P2003') {
      throw new ApiError(404, 'パレットが見つかりません');
    }
    throw error;
  }
}

export async function deletePartLink(params: unknown) {
  const { id } = linkParams.parse(params);
  await prisma.palletTrackingPartLink.deleteMany({ where: { id } });
}
