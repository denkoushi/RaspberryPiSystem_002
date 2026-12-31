import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';

import { initializeCsvImporters } from '../../imports/index.js';
import { CsvBackupTarget } from '../targets/csv-backup.target.js';

// 読み出しを試験行に絞り、全件置換も含めて同じ PostgreSQL トランザクション内で検証して戻す。
const db = vi.hoisted(() => ({ item: { findMany: vi.fn() }, $transaction: vi.fn() }));
vi.mock('../../../lib/prisma.js', () => ({ prisma: db }));

it('restores swapped and moved tags, descriptions and notes without detaching placement history', async () => {
  const { prisma } = await vi.importActual<typeof import('../../../lib/prisma.js')>('../../../lib/prisma.js');
  initializeCsvImporters();
  const target = new CsvBackupTarget('items');
  const rollback = new Error('rollback test data');
  await prisma.$transaction(async tx => {
    db.$transaction.mockImplementation(work => work(tx));
    const original = [
      { itemCode: 'TO8941', name: 'A', description: ' 説明,一 ', notes: '備考', nfcTagUid: '04A001' },
      { itemCode: 'TO8942', name: 'B', description: '説明のみ', notes: null, nfcTagUid: '04B002' },
      { itemCode: 'TO8943', name: 'C', description: null, notes: '備考のみ' }
    ];
    const where = { itemCode: { in: original.map(row => row.itemCode) } };
    db.item.findMany.mockImplementation(args => tx.item.findMany({ ...args, where }));
    await tx.item.createMany({ data: original });
    const item = await tx.item.findUniqueOrThrow({ where: { itemCode: 'TO8941' } });
    const client = await tx.clientDevice.create({ data: { name: 'CSV復元試験', apiKey: randomUUID() } });
    const place = (tool: typeof item) => tx.mobilePlacementEvent.create({ data: {
      clientDeviceId: client.id, itemId: tool.id, shelfCodeRaw: 'A', itemBarcodeRaw: tool.itemCode, newStorageLocation: 'A'
    } });
    const event = await place(item);
    await place(await tx.item.findUniqueOrThrow({ where: { itemCode: 'TO8942' } }));
    const csv = await target.createBackup();
    await tx.item.updateMany({ where, data: { description: '変更後', notes: '変更後', nfcTagUid: null } });
    await tx.item.update({ where: { itemCode: 'TO8941' }, data: { nfcTagUid: '04B002' } });
    await tx.item.update({ where: { itemCode: 'TO8942' }, data: { nfcTagUid: '04A001' } });
    await target.restore(csv, { overwrite: true });
    const restored = await tx.item.findMany({ where, orderBy: { itemCode: 'asc' } });
    expect(restored).toMatchObject(original);
    expect(restored[0]?.id).toBe(item.id);
    expect((await tx.mobilePlacementEvent.findUniqueOrThrow({ where: { id: event.id } })).itemId).toBe(item.id);

    await tx.item.update({ where: { itemCode: 'TO8943' }, data: { nfcTagUid: '04C003' } });
    const moved = Buffer.from('itemCode,name,nfcTagUid\nTO8944,D,04C003\nTO8943,C,\nTO8941,A,04A001\nTO8942,B,04B002\n');
    await target.restore(moved, { overwrite: true });
    const read = (itemCode: string) => tx.item.findUnique({ where: { itemCode } });
    expect(await read('TO8944')).toMatchObject({ nfcTagUid: '04C003' });
    expect(await read('TO8943')).toMatchObject({ nfcTagUid: null });
    const legacy = Buffer.from('itemCode,name,notes,nfcTagUid\nTO8941,A,旧備考,04A001\nTO8942,B,,\nTO8944,D,新規備考,04C003\n');
    await target.restore(legacy, { overwrite: true });
    expect(await read('TO8941')).toMatchObject({ id: item.id, description: ' 説明,一 ', notes: '旧備考' });
    expect(await read('TO8942')).toMatchObject({ description: '説明のみ', notes: null });
    expect(await read('TO8943')).toBeNull();
    expect(await read('TO8944')).toMatchObject({ description: null, notes: '新規備考' });
    const conflict = Buffer.from('itemCode,name,nfcTagUid\nTO8944,D,04A001\n');
    await expect(target.restore(conflict, { overwrite: true })).rejects.toThrow('itemCode="TO8941"');
    expect(await read('TO8941')).toMatchObject({ nfcTagUid: '04A001' });
    throw rollback;
  }, { timeout: 20000 }).catch(error => {
    if (error !== rollback) throw error;
  });
});
