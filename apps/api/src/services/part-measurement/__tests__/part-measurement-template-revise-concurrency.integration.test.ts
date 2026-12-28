import { randomUUID } from 'node:crypto';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { prisma } from '../../../lib/prisma.js';
import { acquireThreeKeyLineageTransactionLock } from '../part-measurement-template-lineage-lock.js';
import { PartMeasurementTemplateService } from '../part-measurement-template.service.js';

process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:5432/borrow_return';

const FHINCD = 'REVISE-CONCURRENCY';

const items = (label: string) => [
  { sortOrder: 0, datumSurface: 'A', measurementPoint: 'B', measurementLabel: label, nominalValue: 20, lowerLimit: 19.98, upperLimit: 20.02, markerXRatio: 0.5, markerYRatio: 0.5 }
];

async function cleanup(): Promise<void> {
  await prisma.partMeasurementTemplate.deleteMany({ where: { OR: [{ fhincd: FHINCD }, { candidateFhinmei: FHINCD }] } });
  await prisma.partMeasurementTemplateSiblingGroup.deleteMany({ where: { fhincd: FHINCD } });
  await prisma.partMeasurementVisualTemplate.deleteMany({ where: { name: FHINCD } });
}

describe('part measurement template revise concurrency', () => {
  beforeEach(cleanup);
  afterAll(async () => {
    await cleanup();
    await prisma.$disconnect();
  });

  it.each([
    { templateScope: 'THREE_KEY' as const, resourceCd: '1' },
    { templateScope: 'FHINCD_RESOURCE' as const, resourceCd: '1' },
    { templateScope: 'FHINMEI_ONLY' as const, resourceCd: '', candidateFhinmei: FHINCD }
  ])('同じ有効版への保存を同時に2つ投げると、1つだけ成功し、もう1つは 409 になる($templateScope)', async (scope) => {
    const service = new PartMeasurementTemplateService();
    const v1 = await service.createTemplateVersion({
      fhincd: FHINCD, processGroup: 'CUTTING', name: 'v1', items: items('v1'), ...scope
    });

    const results = await Promise.allSettled(
      ['A', 'B'].map((name) => service.reviseActiveTemplate(v1.id, { name, items: items(name) }))
    );

    const fulfilled = results.filter((r): r is PromiseFulfilledResult<{ id: string; name: string }> => r.status === 'fulfilled');
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toMatchObject({ statusCode: 409 });
    const stored = await prisma.partMeasurementTemplate.findMany({ where: { fhincd: v1.fhincd, resourceCd: v1.resourceCd }, orderBy: { version: 'asc' } });
    expect(stored).toHaveLength(2);
    expect(stored.filter((t) => t.isActive).map((t) => t.id)).toEqual([fulfilled[0]!.value.id]);
    expect(stored.find((t) => t.isActive)!.name).toBe(fulfilled[0]!.value.name);
  });

  it.each(['single', 'group'])('配置記録なしの改版は同じ保存だけを再送できる (%s)', async (mode) => {
    const service = new PartMeasurementTemplateService();
    const visual = await prisma.partMeasurementVisualTemplate.create({ data: { name: FHINCD, drawingImageRelativePath: '/x.png', searchDigits: '' } });
    const { group, templates } = await service.createInspectionDrawingTemplateSiblingGroup({
      fhincd: FHINCD, processGroup: 'CUTTING', resourceCds: ['1', '2'], name: 'v1', items: items('v1'), visualTemplateId: visual.id
    });
    const sourceTemplateId = templates[0]!.id;
    const revise = async (saveId: string, name = 'v2') => {
      const body = { saveId, name, items: items('v2') };
      if (mode === 'single') {
        return [(await service.reviseKioskInspectionDrawingTemplate(sourceTemplateId, { ...body, detachFromSiblingGroup: true })).id];
      }
      const result = await service.reviseInspectionDrawingTemplateSiblingGroup(group.id, { ...body, sourceTemplateId });
      return result.templates.map(({ id }) => id);
    };
    const saveId = randomUUID();
    const saved = await revise(saveId);
    expect(await revise(saveId)).toEqual(saved);
    await expect(revise(randomUUID())).rejects.toMatchObject({ statusCode: 409 });
    await expect(revise(saveId, 'changed')).rejects.toMatchObject({ statusCode: 409 });
    expect(await prisma.partMeasurementTemplate.count({ where: { fhincd: FHINCD } })).toBe(2 + saved.length);
  });

  it.each(['single', 'group'])('配置記録なしの新規保存は同じ保存だけを再送できる (%s)', async (mode) => {
    const service = new PartMeasurementTemplateService();
    const visual = await prisma.partMeasurementVisualTemplate.create({ data: { name: FHINCD, drawingImageRelativePath: '/x.png', searchDigits: '' } });
    const create = async (saveId: string) => {
      const body = { saveId, fhincd: FHINCD, processGroup: 'CUTTING' as const, name: 'v1', items: items('v1'), visualTemplateId: visual.id };
      if (mode === 'single') return [(await service.createTemplateVersion({ ...body, resourceCd: '1', failIfActiveExists: true })).id];
      const result = await service.createInspectionDrawingTemplateSiblingGroup({ ...body, resourceCds: ['1', '2'] });
      return result.templates.map(({ id }) => id);
    };
    const saveId = randomUUID();
    const saved = await create(saveId);
    expect(await create(saveId)).toEqual(saved);
    await expect(create(randomUUID())).rejects.toMatchObject({ statusCode: 409 });
    expect(await prisma.partMeasurementTemplate.count({ where: { fhincd: FHINCD } })).toBe(saved.length);
  });

  it('まとめて保存がロックを待つ間に兄弟が個別に改版されたら、上書きせず 409 になる', async () => {
    const service = new PartMeasurementTemplateService();
    const visual = await prisma.partMeasurementVisualTemplate.create({ data: { name: FHINCD, drawingImageRelativePath: '/x.png', searchDigits: '' } });
    const { group, templates } = await service.createInspectionDrawingTemplateSiblingGroup({
      fhincd: FHINCD, processGroup: 'CUTTING', resourceCds: ['1', '2'], name: 'v1', items: items('v1'), visualTemplateId: visual.id
    });
    const [first, second] = templates;

    let saving!: Promise<unknown>;
    await prisma.$transaction(async (tx) => {
      await acquireThreeKeyLineageTransactionLock(tx, FHINCD, 'CUTTING', second!.resourceCd);
      saving = service.reviseInspectionDrawingTemplateSiblingGroup(group.id, {
        sourceTemplateId: first!.id, name: 'group', items: items('group')
      }).catch((error: unknown) => error);
      await expect.poll(async () => {
        const [row] = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`;
        return row!.n;
      }, { timeout: 10_000 }).toBeGreaterThan(0);
      await tx.partMeasurementTemplate.update({ where: { id: second!.id }, data: { isActive: false } });
    }, { timeout: 15_000 });

    expect(await saving).toMatchObject({ statusCode: 409 });
    expect(await prisma.partMeasurementTemplate.count({ where: { fhincd: FHINCD } })).toBe(2);
  });
});
