/**
 * 購買照会（キオスクで10桁の購買番号を調べる）の操作の組み合わせ点検。
 * 購買の CSV の取り込み（FKOBAINO の同期）と照会を混ぜ、毎回の手順のあとに保存された行と独立した模型が一致すること、
 * 照会の応答がその番号の行だけであること、照会の前後で保存された行が1つも書き換わらないことを確かめる。
 *
 * 流さない操作: Gmail からの CSV の受信（偽の取り込み記録と一時フォルダの CSV を渡す）。
 * 見ない項目: 生産日程から補う図面品名・機種名・着手日。
 * 結果の行（OPSEQ_RESULT）は operation-sequence-harness.ts が出す。
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Fastify from 'fastify';
import { expect } from 'vitest';

import { normalizePurchaseFhinCdForScheduleLookup } from '../../services/purchase-order-lookup/purchase-fhincd-normalize.js';
import { defineOperationSequences, pick, type Kind, type Op, type Out, type World } from './operation-sequence-harness.js';

type Line = { po: number; seiban: string; code: string; name: string; qty: number; status: string | null; at: number };
type Model = { rows: Line[] };

const SEIBANS = ['OPSEQ-A', 'OPSEQ-B'];
const CODES = ['OPSEQPART', 'OPSEQPLATE', 'OPSEQPIN(X)'];
const STATUSES = ['', 'C', 'S', 'R'];
// 0 は FUPDTEDT が空欄。
const TIMES = ['', '01/02/2027 08:00:00', '01/02/2027 09:00:00', '01/03/2027 08:00:00'];
const POS = 3;

const keyOf = (r: Line) => `${r.po}/${r.seiban}/${r.code}`;
/** 新旧の決まり。更新日時の無い行は、日時のある行を置き換えない。同時刻は後の方。 */
const replaces = (current: Line, next: Line) => current.at === 0 || (next.at !== 0 && next.at >= current.at);
const merge = (rows: Line[], csv: Line[]) => {
  const latest = new Map<string, Line>();
  for (const line of csv) {
    const current = latest.get(keyOf(line));
    if (!current || replaces(current, line)) latest.set(keyOf(line), line);
  }
  for (const line of latest.values()) {
    const at = rows.findIndex((row) => keyOf(row) === keyOf(line));
    if (at < 0) rows.push({ ...line });
    else if (replaces(rows[at]!, line)) rows[at] = { ...line, status: line.status ?? rows[at]!.status };
  }
};
const sorted = <T>(list: T[]) => [...list].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

async function openWorld() {
  const { prisma: db } = await import('../../lib/prisma.js');
  const { registerErrorHandler } = await import('../../plugins/error-handler.js');
  const { registerPurchaseOrderLookupRoute } = await import('../kiosk/purchase-order-lookup.js');
  const { requireClientDevice } = await import('../kiosk/shared.js');
  const { PurchaseOrderLookupSyncService } = await import('../../services/purchase-order-lookup/purchase-order-lookup-sync.service.js');
  const { PRODUCTION_SCHEDULE_FKOBAINO_DASHBOARD_ID: dashboardId } = await import('../../services/production-schedule/constants.js');

  const app = Fastify();
  registerErrorHandler(app);
  await app.register(async (api) => registerPurchaseOrderLookupRoute(api, { requireClientDevice }), { prefix: '/api' });

  const prefix = `opseq-po-${randomUUID().slice(0, 8)}`;
  const apiKey = `${prefix}-kiosk`;
  const directory = await mkdtemp(join(tmpdir(), 'opseq-po-'));
  const existed = await db.csvDashboard.findUnique({ where: { id: dashboardId }, select: { id: true } });
  if (!existed) {
    await db.csvDashboard.create({ data: { id: dashboardId, name: prefix, columnDefinitions: [], templateType: 'TABLE', templateConfig: {} } });
  }
  await db.clientDevice.create({ data: { apiKey, name: prefix } });
  let base = 0;
  const po = (i: number) => String(base + i);
  const clear = async () => {
    await db.purchaseOrderLookupRow.deleteMany({});
    await db.csvDashboardIngestRun.deleteMany({ where: { messageSubject: { startsWith: prefix } } });
  };
  /** xmin は行を書き直すと変わるので、同じ値で上書きしても分かる。 */
  const snapshot = async () => JSON.stringify(await db.$queryRaw`SELECT xmin::text AS x, * FROM "PurchaseOrderLookupRow" ORDER BY "id"`);
  const sync = new PurchaseOrderLookupSyncService();

  const world = {
    po,
    lookup: async (number: string, key: string | null): Promise<Out> => {
      const before = await snapshot();
      const out = await app.inject({ method: 'GET', url: `/api/kiosk/purchase-order-lookup/${number}`, headers: key === null ? {} : { 'x-client-key': key } });
      return { status: out.statusCode, body: { response: out.json(), untouched: before === (await snapshot()) }, headers: out.headers };
    },
    apiKey,
    ingest: async (lines: Line[]): Promise<Out> => {
      const csv = ['FKOBAINO,FSEIBAN,FHINCD,FKOBAIHINMEI,FKENSAOKSU,FKOBAIST,FUPDTEDT',
        ...lines.map((l) => [po(l.po), l.seiban, l.code, l.name, l.qty, l.status ?? '', TIMES[l.at]].join(','))].join('\n');
      const csvFilePath = join(directory, `${randomUUID()}.csv`);
      await writeFile(csvFilePath, `${csv}\n`, 'utf-8');
      const run = await db.csvDashboardIngestRun.create({ data: { csvDashboardId: dashboardId, csvFilePath, messageSubject: prefix } });
      const result = await sync.syncFromFkobainoDashboard({ ingestRunId: run.id });
      return { status: 200, body: result, headers: {} };
    },
    reset: async (): Promise<Model> => {
      await clear();
      base = 9_000_000_000 + Math.floor(Math.random() * 90_000_000) * 10;
      return { rows: [] };
    },
    read: async () => sorted((await db.purchaseOrderLookupRow.findMany()).map((r) => ({
      po: r.purchaseOrderNo, seiban: r.seiban, code: r.purchasePartCodeRaw, name: r.purchasePartName, qty: r.acceptedQuantity, status: r.purchaseStatus,
    }))),
    expected: (model: Model) => sorted(model.rows.map((r) => ({ po: po(r.po), seiban: r.seiban, code: r.code, name: r.name, qty: r.qty, status: r.status }))),
    close: async () => {
      await clear();
      await db.clientDevice.deleteMany({ where: { apiKey } });
      if (!existed) await db.csvDashboard.deleteMany({ where: { id: dashboardId, name: prefix } });
      await rm(directory, { recursive: true, force: true });
      await app.close();
      await db.$disconnect();
    },
  };
  return world;
}

type LookupWorld = Awaited<ReturnType<typeof openWorld>> & World<Model>;

const line = (a: number, b: number): Line => ({
  po: a % POS,
  seiban: pick(SEIBANS, Math.floor(a / POS)),
  code: pick(CODES, Math.floor(a / (POS * SEIBANS.length))),
  name: `品名${b % 4}`,
  qty: Math.floor(b / 4) % 5,
  status: pick(STATUSES, Math.floor(b / 20)) || null,
  at: Math.floor(b / 60) % TIMES.length,
});

const kinds: Record<string, Kind<Model, LookupWorld>> = {
  ingest: {
    weight: 4,
    op: (world, _model, _terminal, v) => {
      const lines = Array.from({ length: 1 + (v[0]! % 3) }, (_, i) => line(v[1 + i * 2]!, v[2 + i * 2]!));
      return {
        told: `取り込み ${lines.map((l) => `${keyOf(l)}:${l.name}x${l.qty}@${l.at}`).join(' ')}`,
        send: () => world.ingest(lines),
        apply: (m) => {
          merge(m.rows, lines);
          return 200;
        },
      };
    },
  },
  lookup: {
    weight: 4,
    op: (world, _model, _terminal, v) => {
      const i = v[0]! % (POS + 1); // POS 番目はどの CSV にも無い番号
      return {
        told: `照会 番号${i}`,
        send: () => world.lookup(world.po(i), world.apiKey),
        apply: () => 200,
        adopt: async (out, m) => {
          expect(out.status, '決まりH[照会の応答が違う]').toBe(200);
          expect(out.body.untouched, '決まりN[照会で保存内容が書き換わった]').toBe(true);
          expect(out.body.response.purchaseOrderNo, '決まりL[違う番号の応答]').toBe(world.po(i));
          const seen = out.body.response.rows.map((r: any) => ({
            seiban: r.seiban, name: r.purchasePartName, code: r.purchasePartCodeRaw, normalized: r.purchasePartCodeNormalized, qty: r.acceptedQuantity,
          }));
          const want = m.rows.filter((r) => r.po === i)
            .map((r) => ({ seiban: r.seiban, name: r.name, code: r.code, normalized: normalizePurchaseFhinCdForScheduleLookup(r.code), qty: r.qty }));
          expect(sorted(seen), `決まりL[照会の行が違う]: 番号${i}`).toEqual(sorted(want));
        },
      } satisfies Op<Model>;
    },
  },
  refused: {
    weight: 1,
    op: (world, _model, _terminal, v) => {
      const [told, number, key, status] = pick<[string, string, string | null, number]>([
        ['9桁の番号', '123456789', world.apiKey, 400],
        ['数字でない番号', 'abcdefghij', world.apiKey, 400],
        ['端末の鍵なし', world.po(0), null, 401],
        ['知らない鍵', world.po(0), 'opseq-unknown-key', 401],
      ], v[0]);
      return { told: `断られる照会 ${told}`, send: () => world.lookup(number, key), apply: () => status };
    },
  },
};

defineOperationSequences<Model, LookupWorld>({
  title: '購買照会の操作の組み合わせ',
  env: {
    seed: process.env.PURCHASE_LOOKUP_SEQUENCE_SEED, runs: process.env.PURCHASE_LOOKUP_SEQUENCE_RUNS,
    maxCommands: process.env.PURCHASE_LOOKUP_SEQUENCE_MAX_COMMANDS, timeLimit: process.env.PURCHASE_LOOKUP_SEQUENCE_TIME_LIMIT_MS,
    replay: process.env.PURCHASE_LOOKUP_SEQUENCE_REPLAY,
  },
  open: openWorld as unknown as () => Promise<LookupWorld>,
  kinds,
  fixed: [
    {
      name: '取り込み直しは新しい日時が勝ち、古い日時と日時なしは上書きしない',
      steps: [
        ['ingest', [0, 0, 0, 130]], ['lookup', [0, 0]], ['ingest', [0, 0, 0, 190]], ['lookup', [0, 0]], ['ingest', [0, 0, 0, 65]], ['ingest', [0, 0, 0, 5]],
        ['lookup', [0, 0]], ['ingest', [0, 0, 0, 185]], ['resend', [0]], ['lookup', [0, 0]],
      ],
    },
    {
      name: '番号が違う行は混じらず、CSVに無い行は残る',
      steps: [
        ['ingest', [0, 2, 0, 81, 1, 82, 2, 83]], ['lookup', [0, 0]], ['lookup', [0, 1]], ['lookup', [0, 3]], ['ingest', [0, 0, 4, 165]],
        ['lookup', [0, 0]], ['together', [0, 0, 0, 3, 162, 1, 4, 3, 243]], ['lookup', [1, 1]], ['refused', [0, 0]], ['refused', [0, 2]], ['refused', [0, 3]],
      ],
    },
  ],
});
