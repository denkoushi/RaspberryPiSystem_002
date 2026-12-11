import JSZip from 'jszip';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ProcedureManualPrintPage } from '@raspi-system/shared-types';
import { AssemblyProcedureImageStorage } from '../../../lib/assembly-procedure-image-storage.js';
import { getAssemblyProcedureAssetStorage } from '../../assembly-procedure-assets/index.js';
import { getResourceNameMapByResourceCds } from '../../production-schedule/resource-master.service.js';
import { resolveSeibanMachineDisplayNamesBatched } from '../../production-schedule/seiban-machine-display-names.service.js';
import { WEEKLY_SUMMARY_ATTACHMENT_LIMIT } from '../../reports/weekly-summary/weekly-summary-mail.js';
import { loadWeeklyProcedureManualAttributes } from '../procedure-manual-weekly-attributes.js';
import { buildWeeklyProcedureManualPages } from '../procedure-manual-weekly-json.js';
import { ProcedureManualWeeklyZipService, selectWeeklyProcedureManuals } from '../procedure-manual-weekly-zip.service.js';

vi.mock('../../production-schedule/resource-master.service.js', () => ({
  getResourceNameMapByResourceCds: vi.fn().mockResolvedValue({}),
}));
vi.mock('../../production-schedule/seiban-machine-display-names.service.js', () => ({
  resolveSeibanMachineDisplayNamesBatched: vi.fn().mockResolvedValue({ machineNames: {} }),
}));

const pageUrl = '/api/storage/assembly-procedure-images/page.png';
const start = new Date('2026-11-30T15:00:00Z');
const end = new Date('2026-12-07T15:00:00Z');
const asOf = '2026-12-07';

function manual(id: string, name = id, root = id, revision = 1) {
  return {
    id, name, status: 'PUBLISHED', isActive: true,
    publishedAt: new Date('2026-12-03T15:00:00Z'), updatedAt: start,
    imageRelativePath: pageUrl, pages: [{ pageIndex: 0, imageRelativePath: pageUrl }],
    overlayElements: [],
    revisionMetadata: { revisionRootId: root, revisionNumber: revision } as {
      revisionRootId: string; revisionNumber: number;
    } | null,
    procedureManualApprovals: [{}],
  };
}

function setup(documents: ReturnType<typeof manual>[], roots = documents.map((doc) => doc.revisionMetadata?.revisionRootId ?? doc.id)) {
  const render = vi.fn().mockResolvedValue(Buffer.from('%PDF-test'));
  const approved = (doc: ReturnType<typeof manual>) => doc.procedureManualApprovals.length > 0;
  const db = {
    assemblyProcedureDocument: {
      findMany: vi.fn(async ({ where }) => documents.filter((doc) =>
        doc.status === where.status && doc.isActive === where.isActive
        && doc.publishedAt >= where.publishedAt.gte && doc.publishedAt < where.publishedAt.lt
        && (!where.procedureManualApprovals?.some || approved(doc))
        && (doc.revisionMetadata
          ? where.OR[0].revisionMetadata.is.revisionRootId.in.includes(doc.revisionMetadata.revisionRootId)
          : where.OR[1].revisionMetadata.is === null && where.OR[1].id.in.includes(doc.id))
      )),
      findFirst: vi.fn(async ({ where }) => documents.find((doc) =>
        doc.id === where.id && doc.status === where.status && doc.isActive === where.isActive && !doc.revisionMetadata
      ) ?? null),
    },
    assemblyProcedureDocumentRevision: {
      findFirst: vi.fn(async ({ where, orderBy }) => {
        expect(orderBy).toEqual({ revisionNumber: 'desc' });
        const document = documents.filter((doc) => doc.revisionMetadata?.revisionRootId === where.revisionRootId
          && doc.status === where.document.status && doc.isActive === where.document.isActive)
          .sort((a, b) => b.revisionMetadata!.revisionNumber - a.revisionMetadata!.revisionNumber)[0];
        return document ? { document } : null;
      }),
    },
    procedureManualAssignment: { findMany: vi.fn().mockResolvedValue([]) },
    $queryRaw: vi.fn(),
  };
  const typedDb = db as unknown as NonNullable<ConstructorParameters<typeof ProcedureManualWeeklyZipService>[1]>;
  const service = new ProcedureManualWeeklyZipService({ render }, typedDb);
  return { service, render, db, typedDb, input: { period: { start, end }, asOf, enabledRevisionRootIds: new Set(roots) } };
}

function image(background = '#fff', width = 12, height = 24) {
  return sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
}

async function mockBlankPage() {
  vi.spyOn(AssemblyProcedureImageStorage, 'readImage').mockResolvedValue({
    buffer: await image(), contentType: 'image/png',
  });
}

afterEach(() => vi.restoreAllMocks());

describe('weekly procedure manual ZIP', () => {
  it('selects approved current publications for enabled roots within [start, end), including legacy data', async () => {
    const { input, typedDb } = setup([
      { ...manual('early'), publishedAt: new Date(start.getTime() - 1) },
      { ...manual('end'), publishedAt: end },
      { ...manual('legacy', 'A'), revisionMetadata: null, publishedAt: start },
      { ...manual('draft'), status: 'DRAFT' },
      { ...manual('inactive'), isActive: false },
      { ...manual('password'), procedureManualApprovals: [] },
      manual('off'),
      manual('old', 'B', 'series', 2),
      manual('latest', 'B', 'series', 3),
      manual('formerly-approved', 'C', 'replaced'),
      { ...manual('new-password', 'C', 'replaced', 2), procedureManualApprovals: [] },
      manual('was-current', 'D', 'outside'),
      { ...manual('newer-outside', 'D', 'outside', 2), publishedAt: end },
      manual('first', 'E'),
    ], ['early', 'end', 'legacy', 'draft', 'inactive', 'password', 'series', 'replaced', 'outside', 'first']);
    expect((await selectWeeklyProcedureManuals(input, typedDb)).map(({ metadata }) => metadata)).toEqual([
      { name: 'A', documentId: 'legacy', revisionRootId: 'legacy', revisionNumber: 1, kind: '新規' },
      { name: 'B', documentId: 'latest', revisionRootId: 'series', revisionNumber: 3, kind: '改訂' },
      { name: 'E', documentId: 'first', revisionRootId: 'first', revisionNumber: 1, kind: '新規' },
    ]);
    expect(await selectWeeklyProcedureManuals({ ...input, enabledRevisionRootIds: new Set() }, typedDb)).toEqual([]);
  });

  it('names original photos by rounded y then x and projects JSON onto the visible crop', async () => {
    const white = await image();
    const photo = await image('#ab2810', 32, 20);
    vi.spyOn(AssemblyProcedureImageStorage, 'readImage')
      .mockResolvedValueOnce({ buffer: white, contentType: 'image/png' })
      .mockResolvedValueOnce({ buffer: photo, contentType: 'image/png' });
    const readAsset = vi.spyOn(getAssemblyProcedureAssetStorage(), 'read').mockResolvedValue(photo);
    const bbox = (xRatio: number, yRatio: number, widthRatio = .1, heightRatio = .1) => ({ xRatio, yRatio, widthRatio, heightRatio });
    const photoOverlay = (assetId: string, x: number, y: number) => ({
      id: assetId, assetId, kind: 'IMAGE' as const, pageIndex: 0, zIndex: 0, bbox: bbox(x, y),
    });
    const base = { id: 'test', pageIndex: 0, zIndex: 0 };
    const page: ProcedureManualPrintPage = {
      pageUrl, crop: bbox(.25, .25, .5, .5),
      assets: Object.fromEntries(['a', 'b'].map((id) => [id, {
        assetId: id, storageKey: id, contentType: 'image/png', byteSize: photo.length, url: '',
      }])),
      overlays: [
        photoOverlay('b', .6, .355), photoOverlay('a', .3, .369), photoOverlay('offscreen', .8, .8),
        { ...base, kind: 'TEXT', text: '下', bbox: bbox(.4, .5) },
        { ...base, kind: 'TEXT', text: '切抜き', bbox: bbox(.2, .27) },
        { ...base, kind: 'SHAPE', shape: 'ELLIPSE', bbox: bbox(.6, .5), strokeColor: '#123456' },
        { ...base, kind: 'SHAPE', shape: 'ARROW', bbox: bbox(.1, .4, .5, .1), strokeColor: '#e11d48',
          start: { xRatio: .1, yRatio: .4 }, end: { xRatio: .6, yRatio: .5 } },
        { ...base, kind: 'SHAPE', shape: 'LINE', bbox: bbox(.1, .1, .25, .25),
          start: { xRatio: .1, yRatio: .35 }, end: { xRatio: .35, yRatio: .1 } },
      ],
    };
    const { pageJson, photos } = await buildWeeklyProcedureManualPages([
      page,
      { ...page, pageUrl: '/photo.png', crop: null, overlays: [photoOverlay('a', .5, .5)] },
    ]);
    expect([...photos.keys()]).toEqual(['photos/p1_1.jpg', 'photos/p1_2.jpg', 'photos/p2_0.jpg']);
    expect(readAsset.mock.calls.map(([asset]) => asset.storageKey)).toEqual(['a', 'b']);
    for (const jpeg of photos.values()) {
      expect(await sharp(jpeg).metadata()).toMatchObject({ format: 'jpeg', width: 32, height: 20 });
    }
    expect(pageJson).toEqual([
      {
        ページ: 1, 用紙: 'A4 縦',
        写真: [
          { ファイル: 'photos/p1_2.jpg', 位置: [.7, .21, .2, .2] },
          { ファイル: 'photos/p1_1.jpg', 位置: [.1, .238, .2, .2] },
        ],
        文字: [{ 文: '切抜き', 位置: [0, .04, .1, .2] }, { 文: '下', 位置: [.3, .5, .2, .2] }],
        矢印: [{ 始点: [0, .36], 終点: [.7, .5], 色: '#e11d48' }],
        囲み: [{ 形: '丸', 位置: [.7, .5, .2, .2], 色: '#123456' }],
      },
      {
        ページ: 2, 用紙: 'A4 横',
        写真: [
          { ファイル: 'photos/p2_0.jpg', 位置: [0, 0, 1, 1] },
          { ファイル: 'photos/p1_1.jpg', 位置: [.5, .5, .1, .1] },
        ],
        文字: [], 矢印: [], 囲み: [],
      },
    ]);
  });

  it('uses series assignments, combines display attributes and matches resources by part and process', async () => {
    const { db, typedDb } = setup([]);
    const assigned = (modelCode: string, id: string, subjectKind: string, name: string, parent: string, resourceCd?: string) =>
      ({ modelCode, modelCodeKey: modelCode, process: { id, subjectKind, name, parent: { name: parent }, resourceCd } });
    db.procedureManualAssignment.findMany.mockResolvedValue([
      assigned('P1', 'procedure-manual-machining-grinding', 'PART', '研削', '加工'),
      assigned('P2', 'custom', 'PART', '専用', '加工', 'AB'),
      assigned('MODEL', 'model', 'MODEL', '作業', '組立'),
      assigned('ignored', 'setup', 'COMMON', '段取り', '共通'),
    ]);
    db.$queryRaw.mockResolvedValueOnce([
      { partKey: 'P1', seiban: 'S1', name: '部品', resourceCd: '305' },
      { partKey: 'P1', seiban: 'S1', name: '部品', resourceCd: 'AB' },
      { partKey: 'P2', seiban: 'S2', name: '部品', resourceCd: 'ab' },
      { partKey: 'P2', seiban: 'S2', name: '部品', resourceCd: '581' },
    ]);
    vi.mocked(resolveSeibanMachineDisplayNamesBatched).mockResolvedValueOnce({ machineNames: {
      S1: ' ｍ０１', S2: 'M02', S3: 'M03', S4: 'M01', S5: '機種名未登録', S6: null,
    } });
    vi.mocked(getResourceNameMapByResourceCds).mockResolvedValueOnce({ '305': ['研削盤'], AB: ['専用機'] });
    expect(await loadWeeklyProcedureManualAttributes('series', typedDb)).toEqual([
      { label: '機種名', value: 'M01・M02・M03・ほか' },
      { label: '品名', value: '部品' },
      { label: '品番', value: 'P1・P2' },
      { label: '加工機', value: '研削盤・専用機' },
      { label: '工程', value: '加工・研削・加工・専用・共通・段取り・ほか' },
    ]);
    expect(db.procedureManualAssignment.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { assemblyProcedureDocumentId: 'series' },
    }));
    expect(getResourceNameMapByResourceCds).toHaveBeenCalledWith(['305', 'AB']);
    expect(resolveSeibanMachineDisplayNamesBatched).toHaveBeenCalledWith(['S1', 'S2']);
  });

  it('splits by actual ZIP bytes and skips a book that exceeds the limit by itself', async () => {
    await mockBlankPage();
    const { service, render, input } = setup([manual('c', 'C'), manual('b', 'B'), manual('a', 'A/要領\t書')]);
    const large = Buffer.alloc(WEEKLY_SUMMARY_ATTACHMENT_LIMIT - 1);
    const regular = Buffer.alloc(7_000_000);
    render.mockImplementation(async ([page]) => page.title === 'B' ? large : regular);
    const { zips, skipped } = await service.build(input);
    const root = `週次サマリー_要領書_${asOf}`;
    expect(zips.map(({ filename, documents }) => [filename, documents.map(({ documentId }) => documentId)])).toEqual([
      [`${root}_1.zip`, ['a']], [`${root}_2.zip`, ['c']],
    ]);
    expect(zips.every(({ buffer }) => buffer.length <= WEEKLY_SUMMARY_ATTACHMENT_LIMIT)).toBe(true);
    expect(skipped).toEqual([expect.objectContaining({ documentId: 'b', reason: expect.stringContaining('14 MB') })]);
    const zip = await JSZip.loadAsync(zips[0]!.buffer);
    const folder = `${root}/A_要領書_第1版`;
    expect(zip.file(`${folder}/要領書.pdf`)).toBeTruthy();
    expect(zip.folder(`${folder}/photos`)?.file(/.*/)).toEqual([]);
    expect(JSON.parse(await zip.file(`${folder}/要領書.json`)!.async('string'))).toMatchObject({
      文書名: 'A/要領\t書', 版: 1, 区分: '新規', 公開日: '2026-12-04',
      ページ: [{ ページ: 1, 用紙: 'A4 縦', 写真: [] }],
    });
  });

  it('continues after a PDF failure and provides the frame only for the weekly renderer', async () => {
    await mockBlankPage();
    const { service, render, input } = setup([manual('a', 'A'), manual('b', 'B', 'root', 2)]);
    render.mockRejectedValueOnce(new Error('Chromium failed'));
    const { zips, skipped } = await service.build(input);
    expect(skipped).toEqual([expect.objectContaining({ documentId: 'a', reason: '要領書の PDF を作成できませんでした' })]);
    expect(zips).toEqual([expect.objectContaining({
      filename: `週次サマリー_要領書_${asOf}.zip`,
      documents: [expect.objectContaining({ documentId: 'b', revisionNumber: 2, kind: '改訂' })],
    })]);
    expect(render).toHaveBeenLastCalledWith([expect.objectContaining({
      revisionLabel: '第2版', pageLabel: '1 / 1',
      frame: { attributes: [], asOfNotice: '2026年12月7日 時点。最新版はキオスクで確認してください。' },
    })], { quality: 90, scale: 2 });
  });
});
