process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:5432/borrow_return';

import { randomUUID } from 'node:crypto';

import { Prisma } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../lib/prisma.js';
import { rebuildProductionSchedulePartNameLookup } from '../../production-schedule/production-schedule-part-name-lookup.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../../production-schedule/constants.js';
import { readPartNamesByPartNumbers, readPartNumbersByPartName } from '../../work-instructions/repositories/prisma-work-instruction-part-names.js';
import { PrismaWorkInstructionRepository } from '../../work-instructions/repositories/prisma-work-instruction.repository.js';
import { WorkInstructionReadService } from '../../work-instructions/work-instruction-read.service.js';
import { loadProcedureMaterialRecords } from '../../business-hermes/procedure-material-hermes-source.service.js';
import { ProcedureMaterialService } from '../procedure-material.service.js';
import { ProcedureMaterialWorkInstructionService } from '../procedure-material-work-instruction.service.js';

const prefix = `PMSRCH-${process.pid}-${Date.now()}`;
const modified = new Date('2099-01-01T00:00:00Z');
const repository = new PrismaWorkInstructionRepository({ db: prisma });
// Candidate listing reads only database projections, never image bytes.
const read = new WorkInstructionReadService(repository, { read: vi.fn() } as never);
const shelf = new ProcedureMaterialService(prisma, {} as never);
const photos = new ProcedureMaterialWorkInstructionService(prisma, {} as never, () => read);

function fullWidth(text: string) {
  return [...text].map((char) => /[!-~]/.test(char) ? String.fromCharCode(char.charCodeAt(0) + 0xfee0) : char).join('');
}

async function cleanupFixtures() {
  await prisma.procedureMaterial.deleteMany({ where: { gmailDedupeKey: { startsWith: prefix } } });
  await prisma.employee.deleteMany({ where: { nfcTagUid: `${prefix}-tag` } });
  await prisma.csvDashboardRow.deleteMany({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, dataHash: { startsWith: prefix } } });
  await rebuildProductionSchedulePartNameLookup();
  const rowWhere = { sourceSystem: prefix };
  await prisma.workInstructionSourcePublication.deleteMany({ where: { row: rowWhere } });
  await prisma.workInstructionEditRevision.deleteMany({ where: { sourceVersion: { row: rowWhere } } });
  await prisma.workInstructionSourceVersion.deleteMany({ where: { row: rowWhere } });
  await prisma.workInstructionRow.deleteMany({ where: rowWhere });
  await prisma.workInstructionAsset.deleteMany({ where: { storageKey: { startsWith: `${prefix}/` } } });
}

async function schedule(partNumber: string, partName: string) {
  const row = await prisma.csvDashboardRow.create({ data: {
    csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, occurredAt: new Date(),
    dataHash: `${prefix}-${randomUUID()}`, rowData: { FHINCD: partNumber, FHINMEI: partName },
  } });
  await rebuildProductionSchedulePartNameLookup();
  return row;
}

async function material(suffix: string, data: Partial<Prisma.ProcedureMaterialCreateInput> = {}) {
  return prisma.procedureMaterial.create({ data: {
    kind: 'PHOTO', gmailDedupeKey: `${prefix}-${suffix}`, receivedAt: modified, ...data,
  } });
}

async function fixtureMaterials(q?: string, state: 'unplaced' | 'placed' = 'unplaced') {
  return (await shelf.list({ state, q, limit: 500 })).filter((item) => item.gmailDedupeKey.startsWith(prefix));
}

async function publicPhotoGroup(partNumber: string, memos: string[]) {
  const row = await prisma.workInstructionRow.create({ data: {
    sourceSystem: prefix, sourceList: 'photos', sourceItemId: BigInt(Date.now()),
    sourceModified: modified, partNumber, shootingTarget: '外径', rawManifest: {}, contentHash: 'a'.repeat(64),
  } });
  const assets = await Promise.all(memos.map((_, index) => prisma.workInstructionAsset.create({ data: {
    storageKey: `${prefix}/${row.id}/${index}`, mimeType: 'image/png', sizeBytes: 4, sha256: 'b'.repeat(64), status: 'ACTIVE',
  } })));
  const version = await prisma.workInstructionSourceVersion.create({ data: {
    rowId: row.id, sourceModified: modified, partNumber, shootingTarget: '外径', rawManifest: {}, contentHash: 'a'.repeat(64),
    steps: { create: memos.map((text, index) => ({ step: BigInt(index + 1), text, imageName: `${index}.png`, imageAssetId: assets[index].id })) },
  } });
  await prisma.workInstructionSourcePublication.create({ data: { rowId: row.id, latestVersionId: version.id, publishedVersionId: version.id } });
  return { row, version, assets };
}

describe('procedure material search (real PostgreSQL)', () => {
  beforeAll(async () => {
    await prisma.csvDashboard.upsert({ where: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID },
      create: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID, name: 'Test Production Schedule', columnDefinitions: [], templateConfig: {} }, update: {} });
    await cleanupFixtures();
  });
  beforeEach(cleanupFixtures);
  afterAll(async () => { vi.restoreAllMocks(); await cleanupFixtures(); });

  it('matches partial names across width and case, including full-width stored part numbers and snapshots', async () => {
    const part = `${prefix}-WIDTH`;
    await schedule('\u3000' + fullWidth(part.toLowerCase()) + '\u3000', `${prefix} 軸受ＨｏｌＤｅｒ`);
    const snapshot = await material('snapshot', { origin: 'WORK_INSTRUCTION', workInstructionRef: { partNumber: fullWidth(part.toLowerCase()) } });
    for (const q of ['holder', 'ＨＯＬＤＥＲ', 'ｈｏｌ']) {
      expect(await fixtureMaterials(q)).toEqual([expect.objectContaining({ id: snapshot.id, partName: `${prefix} 軸受ＨｏｌＤｅｒ` })]);
    }
    expect((await readPartNamesByPartNumbers(prisma, [part])).get(part)).toBe(`${prefix} 軸受ＨｏｌＤｅｒ`);
  });

  it('treats percent, underscore and backslash in name queries literally', async () => {
    const literal = `${prefix}-literal`;
    await schedule(`${prefix}-ESCAPE`, `${prefix} %_\\ suffix`);
    await schedule(`${prefix}-DECOY`, `${prefix} XY suffix`);
    const hit = await material(literal, { subjectHint: `${prefix}-ESCAPE` });
    await material('decoy', { subjectHint: `${prefix}-DECOY` });
    for (const q of [`${prefix} %`, `${prefix} %_`, `${prefix} %_\\`]) {
      expect((await fixtureMaterials(q)).map((item) => item.id)).toEqual([hit.id]);
    }
  });

  it('joins more than 200 matching parts without a part-number cutoff for materials and public photo groups', async () => {
    const name = `${prefix} ボルト`;
    await prisma.csvDashboardRow.createMany({ data: Array.from({ length: 221 }, (_, index) => ({
      csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, occurredAt: new Date(), dataHash: `${prefix}-many-${index}`,
      rowData: { FHINCD: `${prefix}-P${String(index).padStart(3, '0')}`, FHINMEI: name },
    })) });
    await rebuildProductionSchedulePartNameLookup();
    const part = `${prefix}-P220`;
    const hit = await material('last-part', { subjectHint: part });
    await publicPhotoGroup(part, ['無関係なメモ']);
    for (const state of ['unplaced', 'placed'] as const) {
      await prisma.procedureMaterial.update({ where: { id: hit.id }, data: { placedAt: state === 'placed' ? modified : null } });
      const lookup = vi.spyOn(prisma, '$queryRaw');
      try {
        expect((await fixtureMaterials(name, state)).map((item) => item.id)).toEqual([hit.id]);
        expect(lookup.mock.calls.filter(([sql]) => (sql as Prisma.Sql).sql.includes('WITH matching_parts'))).toHaveLength(1);
      } finally { lookup.mockRestore(); }
    }
    const lookup = vi.spyOn(prisma, '$queryRaw');
    try {
      expect((await photos.list({ q: name, limit: 1 })).items[0]).toMatchObject({ partNumber: part, partName: name, step: 1 });
      expect(lookup.mock.calls.filter(([sql]) => (sql as Prisma.Sql).sql.includes('WITH matching_parts'))).toHaveLength(1);
    } finally { lookup.mockRestore(); }
  });

  it('uses word boundaries in hints and filenames, returning names only for matching mail materials', async () => {
    const part = `${prefix}-DFD1`;
    const name = `${prefix} 軸受`;
    await schedule(part, name);
    const hint = await material('hint', { subjectHint: `資料(${fullWidth(part.toLowerCase())})`, gmailMessageId: `${prefix}-mail` });
    const filename = await material('filename', { originalFileName: `写真_${fullWidth(part.toLowerCase())}.png` });
    const repeated = await material('repeated', { subjectHint: `${part}0 ${part}` });
    const directOnly = await material('direct-only', { subjectHint: name });
    await material('longer', { subjectHint: `${part}0`, originalFileName: `${part}0.png` });
    await material('prefix-letter', { subjectHint: `A${part}` });
    const items = await fixtureMaterials(name);
    expect(new Set(items.map((item) => item.id))).toEqual(new Set([hint.id, filename.id, repeated.id, directOnly.id]));
    for (const id of [hint.id, filename.id, repeated.id]) expect(items.find((item) => item.id === id)?.partName).toBe(name);
    expect(items.find((item) => item.id === directOnly.id)?.partName).toBeNull();
    expect((await fixtureMaterials()).find((item) => item.id === hint.id)).toMatchObject({ partNumber: part, partName: name });
  });

  it('escapes regex punctuation in stored parts and selects the smallest of multiple matched parts', async () => {
    const a = `${prefix}-A.[1]+`;
    const b = `${prefix}-B`;
    await schedule(a, `${prefix} 共通品名 A`);
    await schedule(b, `${prefix} 共通品名 B`);
    const hit = await material('multiple', { subjectHint: `(${b}) (${a})` });
    await material('regex-decoy', { subjectHint: `${prefix}-AX11` });
    expect(await fixtureMaterials(`${prefix} 共通品名`)).toEqual([expect.objectContaining({ id: hit.id, partName: `${prefix} 共通品名 A` })]);
  });

  it('loads the semantic-search corpus through the real query, truncating each material body on the database side', async () => {
    const mail = `${prefix}-corpus`;
    const text = await material('corpus-text', { kind: 'TEXT', gmailMessageId: mail, subjectHint: '組立の件', text: `本文${'あ'.repeat(5000)}` });
    await material('corpus-photo', { gmailMessageId: mail, originalFileName: 'image001.jpg' });
    const record = (await loadProcedureMaterialRecords()).find((item) => item.id === `material:${text.id}`);
    expect(record).toMatchObject({ kind: 'procedure_material' });
    expect(record?.bodyText.startsWith('組立の件\n本文あ')).toBe(true);
    expect(record?.bodyText).toHaveLength(4000);
  });

  it('omits app notes from shelf lists and counts for each state, including the APP filter', async () => {
    const photo = await material('shelf-photo', { origin: 'APP' });
    const scopes = (['unplaced', 'placed', 'discarded', 'all'] as const).flatMap(state =>
      [{ state }, { state, origin: 'APP' as const }]);
    const counts = await Promise.all(scopes.map(scope => shelf.count(scope)));
    await material('shelf-note', { origin: 'APP', kind: 'TEXT' });
    await material('shelf-placed-note', { origin: 'APP', kind: 'TEXT', placedAt: modified });
    await material('shelf-discarded-note', { origin: 'APP', kind: 'TEXT', discardedAt: modified });

    expect(await Promise.all(scopes.map(scope => shelf.count(scope)))).toEqual(counts);
    for (const scope of scopes) {
      const expected = scope.state === 'all' || (scope.state === 'unplaced' && 'origin' in scope) ? [photo.id] : [];
      const items = await shelf.list({ ...scope, limit: 500 });
      expect(items.filter(item => item.gmailDedupeKey.startsWith(prefix)).map(item => item.id)).toEqual(expected);
    }
  });

  it('creates one memo for existing app photos when the employee opens the list concurrently and again', async () => {
    const nfcTagUid = `${prefix}-tag`;
    const employeeCode = `${Date.now()}${process.pid}`;
    await prisma.employee.create({ data: { employeeCode, displayName: '素材テスト', nfcTagUid } });
    const gmailMessageId = `${prefix}-legacy-app`;
    const appRef = { nameId: `00${employeeCode}`, note: '　 取付位置を確認 \n ', photoIndex: 1 };
    const submission = { origin: 'APP' as const, appRef, gmailMessageId, subjectHint: '保守・取付位置', fromEmail: 'sender@example.test' };
    const photo = await material('legacy-photo-1', submission);
    const second = await material('legacy-photo-2', {
      ...submission, appRef: { ...appRef, photoIndex: 2 }, receivedAt: new Date(modified.getTime() - 1000),
    });
    const where = { gmailMessageId, kind: 'TEXT' as const };
    expect(await prisma.procedureMaterial.count({ where })).toBe(0);

    const lists = await Promise.all([shelf.listByEmployeeTag(nfcTagUid), shelf.listByEmployeeTag(nfcTagUid)]);
    const notes = await prisma.procedureMaterial.findMany({ where });
    expect(notes).toEqual([expect.objectContaining({
      origin: 'APP', kind: 'TEXT', text: '取付位置を確認', appRef: { ...appRef, photoIndex: 0 },
      gmailMessageId, gmailDedupeKey: `${gmailMessageId}:app-note`, subjectHint: photo.subjectHint,
      fromEmail: photo.fromEmail, receivedAt: photo.receivedAt,
    })]);
    const expectedIds = [notes[0]!.id, photo.id, second.id];
    for (const list of [...lists, await shelf.listByEmployeeTag(nfcTagUid)]) {
      expect(list.materials.map(row => row.id)).toEqual(expectedIds);
    }
    expect(await prisma.procedureMaterial.count({ where })).toBe(1);
  });

  it('omits app notes from text search, ranking and the semantic corpus', async () => {
    const gmailMessageId = `${prefix}-app-mail`;
    const photo = await material('rank-photo', { origin: 'APP', gmailMessageId, originalFileName: 'photo.jpg' });
    const note = await material('rank-note', { origin: 'APP', kind: 'TEXT', gmailMessageId, text: `${prefix} メモ` });
    expect(await shelf.list({ state: 'unplaced', origin: 'APP', q: note.text!, limit: 500 })).toEqual([]);

    const photoRecord = `material:${photo.id}`;
    const noteRecord = `material:${note.id}`;
    const mailRecord = `mail:${gmailMessageId}`;
    for (const state of ['unplaced', 'placed'] as const) {
      if (state === 'placed') await prisma.procedureMaterial.updateMany({ where: { gmailMessageId }, data: { placedAt: modified } });
      const recordIds = await shelf.listRankRecordIds(state);
      expect(recordIds).toEqual(expect.arrayContaining([photoRecord, mailRecord]));
      expect(recordIds).not.toContain(noteRecord);
      expect((await shelf.listRanked([noteRecord, mailRecord], { state, limit: 500 })).map(item => item.id)).toEqual([photo.id]);
    }
    const records = (await loadProcedureMaterialRecords()).map(item => item.id);
    expect(records).toContain(photoRecord);
    expect(records).not.toContain(noteRecord);
  });

  it('does not reverse lookup one character after NFKC and trim', async () => {
    await schedule(`${prefix}-SHORT`, 'Ａ品名');
    await material('short', { subjectHint: `${prefix}-SHORT` });
    const lookup = vi.spyOn(prisma, '$queryRaw');
    try {
      expect(await readPartNumbersByPartName(prisma, '　Ａ　')).toEqual([]);
      expect(await read.readPublishedGroupsByPartName('　Ａ　')).toEqual([]);
      expect(await fixtureMaterials('　Ａ　')).toEqual([]);
      expect(lookup).not.toHaveBeenCalled();
    } finally { lookup.mockRestore(); }
  });

  it('returns only step 2 for normalized memo-only matching before limit=1, retaining all photos for key/name matches', async () => {
    const part = `${prefix}-PHOTO`;
    const group = await publicPhotoGroup(part, ['手順1のメモ', `${prefix} ＭｅｍＯ 手順2`]);
    expect((await photos.list({ q: `${prefix} memo`, limit: 1 })).items).toEqual([
      expect.objectContaining({ partNumber: part, step: 2, assetId: group.assets[1].id }),
    ]);
    expect((await photos.list({ q: part, limit: 1 })).items[0].step).toBe(1);
    await schedule(part, `${prefix} memo 品名`);
    expect((await photos.list({ q: `${prefix} memo`, limit: 1 })).items[0].step).toBe(1);
  });

  it('never matches pending source groups or draft memos through the part-name join or memo search', async () => {
    const publicPart = `${prefix}-PUBLIC`;
    const hiddenPart = `${prefix}-HIDDEN`;
    const { row, version } = await publicPhotoGroup(publicPart, ['公開メモ']);
    const pending = await prisma.workInstructionSourceVersion.create({ data: {
      rowId: row.id, partNumber: hiddenPart, shootingTarget: '外径', sourceModified: modified,
      rawManifest: {}, contentHash: 'c'.repeat(64), steps: { create: { step: 1n, text: `${prefix} hidden memo` } },
    } });
    await prisma.workInstructionSourcePublication.update({ where: { rowId: row.id }, data: { latestVersionId: pending.id } });
    await prisma.workInstructionRow.update({ where: { id: row.id }, data: { partNumber: hiddenPart } });
    await prisma.workInstructionEditRevision.create({ data: {
      sourceVersionId: version.id, status: 'DRAFT', baseContentHash: version.contentHash,
      memoOverrides: { create: { sourceStep: 1n, migratedFromStep: 1n, baseStepFingerprint: 'fixture', text: `${prefix} draft memo`, migrationState: 'MIGRATED' } },
    } });
    await schedule(hiddenPart, `${prefix} 非公開品名`);
    for (const q of [`${prefix} 非公開品名`, `${prefix} hidden memo`, `${prefix} draft memo`]) {
      expect((await photos.list({ q })).items).toEqual([]);
    }
  });
});
