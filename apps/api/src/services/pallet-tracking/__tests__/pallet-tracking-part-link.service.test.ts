import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';

const table = vi.hoisted(() => ({ findMany: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() }));
vi.mock('../../../lib/prisma.js', () => ({ prisma: { palletTrackingPartLink: table } }));

import { deletePartLink, listPartLinks, savePartLink } from '../pallet-tracking-part-link.service.js';

const siteKey = 'site-a';
const objectId = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';
const link = { objectId, partKey: 'A1\0BS-1\0P1', seiban: 'A1', partName: 'ベース', color: '#38bdf8' };

describe('pallet tracking part links', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    table.upsert.mockImplementation(({ create }) => Promise.resolve(create));
  });

  it('reads only the requested objects, in attachment order', async () => {
    table.findMany.mockResolvedValueOnce([]);
    await expect(listPartLinks(siteKey, { objectIds: [otherId, objectId].join(',') })).resolves.toEqual([]);
    expect(table.findMany).toHaveBeenCalledWith(expect.objectContaining({
      select: expect.objectContaining({ partKey: true, createdAt: true }),
      where: { siteKey, objectId: { in: [otherId, objectId] } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }));
  });

  it('uses the same unique key after a rename and stores no NUL', async () => {
    await expect(savePartLink(siteKey, { ...link, partKey: 'A1\0 BS-1 \0P1' })).resolves.toMatchObject(link);
    await savePartLink(siteKey, { ...link, partName: '変更後' });
    const key = { siteKey, objectId, partKey: '["A1","BS-1","P1"]' };
    expect(table.upsert.mock.calls.map(([args]) => args.where)).toEqual([
      { siteKey_objectId_partKey: key }, { siteKey_objectId_partKey: key },
    ]);
    expect(table.upsert.mock.calls[0][0].create).toEqual({ ...link, ...key });
    expect(table.upsert.mock.calls[1][0].update).toEqual({ seiban: 'A1', partName: '変更後', color: link.color });
  });

  it('distinguishes same-name parts, product numbers and objects', async () => {
    for (const values of [{}, { partKey: 'A1\0BS-2\0P1' }, { partKey: 'A1\0BS-1\0P2' }, { objectId: otherId }]) {
      await savePartLink(siteKey, { ...link, ...values });
    }
    expect(new Set(table.upsert.mock.calls.map(([args]) => JSON.stringify(args.where))).size).toBe(4);
  });

  it('stores identical parts on the same pallet independently for each site', async () => {
    await savePartLink(siteKey, link);
    await savePartLink('site-b', link);
    expect(table.upsert.mock.calls.map(([args]) => args.where.siteKey_objectId_partKey.siteKey))
      .toEqual([siteKey, 'site-b']);
  });

  it('reports an object removed before the drop', async () => {
    table.upsert.mockRejectedValueOnce(Object.assign(new Error('fk'), { code: 'P2003' }));
    await expect(savePartLink(siteKey, link)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('removes only the indicated link and reports a missing link', async () => {
    table.deleteMany.mockResolvedValueOnce({ count: 0 });
    await expect(deletePartLink(siteKey, { id: otherId })).rejects.toMatchObject({ statusCode: 404 });
    expect(table.deleteMany).toHaveBeenCalledWith({ where: { siteKey, id: otherId } });
  });

  it('rejects invalid ids, part identity and display fields before accessing the database', async () => {
    await expect(listPartLinks(siteKey, { objectIds: objectId + ',P1' })).rejects.toThrow(ZodError);
    await expect(deletePartLink(siteKey, { id: 'P1' })).rejects.toThrow(ZodError);
    for (const fields of [{ objectId: 'P1' }, { partKey: 'ベース' }, { seiban: 'B1' }, { partName: ' ' }, { color: 'red' }]) {
      await expect(savePartLink(siteKey, { ...link, ...fields })).rejects.toThrow(ZodError);
    }
    for (const method of Object.values(table)) expect(method).not.toHaveBeenCalled();
  });
});
