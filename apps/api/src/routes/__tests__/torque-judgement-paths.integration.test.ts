import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from '../../app.js';
import { configureTestDueManagementAccessPassword } from '../../test/due-management-access-password.js';
import { prisma } from '../../lib/prisma.js';
import { resetAssemblyTorqueTables } from '../../test/reset-assembly-torque-tables.js';
import { AssemblyTemplateService } from '../../services/assembly/assembly-template.service.js';
import { AssemblyWorkSessionService } from '../../services/assembly/assembly-work-session.service.js';
import { TorqueWrenchMasterService } from '../../services/torque-wrenches/index.js';
import { createAuthHeader, createTestClientDevice, createTestEmployee, createTestUser } from './helpers.js';

process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:5432/borrow_return';
process.env.JWT_ACCESS_SECRET ??= 'test-access-secret-1234567890';
process.env.JWT_REFRESH_SECRET ??= 'test-refresh-secret-1234567890';

// Characterization test: pins what the three torque OK/NG judgement paths do TODAY
// (manual recordTorque, agent recordAgent, admin override recordOverride), including oddities.
// Never compare the paths with each other; each path has its own expected result.

type BoltKey = 'B1' | 'B2' | 'B3';
type PathName = 'manual' | 'agent' | 'override';

type Expected = {
  kind: 'accepted_ok' | 'recorded_ng';
  judgement: 'OK' | 'NG';
  value: string;
  // manual stores the bolt's unit (the number is typed in the bolt's unit) and its N·m value
  inputUnit?: string;
  valueNm?: string;
};
type Case = {
  name: string;
  bolt: BoltKey;
  value: number;
  unit: string;
  manual?: Expected;
  agent?: Expected;
  override?: Expected;
};

const ok = (value: string, inputUnit?: string, valueNm?: string): Expected => ({
  kind: 'accepted_ok', judgement: 'OK', value, inputUnit, valueNm
});
const ng = (value: string, inputUnit?: string, valueNm?: string): Expected => ({
  kind: 'recorded_ng', judgement: 'NG', value, inputUnit, valueNm
});

const CASES: Case[] = [
  { name: 'B1 30 N·m', bolt: 'B1', value: 30, unit: 'N·m', manual: ok('30', 'N·m', '30'), agent: ok('30', 'N·m', '30') },
  { name: 'B1 28 N·m (on lower limit)', bolt: 'B1', value: 28, unit: 'N·m', manual: ok('28', 'N·m', '28'), agent: ok('28', 'N·m', '28') },
  { name: 'B1 32 N·m (on upper limit)', bolt: 'B1', value: 32, unit: 'N·m', manual: ok('32', 'N·m', '32'), agent: ok('32', 'N·m', '32') },
  { name: 'B1 27.9 N·m', bolt: 'B1', value: 27.9, unit: 'N·m', manual: ng('27.9', 'N·m', '27.9'), agent: ng('27.9', 'N·m', '27.9') },
  { name: 'B1 32.1 N·m', bolt: 'B1', value: 32.1, unit: 'N·m', manual: ng('32.1', 'N·m', '32.1'), agent: ng('32.1', 'N·m', '32.1') },
  // reversed bolt (lower 32 / upper 28): no path swaps the limits, so nothing passes
  { name: 'B2 30 N·m (reversed limits)', bolt: 'B2', value: 30, unit: 'N·m', manual: ng('30', 'N·m', '30'), agent: ng('30', 'N·m', '30'), override: ng('30', 'N·m', '30') },
  { name: 'B2 27 N·m (reversed limits)', bolt: 'B2', value: 27, unit: 'N·m', manual: ng('27', 'N·m', '27'), agent: ng('27', 'N·m', '27') },
  { name: 'B2 33 N·m (reversed limits)', bolt: 'B2', value: 33, unit: 'N·m', manual: ng('33', 'N·m', '33'), agent: ng('33', 'N·m', '33') },
  { name: 'B3 300 kgf·cm', bolt: 'B3', value: 300, unit: 'kgf·cm', manual: ok('300', 'kgf·cm', '29.41995'), agent: ok('300', 'kgf·cm', '29.41995'), override: ok('300', 'kgf·cm', '29.41995') },
  { name: 'B3 280 kgf·cm (on lower limit)', bolt: 'B3', value: 280, unit: 'kgf·cm', manual: ok('280', 'kgf·cm', '27.45862'), agent: ok('280', 'kgf·cm', '27.45862') },
  { name: 'B3 320 kgf·cm (on upper limit)', bolt: 'B3', value: 320, unit: 'kgf·cm', manual: ok('320', 'kgf·cm', '31.38128'), agent: ok('320', 'kgf·cm', '31.38128') },
  { name: 'B3 279 kgf·cm', bolt: 'B3', value: 279, unit: 'kgf·cm', manual: ng('279', 'kgf·cm', '27.360554'), agent: ng('279', 'kgf·cm', '27.360554') }, // DB column rounds valueNm to 6 decimals
  // same physical torque typed as 29.4: manual reads the number in the bolt's unit (kgf·cm)
  { name: 'B3 29.4 N·m (manual types 29.4)', bolt: 'B3', value: 29.4, unit: 'N·m', manual: ng('29.4', 'kgf·cm', '2.883155'), agent: ok('29.4', 'N·m', '29.4'), override: ok('29.4', 'N·m', '29.4') }
];

describe('torque OK/NG judgement paths (characterization)', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;
  let kioskHeaders: Record<string, string>;
  let adminHeaders: Record<string, string>;
  let clientId: string;
  let operatorNfcTagUid: string;
  let profileId: string;
  let serialNumber: string;
  const templates = {} as Record<BoltKey, { id: string; boltId: string }>;

  const cleanup = resetAssemblyTorqueTables;

  beforeAll(async () => {
    app = await buildServer();
    // One-time fixture (sessions are created fresh per case x path below).
    await configureTestDueManagementAccessPassword();
    await cleanup();
    const master = new TorqueWrenchMasterService();
    const admin = await createTestUser('ADMIN');
    const client = await createTestClientDevice(`judge-paths-${randomUUID()}`);
    clientId = client.id;
    adminHeaders = { ...createAuthHeader(admin.token), 'content-type': 'application/json' };
    kioskHeaders = { 'x-client-key': client.apiKey, 'content-type': 'application/json' };

    const model = await master.createModel({
      manufacturer: 'TOHNICHI',
      modelNumber: `JUDGE-PATHS-${randomUUID()}`,
      torqueMinNm: 10,
      torqueMaxNm: 50,
      settingVerificationMode: 'BOLT_CONDITION_ONLY'
    });
    const group = await master.createCapabilityGroup({
      name: `JUDGE-PATHS-GROUP-${randomUUID()}`,
      nominalDiameter: 'M10',
      boltLengthMm: 35,
      material: 'SCM435',
      strengthClass: '10.9',
      modelIds: [model.id]
    });
    serialNumber = `JUDGE-PATHS-SERIAL-${randomUUID()}`;
    const profile = await master.createProfile({
      name: 'judgement paths fixture',
      managementNumber: `JUDGE-PATHS-${randomUUID()}`,
      modelId: model.id,
      serialNumber,
      storageLocation: 'TalkPlazaF1',
      calibrationExpiryDate: new Date('2099-01-01T00:00:00.000Z')
    });
    profileId = profile.id;
    const document = await prisma.assemblyProcedureDocument.create({
      data: {
        name: `judge-paths-${randomUUID()}`,
        imageRelativePath: '/test/judge-paths.png',
        status: 'PUBLISHED',
        publishedAt: new Date(),
        isActive: true
      }
    });
    const limits: Record<BoltKey, { lowerLimit: number; nominalTorque: number; upperLimit: number; unit: string }> = {
      B1: { lowerLimit: 28, nominalTorque: 30, upperLimit: 32, unit: 'N·m' },
      B2: { lowerLimit: 28, nominalTorque: 30, upperLimit: 32, unit: 'N·m' }, // flipped in DB below
      B3: { lowerLimit: 280, nominalTorque: 300, upperLimit: 320, unit: 'kgf·cm' }
    };
    for (const key of ['B1', 'B2', 'B3'] as BoltKey[]) {
      const template = await new AssemblyTemplateService().create({
        accessPassword: '2520',
        modelCode: `JUDGE-${key}-${randomUUID()}`,
        procedurePattern: 'standard',
        name: `judgement paths ${key}`,
        procedureDocumentId: document.id,
        traceabilityMode: 'REQUIRED',
        areas: [{
          sortOrder: 0,
          processNo: '1',
          areaCode: 'A',
          areaName: 'tightening',
          unitCode: 'U1',
          bolts: [{
            sortOrder: 0,
            markerNo: 1,
            xRatio: 0.2,
            yRatio: 0.2,
            boltSpec: 'M10x35 SCM435 10.9',
            nominalDiameter: 'M10',
            boltLengthMm: 35,
            material: 'SCM435',
            strengthClass: '10.9',
            capabilityGroupId: group.id,
            ...limits[key]
          }]
        }]
      });
      const boltId = template.areas[0]!.bolts[0]!.id;
      templates[key] = { id: template.id, boltId };
    }
    // Reversed limits cannot be created through the service; flip them before any session/confirmation exists.
    await prisma.assemblyTemplateBolt.update({
      where: { id: templates.B2.boltId },
      data: { lowerLimit: 32, upperLimit: 28 }
    });
    const operator = await createTestEmployee({ displayName: 'judgement paths operator' });
    operatorNfcTagUid = operator.nfcTagUid;
  });

  afterAll(async () => {
    await app.close();
  });

  const startSession = (bolt: BoltKey) =>
    new AssemblyWorkSessionService().start({
      templateId: templates[bolt].id,
      productNo: `JUDGE-${bolt}`,
      serialNo: `JUDGE-${bolt}-${randomUUID()}`,
      operatorNfcTagUid,
      requestId: randomUUID(),
      targetUnit: 'JUDGE-PATHS',
      clientDeviceId: clientId
    });

  const confirm = async (sessionId: string, bolt: BoltKey) => {
    const response = await app.inject({
      method: 'POST',
      url: `/api/assembly/work-sessions/${sessionId}/torque-wrench-confirmations`,
      headers: kioskHeaders,
      payload: { expectedTemplateBoltId: templates[bolt].boltId, torqueWrenchProfileId: profileId, physicalDisplayConfirmed: true }
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json().confirmation.id as string;
  };

  const sendManual = (sessionId: string, value: number, source: 'manual' | 'mock' = 'manual') =>
    app.inject({
      method: 'POST',
      url: `/api/assembly/work-sessions/${sessionId}/record-torque`,
      headers: kioskHeaders,
      payload: { value, source }
    });

  const sendAgent = (
    sessionId: string,
    bolt: BoltKey,
    confirmationId: string,
    value: number,
    unit: string,
    sourceEventKey = `evt-${randomUUID()}`
  ) =>
    app.inject({
      method: 'POST',
      url: `/api/assembly/work-sessions/${sessionId}/record-torque`,
      headers: kioskHeaders,
      payload: {
        sourceEventKey,
        expectedTemplateBoltId: templates[bolt].boltId,
        confirmationId,
        serialNumber,
        value,
        unit,
        rawPayload: { fixture: 'judgement-paths' }
      }
    });

  const sendOverride = (sessionId: string, confirmationId: string, value: number, unit: string) =>
    app.inject({
      method: 'POST',
      url: `/api/assembly/work-sessions/${sessionId}/record-torque-override`,
      headers: adminHeaders,
      payload: { confirmationId, value, unit, reason: 'judgement paths characterization' }
    });

  const run = async (path: PathName, c: Case) => {
    const session = await startSession(c.bolt);
    if (path === 'manual') await confirm(session.id, c.bolt);
    const response =
      path === 'manual'
        ? await sendManual(session.id, c.value)
        : path === 'agent'
          ? await sendAgent(session.id, c.bolt, await confirm(session.id, c.bolt), c.value, c.unit)
          : await sendOverride(session.id, await confirm(session.id, c.bolt), c.value, c.unit);
    expect(response.statusCode, response.body).toBe(200);
    const records = await prisma.assemblyTorqueRecord.findMany({
      where: { sessionId: session.id },
      orderBy: { attempt: 'asc' }
    });
    return { outcome: response.json().outcome as Record<string, unknown>, records };
  };

  const assertPath = async (path: PathName, c: Case, expected: Expected) => {
    const { outcome, records } = await run(path, c);
    expect(outcome.kind).toBe(expected.kind);
    expect(outcome.requiresAreaRestart).toBe(false);
    expect(records).toHaveLength(1);
    const row = records[0]!;
    expect(row.inputSource).toBe(path === 'agent' ? 'AGENT' : 'MANUAL');
    expect(row.value?.toString()).toBe(expected.value);
    expect(row.inputUnit).toBe(expected.inputUnit ?? null);
    expect(row.valueNm?.toString() ?? null).toBe(expected.valueNm ?? null);
    expect(row.judgement).toBe(expected.judgement);
    expect(row.accepted).toBe(expected.judgement === 'OK');
  };

  describe.each(CASES)('$name', (c) => {
    it('manual path', async () => {
      await assertPath('manual', c, c.manual!);
    });
    it('agent path', async () => {
      await assertPath('agent', c, c.agent!);
    });
    if (c.override) {
      it('override path', async () => {
        await assertPath('override', c, c.override!);
      });
    }
  });

  describe('manual input on a template that requires the physical wrench confirmation', () => {
    it('is refused until the current bolt is confirmed, and leaves no record', async () => {
      const session = await startSession('B1');
      const refused = await sendManual(session.id, 30);
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json().errorCode).toBe('CONFIRMATION_REQUIRED');
      expect(await prisma.assemblyTorqueRecord.count({ where: { sessionId: session.id } })).toBe(0);

      await confirm(session.id, 'B1');
      const accepted = await sendManual(session.id, 30);
      expect(accepted.statusCode, accepted.body).toBe(200);
      expect(accepted.json().outcome.kind).toBe('accepted_ok');
    });

    it('refuses an admin on the normal manual path too (admin exceptions go through record-torque-override)', async () => {
      const session = await startSession('B1');
      const refused = await app.inject({
        method: 'POST',
        url: `/api/assembly/work-sessions/${session.id}/record-torque`,
        headers: adminHeaders,
        payload: { value: 30, source: 'manual' }
      });
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json().errorCode).toBe('CONFIRMATION_REQUIRED');
      expect(await prisma.assemblyTorqueRecord.count({ where: { sessionId: session.id } })).toBe(0);
    });

    it('refuses mock input the same way', async () => {
      const session = await startSession('B1');
      const refused = await sendManual(session.id, 30, 'mock');
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json().errorCode).toBe('CONFIRMATION_REQUIRED');
    });

    it('accepts after the operating terminal confirms when the session has no terminal', async () => {
      const session = await new AssemblyWorkSessionService().start({
        templateId: templates.B1.id,
        productNo: 'JUDGE-B1',
        serialNo: `JUDGE-B1-NODEV-${randomUUID()}`,
        operatorNfcTagUid,
        requestId: randomUUID(),
        targetUnit: 'JUDGE-PATHS'
      });
      expect(session.clientDeviceId).toBeNull();
      expect((await sendManual(session.id, 30)).statusCode).toBe(409);
      await confirm(session.id, 'B1');
      const accepted = await sendManual(session.id, 30);
      expect(accepted.statusCode, accepted.body).toBe(200);
      expect(accepted.json().outcome.kind).toBe('accepted_ok');
    });
  });

  describe('three NG inputs above the upper limit in one session (B1, 33 N·m)', () => {
    it('manual: the 3rd NG requires an area restart', async () => {
      const session = await startSession('B1');
      await confirm(session.id, 'B1');
      const outcomes: Array<Record<string, unknown>> = [];
      for (let i = 0; i < 3; i += 1) {
        const response = await sendManual(session.id, 33);
        expect(response.statusCode, response.body).toBe(200);
        outcomes.push(response.json().outcome);
      }
      expect(outcomes.map((o) => o.kind)).toEqual(['recorded_ng', 'recorded_ng', 'recorded_ng']);
      expect(outcomes.map((o) => o.requiresAreaRestart)).toEqual([false, false, true]);
    });

    it('agent: the 3rd NG requires an area restart', async () => {
      const session = await startSession('B1');
      const confirmationId = await confirm(session.id, 'B1');
      const outcomes: Array<Record<string, unknown>> = [];
      for (let i = 0; i < 3; i += 1) {
        const response = await sendAgent(session.id, 'B1', confirmationId, 33, 'N·m');
        expect(response.statusCode, response.body).toBe(200);
        outcomes.push(response.json().outcome);
      }
      expect(outcomes.map((o) => o.kind)).toEqual(['recorded_ng', 'recorded_ng', 'recorded_ng']);
      expect(outcomes.map((o) => o.requiresAreaRestart)).toEqual([false, false, true]);
      // キオスクは応答を受け取らず作業データを読み直すので、読み直した記録にも同じ印が付く。
      const detail = await app.inject({ method: 'GET', url: `/api/assembly/work-sessions/${session.id}`, headers: kioskHeaders });
      expect(detail.statusCode, detail.body).toBe(200);
      const records = detail.json().session.torqueRecords as Array<{ requiresAreaRestart: boolean }>;
      expect(records.map((record) => record.requiresAreaRestart)).toEqual([false, false, true]);
    });

    it('agent: a resend of the 3rd NG still requires an area restart', async () => {
      const session = await startSession('B1');
      const confirmationId = await confirm(session.id, 'B1');
      const keys = ['evt-r1', 'evt-r2', 'evt-r3'].map((key) => `${key}-${randomUUID()}`);
      for (const key of keys) {
        const response = await sendAgent(session.id, 'B1', confirmationId, 33, 'N·m', key);
        expect(response.statusCode, response.body).toBe(200);
      }
      const resend = await sendAgent(session.id, 'B1', confirmationId, 33, 'N·m', keys[2]);
      expect(resend.statusCode, resend.body).toBe(200);
      expect(resend.json().outcome.kind).toBe('recorded_ng');
      expect(resend.json().outcome.requiresAreaRestart).toBe(true);
    });
  });
});
