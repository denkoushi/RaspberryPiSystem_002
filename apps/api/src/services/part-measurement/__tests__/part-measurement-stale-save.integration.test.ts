/**
 * 編集の占有(3分)が切れた後、読み直していない端末の保存が、別の端末の値を消さないことを確かめる。
 */
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildServer } from '../../../app.js';
import { prisma } from '../../../lib/prisma.js';
import { PART_MEASUREMENT_INSPECTION_DRAWING_EVAL_BUCKET_FHINCD } from '../part-measurement-constants.js';
import { PartMeasurementSheetService, type PatchSheetInput } from '../part-measurement-sheet.service.js';

process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:5432/borrow_return';

const PREFIX = `STALE-SAVE-${process.pid}-${Date.now()}`;
const CONFLICT = 'PART_MEASUREMENT_VALUE_CONFLICT';

describe('古い画面の保存は別の端末の値を消さない', () => {
  const service = new PartMeasurementSheetService();
  let app: FastifyInstance;
  let a = '';
  let b = '';
  let templateId = '';
  let evaluationTemplateId = '';
  let itemIds: string[] = [];
  let evaluationItemId = '';
  let count = 0;

  beforeAll(async () => {
    app = await buildServer();
    [a, b] = await Promise.all(['a', 'b'].map(async (name) =>
      (await prisma.clientDevice.create({ data: { name: `${PREFIX}-${name}`, apiKey: `${PREFIX}-${name}` } })).id)) as [string, string];
    const item = (sortOrder: number) => ({
      sortOrder, datumSurface: 'A面', measurementPoint: `点${sortOrder}`, measurementLabel: `寸法${sortOrder}`, decimalPlaces: 2
    });
    const template = await prisma.partMeasurementTemplate.create({
      data: {
        fhincd: PREFIX, processGroup: 'CUTTING', resourceCd: 'STALE', name: PREFIX,
        items: { create: [item(0), item(1)] }
      },
      include: { items: { orderBy: { sortOrder: 'asc' } } }
    });
    templateId = template.id;
    itemIds = template.items.map((row) => row.id);
    const evaluation = await prisma.partMeasurementTemplate.create({
      data: {
        fhincd: PART_MEASUREMENT_INSPECTION_DRAWING_EVAL_BUCKET_FHINCD, processGroup: 'CANDIDATE_FHINMEI_ONLY',
        resourceCd: PREFIX, name: PREFIX, items: { create: [item(0)] }
      },
      include: { items: true }
    });
    evaluationTemplateId = evaluation.id;
    evaluationItemId = evaluation.items[0]!.id;
  });

  afterAll(async () => {
    const where = { productNo: { startsWith: PREFIX } };
    await prisma.partMeasurementResult.deleteMany({ where: { sheet: where } });
    await prisma.partMeasurementSheet.deleteMany({ where });
    await prisma.partMeasurementSession.deleteMany({ where });
    await prisma.partMeasurementTemplate.deleteMany({ where: { id: { in: [templateId, evaluationTemplateId] } } });
    await prisma.clientDevice.deleteMany({ where: { apiKey: { startsWith: PREFIX } } });
    await app?.close();
    await prisma.$disconnect();
  });

  async function newSheet(quantity = 1, template = templateId) {
    const productNo = `${PREFIX}-${++count}`;
    const session = await prisma.partMeasurementSession.create({
      data: { productNo, processGroup: 'CUTTING', resourceCd: 'STALE' }
    });
    const sheet = await prisma.partMeasurementSheet.create({
      data: {
        productNo, fseiban: productNo, fhincd: PREFIX, fhinmei: '品', processGroupSnapshot: 'CUTTING',
        sessionId: session.id, templateId: template, quantity
      }
    });
    return sheet.id;
  }

  /** 占有(3分)が切れた状態にする。 */
  const expire = (id: string) =>
    prisma.partMeasurementSheet.update({ where: { id }, data: { editLockExpiresAt: new Date(Date.now() - 1000) } });

  const cell = (item: number, value: string | null, pieceIndex = 0) => ({ pieceIndex, templateItemId: itemIds[item]!, value });
  const known = (item: number, values: Array<string | null>, pieceIndex = 0) => ({ pieceIndex, templateItemId: itemIds[item]!, values });
  /** 1欄の保存。values は画面が知っている保存済みの値。 */
  const write = (item: number, value: string | null, values: Array<string | null>, pieceIndex = 0): PatchSheetInput => ({
    results: [cell(item, value, pieceIndex)], base: { results: [known(item, values, pieceIndex)] }
  });

  async function state(id: string) {
    const sheet = await prisma.partMeasurementSheet.findUniqueOrThrow({ where: { id }, include: { results: true } });
    return {
      quantity: sheet.quantity,
      lock: sheet.editLockClientDeviceId,
      values: Object.fromEntries(sheet.results.filter((r) => r.value !== null).map((r) => [`${r.pieceIndex}:${itemIds.indexOf(r.templateItemId)}`, Number(r.value)]))
    };
  }

  /** 断られて、何も変わらない。 */
  async function expectConflict(id: string, device: string, input: PatchSheetInput, details: unknown) {
    const before = await state(id);
    await expect(service.patch(id, input, device)).rejects.toMatchObject({ statusCode: 409, code: CONFLICT, details });
    expect(await state(id)).toEqual(before);
  }

  /** A が開いた(値は空)後、占有が切れて、B が保存する。 */
  async function savedByOther(input: PatchSheetInput, quantity = 1) {
    const id = await newSheet(quantity);
    await service.patch(id, { results: [] }, a);
    await expire(id);
    await service.patch(id, input, b);
    await expire(id);
    return id;
  }

  it('古い画面が同じ欄を保存すると断り、別の端末の値を残す', async () => {
    const id = await savedByOther(write(0, '2', [null]));
    await expectConflict(id, a, { ...write(0, '1', [null]), quantity: 1 }, { cells: [cell(0, '2')] });
  });

  it('古い画面が別の欄を保存すると通り、別の端末の値も残る', async () => {
    const id = await savedByOther(write(0, '2', [null]));
    await service.patch(id, write(1, '1', [null]), a);
    expect((await state(id)).values).toEqual({ '0:0': 2, '0:1': 1 });
  });

  it('1台だけなら、占有が切れた後も続きを保存できる', async () => {
    const id = await newSheet();
    await service.patch(id, write(0, '1', [null]), a);
    await expire(id);
    await service.patch(id, write(0, '2', ['1']), a);
    expect(await state(id)).toMatchObject({ lock: a, values: { '0:0': 2 } });
  });

  it('自分の再送と、応答を失った後の保存は通り、遅れた古い要求は後の値を戻さない', async () => {
    const id = await newSheet();
    await service.patch(id, write(0, '1', [null]), a);
    const second = write(0, '2', ['1']);
    await service.patch(id, second, a);
    await service.patch(id, second, a);
    // 2 の応答を失った画面は、知っている値に「1 と、送った 2」を持つ。
    await service.patch(id, write(0, '3', ['1', '2']), a);
    expect((await state(id)).values).toEqual({ '0:0': 3 });
    await expectConflict(id, a, second, { cells: [cell(0, '3')] });
  });

  it('応答を失った後に別の端末が元の値へ戻していれば断り、最後に送った値のままなら通す', async () => {
    const id = await newSheet();
    await service.patch(id, write(0, '1', [null]), a);
    await service.patch(id, write(0, '2', ['1']), a);
    await expire(id);
    await service.patch(id, write(1, '9', [null]), b);
    await expire(id);
    await service.patch(id, write(0, '3', ['1', '2']), a);
    await expire(id);
    await service.patch(id, write(0, '1', ['3']), b);
    await expire(id);
    await expectConflict(id, a, write(0, '4', ['1', '3']), { cells: [cell(0, '1')] });
  });

  it.each([
    ['値のある欄', '1'],
    ['空の欄', null]
  ])('保存が届かなかった後、別の端末が別の欄だけを保存していれば通す(%s)', async (_name, saved) => {
    const id = await newSheet();
    if (saved) await service.patch(id, write(0, saved, [null]), a);
    const row = await prisma.partMeasurementResult.findFirst({ where: { sheetId: id } });
    await expire(id);
    await service.patch(id, write(1, '9', [null]), b);
    await expire(id);
    // 2 は届いていない。画面は、知っている値に「保存済みの値と、送った 2」を持つ。
    const { results, base } = write(0, '3', [saved, '2']);
    await service.patch(id, { results, base: { results: base!.results.map((r) => ({ ...r, savedAt: row?.updatedAt.toISOString() })) } }, a);
    expect((await state(id)).values).toEqual({ '0:0': 3, '0:1': 9 });
  });

  it('応答を失った後に別の端末が元の値へ戻していれば、自分が占有し直した後でも断る', async () => {
    const id = await newSheet();
    await service.patch(id, write(0, '1', [null]), a);
    const row = await prisma.partMeasurementResult.findFirstOrThrow({ where: { sheetId: id } });
    await service.patch(id, write(0, '2', ['1']), a);
    await expire(id);
    await service.patch(id, write(0, '1', ['2']), b);
    await expire(id);
    await service.patch(id, { results: [] }, a);
    const { results, base } = write(0, '3', ['1', '2']);
    await expectConflict(id, a, {
      results, base: { results: base!.results.map((r) => ({ ...r, savedAt: row.updatedAt.toISOString() })) }
    }, { cells: [cell(0, '1')] });
  });

  it.each([
    ['欄を消した', null],
    ['個数を減らして戻した', 1]
  ])('空の欄への保存の応答を失った後に、別の端末が空へ戻していれば断る(%s)', async (_name, reduced) => {
    const id = await newSheet(2);
    await service.patch(id, write(0, '2', [null], 1), a);
    await expire(id);
    if (reduced === null) await service.patch(id, write(0, null, ['2'], 1), b);
    else {
      await service.patch(id, { quantity: reduced, base: { quantities: [2], results: [known(0, ['2'], 1)] } }, b);
      await service.patch(id, { quantity: 2, base: { quantities: [reduced], results: [] } }, b);
    }
    await expire(id);
    await expectConflict(id, a, write(0, '3', [null, '2'], 1), { cells: [cell(0, null, 1)] });
  });

  it('空に戻した欄の行は、CSV に出さず、確定すると残らない', async () => {
    const id = await newSheet(2);
    const employee = await prisma.employee.create({ data: { employeeCode: PREFIX, displayName: '検査者' } });
    try {
      await service.patch(id, { results: [0, 1].flatMap((i) => [cell(i, '1'), cell(i, '1', 1)]), base: { results: [] } }, a);
      await service.patch(id, { quantity: 1, base: { quantities: [2], results: [known(0, ['1'], 1), known(1, ['1'], 1)] } }, a);
      expect(service.buildSheetCsv(await service.getById(id)).split('\n').filter((line) => line.startsWith('D,'))).toHaveLength(2);
      await prisma.partMeasurementSheet.update({ where: { id }, data: { employeeId: employee.id } });
      await service.finalize(id, a);
      expect(await prisma.partMeasurementResult.count({ where: { sheetId: id } })).toBe(2);
    } finally {
      await prisma.partMeasurementSheet.updateMany({ where: { id }, data: { employeeId: null, createdByEmployeeId: null, finalizedByEmployeeId: null } });
      await prisma.employee.delete({ where: { id: employee.id } });
    }
  });

  it('10.0 と 10 は同じ値として扱う', async () => {
    const id = await newSheet();
    await service.patch(id, write(0, '10', [null]), a);
    await service.patch(id, write(0, '11', ['10.0']), a);
    await service.patch(id, write(0, '11.0', ['10']), a);
    expect((await state(id)).values).toEqual({ '0:0': 11 });
  });

  it('base の無い要求は、今まで通り上書きで通る', async () => {
    const id = await savedByOther(write(0, '2', [null]));
    await service.patch(id, { results: [cell(0, '1')] }, a);
    expect((await state(id)).values).toEqual({ '0:0': 1 });
  });

  describe('個数', () => {
    it('別の端末が増やした個数と行を、古い個数で消さない', async () => {
      const id = await savedByOther({ quantity: 2, results: [cell(0, '5', 1)], base: { quantities: [1], results: [known(0, [null], 1)] } });
      await expectConflict(id, a, { quantity: 1, base: { quantities: [1], results: [] } }, {
        quantity: 2, cells: [cell(0, '5', 1)]
      });
    });

    it('減らす行に別の端末の新しい値があれば断る', async () => {
      const id = await savedByOther(write(0, '5', [null], 1), 2);
      await expectConflict(id, a, { quantity: 1, base: { quantities: [2], results: [] } }, { quantity: 2, cells: [cell(0, '5', 1)] });
    });

    it('知っている個数が無い要求では、別の端末の行を消さない', async () => {
      const id = await savedByOther(write(0, '5', [null], 1), 2);
      await expectConflict(id, a, { quantity: 1, base: { results: [] } }, { quantity: 2, cells: [cell(0, '5', 1)] });
    });

    it('別の端末が減らした後、範囲外の欄の保存は個数の食い違いになる', async () => {
      const id = await savedByOther({ quantity: 1, base: { quantities: [2], results: [] } }, 2);
      await expectConflict(id, a, write(0, '1', [null], 1), { quantity: 1, cells: [] });
    });
  });

  describe('HTTP の入口', () => {
    const send = (path: string, payload: object) => app.inject({
      method: 'PATCH', url: `/api/part-measurement/${path}`, headers: { 'x-client-key': `${PREFIX}-a` }, payload
    });

    it('通常の入口で base が効く', async () => {
      const id = await savedByOther(write(0, '2', [null]));
      const res = await send(`sheets/${id}`, write(0, '1', [null]));
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ errorCode: CONFLICT, details: { cells: [cell(0, '2')] } });
      expect((await state(id)).values).toEqual({ '0:0': 2 });
    });

    it('評価用の入口でも base が効く', async () => {
      const id = await newSheet(1, evaluationTemplateId);
      const target = { pieceIndex: 0, templateItemId: evaluationItemId };
      const save = (value: string) => send(`inspection-drawing/evaluation-sheets/${id}`, {
        results: [{ ...target, value }], base: { results: [{ ...target, values: [null] }] }
      });
      expect((await save('2')).statusCode).toBe(200);
      const res = await save('1');
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ errorCode: CONFLICT, details: { cells: [{ ...target, value: '2' }] } });
      const rows = await prisma.partMeasurementResult.findMany({ where: { sheetId: id } });
      expect(rows.map((r) => Number(r.value))).toEqual([2]);
    });
  });
});
