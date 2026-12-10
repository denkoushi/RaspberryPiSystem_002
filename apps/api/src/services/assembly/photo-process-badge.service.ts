import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';

import type { Prisma } from '@prisma/client';

export const photoProcessBadgeColors = [
  '#8ecae6', '#ffb703', '#fb8500', '#90be6d', '#c77dff', '#f28482',
  '#4cc9f0', '#e9c46a', '#a3b18a', '#ff99c8', '#bde0fe', '#cdb4db',
] as const;

const badgeOrder = [{ sortOrder: 'asc' }, { id: 'asc' }] satisfies Prisma.ProcessBadgeOrderByWithRelationInput[];
const withFields = { fields: { orderBy: { sortOrder: 'asc' } } } satisfies Prisma.ProcessBadgeInclude;

type BadgeChange = {
  name?: string;
  color?: (typeof photoProcessBadgeColors)[number];
  enabled?: boolean;
  move?: 'up' | 'down';
};

export class PhotoProcessBadgeService {
  constructor(private readonly db = prisma) {}

  list() {
    return this.db.processBadge.findMany({ orderBy: badgeOrder, include: withFields });
  }

  private async lockOrder(tx: Prisma.TransactionClient) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('assembly-photo-process-badges'))`;
  }

  add(name: string, color: (typeof photoProcessBadgeColors)[number]) {
    return this.db.$transaction(async (tx) => {
      await this.lockOrder(tx);
      const last = await tx.processBadge.findFirst({ orderBy: { sortOrder: 'desc' } });
      return tx.processBadge.create({
        data: { name, color, sortOrder: (last?.sortOrder ?? 0) + 1 },
        include: withFields,
      });
    });
  }

  change(id: string, { move, ...data }: BadgeChange) {
    return this.db.$transaction(async (tx) => {
      await this.lockOrder(tx);
      const badges = await tx.processBadge.findMany({ orderBy: badgeOrder });
      const index = badges.findIndex((badge) => badge.id === id);
      const badge = badges[index];
      if (!badge) throw new ApiError(404, 'バッジが見つかりません');
      const neighbor = move ? badges[index + (move === 'up' ? -1 : 1)] : undefined;
      if (neighbor) {
        await tx.processBadge.update({ where: { id: neighbor.id }, data: { sortOrder: badge.sortOrder } });
      }
      await tx.processBadge.update({ where: { id }, data: { ...data, sortOrder: neighbor?.sortOrder ?? badge.sortOrder } });
      return tx.processBadge.findMany({ orderBy: badgeOrder, include: withFields });
    });
  }
}
