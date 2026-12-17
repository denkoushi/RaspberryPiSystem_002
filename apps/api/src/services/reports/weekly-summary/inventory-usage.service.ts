import { prisma } from '../../../lib/prisma.js';
import { compartmentInPlant, DEFAULT_INVENTORY_PLANT } from '../../item-inventory/item-inventory.helpers.js';
import { aggregateInventoryUsage, inventoryPeriod } from './inventory-usage.js';

export async function loadInventoryUsage(sendDateYmd: string) {
  const { start, end } = inventoryPeriod(sendDateYmd);
  const inPlant = compartmentInPlant(DEFAULT_INVENTORY_PLANT);
  const issueScope = { compartment: inPlant, action: 'ISSUE', inventoryItem: { deletedAt: null } } as const;
  const [items, issues, latest] = await Promise.all([
    prisma.inventoryItem.findMany({
      where: { deletedAt: null, compartments: { some: inPlant } },
      orderBy: { id: 'asc' },
      select: {
        id: true, name: true, model: true,
        compartments: {
          where: inPlant,
          orderBy: { labelNumber: 'asc' },
          select: {
            labelNumber: true, stockQuantity: true, reorderPoint: true,
            drawer: { select: { shelf: { select: { area: true } } } },
          },
        },
      },
    }),
    prisma.inventoryTransaction.findMany({
      where: { ...issueScope, createdAt: { gte: start, lte: end } },
      select: {
        inventoryItemId: true, delta: true, createdAt: true,
        machineId: true, machine: { select: { name: true, shortName: true } },
        reversedBy: { select: { id: true } },
      },
    }),
    prisma.inventoryTransaction.groupBy({
      by: ['inventoryItemId'],
      where: { ...issueScope, reversedBy: null, createdAt: { lte: end } },
      _max: { createdAt: true },
    }),
  ]);
  const lastIssuedById = new Map(latest.map(row => [row.inventoryItemId, row._max.createdAt]));
  return aggregateInventoryUsage(items, issues, end, lastIssuedById);
}
