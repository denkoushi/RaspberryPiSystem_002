import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SelfInspectionPaperImportService } from '../self-inspection-paper-import.service.js';
import { SelfInspectionPaperQrCodec } from '../self-inspection-paper-qr-codec.js';
import { SelfInspectionPaperReportIssueService } from '../self-inspection-paper-report-issue.service.js';
import { buildSelfInspectionPaperReportPagePlans } from '../self-inspection-paper-report-planner.js';
import { updateSelfInspectionEntry } from '../self-inspection/use-cases/operator-entry.js';

const { tx, prisma } = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    selfInspectionItemInvalidation: { findUnique: vi.fn() },
    selfInspectionSession: { findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    selfInspectionLotEntry: {
      findUnique: vi.fn(), findFirst: vi.fn(), findUniqueOrThrow: vi.fn(),
      create: vi.fn(), update: vi.fn(), updateMany: vi.fn()
    },
    selfInspectionMeasurementValue: { create: vi.fn(), update: vi.fn(), createMany: vi.fn(), deleteMany: vi.fn() },
    selfInspectionInspectorEntry: { findUnique: vi.fn() },
    selfInspectionMeasurementActorAuthentication: { findUnique: vi.fn() },
    selfInspectionRegistrationPolicyConfig: { findUnique: vi.fn() },
    selfInspectionMeasurementOperation: { create: vi.fn() },
    selfInspectionPaperOcrReview: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    selfInspectionPaperReport: { update: vi.fn(), updateMany: vi.fn(), create: vi.fn(), findUniqueOrThrow: vi.fn() },
    selfInspectionPaperReportPage: { count: vi.fn(), createMany: vi.fn() }
  };
  return {
    tx,
    prisma: {
      $transaction: vi.fn(async (run: (db: typeof tx) => unknown) => run(tx)),
      selfInspectionPaperReport: { findUnique: vi.fn() },
      partMeasurementTemplate: { findFirst: vi.fn() },
      productionScheduleOrderSupplement: { findFirst: vi.fn() }
    }
  };
});

vi.mock('../../../lib/prisma.js', () => ({ prisma }));
vi.mock('../../production-schedule/verify-production-schedule-row.js', () => ({
  verifyProductionScheduleRowOrThrow: vi.fn().mockResolvedValue({})
}));

describe('SelfInspectionPaperQrCodec', () => {
  it('encodes a short versioned payload and rejects a bad check', () => {
    const codec = new SelfInspectionPaperQrCodec();
    const encoded = codec.encode('a7k4m2q9');

    expect(encoded).toMatch(/^SIP1:A7K4M2Q9:[A-F0-9]{2}$/);
    expect(codec.decode(encoded)).toMatchObject({
      ok: true,
      payload: { pageCode: 'A7K4M2Q9' }
    });
    const badCheck = encoded.endsWith('0') ? `${encoded.slice(0, -1)}1` : `${encoded.slice(0, -1)}0`;
    expect(codec.decode(badCheck)).toMatchObject({ ok: false });
  });
});

describe('buildSelfInspectionPaperReportPagePlans', () => {
  it('splits by five entry columns and fourteen measurement points', () => {
    const template = {
      selfInspectionMode: 'FULL' as const,
      selfInspectionFixedCount: null,
      selfInspectionSampleSize: null,
      visualTemplate: { drawingImageRelativePath: '/api/storage/part-measurement-drawings/a.png' },
      items: Array.from({ length: 15 }, (_, index) => ({
        id: `item-${index}`,
        sortOrder: index,
        displayMarker: String(index + 1),
        markerXRatio: new Prisma.Decimal('0.1'),
        markerYRatio: new Prisma.Decimal('0.2'),
        lowerLimit: new Prisma.Decimal('1.0'),
        upperLimit: new Prisma.Decimal('2.0')
      }))
    };

    const pages = buildSelfInspectionPaperReportPagePlans(template, 6);

    expect(pages).toEqual([
      {
        pageNumber: 2,
        entryIndexFrom: 0,
        entryIndexTo: 4,
        markerNoFrom: 1,
        markerNoTo: 14
      },
      {
        pageNumber: 3,
        entryIndexFrom: 0,
        entryIndexTo: 4,
        markerNoFrom: 15,
        markerNoTo: 15
      },
      {
        pageNumber: 4,
        entryIndexFrom: 5,
        entryIndexTo: 5,
        markerNoFrom: 1,
        markerNoTo: 14
      },
      {
        pageNumber: 5,
        entryIndexFrom: 5,
        entryIndexTo: 5,
        markerNoFrom: 15,
        markerNoTo: 15
      }
    ]);
  });
});

const template = {
  id: 'template-1',
  fhincd: 'PART-1',
  resourceCd: 'R1',
  processGroup: 'CUTTING',
  version: 1,
  selfInspectionMode: 'FULL',
  selfInspectionFixedCount: null,
  selfInspectionSampleSize: null,
  visualTemplate: { drawingImageRelativePath: '/drawing.png' },
  items: [{
    id: 'item-1',
    sortOrder: 0,
    displayMarker: '1',
    markerXRatio: new Prisma.Decimal('0.1'),
    markerYRatio: new Prisma.Decimal('0.2'),
    valueKind: 'NUMERIC',
    lowerLimit: new Prisma.Decimal('1'),
    upperLimit: new Prisma.Decimal('2'),
    allowNegative: false,
    decimalPlaces: 1
  }]
};

const session = { id: 'session-1', templateId: template.id, template, plannedQuantity: 6, expectedEntryCount: 6 };
const issueInput = {
  templateId: template.id, productNo: 'PO-1', scheduleRowId: 'row-1', fseiban: 'FS-1',
  fhincd: template.fhincd, fhinmei: '品名', resourceCd: template.resourceCd
};

describe('SelfInspectionPaperReportIssueService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prisma.partMeasurementTemplate.findFirst.mockResolvedValue(template);
    prisma.productionScheduleOrderSupplement.findFirst.mockResolvedValue({ plannedQuantity: 6 });
    tx.selfInspectionItemInvalidation.findUnique.mockResolvedValue(null);
    tx.selfInspectionPaperReport.create.mockResolvedValue({ id: 'report-1' });
  });

  it.each(['SUPERSEDED', 'CANCELLED'])('rejects printing a %s report for an active session', async (status) => {
    prisma.selfInspectionPaperReport.findUnique.mockResolvedValueOnce({ status, session });

    await expect(new SelfInspectionPaperReportIssueService().getPrintReport('report-1'))
      .rejects.toMatchObject({ statusCode: 409 });
  });

  it('returns a valid report for printing', async () => {
    const report = { status: 'ISSUED', session };
    prisma.selfInspectionPaperReport.findUnique.mockResolvedValueOnce(report);

    await expect(new SelfInspectionPaperReportIssueService().getPrintReport('report-1')).resolves.toBe(report);
  });

  it('initializes both workflow fields when issuing a report for a new session', async () => {
    tx.selfInspectionSession.upsert.mockImplementationOnce(async ({ create }) => ({ ...session, ...create }));

    await new SelfInspectionPaperReportIssueService().issue(issueInput);

    expect(tx.selfInspectionSession.upsert.mock.calls[0]?.[0].create).toMatchObject({
      decisionWorkflow: 'INSPECTOR_FINAL_JUDGEMENT',
      recordApprovalWorkflowStartedAt: expect.any(Date)
    });
  });

  it.each([
    { decisionWorkflow: 'LEGACY_RECORD_APPROVAL', recordApprovalWorkflowStartedAt: new Date('2026-01-01') },
    { decisionWorkflow: null, recordApprovalWorkflowStartedAt: null }
  ])('leaves the workflow of an existing session unchanged on reissue (%j)', async (workflow) => {
    tx.selfInspectionSession.upsert.mockResolvedValueOnce({ ...session, ...workflow });

    await new SelfInspectionPaperReportIssueService().issue(issueInput);

    expect(tx.selfInspectionSession.upsert.mock.calls[0]?.[0].update).toEqual({});
    expect(tx.selfInspectionSession.update).not.toHaveBeenCalled();
  });
});

function confirmedValue(entryIndex: number) {
  return { entryIndex, templateItemId: 'item-1', value: '1.5', overwriteExisting: true };
}

function expectNoImportWrites() {
  for (const write of [
    tx.selfInspectionLotEntry.create, tx.selfInspectionLotEntry.update,
    tx.selfInspectionMeasurementValue.create, tx.selfInspectionMeasurementValue.update,
    tx.selfInspectionSession.updateMany, tx.selfInspectionPaperOcrReview.update, tx.selfInspectionPaperReport.update
  ]) {
    expect(write).not.toHaveBeenCalled();
  }
}

describe('SelfInspectionPaperImportService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tx.$queryRaw.mockResolvedValue([{ id: session.id }]);
    tx.selfInspectionSession.findUnique.mockResolvedValue(session);
    tx.selfInspectionSession.updateMany.mockResolvedValue({ count: 1 });
    tx.selfInspectionLotEntry.findUnique.mockResolvedValue(null);
    tx.selfInspectionInspectorEntry.findUnique.mockResolvedValue(null);
    tx.selfInspectionPaperOcrReview.findUnique.mockResolvedValue({
      id: 'review-1',
      reportId: 'report-1',
      status: 'OCR_REVIEW',
      report: { status: 'OCR_REVIEW', sessionId: session.id },
      page: { entryIndexFrom: 0, entryIndexTo: 4 }
    });
    tx.selfInspectionPaperReportPage.count.mockResolvedValue(2);
    tx.selfInspectionPaperOcrReview.findMany.mockResolvedValue([{ pageId: 'page-1' }]);
  });

  it('clears the old pending review when paper import corrects the value within tolerance', async () => {
    const existingValue = {
      id: 'value-1', templateItemId: 'item-1', value: new Prisma.Decimal('2.5'),
      reviewStatus: 'PENDING', outOfToleranceAcknowledgedAt: new Date()
    };
    tx.selfInspectionLotEntry.findUnique.mockResolvedValue({
      id: 'entry-1', updatedAt: new Date(), values: [existingValue]
    });
    tx.selfInspectionMeasurementValue.update.mockImplementationOnce(async ({ data }) =>
      Object.assign(existingValue, data)
    );

    await new SelfInspectionPaperImportService().confirmReview('review-1', { values: [confirmedValue(0)] });

    expect(existingValue).toMatchObject({
      value: new Prisma.Decimal('1.5'), reviewStatus: 'NOT_REQUIRED',
      finalReviewStatus: null, outOfToleranceAcknowledgedAt: null
    });
  });

  it('rejects a valid session entry index from another page before writing', async () => {
    await expect(new SelfInspectionPaperImportService().confirmReview('review-1', {
      values: [confirmedValue(0), confirmedValue(5)]
    })).rejects.toMatchObject({ statusCode: 400 });

    expectNoImportWrites();
  });

  it('rejects the entire review before writing when one entry is locked by an inspector', async () => {
    tx.selfInspectionInspectorEntry.findUnique.mockImplementation(async ({ where }) =>
      where.sessionId_entryIndex.entryIndex === 1 ? { id: 'inspector-entry-1' } : null
    );

    await expect(new SelfInspectionPaperImportService().confirmReview('review-1', {
      values: [confirmedValue(0), confirmedValue(1)]
    })).rejects.toMatchObject({
      statusCode: 409,
      code: 'SELF_INSPECTION_OPERATOR_ENTRY_LOCKED_BY_INSPECTOR'
    });

    expectNoImportWrites();
  });

  it.each(['create', 'update'] as const)('rejects an operator save with the pre-import timestamp after a value %s', async (write) => {
    const oldTimestamp = new Date('2026-01-01');
    const entry = {
      id: 'entry-1',
      entryIndex: 0,
      entrySlotKind: 'FIXED',
      persistenceStatus: 'CONFIRMED',
      createdAt: oldTimestamp,
      updatedAt: oldTimestamp,
      instrumentUsages: [],
      values: write === 'create' ? [] : [{
        id: 'value-1', templateItemId: 'item-1', value: new Prisma.Decimal('1.2')
      }]
    };
    tx.selfInspectionLotEntry.findUnique.mockResolvedValue(entry);
    tx.selfInspectionLotEntry.findFirst.mockResolvedValue(entry);
    tx.selfInspectionLotEntry.findUniqueOrThrow.mockResolvedValue(entry);
    tx.selfInspectionLotEntry.update.mockImplementation(async ({ data }) => Object.assign(entry, data));
    tx.selfInspectionLotEntry.updateMany.mockResolvedValue({ count: 1 });
    tx.selfInspectionRegistrationPolicyConfig.findUnique.mockResolvedValue(null);
    tx.selfInspectionMeasurementActorAuthentication.findUnique.mockResolvedValue({
      id: 'auth-1', sessionId: session.id, mode: 'OPERATOR', employeeId: 'employee-1',
      employee: { status: 'ACTIVE' }
    });

    await new SelfInspectionPaperImportService().confirmReview('review-1', { values: [confirmedValue(0)] });
    expect(tx.selfInspectionMeasurementValue[write]).toHaveBeenCalledOnce();

    await expect(updateSelfInspectionEntry(session.id, entry.id, {
      ifUnmodifiedSince: oldTimestamp.toISOString(),
      measurementActorAuthenticationId: 'auth-1',
      values: [{ templateItemId: 'item-1', value: '1.3' }]
    })).rejects.toMatchObject({ statusCode: 409, message: '他端末で更新されています。再読み込みしてください。' });
    expect(tx.selfInspectionLotEntry.updateMany).not.toHaveBeenCalled();
  });
});
