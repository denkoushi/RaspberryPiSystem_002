import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';

const table = vi.hoisted(() => ({ findMany: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() }));
vi.mock('../../../lib/prisma.js', () => ({ prisma: { palletTrackingPartLink: table } }));

import { deletePartLink, listPartLinks, savePartLink } from '../pallet-tracking-part-link.service.js';

const objectId = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';
const link = { objectId, partKey: 'A1\0BS-1\0P1', seiban: 'A1', partName: 'ベース', color: '#38bdf8' };

describe('pallet tracking part links', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reads only the requested objects, in attachment order', async () => {
    table.findMany.mockResolvedValueOnce([]);
    await expect(listPartLinks({ objectIds: [otherId, objectId].join(',') })).resolves.toEqual([]);
    expect(table.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { objectId: { in: [otherId, objectId] } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }));
  });

  it('uses the same unique key after a rename and stores no NUL', async () => {
    await savePartLink(link);
    await savePartLink({ ...link, partName: '変更後' });
    const key = { objectId, partKey: '["A1","BS-1","P1"]' };
    expect(table.upsert.mock.calls.map(([args]) => args.where)).toEqual([
      { objectId_partKey: key }, { objectId_partKey: key },
    ]);
    expect(table.upsert.mock.calls[0][0].create).toEqual({ ...link, ...key });
    expect(table.upsert.mock.calls[1][0].update).toEqual({ seiban: 'A1', partName: '変更後', color: link.color });
  });

  it('distinguishes same-name parts, product numbers and objects', async () => {
    for (const values of [{}, { partKey: 'A1\0BS-2\0P1' }, { partKey: 'A1\0BS-1\0P2' }, { objectId: otherId }]) {
      await savePartLink({ ...link, ...values });
    }
    expect(new Set(table.upsert.mock.calls.map(([args]) => JSON.stringify(args.where))).size).toBe(4);
  });

  it('reports an object removed before the drop', async () => {
    table.upsert.mockRejectedValueOnce(Object.assign(new Error('fk'), { code: 'P2003' }));
    await expect(savePartLink(link)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('removes only the indicated link and tolerates a repeated removal', async () => {
    table.deleteMany.mockResolvedValueOnce({ count: 0 });
    await deletePartLink({ id: otherId });
    expect(table.deleteMany).toHaveBeenCalledWith({ where: { id: otherId } });
  });

  it('rejects invalid ids, part identity and display fields before accessing the database', async () => {
    await expect(listPartLinks({ objectIds: objectId + ',P1' })).rejects.toThrow(ZodError);
    await expect(deletePartLink({ id: 'P1' })).rejects.toThrow(ZodError);
    for (const fields of [{ objectId: 'P1' }, { partKey: 'ベース' }, { seiban: 'B1' }, { partName: ' ' }, { color: 'red' }]) {
      await expect(savePartLink({ ...link, ...fields })).rejects.toThrow(ZodError);
    }
    for (const method of Object.values(table)) expect(method).not.toHaveBeenCalled();
  });
});
