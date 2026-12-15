import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { buildServer } from '../../app.js';
import { prisma } from '../../lib/prisma.js';
import { AssemblyTemplateService } from '../../services/assembly/assembly-template.service.js';
import { AssemblyWorkSessionService } from '../../services/assembly/assembly-work-session.service.js';
import { AssemblyTorqueTraceabilityService } from '../../services/torque-wrenches/assembly-torque-traceability.service.js';
import { TorqueTrainingService } from '../../services/torque-training/torque-training.service.js';
import { configureTestDueManagementAccessPassword } from '../../test/due-management-access-password.js';
import { createAuthHeader, createTestClientDevice, createTestEmployee, createTestUser } from './helpers.js';

process.env.DATABASE_URL ??= 'postgresql://postgres:postgres@localhost:5432/borrow_return';
process.env.JWT_ACCESS_SECRET ??= 'test-access-secret-1234567890';
process.env.JWT_REFRESH_SECRET ??= 'test-refresh-secret-1234567890';

async function resetTorqueTrainingTestData(): Promise<void> {
  await prisma.assemblyTorqueAgentEvent.deleteMany({});
  await prisma.assemblyTorqueRecord.deleteMany({});
  await prisma.assemblyTorqueWrenchConfirmation.deleteMany({});
  await prisma.assemblyWorkSessionOperatorAccess.deleteMany({});
  await prisma.assemblyWorkUnitInvalidation.deleteMany({});
  await prisma.assemblyWorkSessionApproval.deleteMany({});
  await prisma.assemblyAreaRestartLog.deleteMany({});
  await prisma.assemblyCheckRecord.deleteMany({});
  await prisma.assemblyWorkSession.deleteMany({});
  await prisma.assemblyLotSerial.deleteMany({});
  await prisma.assemblyLot.deleteMany({});
  await prisma.assemblyFormalIdentifierAssignment.deleteMany({});
  await prisma.assemblyWorkUnitComposition.deleteMany({});
  await prisma.assemblyWorkUnit.deleteMany({});
  await prisma.assemblyTemplateBolt.deleteMany({});
  await prisma.assemblyTemplateArea.deleteMany({});
  await prisma.assemblyTemplate.deleteMany({});
  await prisma.assemblyProcedureDocumentPage.deleteMany({});
  await prisma.assemblyProcedureDocument.deleteMany({});
  await prisma.torqueTrainingAttempt.deleteMany({});
  await prisma.torqueWrenchUsageLeaseHistory.deleteMany({});
  await prisma.torqueWrenchUsageLease.deleteMany({});
  await prisma.torqueTrainingWrenchPreparationRequest.deleteMany({});
  await prisma.torqueTrainingSettingsAuditLog.deleteMany({});
  await prisma.torqueTrainingWrenchConfirmation.deleteMany({});
  await prisma.torqueTrainingSession.deleteMany({});
  await prisma.torqueTrainingProgramWrench.deleteMany({});
  await prisma.torqueTrainingProgramVersion.deleteMany({});
  await prisma.torqueTrainingProgram.deleteMany({});
  await prisma.torqueWrenchSettingHistory.deleteMany({});
  await prisma.torqueWrenchCapabilityGroupModel.deleteMany({});
  await prisma.torqueWrenchProfile.deleteMany({});
  await prisma.inspectionRecord.deleteMany({});
  await prisma.measuringInstrument.deleteMany({});
  await prisma.torqueWrenchCapabilityGroup.deleteMany({});
  await prisma.torqueWrenchModel.deleteMany({});
  await prisma.clientDevice.deleteMany({});
  await prisma.employee.deleteMany({});
}

describe('torque training API concurrency boundary', () => {
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    app = await buildServer();
  });

  beforeEach(async () => {
    await configureTestDueManagementAccessPassword();
    await resetTorqueTrainingTestData();
  });

  afterAll(async () => {
    try {
      await resetTorqueTrainingTestData();
    } finally {
      await app.close();
    }
  });

  async function fixture() {
    const employee = await createTestEmployee({ nfcTagUid: `TRAINING_TAG_${randomUUID()}` });
    const client = await createTestClientDevice(`training-client-${randomUUID()}`);
    const model = await prisma.torqueWrenchModel.create({
      data: {
        manufacturer: 'TOHNICHI',
        manufacturerKey: 'TOHNICHI',
        modelNumber: 'CEM3-BTLA-TEST',
        modelNumberKey: 'CEM3-BTLA-TEST',
        torqueMinNm: 1,
        torqueMaxNm: 100,
        resolutionNm: 0.01,
        outputProfile: 'fixture-v1'
      }
    });
    const group = await prisma.torqueWrenchCapabilityGroup.create({
      data: {
        name: `TRAINING-GROUP-${randomUUID()}`,
        nominalDiameter: 'M6',
        boltLengthMm: 20,
        material: 'SCM435',
        strengthClass: '10.9'
      }
    });
    await prisma.torqueWrenchCapabilityGroupModel.create({ data: { capabilityGroupId: group.id, modelId: model.id } });
    const instrument = await prisma.measuringInstrument.create({
      data: {
        name: 'Training wrench',
        managementNumber: `TRAINING-MI-${randomUUID()}`,
        calibrationExpiryDate: new Date(Date.now() + 86_400_000),
        status: 'AVAILABLE'
      }
    });
    const profile = await prisma.torqueWrenchProfile.create({
      data: {
        measuringInstrumentId: instrument.id,
        modelId: model.id,
        serialNumber: '702902S',
        serialNumberKey: '702902S'
      }
    });
    await prisma.torqueWrenchSettingHistory.create({
      data: {
        torqueWrenchProfileId: profile.id,
        lowerLimit: 9,
        nominalTorque: 10,
        upperLimit: 11,
        unit: 'N-m',
        lowerLimitNm: 9,
        nominalTorqueNm: 10,
        upperLimitNm: 11,
        reason: 'training fixture'
      }
    });
    const program = await prisma.torqueTrainingProgram.create({
      data: {
        code: `TRAINING-${randomUUID()}`,
        currentVersion: 1,
        versions: {
          create: {
            version: 1,
            displayName: 'M6 training',
            nominalDiameter: 'M6',
            boltLengthMm: 20,
            material: 'SCM435',
            strengthClass: '10.9',
            capabilityGroupId: group.id,
            nominalTorque: 10,
            lowerLimit: 9,
            upperLimit: 11,
            unit: 'N-m',
            jigConditionCode: 'JIG-A',
            conditionFingerprint: 'fixture-fingerprint',
            attemptCount: 5,
            wrenches: { create: { torqueWrenchProfileId: profile.id } }
          }
        }
      },
      include: { versions: true }
    });
    return { employee, client, profile, program, version: program.versions[0]! };
  }

  it('keeps requestId strict and serializes six concurrent agent events to five accepted attempts', async () => {
    const { employee, client, profile, program, version } = await fixture();
    const headers = { 'x-client-key': client.apiKey, 'content-type': 'application/json' };
    const start = (requestId: string, selectedVersionId = version.id) => app.inject({
      method: 'POST',
      url: '/api/torque-training/sessions',
      headers,
      payload: { uid: employee.nfcTagUid, programVersionId: selectedVersionId, requestId }
    });
    const first = await start('training-request-1');
    expect(first.statusCode).toBe(201);
    const session = first.json().session;
    expect(session.program).toMatchObject({
      conditionFingerprint: version.conditionFingerprint,
      lowerLimit: '9',
      nominalTorque: '10',
      upperLimit: '11',
      torqueWrenchProfiles: [{ id: profile.id, serialNumber: profile.serialNumber }]
    });
    const retry = await start('training-request-1');
    expect(retry.statusCode).toBe(201);
    expect(retry.json().session.id).toBe(session.id);
    expect((await start('training-request-2')).statusCode).toBe(409);

    const nonCurrent = await prisma.torqueTrainingProgramVersion.create({
      data: {
        programId: program.id,
        version: 2,
        displayName: 'old revision',
        nominalDiameter: 'M6',
        boltLengthMm: 20,
        material: 'SCM435',
        strengthClass: '10.9',
        capabilityGroupId: version.capabilityGroupId,
        nominalTorque: 10,
        lowerLimit: 9,
        upperLimit: 11,
        unit: 'N-m',
        jigConditionCode: 'JIG-A',
        conditionFingerprint: 'fixture-fingerprint',
        attemptCount: 5
      }
    });
    await prisma.torqueTrainingSession.update({ where: { id: session.id }, data: { status: 'CANCELLED', cancelledAt: new Date(), activeEmployeeKey: null, activeClientKey: null } });
    expect((await start('training-request-old', nonCurrent.id)).statusCode).toBe(409);
    await prisma.torqueTrainingSession.update({ where: { id: session.id }, data: { status: 'IN_PROGRESS', cancelledAt: null, cancelReason: null, activeEmployeeKey: 'ACTIVE', activeClientKey: 'ACTIVE' } });

    const confirmationResponse = await app.inject({
      method: 'POST',
      url: `/api/torque-training/sessions/${session.id}/wrench-confirmations`,
      headers,
      payload: { uid: employee.nfcTagUid, torqueWrenchProfileId: profile.id }
    });
    expect(confirmationResponse.statusCode).toBe(201);
    const confirmationId = confirmationResponse.json().confirmation.id as string;
    const leaseResponse = await app.inject({
      method: 'POST',
      url: `/api/torque-wrenches/${profile.id}/usage-lease/acquire`,
      headers,
      payload: { sessionId: session.id, confirmationId, requestId: 'training-lease-1' }
    });
    expect(leaseResponse.statusCode).toBe(200);
    const lease = leaseResponse.json().lease as { leaseId: string; generation: number };
    const attempts = await Promise.all(Array.from({ length: 6 }, (_, index) => app.inject({
      method: 'POST',
      url: `/api/torque-training/sessions/${session.id}/attempts/from-agent`,
      headers,
      payload: {
        sourceEventKey: `training-event-${index}`,
        confirmationId,
        torqueWrenchProfileId: profile.id,
        serialNumber: profile.serialNumber,
        value: 10,
        unit: 'N-m',
        connectionLeaseId: lease.leaseId,
        connectionLeaseGeneration: lease.generation
      }
    })));
    expect(attempts.every((response) => [200, 409].includes(response.statusCode))).toBe(true);
    const conflicts = attempts.filter((response) => response.statusCode === 409);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].json().errorCode).toBe('TRAINING_SESSION_STATE_CONFLICT');
    expect(await prisma.torqueTrainingAttempt.count({ where: { sessionId: session.id, accepted: true } })).toBe(5);
    expect(await prisma.torqueTrainingAttempt.count({ where: { sessionId: session.id, attemptNo: { not: null } } })).toBe(5);
    expect((await prisma.torqueTrainingSession.findUniqueOrThrow({ where: { id: session.id } })).status).toBe('COMPLETED');
    const acceptedAttemptIndex = attempts.findIndex((response) => {
      const body = response.json();
      return response.statusCode === 200 && body.duplicate === false && body.attempt.accepted === true;
    });
    expect(acceptedAttemptIndex).toBeGreaterThanOrEqual(0);
    const replay = await app.inject({
      method: 'POST',
      url: `/api/torque-training/sessions/${session.id}/attempts/from-agent`,
      headers,
      payload: {
        sourceEventKey: `training-event-${acceptedAttemptIndex}`,
        confirmationId,
        torqueWrenchProfileId: profile.id,
        serialNumber: profile.serialNumber,
        value: 10,
        unit: 'N-m',
        connectionLeaseId: lease.leaseId,
        connectionLeaseGeneration: lease.generation
      }
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().duplicate).toBe(true);
    expect(await prisma.torqueWrenchUsageLeaseHistory.findFirst({ where: { torqueWrenchProfileId: profile.id, action: 'RELEASE', reason: 'TRAINING_COMPLETED' } })).toMatchObject({ adoptedConfirmationId: confirmationId });
    expect(await prisma.torqueWrenchUsageLease.findUniqueOrThrow({ where: { torqueWrenchProfileId: profile.id } })).toMatchObject({ releasedAt: expect.any(Date), generation: 1 });

    // Exercise the five-attempt guard independently of the completed-state guard.
    await prisma.torqueTrainingSession.update({ where: { id: session.id }, data: { status: 'IN_PROGRESS' } });
    const renewedLeaseResponse = await app.inject({
      method: 'POST',
      url: `/api/torque-wrenches/${profile.id}/usage-lease/acquire`,
      headers,
      payload: { sessionId: session.id, confirmationId, requestId: 'training-lease-attempt-limit' }
    });
    expect(renewedLeaseResponse.statusCode).toBe(200);
    const renewedLease = renewedLeaseResponse.json().lease as { leaseId: string; generation: number };
    const attemptsComplete = await app.inject({
      method: 'POST',
      url: `/api/torque-training/sessions/${session.id}/attempts/from-agent`,
      headers,
      payload: {
        sourceEventKey: 'training-attempt-limit',
        confirmationId,
        torqueWrenchProfileId: profile.id,
        serialNumber: profile.serialNumber,
        value: 10,
        unit: 'N-m',
        connectionLeaseId: renewedLease.leaseId,
        connectionLeaseGeneration: renewedLease.generation
      }
    });
    expect(attemptsComplete.statusCode).toBe(409);
    expect(attemptsComplete.json().errorCode).toBe('TRAINING_ATTEMPTS_COMPLETE');
    expect(await prisma.torqueTrainingAttempt.count({ where: { sessionId: session.id, accepted: true } })).toBe(5);
  });

  it('acknowledges legacy stale events and accepts new events with the profile ID', async () => {
    const { employee, client, profile, version } = await fixture();
    const headers = { 'x-client-key': client.apiKey, 'content-type': 'application/json' };
    const started = await app.inject({
      method: 'POST',
      url: '/api/torque-training/sessions',
      headers,
      payload: { uid: employee.nfcTagUid, programVersionId: version.id, requestId: 'legacy-agent-request' }
    });
    expect(started.statusCode).toBe(201);
    const sessionId = started.json().session.id as string;
    const confirmation = await app.inject({
      method: 'POST',
      url: `/api/torque-training/sessions/${sessionId}/wrench-confirmations`,
      headers,
      payload: { uid: employee.nfcTagUid, torqueWrenchProfileId: profile.id }
    });
    expect(confirmation.statusCode).toBe(201);
    const confirmationId = confirmation.json().confirmation.id as string;
    const lease = await app.inject({
      method: 'POST',
      url: `/api/torque-wrenches/${profile.id}/usage-lease/acquire`,
      headers,
      payload: { sessionId, confirmationId, requestId: 'legacy-agent-lease' }
    });
    expect(lease.statusCode).toBe(200);
    const leaseBody = lease.json().lease as { leaseId: string; generation: number };

    // This is the shape emitted by an older queued outbox row: the profile ID
    // is absent and the old lease token is no longer valid. It must be
    // persisted as an ignored audit row and acknowledged so the queue can
    // continue to the next event.
    const legacyResponse = await app.inject({
      method: 'POST',
      url: `/api/torque-training/sessions/${sessionId}/attempts/from-agent`,
      headers,
      payload: {
        sourceEventKey: 'legacy-agent-event',
        confirmationId,
        serialNumber: profile.serialNumber,
        value: 10,
        unit: 'N-m',
        connectionLeaseId: randomUUID(),
        connectionLeaseGeneration: leaseBody.generation
      }
    });
    expect(legacyResponse.statusCode).toBe(200);
    expect(legacyResponse.json()).toMatchObject({
      duplicate: false,
      attempt: { accepted: false, attemptNo: null, ignoredReason: 'LEASE_TOKEN_INVALID' }
    });
    await expect(prisma.torqueTrainingAttempt.findUniqueOrThrow({
      where: { sourceClientDeviceId_sourceEventKey: { sourceClientDeviceId: client.id, sourceEventKey: 'legacy-agent-event' } }
    })).resolves.toMatchObject({ torqueWrenchProfileId: profile.id, accepted: false, ignoredReason: 'LEASE_TOKEN_INVALID' });

    const currentResponse = await app.inject({
      method: 'POST',
      url: `/api/torque-training/sessions/${sessionId}/attempts/from-agent`,
      headers,
      payload: {
        sourceEventKey: 'current-agent-event',
        confirmationId,
        torqueWrenchProfileId: profile.id,
        serialNumber: profile.serialNumber,
        value: 10,
        unit: 'N-m',
        connectionLeaseId: leaseBody.leaseId,
        connectionLeaseGeneration: leaseBody.generation
      }
    });
    expect(currentResponse.statusCode).toBe(200);
    expect(currentResponse.json()).toMatchObject({
      duplicate: false,
      attempt: { accepted: true, attemptNo: 1, ignoredReason: null }
    });
    await expect(prisma.torqueTrainingAttempt.findUniqueOrThrow({
      where: { sourceClientDeviceId_sourceEventKey: { sourceClientDeviceId: client.id, sourceEventKey: 'current-agent-event' } }
    })).resolves.toMatchObject({ torqueWrenchProfileId: profile.id, accepted: true });
  });

  it('writes a release history row when an in-progress training session is cancelled', async () => {
    const { employee, client, profile, version } = await fixture();
    const headers = { 'x-client-key': client.apiKey, 'content-type': 'application/json' };
    const started = await app.inject({ method: 'POST', url: '/api/torque-training/sessions', headers, payload: { uid: employee.nfcTagUid, programVersionId: version.id, requestId: 'cancel-request' } });
    const sessionId = started.json().session.id as string;
    const confirmation = await app.inject({ method: 'POST', url: `/api/torque-training/sessions/${sessionId}/wrench-confirmations`, headers, payload: { uid: employee.nfcTagUid, torqueWrenchProfileId: profile.id } });
    const confirmationId = confirmation.json().confirmation.id as string;
    const lease = await app.inject({ method: 'POST', url: `/api/torque-wrenches/${profile.id}/usage-lease/acquire`, headers, payload: { sessionId, confirmationId, requestId: 'cancel-lease' } });
    expect(lease.statusCode).toBe(200);
    const cancelled = await app.inject({ method: 'POST', url: `/api/torque-training/sessions/${sessionId}/cancel`, headers, payload: { reason: 'operator left' } });
    expect(cancelled.statusCode).toBe(200);
    expect(await prisma.torqueWrenchUsageLeaseHistory.findFirst({ where: { torqueWrenchProfileId: profile.id, action: 'RELEASE', reason: 'TRAINING_CANCELLED' } })).not.toBeNull();
  });

  it('keeps the training lease connectAfter deadline stable across renewals', async () => {
    const { employee, client, profile, version } = await fixture();
    const headers = { 'x-client-key': client.apiKey, 'content-type': 'application/json' };
    const started = await app.inject({
      method: 'POST',
      url: '/api/torque-training/sessions',
      headers,
      payload: { uid: employee.nfcTagUid, programVersionId: version.id, requestId: 'renew-connect-after-request' }
    });
    expect(started.statusCode).toBe(201);
    const sessionId = started.json().session.id as string;
    const confirmation = await app.inject({
      method: 'POST',
      url: `/api/torque-training/sessions/${sessionId}/wrench-confirmations`,
      headers,
      payload: { uid: employee.nfcTagUid, torqueWrenchProfileId: profile.id }
    });
    expect(confirmation.statusCode).toBe(201);
    const confirmationId = confirmation.json().confirmation.id as string;
    const acquired = await app.inject({
      method: 'POST',
      url: `/api/torque-wrenches/${profile.id}/usage-lease/acquire`,
      headers,
      payload: { sessionId, confirmationId, requestId: 'renew-connect-after-lease' }
    });
    expect(acquired.statusCode).toBe(200);
    const acquiredLease = acquired.json().lease as { leaseId: string; generation: number; connectAfter: string; expiresAt: string };
    const before = await prisma.torqueWrenchUsageLease.findUniqueOrThrow({ where: { torqueWrenchProfileId: profile.id } });

    const renewed = await app.inject({
      method: 'POST',
      url: `/api/torque-wrenches/${profile.id}/usage-lease/renew`,
      headers,
      payload: { sessionId, leaseId: acquiredLease.leaseId, generation: acquiredLease.generation }
    });
    expect(renewed.statusCode).toBe(200);
    expect(renewed.json().lease).toMatchObject({
      leaseId: acquiredLease.leaseId,
      generation: acquiredLease.generation,
      connectAfter: acquiredLease.connectAfter
    });
    expect(new Date(renewed.json().lease.expiresAt).getTime()).toBeGreaterThan(new Date(acquiredLease.expiresAt).getTime());

    const after = await prisma.torqueWrenchUsageLease.findUniqueOrThrow({ where: { torqueWrenchProfileId: profile.id } });
    expect(after.connectAfter).toEqual(before.connectAfter);
    expect(after.expiresAt.getTime()).toBeGreaterThan(before.expiresAt.getTime());
  });

  it('keeps assembly and training owners exclusive, even when they share a client device', async () => {
    const { employee, client, profile, version } = await fixture();
    const headers = { 'x-client-key': client.apiKey, 'content-type': 'application/json' };

    const document = await prisma.assemblyProcedureDocument.create({
      data: {
        name: `training-lease-${randomUUID()}`,
        imageRelativePath: '/test/training-lease.png',
        status: 'PUBLISHED',
        publishedAt: new Date()
      }
    });
    const template = await new AssemblyTemplateService().create({
      accessPassword: '2520',
      modelCode: `TRAINING-LEASE-${randomUUID()}`,
      procedurePattern: 'standard',
      name: 'training lease assembly fixture',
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
          boltSpec: 'M6x20 SCM435 10.9',
          nominalDiameter: 'M6',
          boltLengthMm: 20,
          material: 'SCM435',
          strengthClass: '10.9',
          capabilityGroupId: version.capabilityGroupId,
          nominalTorque: 10,
          lowerLimit: 9,
          upperLimit: 11,
          unit: 'N-m'
        }]
      }]
    });
    const assemblySession = await new AssemblyWorkSessionService().start({
      templateId: template.id,
      productNo: `TRAINING-LEASE-${randomUUID()}`,
      serialNo: `TRAINING-LEASE-${randomUUID()}`,
      operatorNfcTagUid: employee.nfcTagUid,
      requestId: randomUUID(),
      targetUnit: 'TRAINING-LEASE',
      clientDeviceId: client.id,
      clientDeviceNameSnapshot: client.name
    });
    const assemblyConfirmation = await new AssemblyTorqueTraceabilityService().confirm({
      sessionId: assemblySession.id,
      clientDeviceId: client.id,
      clientDeviceName: client.name,
      expectedTemplateBoltId: template.areas[0]!.bolts[0]!.id,
      torqueWrenchProfileId: profile.id,
      physicalDisplayConfirmed: true
    });

    const trainingStart = await app.inject({
      method: 'POST',
      url: '/api/torque-training/sessions',
      headers,
      payload: { uid: employee.nfcTagUid, programVersionId: version.id, requestId: `lease-training-${randomUUID()}` }
    });
    expect(trainingStart.statusCode).toBe(201);
    const trainingSessionId = trainingStart.json().session.id as string;
    const trainingConfirmation = await app.inject({
      method: 'POST',
      url: `/api/torque-training/sessions/${trainingSessionId}/wrench-confirmations`,
      headers,
      payload: { uid: employee.nfcTagUid, torqueWrenchProfileId: profile.id }
    });
    expect(trainingConfirmation.statusCode).toBe(201);
    const trainingConfirmationId = trainingConfirmation.json().confirmation.id as string;

    const assemblyLeaseResponse = await app.inject({
      method: 'POST',
      url: `/api/torque-wrenches/${profile.id}/connection-lease/acquire`,
      headers,
      payload: { sessionId: assemblySession.id, confirmationId: assemblyConfirmation.id, requestId: `assembly-lease-${randomUUID()}` }
    });
    expect(assemblyLeaseResponse.statusCode).toBe(200);
    const assemblyLease = assemblyLeaseResponse.json().lease as { leaseId: string; generation: number };

    const trainingWhileAssembly = await app.inject({
      method: 'POST',
      url: `/api/torque-wrenches/${profile.id}/usage-lease/acquire`,
      headers,
      payload: { sessionId: trainingSessionId, confirmationId: trainingConfirmationId, requestId: `training-held-${randomUUID()}` }
    });
    expect(trainingWhileAssembly.statusCode).toBe(409);
    expect(trainingWhileAssembly.json().errorCode).toBe('TORQUE_WRENCH_LEASE_HELD');
    expect(trainingWhileAssembly.json().details.lease).toMatchObject({
      state: 'owned_by_other',
      owner: { ownerKind: 'ASSEMBLY', clientDeviceName: expect.any(String) }
    });
    expect(trainingWhileAssembly.json().details.lease).not.toHaveProperty('leaseId');
    expect(trainingWhileAssembly.json().details.lease).not.toHaveProperty('generation');
    expect(trainingWhileAssembly.json().details.lease.owner).not.toHaveProperty('clientDeviceId');
    expect(trainingWhileAssembly.json().details.lease.owner).not.toHaveProperty('sessionId');

    const releaseAssembly = await app.inject({
      method: 'POST',
      url: `/api/torque-wrenches/${profile.id}/connection-lease/release`,
      headers,
      payload: { sessionId: assemblySession.id, ...assemblyLease, reason: 'switch to training' }
    });
    expect(releaseAssembly.statusCode).toBe(200);

    const trainingLeaseResponse = await app.inject({
      method: 'POST',
      url: `/api/torque-wrenches/${profile.id}/usage-lease/acquire`,
      headers,
      payload: { sessionId: trainingSessionId, confirmationId: trainingConfirmationId, requestId: `training-lease-${randomUUID()}` }
    });
    expect(trainingLeaseResponse.statusCode).toBe(200);
    const trainingLease = trainingLeaseResponse.json().lease as { leaseId: string; generation: number };

    const assemblyWhileTraining = await app.inject({
      method: 'POST',
      url: `/api/torque-wrenches/${profile.id}/connection-lease/acquire`,
      headers,
      payload: { sessionId: assemblySession.id, confirmationId: assemblyConfirmation.id, requestId: `assembly-held-${randomUUID()}` }
    });
    expect(assemblyWhileTraining.statusCode).toBe(409);
    expect(assemblyWhileTraining.json().errorCode).toBe('TORQUE_WRENCH_LEASE_HELD');

    const assemblyView = await app.inject({
      method: 'GET',
      url: `/api/torque-wrenches/${profile.id}/connection-lease`,
      headers
    });
    expect(assemblyView.statusCode).toBe(200);
    expect(assemblyView.json().lease).toMatchObject({ state: 'owned_by_other' });
    expect(assemblyView.json().lease).not.toHaveProperty('leaseId');
    expect(assemblyView.json().lease).not.toHaveProperty('generation');

    const staleAssemblyRenew = await app.inject({
      method: 'POST',
      url: `/api/torque-wrenches/${profile.id}/connection-lease/renew`,
      headers,
      payload: { sessionId: assemblySession.id, ...assemblyLease }
    });
    expect(staleAssemblyRenew.statusCode).toBe(409);
    expect(staleAssemblyRenew.json().errorCode).toBe('TORQUE_WRENCH_LEASE_FENCED');

    const staleAssemblyRelease = await app.inject({
      method: 'POST',
      url: `/api/torque-wrenches/${profile.id}/connection-lease/release`,
      headers,
      payload: { sessionId: assemblySession.id, ...assemblyLease, reason: 'stale release' }
    });
    expect(staleAssemblyRelease.statusCode).toBe(200);
    expect(staleAssemblyRelease.json().result).toBe('stale_noop');
    expect(staleAssemblyRelease.json().lease).toMatchObject({ state: 'owned_by_other' });
    expect(staleAssemblyRelease.json().lease).not.toHaveProperty('leaseId');
    expect(staleAssemblyRelease.json().lease).not.toHaveProperty('generation');
    expect(await prisma.torqueWrenchUsageLease.count({ where: { torqueWrenchProfileId: profile.id } })).toBe(1);
    expect((await prisma.torqueWrenchUsageLease.findUniqueOrThrow({ where: { torqueWrenchProfileId: profile.id } })).leaseId).toBe(trainingLease.leaseId);
  });

  it('limits operator history to ten sessions per fingerprint without dropping another fingerprint', async () => {
    const { employee, client, version } = await fixture();
    const otherVersion = await prisma.torqueTrainingProgramVersion.create({
      data: {
        programId: version.programId,
        version: 2,
        displayName: 'M6 other jig',
        nominalDiameter: 'M6',
        boltLengthMm: 20,
        material: 'SCM435',
        strengthClass: '10.9',
        capabilityGroupId: version.capabilityGroupId,
        nominalTorque: 10,
        lowerLimit: 9,
        upperLimit: 11,
        unit: 'N-m',
        jigConditionCode: 'JIG-B',
        conditionFingerprint: 'other-fingerprint',
        attemptCount: 5
      }
    });
    const makeCompleted = async (index: number, programVersionId: string, fingerprint: string) => {
      const completedAt = new Date(Date.now() - index * 1_000);
      return prisma.torqueTrainingSession.create({
        data: {
          requestId: `history-${fingerprint}-${index}-${randomUUID()}`,
          programVersionId,
          employeeId: employee.id,
          employeeCodeSnapshot: employee.employeeCode,
          employeeNameSnapshot: employee.displayName,
          clientDeviceId: client.id,
          clientDeviceNameSnapshot: client.name,
          conditionFingerprint: fingerprint,
          status: 'COMPLETED',
          targetAttemptCount: 5,
          startedAt: new Date(completedAt.getTime() - 5_000),
          completedAt,
          attempts: {
            create: Array.from({ length: 5 }, (_, attemptNo) => ({
              attemptNo: attemptNo + 1,
              value: 10,
              inputUnit: 'N-m',
              valueNm: 10,
              nominalTorqueSnapshot: 10,
              lowerLimitSnapshot: 9,
              upperLimitSnapshot: 11,
              deviationNm: 0,
              deviationPercent: 0,
              absoluteDeviationPercent: 0,
              judgement: 'OK',
              accepted: true,
              torqueWrenchProfileId: null,
              sourceClientDeviceId: client.id,
              sourceEventKey: `history-${fingerprint}-${index}-${attemptNo}`
            }))
          }
        }
      });
    };
    await Promise.all(Array.from({ length: 11 }, (_, index) => makeCompleted(index, version.id, 'fixture-fingerprint')));
    await makeCompleted(0, otherVersion.id, 'other-fingerprint');

    const response = await app.inject({
      method: 'POST',
      url: '/api/torque-training/operator-context',
      headers: { 'x-client-key': client.apiKey, 'content-type': 'application/json' },
      payload: { uid: employee.nfcTagUid }
    });
    expect(response.statusCode).toBe(200);
    const metrics = response.json().metrics as Array<{ conditionFingerprint: string; sessions: unknown[] }>;
    expect(metrics.find((metric) => metric.conditionFingerprint === 'fixture-fingerprint')?.sessions).toHaveLength(10);
    expect(metrics.find((metric) => metric.conditionFingerprint === 'other-fingerprint')?.sessions).toHaveLength(1);
    expect(metrics.find((metric) => metric.conditionFingerprint === 'fixture-fingerprint')).toMatchObject({
      trainingName: version.displayName,
      targetBolt: version.nominalDiameter
    });
    expect(metrics.find((metric) => metric.conditionFingerprint === 'other-fingerprint')).toMatchObject({
      trainingName: 'M6 other jig',
      targetBolt: 'M6'
    });
  });

  it('summarizes every operator for the kiosk KPI band, recent ten and all time', async () => {
    const { employee, client, version } = await fixture();
    const otherEmployee = await createTestEmployee({ nfcTagUid: `TRAINING_TAG_${randomUUID()}` });
    const makeSession = async (input: {
      index: number;
      employeeId: string;
      employeeName: string;
      deviations: number[];
      status?: 'COMPLETED' | 'IN_PROGRESS';
      excluded?: boolean;
    }) => {
      const completedAt = new Date(Date.now() - input.index * 60_000);
      return prisma.torqueTrainingSession.create({
        data: {
          requestId: `team-${input.index}-${randomUUID()}`,
          programVersionId: version.id,
          employeeId: input.employeeId,
          employeeCodeSnapshot: 'code',
          employeeNameSnapshot: input.employeeName,
          clientDeviceId: client.id,
          clientDeviceNameSnapshot: client.name,
          conditionFingerprint: version.conditionFingerprint,
          status: input.status ?? 'COMPLETED',
          targetAttemptCount: 5,
          startedAt: new Date(completedAt.getTime() - 5_000),
          completedAt: input.status === 'IN_PROGRESS' ? null : completedAt,
          excludedAt: input.excluded ? completedAt : null,
          attempts: {
            create: input.deviations.map((deviation, attemptNo) => ({
              attemptNo: attemptNo + 1,
              value: 10 + deviation / 10,
              inputUnit: 'N-m',
              valueNm: 10 + deviation / 10,
              nominalTorqueSnapshot: 10,
              lowerLimitSnapshot: 9,
              upperLimitSnapshot: 11,
              deviationNm: deviation / 10,
              deviationPercent: deviation,
              absoluteDeviationPercent: Math.abs(deviation),
              judgement: deviation < -10 ? 'UNDER' as const : deviation > 10 ? 'OVER' as const : 'OK' as const,
              accepted: true,
              torqueWrenchProfileId: null,
              sourceClientDeviceId: client.id,
              sourceEventKey: `team-${input.index}-${attemptNo}-${randomUUID()}`
            }))
          }
        }
      });
    };
    // Ten newest sessions: all OK and slightly under-tightened.
    await Promise.all(Array.from({ length: 10 }, (_, index) => makeSession({
      index,
      employeeId: index % 2 === 0 ? employee.id : otherEmployee.id,
      employeeName: index % 2 === 0 ? '訓練 太郎' : '訓練 花子',
      deviations: [-2, -2, -2, -2, -2]
    })));
    // Two older sessions count only in the all-time figures.
    await makeSession({ index: 20, employeeId: employee.id, employeeName: '訓練 太郎', deviations: [20, 20, 20, 20, 20] });
    await makeSession({ index: 21, employeeId: employee.id, employeeName: '訓練 太郎', deviations: [20, 20, 20, 20, 20] });
    // Excluded and unfinished sessions never count.
    await makeSession({ index: 1, employeeId: employee.id, employeeName: '訓練 太郎', deviations: [50, 50, 50, 50, 50], excluded: true });
    await makeSession({ index: 0, employeeId: otherEmployee.id, employeeName: '訓練 花子', deviations: [50], status: 'IN_PROGRESS' });

    expect((await app.inject({ method: 'GET', url: '/api/torque-training/team-summary' })).statusCode).toBe(401);
    const response = await app.inject({
      method: 'GET',
      url: '/api/torque-training/team-summary',
      headers: { 'x-client-key': client.apiKey }
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.recent).toMatchObject({ sessionCount: 10, operatorCount: 2, attemptCount: 50, passRate: 1 });
    expect(body.recent.meanAbsoluteErrorPercent).toBeCloseTo(2, 8);
    expect(body.recent.meanDeviationPercent).toBeCloseTo(-2, 8);
    expect(body.allTime).toMatchObject({ sessionCount: 12, operatorCount: 2, attemptCount: 60 });
    expect(body.allTime.passRate).toBeCloseTo(50 / 60, 8);
    expect(body.allTime.meanAbsoluteErrorPercent).toBeCloseTo((50 * 2 + 10 * 20) / 60, 8);
    expect(body.allTime.meanDeviationPercent).toBeCloseTo((50 * -2 + 10 * 20) / 60, 8);
    expect(body.recentSessions).toHaveLength(10);
    expect(body.recentSessions[0]).toMatchObject({
      employeeName: '訓練 太郎',
      targetBolt: version.nominalDiameter,
      material: version.material,
      judgements: ['OK', 'OK', 'OK', 'OK', 'OK']
    });
  });

  it('locks concurrent revisions and enforces ADMIN authorization', async () => {
    const { profile, program, version } = await fixture();
    const viewer = await createTestUser('VIEWER');
    const admin = await createTestUser('ADMIN');
    const endpoint = '/api/admin/torque-training/programs';

    expect((await app.inject({ method: 'GET', url: endpoint })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: endpoint, headers: createAuthHeader(viewer.token) })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: endpoint, headers: createAuthHeader(admin.token) })).statusCode).toBe(200);

    const revision = {
      displayName: 'M6 revised',
      nominalDiameter: version.nominalDiameter,
      boltLengthMm: Number(version.boltLengthMm),
      material: version.material,
      strengthClass: version.strengthClass,
      capabilityGroupId: version.capabilityGroupId,
      nominalTorque: Number(version.nominalTorque),
      lowerLimit: Number(version.lowerLimit),
      upperLimit: Number(version.upperLimit),
      unit: version.unit,
      jigConditionCode: version.jigConditionCode,
      torqueWrenchProfileIds: [profile.id]
    };
    const responses = await Promise.all([
      app.inject({ method: 'POST', url: `/api/admin/torque-training/programs/${program.id}/revisions`, headers: { ...createAuthHeader(admin.token), 'content-type': 'application/json' }, payload: revision }),
      app.inject({ method: 'POST', url: `/api/admin/torque-training/programs/${program.id}/revisions`, headers: { ...createAuthHeader(admin.token), 'content-type': 'application/json' }, payload: revision })
    ]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([201, 201]);
    expect(await prisma.torqueTrainingProgram.findUniqueOrThrow({ where: { id: program.id }, select: { currentVersion: true } })).toMatchObject({ currentVersion: 3 });
    expect((await prisma.torqueTrainingProgramVersion.findMany({ where: { programId: program.id }, orderBy: { version: 'asc' }, select: { version: true, capabilityGroupId: true } })).map((row) => row.version)).toEqual([1, 2, 3]);
  });

  it('shares the operation password attempt limit across settings programs and assembly verification', async () => {
    await configureTestDueManagementAccessPassword();
    const client = await createTestClientDevice(`attempt-limit-${randomUUID()}`);
    const headers = { 'x-client-key': client.apiKey };
    for (let index = 0; index < 6; index += 1) {
      const response = await app.inject({
        method: 'POST',
        url: `/api/torque-training/settings/programs/${randomUUID()}/deactivate`,
        headers,
        payload: { accessPassword: '0000', reason: '設定確認' }
      });
      expect(response.statusCode).toBe(403);
    }
    for (let index = 0; index < 4; index += 1) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/kiosk/assembly/templates/verify-access-password',
        headers,
        payload: { password: '0000' }
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ success: false });
    }
    for (const request of [
      { url: `/api/torque-training/settings/programs/${randomUUID()}/deactivate`, payload: { accessPassword: '2520', reason: '設定確認' } },
      { url: '/api/kiosk/assembly/templates/verify-access-password', payload: { password: '2520' } }
    ]) {
      const response = await app.inject({ method: 'POST', headers, ...request });
      expect(response.statusCode).toBe(429);
      expect(response.json().errorCode).toBe('ACCESS_PASSWORD_RATE_LIMITED');
    }
  });

  it('protects kiosk settings with the shared PIN and records a successful change on the terminal', async () => {
    await configureTestDueManagementAccessPassword('2520');
    const { client, profile, version } = await fixture();
    const headers = { 'x-client-key': client.apiKey, 'content-type': 'application/json' };
    const kioskProgram = {
      code: `KIOSK-SETTINGS-${randomUUID()}`,
      displayName: 'キオスク設定テスト',
      nominalDiameter: version.nominalDiameter,
      boltLengthMm: Number(version.boltLengthMm),
      material: version.material,
      strengthClass: version.strengthClass,
      capabilityGroupId: version.capabilityGroupId,
      nominalTorque: Number(version.nominalTorque),
      lowerLimit: Number(version.lowerLimit),
      upperLimit: Number(version.upperLimit),
      unit: version.unit,
      jigConditionCode: version.jigConditionCode,
      torqueWrenchProfileIds: [profile.id]
    };

    const missingClient = await app.inject({
      method: 'POST',
      url: '/api/torque-training/settings/snapshot',
      payload: { accessPassword: '2520' }
    });
    expect(missingClient.statusCode).toBe(401);

    const invalidPinFormat = await app.inject({
      method: 'POST',
      url: '/api/torque-training/settings/snapshot',
      headers,
      payload: { accessPassword: '252' }
    });
    expect(invalidPinFormat.statusCode).toBe(400);

    const wrongSnapshot = await app.inject({
      method: 'POST',
      url: '/api/torque-training/settings/snapshot',
      headers,
      payload: { accessPassword: '0000' }
    });
    expect(wrongSnapshot.statusCode).toBe(403);
    expect(wrongSnapshot.json().errorCode).toBe('TORQUE_TRAINING_SETTINGS_ACCESS_DENIED');

    const programCountBefore = await prisma.torqueTrainingProgram.count();
    const wrongMutation = await app.inject({
      method: 'POST',
      url: '/api/torque-training/settings/programs',
      headers,
      payload: { accessPassword: '0000', program: kioskProgram }
    });
    expect(wrongMutation.statusCode).toBe(403);
    expect(await prisma.torqueTrainingProgram.count()).toBe(programCountBefore);
    expect(await prisma.torqueTrainingSettingsAuditLog.count({ where: { clientDeviceId: client.id } })).toBe(0);

    const snapshot = await app.inject({
      method: 'POST',
      url: '/api/torque-training/settings/snapshot',
      headers,
      payload: { accessPassword: '2520' }
    });
    expect(snapshot.statusCode).toBe(200);
    expect(snapshot.json().snapshot).toEqual(expect.objectContaining({
      programs: expect.any(Array),
      results: expect.any(Array),
      capabilityGroups: expect.any(Array),
      wrenchProfiles: expect.any(Array)
    }));

    const created = await app.inject({
      method: 'POST',
      url: '/api/torque-training/settings/programs',
      headers,
      payload: { accessPassword: '2520', program: kioskProgram }
    });
    expect(created.statusCode).toBe(201);
    const createdProgram = created.json().program as { id: string };
    expect(await prisma.torqueTrainingSettingsAuditLog.findMany({
      where: { clientDeviceId: client.id },
      select: { action: true, targetType: true, targetId: true, clientDeviceNameSnapshot: true }
    })).toEqual([{
      action: 'PROGRAM_CREATED',
      targetType: 'PROGRAM',
      targetId: createdProgram.id,
      clientDeviceNameSnapshot: client.name
    }]);

    const failedProgram = { ...kioskProgram, code: `KIOSK-ROLLBACK-${randomUUID()}`, capabilityGroupId: randomUUID() };
    const failed = await app.inject({
      method: 'POST',
      url: '/api/torque-training/settings/programs',
      headers,
      payload: { accessPassword: '2520', program: failedProgram }
    });
    expect(failed.statusCode).toBe(400);
    expect(await prisma.torqueTrainingProgram.findUnique({ where: { code: failedProgram.code } })).toBeNull();
    expect(await prisma.torqueTrainingSettingsAuditLog.count({ where: { clientDeviceId: client.id } })).toBe(1);

    // Force the audit insert itself to fail after the program write. The
    // mutation and terminal audit must share one transaction, so neither row
    // may survive a foreign-key failure in the audit append.
    const auditFailureCode = `KIOSK-AUDIT-ROLLBACK-${randomUUID()}`;
    const auditFailureInput = { ...kioskProgram, code: auditFailureCode };
    await expect(new TorqueTrainingService().createProgram(auditFailureInput, {
      clientDeviceId: randomUUID(),
      clientDeviceName: 'audit-failure-fixture'
    })).rejects.toThrow();
    expect(await prisma.torqueTrainingProgram.findUnique({ where: { code: auditFailureCode } })).toBeNull();

    // The legacy management-console contract remains available and still uses
    // ADMIN JWT independently of the kiosk PIN.
    const admin = await createTestUser('ADMIN');
    const adminRead = await app.inject({
      method: 'GET',
      url: '/api/admin/torque-training/programs',
      headers: createAuthHeader(admin.token)
    });
    expect(adminRead.statusCode).toBe(200);
  });

  it('preserves an existing ADMIN attribution when the kiosk excludes a session again', async () => {
    await configureTestDueManagementAccessPassword('2520');
    const { employee, client, version } = await fixture();
    const kioskHeaders = { 'x-client-key': client.apiKey, 'content-type': 'application/json' };
    const started = await app.inject({
      method: 'POST',
      url: '/api/torque-training/sessions',
      headers: kioskHeaders,
      payload: { uid: employee.nfcTagUid, programVersionId: version.id, requestId: `exclude-${randomUUID()}` }
    });
    expect(started.statusCode).toBe(201);
    const sessionId = started.json().session.id as string;
    const admin = await createTestUser('ADMIN');

    const adminExcluded = await app.inject({
      method: 'POST',
      url: `/api/admin/torque-training/sessions/${sessionId}/exclude`,
      headers: { ...createAuthHeader(admin.token), 'content-type': 'application/json' },
      payload: { reason: '管理者による除外' }
    });
    expect(adminExcluded.statusCode).toBe(200);
    const afterAdmin = await prisma.torqueTrainingSession.findUniqueOrThrow({
      where: { id: sessionId },
      select: { excludedByUserId: true, excludedByUsername: true }
    });
    expect(afterAdmin).toEqual({ excludedByUserId: admin.user.id, excludedByUsername: admin.user.username });

    const kioskExcluded = await app.inject({
      method: 'POST',
      url: `/api/torque-training/settings/sessions/${sessionId}/exclude`,
      headers: kioskHeaders,
      payload: { accessPassword: '2520', reason: 'キオスクから再除外' }
    });
    expect(kioskExcluded.statusCode).toBe(200);
    const afterKiosk = await prisma.torqueTrainingSession.findUniqueOrThrow({
      where: { id: sessionId },
      select: { excludedByUserId: true, excludedByUsername: true, exclusionReason: true }
    });
    expect(afterKiosk).toEqual({
      excludedByUserId: admin.user.id,
      excludedByUsername: admin.user.username,
      exclusionReason: 'キオスクから再除外'
    });
  });

  it('registers the server-derived wrench setting once and replays the same preparation', async () => {
    const { employee, client, profile, version } = await fixture();
    const headers = { 'x-client-key': client.apiKey, 'content-type': 'application/json' };
    const started = await app.inject({
      method: 'POST',
      url: '/api/torque-training/sessions',
      headers,
      payload: { uid: employee.nfcTagUid, programVersionId: version.id, requestId: `training-session-${randomUUID()}` }
    });
    expect(started.statusCode).toBe(201);
    const sessionId = started.json().session.id as string;
    const requestId = `training-preparation-${randomUUID()}`;
    const payload = {
      uid: employee.nfcTagUid,
      torqueWrenchProfileId: profile.id,
      requestId,
      physicalSettingConfirmed: true,
      // Unknown values must not be accepted as the source of truth.
      lowerLimit: 999,
      nominalTorque: 999,
      upperLimit: 999
    };

    const first = await app.inject({
      method: 'POST',
      url: `/api/torque-training/sessions/${sessionId}/wrench-preparations`,
      headers,
      payload
    });
    expect(first.statusCode).toBe(201);
    expect(first.json().preparation).toMatchObject({
      requestId,
      confirmationId: expect.any(String),
      torqueWrenchProfileId: profile.id,
      target: { lowerLimit: '9', nominalTorque: '10', upperLimit: '11', unit: 'N·m' },
      duplicate: false
    });
    expect(first.json().preparation).not.toHaveProperty('id');

    const replay = await app.inject({
      method: 'POST',
      url: `/api/torque-training/sessions/${sessionId}/wrench-preparations`,
      headers,
      payload
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().preparation).toMatchObject({
      requestId,
      confirmationId: first.json().preparation.confirmationId,
      settingHistoryId: first.json().preparation.settingHistoryId,
      duplicate: true
    });
    expect(await prisma.torqueWrenchSettingHistory.count({ where: { torqueWrenchProfileId: profile.id } })).toBe(2);
    expect(await prisma.torqueTrainingWrenchConfirmation.count({ where: { sessionId } })).toBe(1);
    expect(await prisma.torqueTrainingWrenchPreparationRequest.count({ where: { requestId } })).toBe(1);
    await expect(prisma.torqueWrenchUsageLease.findUniqueOrThrow({ where: { torqueWrenchProfileId: profile.id } })).resolves.toMatchObject({
      ownerKind: 'TRAINING',
      ownerTrainingSessionId: sessionId,
      ownerClientDeviceId: client.id,
      adoptedConfirmationId: first.json().preparation.confirmationId,
      releasedAt: null
    });
  });

  it('serializes a preparation and agent attempt on the same training session', async () => {
    const { employee, client, profile, version } = await fixture();
    const headers = { 'x-client-key': client.apiKey, 'content-type': 'application/json' };
    const started = await app.inject({
      method: 'POST',
      url: '/api/torque-training/sessions',
      headers,
      payload: {
        uid: employee.nfcTagUid,
        programVersionId: version.id,
        requestId: `training-session-lock-order-${randomUUID()}`
      }
    });
    expect(started.statusCode).toBe(201);
    const sessionId = started.json().session.id as string;
    const initialPreparation = await app.inject({
      method: 'POST',
      url: `/api/torque-training/sessions/${sessionId}/wrench-preparations`,
      headers,
      payload: {
        uid: employee.nfcTagUid,
        torqueWrenchProfileId: profile.id,
        requestId: `training-preparation-lock-order-initial-${randomUUID()}`,
        physicalSettingConfirmed: true
      }
    });
    expect(initialPreparation.statusCode).toBe(201);
    const initialConfirmationId = initialPreparation.json().preparation.confirmationId as string;
    const lease = await prisma.torqueWrenchUsageLease.findUniqueOrThrow({
      where: { torqueWrenchProfileId: profile.id }
    });

    const competingPreparation = app.inject({
      method: 'POST',
      url: `/api/torque-training/sessions/${sessionId}/wrench-preparations`,
      headers,
      payload: {
        uid: employee.nfcTagUid,
        torqueWrenchProfileId: profile.id,
        requestId: `training-preparation-lock-order-race-${randomUUID()}`,
        physicalSettingConfirmed: true
      }
    });
    const attempt = app.inject({
      method: 'POST',
      url: `/api/torque-training/sessions/${sessionId}/attempts/from-agent`,
      headers,
      payload: {
        sourceEventKey: `training-lock-order-attempt-${randomUUID()}`,
        confirmationId: initialConfirmationId,
        torqueWrenchProfileId: profile.id,
        serialNumber: profile.serialNumber,
        value: 10,
        unit: 'N-m',
        connectionLeaseId: lease.leaseId,
        connectionLeaseGeneration: lease.generation
      }
    });
    const [preparationResponse, attemptResponse] = await Promise.all([competingPreparation, attempt]);
    expect(preparationResponse.statusCode).toBe(201);
    expect(attemptResponse.statusCode).toBe(200);
    expect(attemptResponse.json().attempt).toEqual(expect.objectContaining({ accepted: expect.any(Boolean) }));
    expect(await prisma.torqueTrainingWrenchPreparationRequest.count({})).toBe(2);
    expect(await prisma.torqueTrainingWrenchConfirmation.count({ where: { sessionId } })).toBe(2);
  });

  it('requires explicit physical setting confirmation before preparation', async () => {
    const { employee, client, profile, version } = await fixture();
    const headers = { 'x-client-key': client.apiKey, 'content-type': 'application/json' };
    const started = await app.inject({
      method: 'POST',
      url: '/api/torque-training/sessions',
      headers,
      payload: {
        uid: employee.nfcTagUid,
        programVersionId: version.id,
        requestId: `training-session-physical-confirm-${randomUUID()}`
      }
    });
    expect(started.statusCode).toBe(201);
    const sessionId = started.json().session.id as string;
    const preparationUrl = `/api/torque-training/sessions/${sessionId}/wrench-preparations`;
    const basePayload = {
      uid: employee.nfcTagUid,
      torqueWrenchProfileId: profile.id
    };

    const rejectedFalse = await app.inject({
      method: 'POST',
      url: preparationUrl,
      headers,
      payload: {
        ...basePayload,
        requestId: `training-preparation-physical-false-${randomUUID()}`,
        physicalSettingConfirmed: false
      }
    });
    expect(rejectedFalse.statusCode).toBe(400);

    const rejectedOmitted = await app.inject({
      method: 'POST',
      url: preparationUrl,
      headers,
      payload: {
        ...basePayload,
        requestId: `training-preparation-physical-omitted-${randomUUID()}`
      }
    });
    expect(rejectedOmitted.statusCode).toBe(400);
    expect(await prisma.torqueWrenchSettingHistory.count({
      where: { torqueWrenchProfileId: profile.id }
    })).toBe(1);
    expect(await prisma.torqueTrainingWrenchConfirmation.count({ where: { sessionId } })).toBe(0);
    expect(await prisma.torqueTrainingWrenchPreparationRequest.count({})).toBe(0);
  });

  it('rejects an unavailable wrench without leaving preparation writes behind', async () => {
    const { employee, client, profile, version } = await fixture();
    const headers = { 'x-client-key': client.apiKey, 'content-type': 'application/json' };
    const started = await app.inject({
      method: 'POST',
      url: '/api/torque-training/sessions',
      headers,
      payload: { uid: employee.nfcTagUid, programVersionId: version.id, requestId: `training-session-${randomUUID()}` }
    });
    expect(started.statusCode).toBe(201);
    const sessionId = started.json().session.id as string;

    await prisma.measuringInstrument.update({
      where: { id: profile.measuringInstrumentId },
      data: { status: 'MAINTENANCE' }
    });
    const requestId = `training-preparation-unavailable-${randomUUID()}`;
    const response = await app.inject({
      method: 'POST',
      url: `/api/torque-training/sessions/${sessionId}/wrench-preparations`,
      headers,
      payload: {
        uid: employee.nfcTagUid,
        torqueWrenchProfileId: profile.id,
        requestId,
        physicalSettingConfirmed: true
      }
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().errorCode).toBe('INSTRUMENT_STATUS_NOT_ELIGIBLE');
    expect(await prisma.torqueWrenchSettingHistory.count({ where: { torqueWrenchProfileId: profile.id } })).toBe(1);
    expect(await prisma.torqueTrainingWrenchConfirmation.count({ where: { sessionId } })).toBe(0);
    expect(await prisma.torqueTrainingWrenchPreparationRequest.count({ where: { requestId } })).toBe(0);
  });

  it('rolls back preparation when another active owner holds the wrench lease', async () => {
    const { employee, client, profile, version } = await fixture();
    const otherEmployee = await createTestEmployee({ nfcTagUid: `TRAINING_OWNER_TAG_${randomUUID()}` });
    const otherClient = await createTestClientDevice(`training-owner-client-${randomUUID()}`);
    const startSession = (uid: string, clientApiKey: string, requestId: string) => app.inject({
      method: 'POST',
      url: '/api/torque-training/sessions',
      headers: { 'x-client-key': clientApiKey, 'content-type': 'application/json' },
      payload: { uid, programVersionId: version.id, requestId }
    });

    const started = await startSession(employee.nfcTagUid, client.apiKey, `training-session-${randomUUID()}`);
    const ownerStarted = await startSession(otherEmployee.nfcTagUid, otherClient.apiKey, `training-owner-session-${randomUUID()}`);
    expect(started.statusCode).toBe(201);
    expect(ownerStarted.statusCode).toBe(201);
    const sessionId = started.json().session.id as string;
    const ownerSessionId = ownerStarted.json().session.id as string;
    const ownerHeaders = { 'x-client-key': otherClient.apiKey, 'content-type': 'application/json' };
    const ownerConfirmation = await app.inject({
      method: 'POST',
      url: `/api/torque-training/sessions/${ownerSessionId}/wrench-confirmations`,
      headers: ownerHeaders,
      payload: { uid: otherEmployee.nfcTagUid, torqueWrenchProfileId: profile.id }
    });
    expect(ownerConfirmation.statusCode).toBe(201);
    const ownerConfirmationId = ownerConfirmation.json().confirmation.id as string;
    const ownerLease = await app.inject({
      method: 'POST',
      url: `/api/torque-wrenches/${profile.id}/usage-lease/acquire`,
      headers: ownerHeaders,
      payload: { sessionId: ownerSessionId, confirmationId: ownerConfirmationId, requestId: `training-owner-lease-${randomUUID()}` }
    });
    expect(ownerLease.statusCode).toBe(200);

    const requestId = `training-preparation-held-${randomUUID()}`;
    const response = await app.inject({
      method: 'POST',
      url: `/api/torque-training/sessions/${sessionId}/wrench-preparations`,
      headers: { 'x-client-key': client.apiKey, 'content-type': 'application/json' },
      payload: {
        uid: employee.nfcTagUid,
        torqueWrenchProfileId: profile.id,
        requestId,
        physicalSettingConfirmed: true
      }
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().errorCode).toBe('TORQUE_WRENCH_LEASE_HELD');
    expect(await prisma.torqueWrenchSettingHistory.count({ where: { torqueWrenchProfileId: profile.id } })).toBe(1);
    expect(await prisma.torqueTrainingWrenchConfirmation.count({})).toBe(1);
    expect(await prisma.torqueTrainingWrenchPreparationRequest.count({})).toBe(0);
    await expect(prisma.torqueWrenchUsageLease.findUniqueOrThrow({ where: { torqueWrenchProfileId: profile.id } })).resolves.toMatchObject({
      ownerKind: 'TRAINING',
      ownerTrainingSessionId: ownerSessionId,
      ownerClientDeviceId: otherClient.id,
      adoptedConfirmationId: ownerConfirmationId,
      releasedAt: null
    });
  });

  it('rejects a mismatched employee or client before writing preparation records', async () => {
    const { employee, client, profile, version } = await fixture();
    const started = await app.inject({
      method: 'POST',
      url: '/api/torque-training/sessions',
      headers: { 'x-client-key': client.apiKey, 'content-type': 'application/json' },
      payload: { uid: employee.nfcTagUid, programVersionId: version.id, requestId: `training-session-${randomUUID()}` }
    });
    expect(started.statusCode).toBe(201);
    const sessionId = started.json().session.id as string;
    const alternateEmployee = await createTestEmployee({ nfcTagUid: `TRAINING_OTHER_TAG_${randomUUID()}` });
    const alternateClient = await createTestClientDevice(`training-other-client-${randomUUID()}`);

    const employeeMismatch = await app.inject({
      method: 'POST',
      url: `/api/torque-training/sessions/${sessionId}/wrench-preparations`,
      headers: { 'x-client-key': client.apiKey, 'content-type': 'application/json' },
      payload: {
        uid: alternateEmployee.nfcTagUid,
        torqueWrenchProfileId: profile.id,
        requestId: `training-preparation-other-employee-${randomUUID()}`,
        physicalSettingConfirmed: true
      }
    });
    expect(employeeMismatch.statusCode).toBe(403);

    const clientMismatchRequestId = `training-preparation-other-client-${randomUUID()}`;
    const clientMismatch = await app.inject({
      method: 'POST',
      url: `/api/torque-training/sessions/${sessionId}/wrench-preparations`,
      headers: { 'x-client-key': alternateClient.apiKey, 'content-type': 'application/json' },
      payload: {
        uid: employee.nfcTagUid,
        torqueWrenchProfileId: profile.id,
        requestId: clientMismatchRequestId,
        physicalSettingConfirmed: true
      }
    });
    expect(clientMismatch.statusCode).toBe(404);

    expect(await prisma.torqueWrenchSettingHistory.count({ where: { torqueWrenchProfileId: profile.id } })).toBe(1);
    expect(await prisma.torqueTrainingWrenchConfirmation.count({ where: { sessionId } })).toBe(0);
    expect(await prisma.torqueTrainingWrenchPreparationRequest.count({})).toBe(0);
  });
});
