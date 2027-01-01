/**
 * 検査図面の「タブレットで図面を保存する」操作の組み合わせを、端末の本物の送信待ちと本物の API・DB で流す。
 * 編集画面の state と useTabletInspectionDrawingDraft の submit と要確認の片付け(「最新に載せ替え」「下書きを捨てる」)は
 * React なので、この試験で同じ条件を書いている。
 */
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import * as fc from 'fast-check';
import type { AsyncCommand } from 'fast-check';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

import { createAdapter, identity, net, nextPage, openDB, resetDevice } from './inspection-drawing-operation-sequences.device.js';

const positive = (value: string | undefined, fallback: number) => Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
const SEED = positive(process.env.INSPECTION_DRAWING_SEQUENCE_SEED, 20270101);
const RUNS = positive(process.env.INSPECTION_DRAWING_SEQUENCE_RUNS, 15);
const MAX_COMMANDS = 12;
const TIME_LIMIT_MS = positive(process.env.INSPECTION_DRAWING_SEQUENCE_TIME_LIMIT_MS, 240_000);
type Step = [kind: Kind, values: number[]];
/** これがあると、自動で作る試験の代わりに渡された手順だけを流し直す(scripts/operation_sequences)。 */
const REPLAY: { id: string; steps: Step[] }[] | undefined = process.env.INSPECTION_DRAWING_SEQUENCE_REPLAY
  ? JSON.parse(process.env.INSPECTION_DRAWING_SEQUENCE_REPLAY) : undefined;
/** 機械が読む結果を1件1行で出す。vitest が console の出力を隠しても残るように直接書く。 */
const emit = (result: object) => process.stdout.write(`\nOPSEQ_RESULT ${JSON.stringify(result)}\n`);
const describeFailure = (error: unknown) => {
  const message = String(error instanceof Error ? error.message : error);
  const rule = message.match(/決まり[^[\s]*\[[^\]]+\]/)?.[0]
    ?? message.split('\n')[0]!.replace(/[0-9a-f-]{8,}|\d+/g, '#').slice(0, 120);
  return { rule, message: message.slice(0, 600) };
};
/** 不具合として台帳に載せるのは、決まりの判定とコードの例外だけ。用意の段階(手順が0)や接続切れなどは流せなかった扱い。 */
const isDefect = (error: unknown, steps: unknown[]) => steps.length > 0 && (error instanceof TypeError || error instanceof RangeError
  || error instanceof ReferenceError || String(error instanceof Error ? error.message : error).includes('決まり'));

const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
const original = process.env.DATABASE_URL;
const suffix = randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase();
const PREFIX = `OPSEQ-${suffix}`;
const RESOURCES = [['021'], ['022'], ['023'], ['021', '022'], ['022', '023']];
const SEED_ITEM = { id: 'seed', sortOrder: 0, datumSurface: 'A', measurementPoint: 'B', measurementLabel: 'L1', displayMarker: '1',
  markerXRatio: 0.25, markerYRatio: 0.75, nominalValue: 20, lowerLimit: 19.98, upperLimit: 20.02 };

const app = Fastify();
let db: typeof import('../../lib/prisma.js').prisma;
let visualTemplateId: string;
/** 端末の web の部品。開き直すたびに読み直す。 */
let web: Record<string, any>;
let webPaths: string[];
/** 送信の担当(syncScheduler)へ登録された流し込みの処理。 */
let flushJob: () => Promise<void>;
const stats = { runs: 0, saves: 0, commands: {} as Record<string, number> };
let runNumber = 0;

const versions = () => db.partMeasurementTemplate.findMany({
  where: { fhincd: { startsWith: `${identity.clientKey}-` } },
  select: { id: true, fhincd: true, processGroup: true, resourceCd: true, fkojun: true, isActive: true, version: true, siblingGroupId: true },
  orderBy: [{ fhincd: 'asc' }, { processGroup: 'asc' }, { resourceCd: 'asc' }, { version: 'asc' }]
});
type Version = Awaited<ReturnType<typeof versions>>[number];
/** 手順の値から1件選ぶ。並びは品番・工程・資源・版で決まり、id の値に左右されないので再生できる。 */
const pick = <T>(list: T[], n: number) => list[n % list.length];

async function loadWeb() {
  vi.resetModules();
  const [outbox, save, numbering, data, connectivity, client, http] = await Promise.all(webPaths.map(path => import(path)));
  web = { outbox: outbox.tabletDrawingOutbox, revision: outbox.tabletDrawingRevision, conflict: outbox.tabletDrawingConflictMessage,
    retain: outbox.retainTabletDrawingOutbox, save: save.runInspectionDrawingCreateSave, point: numbering.templateItemToDrawingPoint,
    storageKey: data.tabletDrawingStorageKey, latest: data.loadCurrentTabletDrawingTemplate, connectivity, client, api: http.api };
  web.api.defaults.adapter = adapter;
  web.retain();
}

type Editor = { template: any; seen: Set<string> };

class Terminal {
  /** 受け付けた保存。端末の下書きの鍵ごとに、最後に受け付けた saveId。 */
  accepted = new Map<string, string>();
  /** 編集画面が開いた時の内容。開き直すと消える。 */
  editors = new Map<string, Editor>();
  /** 保存ごとに、編集を始めた時にあった版。 */
  seen = new Map<string, Set<string>>();
  /** 保存ごとに、サーバーに増えた版。 */
  made = new Map<string, Version[]>();
  /** 別の端末の改版でできた版。 */
  foreign = new Set<string>();
  violations: string[] = [];
  executed: Step[] = [];
  statuses = { sent: 0, needs_check: 0, pending: 0 };
  private seq = 0;

  constructor(readonly otherKey: string) {}

  /** 端末の保存の前後で版を比べる。 */
  async observe<T extends { statusCode: number }>(saveId: string, send: () => Promise<T>) {
    stats.saves++;
    const before = await versions();
    const response = await send();
    const after = await versions();
    const known = new Set(before.map(v => v.id)), stillActive = new Set(after.filter(v => v.isActive).map(v => v.id));
    const added = after.filter(v => !known.has(v.id));
    if (added.length) this.made.set(saveId, [...this.made.get(saveId) ?? [], ...added]);
    for (const v of before) {
      if (v.isActive && !stillActive.has(v.id) && this.foreign.has(v.id) && !this.seen.get(saveId)?.has(v.id)) {
        this.violations.push(`決まりC[古い版を元にした保存は新しい版を黙って上書きしない]: ${v.resourceCd} の版${v.version}は編集を始めた後の別の端末の改版`);
      }
    }
    return response;
  }

  private records(): Promise<any[]> { return web.outbox.list(); }

  /** 画面の direct な操作と読み込み。圏外、応答の消失、サーバーの断り(4xx)は、端末に何も残さず終わる。 */
  private async direct<T>(call: () => Promise<T>): Promise<T | undefined> {
    try {
      return await call();
    } catch (error) {
      const failure = error as { isAxiosError?: boolean; response?: { status: number } };
      if (failure.isAxiosError && (failure.response?.status ?? 0) < 500) return undefined;
      if (failure.response) throw new Error(`決まりZ[サーバーが500を返さない]: ${failure.response.status}`);
      throw error;
    }
  }

  private async openEditor(id: string) {
    const known = new Set((await versions()).map(v => v.id));
    const template = await this.direct<any>(() => web.client.getKioskInspectionDrawingTemplate(id, identity.clientKey));
    if (!template) return undefined;
    const editor = { template, seen: known };
    this.editors.set(id, editor);
    return editor;
  }

  /** useTabletInspectionDrawingDraft の submit。送信待ちに入れられれば受け付け。 */
  private async submit(draftKey: string, editor: Editor | undefined, fields: Record<string, unknown>, n: number) {
    const key = web.storageKey('draft:' + draftKey, identity.clientKey);
    const template = editor?.template ?? null;
    const base = template ? { id: template.id, revision: web.revision(template) } : null;
    const point = web.point(template?.items[0] ?? SEED_ITEM);
    let submitted = false, accepted = false, message: unknown;
    await web.save({
      pendingSave: { current: null }, contentReadOnly: false, setMessage: (value: unknown) => { message = value ?? message; },
      keyCollision: null, keyCollisionMessage: null, saveBlockedByPreview: false, hasUnsavedChanges: true,
      effectiveTemplateName: `検査図面 ${n}`, points: [{ ...point, name: `L${n}` }], measurementLabelSettings: [],
      selfInspectionMode: 'full', selfInspectionFixedCount: '', saveFile: null, previewError: null, hasLocalRenderablePreview: true,
      template, setBusy: () => {}, clientKey: identity.clientKey, placement: { tracking: undefined },
      applySavedTemplate: () => {}, onTemplateVersionChange: () => {},
      ...fields,
      submit: async (request: any, sentPoints: unknown) => {
        submitted = true;
        const record = (await this.records()).find(r => r.clientRecordId === key);
        if (record?.status === 'pending' || (record?.status === 'needs_check' && record.reason?.startsWith(web.conflict))) return;
        await web.outbox.put({ clientRecordId: key, clientKey: identity.clientKey, draftId: randomUUID(), base, request, sentPoints,
          scannedAt: new Date(Date.UTC(2027, 0, 1) + ++this.seq * 1000).toISOString(), status: 'pending' });
        this.accepted.set(key, request.body.saveId);
        this.seen.set(request.body.saveId, editor?.seen ?? new Set());
        accepted = true;
      }
    });
    if (!submitted) throw new Error(`保存の入力が画面で断られた: ${message}`);
    if (accepted && !net.offline) await this.flush();
    return accepted;
  }

  /**
   * 要確認の片付け。版がぶつかった改版の画面で「最新に載せ替え」か「下書きを捨てる」を押す
   * (useTabletInspectionDrawingDraft の recovery)。圏外などで最新を読めなければ何も変えない。
   */
  private async recover(keepDraft: boolean, i: number) {
    const conflicted = (await this.records())
      .filter(r => r.status === 'needs_check' && r.base && r.reason?.startsWith(web.conflict))
      .sort((a, b) => a.scannedAt.localeCompare(b.scannedAt));
    const record = pick(conflicted, i);
    if (!record) return false;
    const known = new Set((await versions()).map(v => v.id));
    const latest = await this.direct<any>(() => web.latest({ id: record.base.id }, identity.clientKey));
    if (!latest || (keepDraft && !latest.isActive)) return false;
    const key = record.clientRecordId;
    const nextKey = web.storageKey(`draft:template:${latest.id}`, identity.clientKey);
    if (keepDraft && key !== nextKey && (await this.records()).some(r => r.clientRecordId === nextKey && r.status !== 'sent')) return false;
    await web.outbox.remove(key);
    this.accepted.delete(key);
    // 画面は最新の版の編集へ移る。
    this.editors.delete(record.base.id);
    this.editors.set(latest.id, { template: latest, seen: known });
    if ((await this.records()).some(r => r.clientRecordId === key)) {
      throw new Error('決まりF[片付けた要確認は端末に残らない]');
    }
    return true;
  }

  async flush() {
    await flushJob();
    for (const record of await this.records()) {
      // 送れた図面の編集画面は、保存した版へ移る(次に開いて読み直す)。
      if (record.status === 'sent' && record.base) this.editors.delete(record.base.id);
    }
  }

  /** 1つの操作。何もできない状況なら false。 */
  async apply(kind: Kind, values: number[]): Promise<boolean> {
    const [i = 0, n = 0] = values;
    const all = await versions();
    const active = all.filter(v => v.isActive);
    switch (kind) {
      case '新規保存': {
        const resourceCds = pick(RESOURCES, n)!;
        await this.submit(`new:${this.seq}`, undefined, {
          fhincd: `${identity.clientKey}-${i % 3}`, selectedResourceCds: resourceCds, isEditing: false, visualSource: 'pickExisting',
          selectedVisualTemplateId: visualTemplateId, templateId: undefined, groupSaveMode: 'single', processGroup: 'cutting', fkojun: ''
        }, i + n);
        return true;
      }
      case '開く': {
        const target = pick(active, i);
        return !!target && !!await this.openEditor(target.id);
      }
      case '改版': {
        const opened = [...this.editors.keys()].filter(id => all.some(v => v.id === id)).sort((a, b) =>
          all.findIndex(v => v.id === a) - all.findIndex(v => v.id === b));
        const target = pick(opened, i) ?? pick(active, i)?.id;
        const editor = target ? this.editors.get(target) ?? await this.openEditor(target) : undefined;
        if (!editor?.template.isActive) return false; // 無効な版は閲覧のみ
        const { template } = editor;
        return this.submit(`template:${template.id}`, editor, {
          fhincd: template.fhincd, selectedResourceCds: [template.resourceCd], isEditing: true, visualSource: 'unselected',
          selectedVisualTemplateId: null, templateId: template.id, groupSaveMode: n % 2 ? 'group' : 'single',
          processGroup: template.processGroup, fkojun: template.fkojun ?? ''
        }, i + n);
      }
      case '資源追加': {
        const target = pick(active, i);
        const free = target && ['021', '022', '023'].filter(cd => !active.some(v => v.fhincd === target.fhincd
          && v.processGroup === target.processGroup && v.resourceCd === cd));
        if (!target || !free?.length) return false;
        const done = await this.direct(() => web.client.addKioskInspectionDrawingTemplateResources(target.id, [pick(free, n)!]));
        if (done) this.editors.delete(target.id);
        return !!done;
      }
      case '圏外': {
        if (net.offline) return false;
        net.offline = true;
        return true;
      }
      case '復帰': {
        const armed = net.fault;
        net.offline = false;
        web.connectivity.reportMobileNetworkSuccess();
        await this.flush();
        if (!armed) await this.checkDrained();
        return true;
      }
      case '応答を失う': {
        net.fault = n % 2 ? 'drop-request' : 'drop-reply';
        return true;
      }
      case '開き直し': {
        nextPage();
        web.connectivity.resetMobileConnectivityForTests();
        this.editors.clear();
        await loadWeb();
        if (!net.offline) await this.flush();
        return true;
      }
      case '別の端末の改版': {
        const target = pick(active, i);
        if (!target) return false;
        const group = target.siblingGroupId && n % 2 ? target.siblingGroupId : null;
        const { id: _, ...item } = SEED_ITEM;
        const known = new Set(all.map(v => v.id));
        const response = await app.inject({
          method: 'POST',
          url: `/api/part-measurement/inspection-drawing/${group ? `template-groups/${group}` : `templates/${target.id}`}/revise`,
          headers: { 'x-client-key': this.otherKey },
          payload: { saveId: randomUUID(), name: `別の端末 ${i}`, items: [{ ...item, measurementLabel: `other-${i}` }],
            ...(group ? { sourceTemplateId: target.id } : { detachFromSiblingGroup: !!target.siblingGroupId }) }
        });
        if (response.statusCode >= 500) throw new Error(`決まりZ[サーバーが500を返さない]: 別の端末の改版 ${response.statusCode} ${response.body}`);
        for (const v of await versions()) if (!known.has(v.id)) this.foreign.add(v.id);
        return response.statusCode < 300;
      }
      case '工程の変更': {
        const target = pick(active, i);
        if (!target) return false;
        return !!await this.direct(() => web.client.changeKioskInspectionDrawingTemplateProcessGroup(
          target.id, { processGroup: target.processGroup === 'CUTTING' ? 'grinding' : 'cutting' }, identity.clientKey));
      }
      case '無効化':
      case '有効化': {
        const target = pick(all.filter(v => v.isActive === (kind === '無効化')), i);
        if (!target) return false;
        const call = kind === '無効化' ? web.client.retirePartMeasurementTemplate : web.client.activatePartMeasurementTemplate;
        const done = await this.direct(() => call(target.id, identity.clientKey));
        if (done) this.editors.delete(target.id);
        return !!done;
      }
      case '最新に載せ替え':
        return this.recover(true, i);
      case '下書きを捨てる':
        return this.recover(false, i);
    }
  }

  async checkRules() {
    if (this.violations.length) throw new Error(this.violations[0]);
    const all = await versions(), ids = new Set(all.map(v => v.id));
    const records = await this.records();
    for (const [key, saveId] of this.accepted) {
      const record = records.find(r => r.clientRecordId === key);
      const where = `決まりA[受け付けた保存は送信済みか要確認か送信待ちで端末に残る]: ${key.split('draft:')[1]?.slice(0, 40)}`;
      if (!record || record.request.body.saveId !== saveId) throw new Error(`${where} の記録が無いか、別の保存に替わった`);
      if (!['pending', 'needs_check', 'sent'].includes(record.status)) throw new Error(`${where} の状態が ${record.status}`);
      if (record.status === 'sent' && (!ids.has(record.saved.id) || !this.made.get(saveId)?.length)) {
        throw new Error(`${where} は送信済みだが、サーバーに版が無い`);
      }
    }
    for (const made of this.made.values()) {
      const keys = made.map(v => `${v.fhincd}/${v.resourceCd}`);
      if (new Set(keys).size !== keys.length) throw new Error(`決まりB[同じ saveId は版を2つ作らない]: ${keys.join(',')}`);
    }
    const lineages = all.filter(v => v.isActive).map(v => JSON.stringify([v.fhincd, v.processGroup, v.resourceCd, v.fkojun]));
    const doubled = lineages.find((lineage, index) => lineages.indexOf(lineage) !== index);
    if (doubled) throw new Error(`決まりE[1つの系列で有効な版は1つまで]: ${doubled}`);
  }

  private async checkDrained() {
    const left = (await this.records()).filter(r => r.status === 'pending');
    if (left.length) {
      throw new Error(`決まりD[通信が戻って流し切ると送信待ちが残らない]: ${left.length}件 ${left[0].request.kind} ${left[0].reason ?? ''}`);
    }
  }

  async step([kind, values]: Step) {
    this.executed.push([kind, [...values]]);
    if (await this.apply(kind, values)) stats.commands[kind] = (stats.commands[kind] ?? 0) + 1;
    await this.checkRules();
  }

  /** 最後に通信を戻して流し切り、全部の決まりを確かめる。 */
  async finish() {
    net.fault = null;
    await this.apply('復帰', []);
    await this.checkRules();
    for (const record of await this.records()) this.statuses[record.status as keyof Terminal['statuses']]++;
  }
}

const KINDS = ['新規保存', '開く', '改版', '資源追加', '圏外', '復帰', '応答を失う', '開き直し', '別の端末の改版', '工程の変更', '無効化', '有効化',
  '最新に載せ替え', '下書きを捨てる'] as const;
type Kind = typeof KINDS[number];
let terminal: Terminal;
const adapter = (config: any) => createAdapter(app, () => web.api, (saveId, send) => terminal.observe(saveId, send))(config);

/** 1通りを、新しい端末と新しい品番で流す。 */
async function play(run: (t: Terminal) => Promise<unknown>) {
  const key = `${PREFIX}-${++runNumber}`;
  resetDevice(key);
  await db.clientDevice.createMany({ data: [key, `${key}-B`].map(apiKey => ({ apiKey, name: apiKey })) });
  await loadWeb();
  web.connectivity.resetMobileConnectivityForTests();
  terminal = new Terminal(`${key}-B`);
  await run(terminal);
  await terminal.finish();
  return terminal;
}

class Command implements AsyncCommand<object, Terminal> {
  constructor(readonly kind: Kind, readonly values: number[] = []) {}
  check = () => true;
  run = async (_model: object, t: Terminal) => { await t.step([this.kind, this.values]); };
  toString = () => `${this.kind}(${this.values.join(',')})`;
  [fc.cloneMethod] = () => new Command(this.kind, this.values);
}
const value = fc.nat(20);
// 保存に関わる操作を多めに出す。
const WEIGHTS: Partial<Record<Kind, number>> = { 新規保存: 3, 改版: 4 };
const commandArbitraries = KINDS.flatMap(kind => Array.from({ length: WEIGHTS[kind] ?? 1 }, () =>
  fc.tuple(value, value).map(values => new Command(kind, values))));

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('inspection drawing operation sequences (dedicated PostgreSQL)', () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma: db } = await import('../../lib/prisma.js'));
    const { registerErrorHandler } = await import('../../plugins/error-handler.js');
    const { registerPartMeasurementRoutes } = await import('../part-measurement/index.js');
    registerErrorHandler(app);
    await app.register(registerPartMeasurementRoutes, { prefix: '/api' });
    ({ id: visualTemplateId } = await db.partMeasurementVisualTemplate.create({
      data: { name: PREFIX.replace(/\d/g, 'n'), searchDigits: '', drawingImageRelativePath: `/api/storage/part-measurement-drawings/${randomUUID()}.png` }
    }));

    const root = resolve(process.cwd(), '../web/src') + '/';
    const idb = createRequire(root + 'main.tsx').resolve('idb');
    for (const id of [idb, idb.replace(/index\.cjs$/, 'index.js')]) vi.doMock(id, () => ({ openDB, default: { openDB } }));
    vi.doMock(root + 'lib/client-key/index.ts', () => ({
      DEFAULT_CLIENT_KEY: '', ensureClientKeyStorageInitialized: () => {}, setClientKeyToStorage: () => {},
      resolveClientKey: () => ({ key: identity.clientKey, source: 'storage' })
    }));
    // 流し込みは時計でなく操作で起こす。本番の担当と同じ処理を受け取るだけにする。
    vi.doMock(root + 'features/mobile-placement/sync/syncScheduler.ts', () => ({
      registerSyncJob: (job: { run: () => Promise<void> }) => { flushJob = job.run; return () => {}; },
      retainSyncScheduler: () => () => {}, requestSync: () => {}
    }));
    vi.stubGlobal('indexedDB', {});
    vi.stubGlobal('navigator', { onLine: true, connection: Object.assign(new EventTarget(), { type: 'wifi' }) });
    const part = root + 'features/part-measurement/inspection-drawing/';
    webPaths = [`${part}tabletInspectionDrawingOutbox.ts`, `${part}inspectionDrawingCreateSave.ts`, `${part}markerNumbering.ts`,
      `${part}tabletInspectionDrawingData.ts`, `${root}features/mobile-placement/connectivity.ts`, `${root}api/client.ts`, `${root}api/http.ts`];
  }, 60000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    const where = { fhincd: { startsWith: PREFIX } };
    await db.partMeasurementTemplate.deleteMany({ where });
    await db.partMeasurementTemplateSiblingGroup.deleteMany({ where });
    await db.partMeasurementVisualTemplate.deleteMany({ where: { id: visualTemplateId } });
    await db.clientDevice.deleteMany({ where: { apiKey: { startsWith: PREFIX } } });
    await app.close();
    await db.$disconnect();
    process.env.DATABASE_URL = original;
  }, 60000);

  /** 決まった手順と、その最後に期待する送信待ちの内訳。 */
  const FIXED: [string, Step[], Partial<Terminal['statuses']>][] = [
    ['圏外の新規保存→開き直し→復帰', [['圏外', []], ['新規保存', [0, 3]], ['開き直し', []], ['復帰', []]], { sent: 1 }],
    ['応答を失う→開き直し→復帰で版は1つ', [['新規保存', [0, 0]], ['応答を失う', [0, 0]], ['改版', [0, 0]], ['開き直し', []], ['復帰', []]], { sent: 2 }],
    ['開いた後に別の端末が改版すると要確認', [['新規保存', [0, 0]], ['開く', [0]], ['別の端末の改版', [0, 0]], ['改版', [0, 0]]], { sent: 1, needs_check: 1 }],
    ['届かなかった保存の後に別の端末が改版すると要確認',
      [['新規保存', [0, 3]], ['応答を失う', [0, 1]], ['改版', [0, 1]], ['別の端末の改版', [0, 1]], ['復帰', []]], { sent: 1, needs_check: 1 }],
    ['要確認を最新に載せ替えて保存し直すと送れる',
      [['新規保存', [0, 0]], ['開く', [0]], ['別の端末の改版', [0, 0]], ['改版', [0, 0]], ['最新に載せ替え', [0]], ['改版', [0, 0]]], { sent: 2 }],
    ['要確認の下書きを捨てると残らない',
      [['新規保存', [0, 0]], ['開く', [0]], ['別の端末の改版', [0, 0]], ['改版', [0, 0]], ['圏外', []], ['下書きを捨てる', [0]], ['復帰', []],
        ['下書きを捨てる', [0]]], { sent: 1 }],
    ['資源追加→まとめて改版→個別改版→工程の変更→無効化→有効化',
      [['新規保存', [0, 0]], ['資源追加', [0, 0]], ['改版', [0, 1]], ['改版', [0, 0]], ['工程の変更', [0]], ['無効化', [0]], ['有効化', [0]]], { sent: 3 }]
  ];
  it.skipIf(REPLAY).each(FIXED)('決まった手順: %s', async (_name, steps, expected) => {
    const t = await play(async t => { for (const step of steps) await t.step(step); });
    expect(t.statuses).toEqual({ sent: 0, needs_check: 0, pending: 0, ...expected });
  }, 120000);

  it.skipIf(REPLAY)('自動で作る操作の並び', async () => {
    Object.assign(stats, { runs: 0, saves: 0, commands: {} });
    const started = performance.now();
    let active: Promise<void> | undefined;
    /** 最後に決まりで落ちた通り。fast-check は手順を縮めながら失敗を重ねるので、最後の物が最短。 */
    let last: { error: unknown; steps: Step[] } | undefined;
    /** 決まり以外のエラー。last を上書きしない。 */
    let other: { error: unknown } | undefined;
    let thrown = false;
    try {
      await fc.assert(fc.asyncProperty(fc.commands(commandArbitraries, { maxCommands: MAX_COMMANDS, size: 'max' }), commands => active = (async () => {
        stats.runs++;
        let steps: Step[] = [];
        try {
          await play(t => {
            steps = t.executed;
            return fc.asyncModelRun(() => ({ model: {}, real: t }), commands);
          });
        } catch (error) {
          if (isDefect(error, steps)) last = { error, steps: [...steps] };
          else other ??= { error };
          throw error;
        }
      })()), { numRuns: RUNS, seed: SEED, interruptAfterTimeLimit: TIME_LIMIT_MS, markInterruptAsFailure: false, endOnFailure: false });
    } catch (error) {
      thrown = true;
      if (!last) other ??= { error };
      throw error;
    } finally {
      await active?.catch(() => undefined); // 時間切れで打ち切った1通りも、片付ける前に終わりを待つ
      const elapsed = performance.now() - started;
      console.log(`並び=${stats.runs} ${JSON.stringify(stats.commands)} 保存=${stats.saves} 経過=${Math.round(elapsed / 1000)}秒`);
      emit({ type: 'random', seed: SEED, runs: stats.runs, saves: stats.saves, commands: stats.commands, interrupted: elapsed >= TIME_LIMIT_MS,
        failure: last ? { ...describeFailure(last.error), steps: last.steps } : null,
        error: other ? describeFailure(other.error).message : null });
    }
    if (!thrown && last) throw last.error;
  }, 900000);

  it.skipIf(!REPLAY)('渡された手順の再生', async () => {
    const failed: string[] = [];
    for (const { id, steps } of REPLAY ?? []) {
      let ran: Step[] = [];
      try {
        await play(async t => { ran = t.executed; for (const step of steps) await t.step(step); });
        emit({ type: 'replay', id, ok: true });
      } catch (error) {
        failed.push(id);
        emit(isDefect(error, ran) ? { type: 'replay', id, ok: false, ...describeFailure(error) }
          : { type: 'replay', id, error: describeFailure(error).message });
      }
    }
    expect(failed, '再生で落ちた手順').toEqual([]);
  }, 900000);
});
