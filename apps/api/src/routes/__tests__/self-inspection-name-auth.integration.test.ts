import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { buildServer } from '../../app.js';
import { prisma } from '../../lib/prisma.js';
import { updateSelfInspectionRegistrationPolicy } from '../../services/part-measurement/self-inspection-registration-policy.service.js';
import { saveInspectorEntry, saveInspectorJudgements } from '../../services/part-measurement/self-inspection/inspector-entry.js';
import { createMeasurementActorAuthentication } from '../../services/part-measurement/self-inspection/measurement-actor-authentication.js';
import { buildRecordApprovalReadiness, recordApprovalSessionInclude } from '../../services/part-measurement/self-inspection/serialization.js';
import { createSelfInspectionEntry } from '../../services/part-measurement/self-inspection/use-cases/operator-entry.js';
import { completeSelfInspectionSession } from '../../services/part-measurement/self-inspection/use-cases/session-completion.js';
import { createTestClientDevice, createTestEmployee } from './helpers.js';

process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:5432/borrow_return';
process.env.JWT_ACCESS_SECRET ??= 'test-access-secret-1234567890';
process.env.JWT_REFRESH_SECRET ??= 'test-refresh-secret-1234567890';

async function cleanSelfInspectionTables() {
  await prisma.selfInspectionMeasurementValueRevision.deleteMany({});
  await prisma.selfInspectionMeasurementOperation.deleteMany({});
  await prisma.selfInspectionMeasurementActorAuthentication.deleteMany({});
  await prisma.selfInspectionInspectorMeasurementValue.deleteMany({});
  await prisma.selfInspectionInspectorEntry.deleteMany({});
  await prisma.selfInspectionMeasurementValue.deleteMany({});
  await prisma.selfInspectionLotEntryInstrumentUsage.deleteMany({});
  await prisma.selfInspectionLotEntry.deleteMany({});
  await prisma.selfInspectionRecordApproval.deleteMany({});
  await prisma.selfInspectionSession.deleteMany({});
  await prisma.partMeasurementTemplate.deleteMany({});
}

async function createSession(clientDeviceId: string, count = 1) {
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const template = await prisma.partMeasurementTemplate.create({
    data: {
      fhincd: `NAME-${suffix}`,
      processGroup: 'CUTTING',
      resourceCd: `NAME-${suffix}`.slice(0, 30),
      name: `name auth ${suffix}`,
      selfInspectionMode: 'FIXED_COUNT',
      selfInspectionFixedCount: count,
      items: {
        create: [{
          sortOrder: 0,
          datumSurface: 'A',
          measurementPoint: 'P1',
          measurementLabel: '寸法1',
          displayMarker: '1',
          markerXRatio: '0.2',
          markerYRatio: '0.4',
          nominalValue: '10',
          lowerLimit: '9.8',
          upperLimit: '10.2',
          allowNegative: false,
          decimalPlaces: 2
        }]
      }
    },
    include: { items: true }
  });
  const session = await prisma.selfInspectionSession.create({
    data: {
      sessionBusinessKey: `name-auth:${suffix}`,
      templateId: template.id,
      productNo: `PN-${suffix}`,
      processGroup: 'CUTTING',
      resourceCd: template.resourceCd,
      fhincd: template.fhincd,
      fhinmei: '名前確認テスト品',
      plannedQuantity: count,
      expectedEntryCount: count,
      startedAt: new Date(),
      clientDeviceId
    }
  });
  return { session, templateItem: template.items[0]! };
}

describe('self-inspection name authentication for tablets', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    app = await buildServer();
    await app.ready();
  });

  beforeEach(async () => {
    await cleanSelfInspectionTables();
    // 測定器タグ必須でも、名前確認を許可した端末だけは測定器を求めない。
    await updateSelfInspectionRegistrationPolicy({ requireMeasuringInstrumentTag: true });
  });

  afterEach(async () => {
    await updateSelfInspectionRegistrationPolicy({ requireMeasuringInstrumentTag: false });
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  function nameAuthenticate(sessionId: string, clientKey: string | null, employeeId: string) {
    return app.inject({
      method: 'POST',
      url: `/api/part-measurement/self-inspection/sessions/${sessionId}/measurement-actor-name-authentications`,
      headers: clientKey ? { 'x-client-key': clientKey } : {},
      payload: { employeeId }
    });
  }

  it('saves and completes from a device with name authentication enabled', async () => {
    const tablet = await createTestClientDevice();
    await prisma.clientDevice.update({ where: { id: tablet.id }, data: { selfInspectionNameAuthEnabled: true } });
    const employee = await createTestEmployee({ displayName: 'タブレット測定者' });
    const { session, templateItem } = await createSession(tablet.id);

    const auth = await nameAuthenticate(session.id, tablet.apiKey, employee.id);
    expect(auth.statusCode).toBe(200);
    const authenticationId = auth.json().authentication.id as string;

    const saved = await app.inject({
      method: 'POST',
      url: `/api/part-measurement/self-inspection/sessions/${session.id}/entries`,
      headers: { 'x-client-key': tablet.apiKey },
      payload: {
        entryIndex: 0,
        measurementActorAuthenticationId: authenticationId,
        values: [{ templateItemId: templateItem.id, value: '10.00' }]
      }
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().entry.createdByEmployeeId).toBe(employee.id);

    const completed = await app.inject({
      method: 'POST',
      url: `/api/part-measurement/self-inspection/sessions/${session.id}/complete`,
      headers: { 'x-client-key': tablet.apiKey }
    });
    expect(completed.statusCode).toBe(200);
    expect(completed.json().session.completedAt).toBeTruthy();

    const record = await prisma.selfInspectionMeasurementActorAuthentication.findUniqueOrThrow({ where: { id: authenticationId } });
    expect(record.employeeNfcTagUidSnapshot).toBeNull();
  });

  it('completes a session started on a kiosk and continued on a name-auth tablet', async () => {
    const kiosk = await createTestClientDevice();
    const tablet = await createTestClientDevice();
    await prisma.clientDevice.update({ where: { id: tablet.id }, data: { selfInspectionNameAuthEnabled: true } });
    const employee = await createTestEmployee({ displayName: '引き継ぎ測定者' });
    const { session, templateItem } = await createSession(kiosk.id);

    const auth = await nameAuthenticate(session.id, tablet.apiKey, employee.id);
    expect(auth.statusCode).toBe(200);
    const saved = await app.inject({
      method: 'POST',
      url: `/api/part-measurement/self-inspection/sessions/${session.id}/entries`,
      headers: { 'x-client-key': tablet.apiKey },
      payload: {
        entryIndex: 0,
        measurementActorAuthenticationId: auth.json().authentication.id as string,
        values: [{ templateItemId: templateItem.id, value: '10.00' }]
      }
    });
    expect(saved.statusCode).toBe(200);
    const completed = await app.inject({
      method: 'POST',
      url: `/api/part-measurement/self-inspection/sessions/${session.id}/complete`,
      headers: { 'x-client-key': tablet.apiKey }
    });
    expect(completed.statusCode).toBe(200);
  });

  async function prepareMeasurements(count = 1) {
    const { id: clientDeviceId } = await createTestClientDevice();
    await prisma.clientDevice.update({ where: { id: clientDeviceId }, data: { selfInspectionNameAuthEnabled: true } });
    const { session, templateItem } = await createSession(clientDeviceId, count);
    const operator = await createTestEmployee();
    const inspector = await createTestEmployee();
    const templateItemId = templateItem.id;
    async function authenticate(measurementMode: 'operator' | 'inspector', byName: boolean, employee: typeof operator) {
      const auth = await createMeasurementActorAuthentication(prisma, session.id, {
        clientDeviceId, measurementMode,
        ...(byName ? { employeeId: employee.id } : { employeeTagUid: employee.nfcTagUid! })
      });
      return { clientDeviceId, measurementActorAuthenticationId: auth.id };
    }
    async function measure(entryIndex: number, byName: boolean, pending = false) {
      return createSelfInspectionEntry(session.id, {
        entryIndex, ...await authenticate('operator', byName, operator),
        values: [{ templateItemId, value: pending ? '11' : '10', outOfToleranceAcknowledged: pending }]
      });
    }
    async function inspect(byName: boolean, judgeByName?: boolean, samePerson = false) {
      await prisma.selfInspectionSession.update({
        where: { id: session.id },
        data: {
          decisionWorkflow: 'INSPECTOR_FINAL_JUDGEMENT',
          recordApprovalRequiredAt: new Date(), inspectorRemeasurementRequiredAt: new Date()
        }
      });
      const entry = await saveInspectorEntry(session.id, {
        entryIndex: 0, ...await authenticate('inspector', byName, inspector),
        values: [{ templateItemId, value: '10' }]
      });
      if (judgeByName === undefined) return;
      const judge = samePerson ? inspector : await createTestEmployee();
      await saveInspectorJudgements(session.id, entry.id, {
        ...await authenticate('inspector', judgeByName, judge),
        judgements: [{ templateItemId, inspectorMeasurementValueId: entry.values[0]!.id, judgementStatus: 'FINAL_OK' }]
      });
    }
    async function complete() {
      await updateSelfInspectionRegistrationPolicy({ requireMeasuringInstrumentTag: true });
      return completeSelfInspectionSession(session.id);
    }
    async function readiness() {
      const record = await prisma.selfInspectionSession.findUniqueOrThrow({
        where: { id: session.id }, include: recordApprovalSessionInclude
      });
      return buildRecordApprovalReadiness(record, { requireMeasuringInstrumentTag: true });
    }
    return { measure, inspect, complete, readiness };
  }

  it('作業者が社員証なら検査員が名前でも作業者の点検を求める', async () => {
    const { measure, inspect, complete } = await prepareMeasurements();
    await updateSelfInspectionRegistrationPolicy({ requireMeasuringInstrumentTag: false });
    await measure(0, false);
    await inspect(true);
    await expect(complete()).rejects.toThrow('入力件 1 の計測機器の使用前点検が未登録のため完了できません');
  });

  it('作業者と検査員がともに名前で確定したら完了できる', async () => {
    const { measure, inspect, complete } = await prepareMeasurements();
    await measure(0, true);
    await inspect(true);
    expect((await complete()).completedAt).toBeTruthy();
  });

  it('件0が名前でも社員証で確定した件1の点検を求める', async () => {
    const { measure, complete } = await prepareMeasurements(2);
    await measure(0, true);
    await updateSelfInspectionRegistrationPolicy({ requireMeasuringInstrumentTag: false });
    await measure(1, false);
    await expect(complete()).rejects.toThrow('入力件 2 の計測機器の使用前点検が未登録のため完了できません');
  });

  it('名前で確定後に社員証で確定し直した件は点検を求める', async () => {
    const { measure, complete, readiness } = await prepareMeasurements();
    await measure(0, true);
    await updateSelfInspectionRegistrationPolicy({ requireMeasuringInstrumentTag: false });
    await measure(0, false);
    await expect(complete()).rejects.toThrow('入力件 1 の計測機器の使用前点検が未登録のため完了できません');
    expect((await readiness()).incompleteRegistrationEntryCount).toBe(1);
  });

  it.each([false, true])('名前で測定後に社員証で最終判定しても免除する（同一人物=%s）', async (samePerson) => {
    const { measure, inspect, complete } = await prepareMeasurements();
    await measure(0, true, true);
    await inspect(true, false, samePerson);
    expect((await complete()).completedAt).toBeTruthy();
  });

  it.each([false, true])('社員証で測定後に名前で最終判定しても点検を求める（同一人物=%s）', async (samePerson) => {
    const { measure, inspect, complete, readiness } = await prepareMeasurements();
    await measure(0, true, true);
    await updateSelfInspectionRegistrationPolicy({ requireMeasuringInstrumentTag: false });
    await inspect(false, true, samePerson);
    await expect(complete()).rejects.toThrow('検査員入力件 1 の計測機器の使用前点検が未登録のため完了できません');
    expect((await readiness()).inspectorIncompleteRegistrationEntryCount).toBe(1);
  });

  it('rejects name authentication from kiosks, disabled devices and unknown keys', async () => {
    const kiosk = await createTestClientDevice();
    const disabledTablet = await createTestClientDevice();
    const employee = await createTestEmployee({ displayName: 'キオスク測定者' });
    const { session, templateItem } = await createSession(kiosk.id);

    expect((await nameAuthenticate(session.id, kiosk.apiKey, employee.id)).statusCode).toBe(403);
    expect((await nameAuthenticate(session.id, disabledTablet.apiKey, employee.id)).statusCode).toBe(403);
    expect((await nameAuthenticate(session.id, null, employee.id)).statusCode).toBeGreaterThanOrEqual(400);
    expect(await prisma.selfInspectionMeasurementActorAuthentication.count()).toBe(0);

    // キオスクは今までどおり NFC で確かめ、測定器タグ必須の設定も変わらない。
    const nfc = await app.inject({
      method: 'POST',
      url: `/api/part-measurement/self-inspection/sessions/${session.id}/measurement-actor-authentications`,
      headers: { 'x-client-key': kiosk.apiKey },
      payload: { employeeTagUid: employee.nfcTagUid, measurementMode: 'operator' }
    });
    expect(nfc.statusCode).toBe(200);
    const kioskSave = await app.inject({
      method: 'POST',
      url: `/api/part-measurement/self-inspection/sessions/${session.id}/entries`,
      headers: { 'x-client-key': kiosk.apiKey },
      payload: {
        entryIndex: 0,
        measurementActorAuthenticationId: nfc.json().authentication.id as string,
        values: [{ templateItemId: templateItem.id, value: '10.00' }]
      }
    });
    expect(kioskSave.statusCode).toBe(400);
    expect(kioskSave.json().message).toContain('計測機器の使用前点検');
  });
});
