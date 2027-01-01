import { randomUUID } from 'node:crypto';

import Fastify, { type FastifyInstance } from 'fastify';
import * as fc from 'fast-check';
import type { AsyncCommand } from 'fast-check';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

/**
 * 自主検査の操作を、本物の API と DB で組み合わせて流す。
 * 画面は、覚えている版と認証だけを持つ模型にする(下書きの自動保存は React の中なので動かさず、
 * useSelfInspectionEntryDrafts.ts が送る内容と版を写す)。
 */
const positive = (value: string | undefined, fallback: number) =>
  Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
const SEED = positive(process.env.SELF_INSPECTION_SEQUENCE_SEED, 20270101);
const RUNS = positive(process.env.SELF_INSPECTION_SEQUENCE_RUNS, 100);
const MAX_COMMANDS = 14;
const TIME_LIMIT_MS = positive(process.env.SELF_INSPECTION_SEQUENCE_TIME_LIMIT_MS, 240_000);
type Step = [kind: Kind, values: number[]];
const REPLAY: { id: string; steps: Step[] }[] | undefined = process.env.SELF_INSPECTION_SEQUENCE_REPLAY
  ? JSON.parse(process.env.SELF_INSPECTION_SEQUENCE_REPLAY) : undefined;

// 同じ DB で並行して流すので、自分の行だけを作り、自分の行だけを消す。
const PREFIX = `SQ${process.pid.toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
const SLOTS = [0, 1];
const NUMERIC = ['10', '9.9', '10.5', '10'];
const emit = (result: object) => process.stdout.write(`\nOPSEQ_RESULT ${JSON.stringify(result)}\n`);
const describeFailure = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  const rule = message.match(/決まり[^[\s]*\[[^\]]+\]/)?.[0]
    ?? message.split('\n')[0]!.replace(/[0-9a-f-]{8,}|\d+/g, '#').slice(0, 120);
  return { rule, message: message.slice(0, 600) };
};
const isDefect = (error: unknown, steps: Step[]) => steps.length > 0 && (
  error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError
  || (error instanceof Error && error.message.includes('決まり'))
);

let app: FastifyInstance;
let db: typeof import('../../lib/prisma.js').prisma;
let dashboardId: string;
let orderSupplementDashboardId: string;
let clientKey: string;
let templateId: string;
let numericItemId: string;
let judgementItemId: string;
const employees: { id: string; nfcTagUid: string | null }[] = [];
const stats = { runs: 0, saves: 0, commands: {} as Record<string, number>, refused: {} as Record<string, number> };
const count = (bag: Record<string, number>, key: string) => { bag[key] = (bag[key] ?? 0) + 1; };

type SentValue = { templateItemId: string; value?: string; judgementResult?: string; outOfToleranceAcknowledged?: true };
const fullValues = (n: number): SentValue[] => {
  const value = NUMERIC[n % NUMERIC.length]!;
  return [
    { templateItemId: numericItemId, value, ...(value === '10.5' ? { outOfToleranceAcknowledged: true as const } : {}) },
    { templateItemId: judgementItemId, judgementResult: n % 5 === 0 ? 'FAIL' : 'PASS' }
  ];
};
/** 画面の下書きは全測定点を送り、未入力の数値は空文字にする。 */
const draftValues = (n: number): SentValue[] => n % 3 ? fullValues(n)
  : [{ templateItemId: numericItemId, value: '' }, { templateItemId: judgementItemId }];
const comparable = (values: { templateItemId: string; value?: unknown; judgementResult?: unknown }[]) =>
  JSON.stringify(values.map((v) => [
    v.templateItemId, v.value == null || v.value === '' ? null : Number(v.value), v.judgementResult ?? null
  ]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));

async function snapshot(scheduleRowId: string) {
  const sessions = await db.selfInspectionSession.findMany({
    where: { scheduleRowId }, orderBy: { createdAt: 'asc' },
    include: {
      entries: { orderBy: { entryIndex: 'asc' }, include: { values: true } },
      inspectorEntries: { orderBy: { entryIndex: 'asc' }, include: { values: true } },
      measurementOperations: { where: { mode: 'OPERATOR' }, include: { authentication: true } }
    }
  });
  return sessions.map((s) => ({
    id: s.id,
    completed: !!s.completedAt,
    closed: !!(s.completedAt || s.supersededAt || s.invalidatedAt),
    active: !s.supersededAt && !s.invalidatedAt,
    entries: s.entries.map((e) => ({
      id: e.id, index: e.entryIndex, confirmed: e.persistenceStatus === 'CONFIRMED', updatedAt: e.updatedAt.toISOString(),
      by: e.createdByEmployeeId, values: comparable(e.values.map((v) => ({ ...v, value: v.value?.toString() }))),
      complete: e.values.length === 2 && e.values.every((v) => v.value != null || v.judgementResult != null),
      unjudged: e.values.some((v) => v.reviewStatus === 'PENDING' && v.finalReviewStatus == null)
    })),
    inspectors: s.inspectorEntries.map((e) => ({
      id: e.id, index: e.entryIndex, by: e.inspectorEmployeeId, updatedAt: e.updatedAt.toISOString(),
      values: comparable(e.values.map((v) => ({
        templateItemId: v.templateItemId, value: v.inspectorValue?.toString(), judgementResult: v.inspectorJudgementResult
      }))),
      complete: e.values.length === 2 && e.values.every((v) => v.inspectorValue != null || v.inspectorJudgementResult != null),
      judged: e.values.map((v) => v.finalJudgementStatus ?? '').sort().join()
    })),
    operators: new Set(s.measurementOperations.map((o) => `${o.entryIndex}:${o.authentication.employeeId}`))
  }));
}
type Snapshot = Awaited<ReturnType<typeof snapshot>>;
const inputsOf = (s: Snapshot[number]) => JSON.stringify([
  s.entries.map((e) => [e.index, e.confirmed, e.values]), s.inspectors.map((e) => [e.index, e.by, e.values, e.judged])
]);

function checkRules(all: Snapshot) {
  if (all.filter((s) => s.active).length > 1) throw new Error('決まりF[1つの日程行で使える検査は1つ]');
  for (const s of all) {
    for (const rows of [s.entries, s.inspectors]) {
      if (new Set(rows.map((r) => r.index)).size !== rows.length) throw new Error('決まりF[1つの検査・1件番号につき1行]');
    }
    if (s.completed && SLOTS.some((slot) => {
      const entry = s.entries.find((e) => e.index === slot);
      const inspector = s.inspectors.find((e) => e.index === slot);
      return !entry?.confirmed || !entry.complete || entry.unjudged || !inspector?.complete;
    })) throw new Error(`決まりC[完了した検査は入力と値が揃っている]: ${inputsOf(s)}`);
    for (const inspector of s.inspectors) {
      const entry = s.entries.find((e) => e.index === inspector.index);
      if (!entry?.confirmed) throw new Error('決まりE[検査員は作業者が確定した枠にだけ入力する]');
      if (entry.by === inspector.by || s.operators.has(`${inspector.index}:${inspector.by}`)) {
        throw new Error('決まりE[検査員は作業者と別人]');
      }
    }
  }
}

type Sent = { method: 'POST' | 'PATCH'; url: string; payload: Record<string, any>; draft?: boolean };
type Slot = { id: string; rev: string };
type Inspected = Slot & { values: { id: string; templateItemId: string }[] };

class Screen {
  readonly executed: Step[] = [];
  private sessionId = '';
  private operator?: string;
  private inspector?: string;
  private entries = new Map<number, Slot>();
  private inspected = new Map<number, Inspected>();
  private stale = new Map<number, string | null>();
  private staleInspected = new Map<number, string>();
  private last?: Sent;

  constructor(private readonly row: { id: string; productNo: string; fseiban: string }) {}

  private forget() {
    this.operator = this.inspector = this.last = undefined;
    for (const map of [this.entries, this.inspected, this.stale, this.staleInspected]) map.clear();
  }

  private adopt(sessionId: string) {
    if (sessionId !== this.sessionId) this.forget();
    this.sessionId = sessionId;
  }

  private async request(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
    const response = await app.inject({
      method, url: `/api/part-measurement/self-inspection${url}`, headers: { 'x-client-key': clientKey }, payload
    });
    if (response.statusCode >= 500) throw new Error(`決まりZ[サーバーが500を返さない]: ${url} ${response.body}`);
    return { ok: response.statusCode < 300, body: response.json() };
  }

  /** 書き込みを1回送り、前後の DB を比べて決まりを確かめる。 */
  private async write(sent: Sent) {
    const before = await snapshot(this.row.id);
    const response = await this.request(sent.method, sent.url, sent.payload);
    const after = await snapshot(this.row.id);
    const where = `${sent.method} ${sent.url.replace(/[0-9a-f-]{36}/g, ':id')}`;
    for (const old of before) {
      const now = after.find((s) => s.id === old.id)!;
      if (old.closed && inputsOf(old) !== inputsOf(now)) throw new Error(`決まりD[完了後と削除後は入力が変わらない]: ${where}`);
      for (const inspector of old.inspectors) {
        const operator = (s: Snapshot[number]) => s.entries.find((e) => e.index === inspector.index);
        if (operator(old)?.values !== operator(now)?.values) throw new Error(`決まりE[検査員の着手後は作業者の値が固定]: ${where}`);
      }
      for (const entry of old.entries) {
        const kept = now.entries.find((e) => e.id === entry.id);
        if (sent.draft && entry.confirmed && (!kept?.confirmed || kept.values !== entry.values)) {
          throw new Error(`決まりA[下書きは確定を下書きに戻さず値も変えない]: ${where}`);
        }
      }
    }
    const target = before.find((s) => sent.url.startsWith(`/sessions/${s.id}/`));
    const changed = after.find((s) => s.id === target?.id);
    const index = sent.payload.entryIndex as number | undefined;
    const byId = (rows: { id: string; index: number; values: string; updatedAt: string }[] = []) =>
      rows.find((r) => sent.url.endsWith(`/${r.id}`) || r.index === index);
    const rows = (s?: Snapshot[number]) => sent.url.includes('/inspector-entries') ? s?.inspectors : s?.entries;
    const oldRow = byId(rows(target));
    const newRow = byId(rows(changed));
    if (response.ok && sent.payload.values) {
      // 版を持たない初回保存(POST)と古い版の保存は、今の値を書き換えてはいけない。
      const version = sent.payload.ifUnmodifiedSince ?? null;
      const stale = oldRow && (sent.method === 'POST' && !sent.draft || version !== oldRow.updatedAt);
      if (stale && oldRow.values !== newRow?.values) {
        throw new Error(`決まりB[古い版の保存は今の値を黙って上書きしない]: ${where}`);
      }
      const keptConfirmed = sent.draft && (oldRow as { confirmed?: boolean } | undefined)?.confirmed;
      if (!keptConfirmed && newRow?.values !== comparable(sent.payload.values)) {
        throw new Error(`決まりG[成功の返事をした保存はサーバーに残る]: ${where}`);
      }
    }
    checkRules(after);
    return { ...response, before: target, after: changed, oldRow };
  }

  private rememberEntry(slot: number, entry: { id: string; updatedAt: string }) {
    const previous = this.entries.get(slot)?.rev ?? null;
    if (previous !== entry.updatedAt) this.stale.set(slot, previous);
    this.entries.set(slot, { id: entry.id, rev: entry.updatedAt });
  }

  private rememberInspected(slot: number, entry: Inspected & { updatedAt: string }) {
    const previous = this.inspected.get(slot)?.rev;
    if (previous && previous !== entry.updatedAt) this.staleInspected.set(slot, previous);
    this.inspected.set(slot, { id: entry.id, rev: entry.updatedAt, values: entry.values });
  }

  private async authenticate(mode: 'operator' | 'inspector', who: number) {
    const response = await this.request('POST', `/sessions/${this.sessionId}/measurement-actor-authentications`, {
      employeeTagUid: employees[who]!.nfcTagUid, measurementMode: mode
    });
    if (response.ok) this[mode] = response.body.authentication.id;
    return response.ok;
  }

  private async save(sent: Sent) {
    const result = await this.write(sent);
    if (result.ok) stats.saves++;
    this.last = sent;
    if (result.ok && result.body.entry) {
      const slot = result.body.entry.entryIndex as number;
      if (sent.url.includes('/inspector-entries')) this.rememberInspected(slot, result.body.entry);
      else this.rememberEntry(slot, result.body.entry);
    }
    return result;
  }

  private draft(slot: number, n: number, version: string | null) {
    return this.save({ method: 'POST', url: `/sessions/${this.sessionId}/entries/draft`, draft: true, payload: {
      entryIndex: slot, measurementActorAuthenticationId: this.operator, ifUnmodifiedSince: version, values: draftValues(n)
    } });
  }

  private confirm(slot: number, n: number, entry: Slot | undefined) {
    const base = { measurementActorAuthenticationId: this.operator, values: fullValues(n) };
    return this.save(entry
      ? { method: 'PATCH', url: `/sessions/${this.sessionId}/entries/${entry.id}`, payload: { ...base, entryIndex: slot, ifUnmodifiedSince: entry.rev } }
      : { method: 'POST', url: `/sessions/${this.sessionId}/entries`, payload: { ...base, entryIndex: slot } });
  }

  private remeasure(slot: number, n: number, id: string | undefined, version: string | undefined) {
    const base = { entryIndex: slot, measurementActorAuthenticationId: this.inspector, values: fullValues(n) };
    return this.save(id
      ? { method: 'PATCH', url: `/sessions/${this.sessionId}/inspector-entries/${id}`, payload: { ...base, ifUnmodifiedSince: version } }
      : { method: 'POST', url: `/sessions/${this.sessionId}/inspector-entries`, payload: base });
  }

  /** 成功して効果があった操作の名前を返す。断られた操作と何もしなかった操作は null。 */
  private async apply(kind: Kind, [i = 0, n = 0]: number[]): Promise<string | null> {
    const slot = SLOTS[i % SLOTS.length]!;
    const done = (ok: boolean, label: string = kind) => {
      if (!ok) count(stats.refused, kind);
      return ok ? label : null;
    };
    if (kind === '開始') {
      const response = await this.request('POST', '/sessions/resolve-or-create', {
        templateId, productNo: this.row.productNo, processGroup: 'cutting', resourceCd: '021',
        scheduleRowId: this.row.id, fseiban: this.row.fseiban, fhincd: PREFIX, fhinmei: '品'
      });
      const resumed = !!this.sessionId;
      if (response.ok) this.adopt(response.body.session.id);
      checkRules(await snapshot(this.row.id));
      return done(response.ok, resumed ? '再開' : '開始');
    }
    if (!this.sessionId) return null;
    if (kind === '作業者認証') return done(await this.authenticate('operator', i % employees.length));
    if (kind === '検査員認証') return done(await this.authenticate('inspector', i % employees.length));
    if (kind === '開き直し') {
      this.forget();
      const response = await this.request('GET', `/sessions/${this.sessionId}`);
      if (!response.ok) return done(false);
      for (const entry of response.body.session.entries) this.rememberEntry(entry.entryIndex, entry);
      const inspected = await this.request('GET', `/sessions/${this.sessionId}/inspector-measurements`);
      for (const entry of inspected.body.session?.inspectorEntries ?? []) this.rememberInspected(entry.entryIndex, entry);
      return done(inspected.ok);
    }
    if (kind === '再送') {
      if (!this.last) return null;
      return done((await this.write(this.last)).ok);
    }
    if (kind === 'リセット') {
      const response = await this.write({ method: 'POST', url: `/sessions/${this.sessionId}/reset`, payload: {
        confirmDestructiveReset: true, confirmCompletedSessionReset: n % 3 > 0, requestId: randomUUID()
      } });
      // 半分は、別の所でリセットされた古い画面のままにする。
      if (response.ok && n % 2 === 0) this.adopt(response.body.newSession.id);
      return done(response.ok);
    }
    if (kind === '削除') {
      return done((await this.write({ method: 'POST', url: '/items/invalidate', payload: {
        target: { kind: 'session', sessionId: this.sessionId }, accessPassword: 'stubbed', reason: '点検', requestId: randomUUID()
      } })).ok);
    }
    if (kind === '完了') {
      const before = (await snapshot(this.row.id)).find((s) => s.id === this.sessionId);
      const response = await this.write({ method: 'POST', url: `/sessions/${this.sessionId}/complete`, payload: {} });
      return before?.completed ? null : done(response.ok);
    }
    if (kind === '下書き' || kind === '確定' || kind === '古い版で保存') {
      if (!this.operator) await this.authenticate('operator', 0);
      if (kind === '下書き') {
        const result = await this.draft(slot, n, this.entries.get(slot)?.rev ?? null);
        // 確定済みの件への下書きは 200 でも何も変えないので数えない。
        return (result.oldRow as { confirmed?: boolean } | undefined)?.confirmed ? null : done(result.ok);
      }
      if (kind === '確定') {
        const result = await this.confirm(slot, n, this.entries.get(slot));
        const correction = (result.oldRow as { confirmed?: boolean } | undefined)?.confirmed;
        return done(result.ok, correction ? '訂正' : '確定');
      }
      const staleInspector = this.staleInspected.get(slot);
      if (n % 2 && staleInspector) {
        if (!this.inspector) await this.authenticate('inspector', 1);
        return done((await this.remeasure(slot, n >> 1, this.inspected.get(slot)!.id, staleInspector)).ok);
      }
      const version = this.stale.get(slot);
      if (version === undefined) return null;
      const entry = this.entries.get(slot);
      return done((version === null || i % 4 < 2
        ? await this.draft(slot, n, version)
        : await this.confirm(slot, n, { id: entry!.id, rev: version })).ok);
    }
    if (!this.inspector) await this.authenticate('inspector', 1);
    if (kind === '再測定') {
      const known = this.inspected.get(slot);
      // 半分は作業者の値と同じ値を入れる。
      return done((await this.remeasure(slot, n, known?.id, known?.rev)).ok);
    }
    const pending = await db.selfInspectionInspectorEntry.findMany({
      where: { sessionId: this.sessionId, values: { some: { operatorMeasurementValue: { reviewStatus: 'PENDING', finalReviewStatus: null } } } },
      select: { entryIndex: true }
    });
    const index = pending.find((p) => p.entryIndex === slot)?.entryIndex ?? pending[0]?.entryIndex;
    const known = index === undefined ? this.inspected.get(slot) : this.inspected.get(index);
    if (!known) return null;
    const required = await db.selfInspectionInspectorMeasurementValue.findMany({
      where: { inspectorEntryId: known.id, operatorMeasurementValue: { reviewStatus: 'PENDING' } },
      select: { templateItemId: true }
    });
    if (!required.length) return null;
    return done((await this.write({ method: 'PATCH', url: `/sessions/${this.sessionId}/inspector-entries/${known.id}/judgements`, payload: {
      measurementActorAuthenticationId: this.inspector,
      judgements: required.map(({ templateItemId }) => ({
        templateItemId, judgementStatus: n % 2 ? 'FINAL_OK' : 'FINAL_NG',
        // 画面が持っている測定値の番号を送る(古ければ断られる)。
        inspectorMeasurementValueId: known.values.find((v) => v.templateItemId === templateItemId)?.id ?? randomUUID()
      }))
    } })).ok);
  }

  /** 手順ごとの結果。成功は操作の名前、断られたか何もしなければ '-'。 */
  readonly outcomes: string[] = [];

  async step([kind, values]: Step) {
    this.executed.push([kind, [...values]]);
    const label = await this.apply(kind, values);
    this.outcomes.push(label ?? '-');
    if (label) count(stats.commands, label);
  }
}

const KINDS = ['開始', '作業者認証', '検査員認証', '下書き', '確定', '古い版で保存', '再送', '開き直し', '再測定', '最終判定',
  '完了', 'リセット', '削除'] as const;
type Kind = typeof KINDS[number];
const WEIGHTS: Record<Kind, number> = {
  開始: 2, 作業者認証: 2, 検査員認証: 2, 下書き: 4, 確定: 5, 古い版で保存: 3, 再送: 3, 開き直し: 2, 再測定: 5, 最終判定: 4, 完了: 5,
  リセット: 1, 削除: 1
};
/** 途中の段階から始めて、検査員の判定と完了まで届く回を増やす。 */
const STAGES: Step[][] = [[], [['開始', []]]];
STAGES.push([...STAGES[1]!, ['確定', [0, 2]], ['確定', [1, 1]]]);
STAGES.push([...STAGES[2]!, ['再測定', [0, 1]], ['再測定', [1, 1]]]);
STAGES.push([...STAGES[3]!, ['最終判定', [0, 1]]]);
/** 手順と、手順ごとの期待する結果(断られるべき手順は '-')。削除した物は再開始できない。 */
const FIXED: [string, Step[], string[]][] = [
  ['確定から判定と完了まで', [...STAGES[3]!, ['最終判定', [0, 1]], ['完了', []], ['再送', []], ['下書き', [0, 1]],
    ['確定', [0, 1]], ['完了', []], ['開始', []]],
    ['開始', '確定', '確定', '再測定', '再測定', '最終判定', '完了', '-', '-', '-', '-', '再開']],
  ['下書き・訂正・古い版', [['開始', []], ['下書き', [0, 0]], ['再送', []], ['下書き', [0, 1]], ['古い版で保存', [0, 2]],
    ['確定', [0, 1]], ['再送', []], ['下書き', [0, 3]], ['古い版で保存', [2, 2]], ['開き直し', []], ['確定', [0, 3]]],
    ['開始', '下書き', '再送', '下書き', '-', '確定', '再送', '-', '-', '開き直し', '訂正']],
  ['検査員の別人と着手後の固定', [...STAGES[2]!, ['検査員認証', [0]], ['再測定', [0, 2]], ['検査員認証', [1]], ['再測定', [0, 2]],
    ['再送', []], ['確定', [0, 1]], ['下書き', [0, 1]], ['再測定', [0, 1]], ['古い版で保存', [0, 7]], ['最終判定', [0, 1]]],
    ['開始', '確定', '確定', '検査員認証', '-', '検査員認証', '再測定', '再送', '-', '-', '再測定', '-', '最終判定']],
  ['リセットと削除の後', [...STAGES[2]!, ['リセット', [0, 1]], ['再送', []], ['確定', [0, 1]], ['開き直し', []], ['開始', []],
    ['下書き', [0, 1]], ['削除', []], ['再送', []], ['確定', [0, 1]], ['開始', []]],
    ['開始', '確定', '確定', 'リセット', '-', '-', '-', '再開', '下書き', '削除', '-', '-', '-']]
];

let runNumber = 0;
/** 1通りを、新しい日程行で流す。 */
async function play(run: (screen: Screen) => Promise<unknown>) {
  const key = `${PREFIX}-${++runNumber}`;
  const row = await db.csvDashboardRow.create({ data: {
    csvDashboardId: dashboardId, occurredAt: new Date(), dataHash: key,
    rowData: { ProductNo: key, FSEIBAN: key, FHINCD: PREFIX, FHINMEI: '品', FSIGENCD: '021', Quantity: SLOTS.length }
  } });
  await db.productionScheduleOrderSupplement.create({ data: {
    csvDashboardId: dashboardId, csvDashboardRowId: row.id, sourceCsvDashboardId: orderSupplementDashboardId,
    productNo: key, resourceCd: '021', processOrder: '10', plannedQuantity: SLOTS.length
  } });
  stats.runs++;
  await run(new Screen({ id: row.id, productNo: key, fseiban: key }));
}

const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();

describe.skipIf(!url || (!ciWorkerDatabaseUrl() && !/test/i.test(new URL(url).pathname)))('自主検査の操作の並び', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  let visualTemplateId: string;
  let clientDeviceId: string;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma: db } = await import('../../lib/prisma.js'));
    const { registerErrorHandler } = await import('../../plugins/error-handler.js');
    const { registerPartMeasurementRoutes } = await import('../part-measurement/index.js');
    const helpers = await import('./helpers.js');
    ({ PRODUCTION_SCHEDULE_DASHBOARD_ID: dashboardId,
      PRODUCTION_SCHEDULE_ORDER_SUPPLEMENT_DASHBOARD_ID: orderSupplementDashboardId } = await import('../../services/production-schedule/constants.js'));
    app = Fastify();
    registerErrorHandler(app);
    await app.register(async (api) => registerPartMeasurementRoutes(api), { prefix: '/api' });

    await db.csvDashboard.createMany({ skipDuplicates: true, data: [{
      id: dashboardId, name: 'ProductionSchedule_Test', columnDefinitions: [], templateType: 'CARD_GRID',
      templateConfig: {}, ingestMode: 'DEDUP', dedupKeyColumns: ['ProductNo'], dateColumnName: 'registeredAt', enabled: true
    }] });
    ({ id: clientDeviceId, apiKey: clientKey } = await helpers.createTestClientDevice(`${PREFIX}-client`));
    for (const who of [0, 1, 2]) employees.push(await helpers.createTestEmployee({ displayName: `${PREFIX}-${who}` }));
    visualTemplateId = (await db.partMeasurementVisualTemplate.create({
      data: { name: 'self-inspection-sequences', drawingImageRelativePath: `${PREFIX}.png`, searchDigits: '' }
    })).id;
    const item = { datumSurface: 'A面', measurementPoint: '点', markerXRatio: 0.2, markerYRatio: 0.3, decimalPlaces: 2 };
    const template = await db.partMeasurementTemplate.create({
      data: {
        fhincd: PREFIX, processGroup: 'CUTTING', resourceCd: '021', name: PREFIX, visualTemplateId,
        items: { create: [
          { ...item, sortOrder: 0, measurementLabel: '外径', nominalValue: 10, lowerLimit: 9.8, upperLimit: 10.2 },
          { ...item, sortOrder: 1, measurementLabel: 'ネジ', valueKind: 'JUDGEMENT' }
        ] }
      },
      include: { items: { orderBy: { sortOrder: 'asc' } } }
    });
    templateId = template.id;
    [numericItemId, judgementItemId] = template.items.map((row) => row.id) as [string, string];
  }, 60000);

  // 削除の管理パスワードは全試験で共有する設定なので、照合だけを差し替える。
  beforeEach(async () => {
    const { SelfInspectionInvalidationAccessService } = await import(
      '../../services/part-measurement/self-inspection-invalidation-access.service.js');
    vi.spyOn(SelfInspectionInvalidationAccessService.prototype, 'requireAccessPassword').mockResolvedValue();
  });

  afterAll(async () => {
    // 準備の途中で落ちたときは消さない(templateId が無いと全部の検査が対象になる)。
    if (db && templateId) {
      const sessions = (await db.selfInspectionSession.findMany({ where: { templateId }, select: { id: true } })).map((s) => s.id);
      const bySession = { where: { sessionId: { in: sessions } } };
      await db.selfInspectionItemInvalidation.deleteMany(bySession);
      await db.selfInspectionMeasurementValueRevision.deleteMany(bySession);
      await db.selfInspectionMeasurementOperation.deleteMany(bySession);
      await db.selfInspectionMeasurementActorAuthentication.deleteMany(bySession);
      await db.selfInspectionInspectorEntry.deleteMany(bySession);
      await db.selfInspectionLotEntry.deleteMany(bySession);
      await db.selfInspectionSessionResetAuditLog.deleteMany(bySession);
      await db.selfInspectionSession.deleteMany({ where: { id: { in: sessions } } });
      await db.partMeasurementTemplate.deleteMany({ where: { id: templateId } });
      await db.partMeasurementVisualTemplate.deleteMany({ where: { id: visualTemplateId } });
      const rows = (await db.csvDashboardRow.findMany({ where: { dataHash: { startsWith: `${PREFIX}-` } }, select: { id: true } }))
        .map((r) => r.id);
      await db.productionScheduleOrderSupplement.deleteMany({ where: { csvDashboardRowId: { in: rows } } });
      await db.csvDashboardRow.deleteMany({ where: { id: { in: rows } } });
      await db.employee.deleteMany({ where: { id: { in: employees.map((e) => e.id) } } });
      await db.clientDevice.deleteMany({ where: { id: clientDeviceId } });
    }
    await app?.close();
    await db?.$disconnect();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  }, 120000);

  it.skipIf(REPLAY).each(FIXED)('決まった手順: %s', async (_name, steps, expected) => {
    await play(async (screen) => { 
      for (const step of steps) await screen.step(step);
      expect(screen.outcomes).toEqual(expected);
    });
  }, 120000);

  it.skipIf(REPLAY)('自動で作る操作の並び', async () => {
    const started = Date.now();
    let last: { steps: Step[]; error: unknown } | undefined;
    let other: unknown;
    let active: Promise<unknown> | undefined;
    const commandArbitraries = KINDS.flatMap((kind) => Array.from({ length: WEIGHTS[kind] }, () =>
      fc.tuple(fc.nat(20), fc.nat(20)).map(([i, n]) => new Command(kind, [i, n]))));
    try {
      await fc.assert(fc.asyncProperty(
        fc.nat(STAGES.length - 1),
        fc.commands(commandArbitraries, { maxCommands: MAX_COMMANDS, size: 'max' }),
        (stage, commands) => active = play(async (screen) => {
          try {
            for (const step of STAGES[STAGES.length - 1 - stage]!) await screen.step(step);
            await fc.asyncModelRun(() => ({ model: {}, real: screen }), commands);
          } catch (error) {
            const steps = [...screen.executed];
            if (!isDefect(error, steps)) other = error;
            else if (!last || steps.length <= last.steps.length) last = { steps, error };
            throw error;
          }
        })
      ), { numRuns: RUNS, seed: SEED, interruptAfterTimeLimit: TIME_LIMIT_MS, markInterruptAsFailure: false, endOnFailure: false });
    } finally {
      await (active as Promise<unknown> | undefined)?.catch(() => undefined);
      console.log(`自主検査 ${stats.runs} 通り、成功: ${JSON.stringify(stats.commands)}、断られた: ${JSON.stringify(stats.refused)}`);
      emit({
        type: 'random', seed: SEED, runs: stats.runs, saves: stats.saves, commands: stats.commands,
        interrupted: Date.now() - started >= TIME_LIMIT_MS,
        failure: last ? { ...describeFailure(last.error), steps: last.steps } : null,
        error: other ? (other instanceof Error ? other.message : String(other)).slice(0, 600) : null
      });
    }
    if (last) throw last.error;
  }, 900000);

  it.skipIf(!REPLAY)('渡された手順の再生', async () => {
    const failed: string[] = [];
    for (const { id, steps } of REPLAY!) {
      let screen: Screen | undefined;
      try {
        await play(async (s) => { screen = s; for (const step of steps) await s.step(step); });
        emit({ type: 'replay', id, ok: true });
      } catch (error) {
        failed.push(id);
        emit(isDefect(error, screen?.executed ?? [])
          ? { type: 'replay', id, ok: false, ...describeFailure(error) }
          : { type: 'replay', id, error: describeFailure(error).message });
      }
    }
    expect(failed).toEqual([]);
  }, 900000);
});

class Command implements AsyncCommand<object, Screen> {
  constructor(private readonly kind: Kind, private readonly values: number[]) {}
  check = () => true;
  run = (_model: object, screen: Screen) => screen.step([this.kind, this.values]);
  toString = () => `${this.kind}(${this.values.join(',')})`;
  [fc.cloneMethod] = () => new Command(this.kind, this.values);
}
