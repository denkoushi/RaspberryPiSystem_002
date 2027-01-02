/**
 * エリアやり直しと締付記録の送信が重なったとき、作業をロックした順で有効か無効かが決まること。
 * DB の now() はトランザクション開始時刻なので、開始の順とロックの順が逆になる並びを作って確かめる。
 */
import { randomUUID } from 'node:crypto';

import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ciWorkerDatabaseUrl } from '../../test/ci-worker-database.js';

/** 次の1回だけ、トランザクションを始めた後、作業をロックする前で止める。 */
const gate = vi.hoisted(() => ({ next: null as null | { entered: () => void; release: Promise<void> } }));

vi.mock('../../services/assembly/assembly-work-session-lock.repository.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/assembly/assembly-work-session-lock.repository.js')>();
  return {
    ...actual,
    lockAssemblyWorkSession: async (...args: Parameters<typeof actual.lockAssemblyWorkSession>) => {
      const held = gate.next;
      if (held) {
        gate.next = null;
        await args[0].$queryRaw`SELECT 1`;
        held.entered();
        await held.release;
      }
      return actual.lockAssemblyWorkSession(...args);
    }
  };
});

const PREFIX = `ARO${process.pid.toString(36)}X${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
const url = ciWorkerDatabaseUrl();
const originalUrl = process.env.DATABASE_URL;

let db: typeof import('../../lib/prisma.js').prisma;
let app: FastifyInstance;
let apiKey = '';
let deviceId = '';
let documentId = '';
let templateId = '';

async function call(method: 'GET' | 'POST', path: string, payload?: object) {
  const res = await app.inject({ method, url: `/api${path}`, headers: { 'x-client-key': apiKey }, ...(payload ? { payload } : {}) });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

/** first はトランザクションを先に始め、second が確定した後でロックを取る。 */
async function overlap(first: () => Promise<unknown>, second: () => Promise<unknown>) {
  let entered!: () => void;
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { entered = resolve; });
  gate.next = { entered, release: new Promise<void>((resolve) => { release = resolve; }) };
  const held = first();
  await waiting;
  await new Promise((resolve) => setTimeout(resolve, 20));
  await second();
  release();
  await held;
}

async function startSession() {
  const workId = `${PREFIX}-${randomUUID().slice(0, 8)}`;
  const { session } = await call('POST', '/assembly/work-sessions', {
    templateId, productNo: PREFIX, workId, operatorNfcTagUid: `${PREFIX}-TAG`, requestId: randomUUID(), targetUnit: PREFIX, torqueWrenchId: 'CEM20N3X10D-BTLA'
  });
  return session.id as string;
}
const torque = (id: string) => () => call('POST', `/assembly/work-sessions/${id}/record-torque`, { value: 20, source: 'manual' });
const restart = (id: string) => () => call('POST', `/assembly/work-sessions/${id}/restart-area`, {});
const records = async (id: string) =>
  (await call('GET', `/assembly/work-sessions/${id}`)).session.torqueRecords as { supersededByAreaRestart: boolean }[];

describe('エリアやり直しと締付記録が重なる順', () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    ({ prisma: db } = await import('../../lib/prisma.js'));
    const { registerErrorHandler } = await import('../../plugins/error-handler.js');
    const { registerAssemblyRoutes } = await import('../assembly/index.js');
    const { configureTestDueManagementAccessPassword } = await import('../../test/due-management-access-password.js');
    const helpers = await import('./helpers.js');

    app = Fastify({ logger: false });
    registerErrorHandler(app);
    await app.register(multipart);
    await app.register(registerAssemblyRoutes, { prefix: '/api' });
    await app.ready();

    await configureTestDueManagementAccessPassword('2520');
    const device = await helpers.createTestClientDevice();
    ({ id: deviceId, apiKey } = device);
    await helpers.createTestEmployee({ displayName: `${PREFIX}-社員`, nfcTagUid: `${PREFIX}-TAG` });
    const image = `/test/${PREFIX}.png`;
    ({ id: documentId } = await db.assemblyProcedureDocument.create({
      data: {
        name: `${PREFIX}-手順書`, imageRelativePath: image, status: 'PUBLISHED', publishedAt: new Date(), isActive: true,
        pages: { create: { pageIndex: 0, imageRelativePath: image } }
      }
    }));
    const page = { assemblyProcedureDocumentId: documentId, kioskDocumentId: null, pageIndex: 0 };
    const { template } = await call('POST', '/assembly/templates', {
      name: PREFIX, modelCode: PREFIX, procedurePattern: 'P1', procedureDocumentId: documentId,
      areas: [{
        sortOrder: 0, processNo: '10', areaCode: 'A1', areaName: 'エリア1', unitCode: 'U1', requireManualAdvance: true,
        bolts: [1, 2].map((markerNo) => ({
          sortOrder: markerNo, markerNo, xRatio: markerNo / 10, yRatio: 0.5, boltSpec: 'M10x35',
          nominalTorque: 20, lowerLimit: 18, upperLimit: 22, unit: 'N·m', ...page
        }))
      }],
      accessPassword: '2520'
    });
    templateId = template.id;
  }, 120_000);

  afterAll(async () => {
    const mine = { productNo: PREFIX };
    await db.assemblyTorqueRecord.deleteMany({ where: { session: mine } });
    await db.assemblyAreaRestartLog.deleteMany({ where: { session: mine } });
    await db.assemblyWorkSessionOperatorAccess.deleteMany({ where: { session: mine } });
    await db.assemblyWorkSession.deleteMany({ where: mine });
    await db.assemblyWorkUnit.deleteMany({ where: { workId: { startsWith: PREFIX } } });
    await db.assemblyTemplateBolt.deleteMany({ where: { templateId } });
    await db.assemblyTemplateArea.deleteMany({ where: { templateId } });
    await db.assemblyTemplateProcedureStep.deleteMany({ where: { templateId } });
    await db.assemblyTemplateProcedureItem.deleteMany({ where: { templateId } });
    await db.assemblyTemplate.deleteMany({ where: { id: templateId } });
    await db.assemblyProcedureDocumentPage.deleteMany({ where: { documentId } });
    await db.assemblyProcedureDocument.deleteMany({ where: { id: documentId } });
    await db.employee.deleteMany({ where: { nfcTagUid: `${PREFIX}-TAG` } });
    await db.clientDevice.deleteMany({ where: { id: deviceId } });
    await app?.close();
    await db?.$disconnect();
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  }, 120_000);

  it('やり直しを先に送り始めても、先に確定した締付はやり直し前として数えない', async () => {
    const id = await startSession();
    await overlap(restart(id), torque(id));
    expect((await records(id)).map((r) => r.supersededByAreaRestart)).toEqual([true]);
  }, 60_000);

  it('やり直して締め直し、完了した後も、エリアの合格数は箇所数を超えない', async () => {
    const id = await startSession();
    await torque(id)();
    await torque(id)();
    await restart(id)();
    // 手入力の1秒以内の連打とみなされないようにする。
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await torque(id)();
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await torque(id)();
    const { session } = await call('POST', `/assembly/work-sessions/${id}/complete`, {});
    expect(session.areaTorqueSummaries.map((a: { acceptedOkCount: number }) => a.acceptedOkCount)).toEqual([2]);
  }, 60_000);

  it('締付を先に送り始めても、やり直しの後に確定した締付は数える', async () => {
    const id = await startSession();
    await overlap(torque(id), restart(id));
    expect((await records(id)).map((r) => r.supersededByAreaRestart)).toEqual([false]);
  }, 60_000);
});
