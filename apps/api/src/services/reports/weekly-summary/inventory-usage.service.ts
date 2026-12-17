import { prisma } from '../../../lib/prisma.js';
import { aggregateInventoryUsage, inventoryPeriod } from './inventory-usage.js';

export async function loadInventoryUsage(sendDateYmd: string) {
  const { start, end } = inventoryPeriod(sendDateYmd);
  const [items, issues] = await Promise.all([
    prisma.inventoryItem.findMany({
      where: { deletedAt: null },
      orderBy: { id: 'asc' },
      select: {
        id: true, name: true, model: true,
        compartments: {
          orderBy: { labelNumber: 'asc' },
          select: {
            labelNumber: true, stockQuantity: true, reorderPoint: true, lastIssuedAt: true,
            drawer: { select: { shelf: { select: { area: true } } } },
          },
        },
      },
    }),
    prisma.inventoryTransaction.findMany({
      where: { action: 'ISSUE', createdAt: { gte: start, lte: end }, inventoryItem: { deletedAt: null } },
      select: {
        inventoryItemId: true, delta: true, createdAt: true,
        machineId: true, machine: { select: { name: true, shortName: true } },
        reversedBy: { select: { id: true } },
      },
    }),
  ]);
  return aggregateInventoryUsage(items, issues, end);
}
