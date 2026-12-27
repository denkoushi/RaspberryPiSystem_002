import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '../../../lib/prisma.js';
import { PartMeasurementTemplateService } from '../part-measurement-template.service.js';

process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:5432/borrow_return';

const FHINCD = 'REVISE-CONCURRENCY';

const items = (label: string) => [
  { sortOrder: 0, datumSurface: 'A', measurementPoint: 'B', measurementLabel: label, nominalValue: 20, lowerLimit: 19.98, upperLimit: 20.02 }
];

async function cleanup(): Promise<void> {
  await prisma.partMeasurementTemplate.deleteMany({ where: { fhincd: FHINCD } });
}

describe('part measurement template revise concurrency', () => {
  beforeAll(cleanup);
  afterAll(async () => {
    await cleanup();
    await prisma.$disconnect();
  });

  it('同じ有効版への保存を同時に2つ投げると、1つだけ成功し、もう1つは 409 になる', async () => {
    const service = new PartMeasurementTemplateService();
    const v1 = await service.createTemplateVersion({
      fhincd: FHINCD, processGroup: 'CUTTING', resourceCd: '1', name: 'v1', items: items('v1')
    });

    const results = await Promise.allSettled(
      ['A', 'B'].map((name) => service.reviseActiveTemplate(v1.id, { name, items: items(name) }))
    );

    const fulfilled = results.filter((r): r is PromiseFulfilledResult<{ id: string; name: string }> => r.status === 'fulfilled');
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toMatchObject({ statusCode: 409 });
    const stored = await prisma.partMeasurementTemplate.findMany({ where: { fhincd: FHINCD }, orderBy: { version: 'asc' } });
    expect(stored).toHaveLength(2);
    expect(stored.filter((t) => t.isActive).map((t) => t.id)).toEqual([fulfilled[0]!.value.id]);
    expect(stored.find((t) => t.isActive)!.name).toBe(fulfilled[0]!.value.name);
  });
});
