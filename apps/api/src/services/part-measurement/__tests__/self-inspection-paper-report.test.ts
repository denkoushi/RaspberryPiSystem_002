import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { normalizeTemplateItemValueKind } from '../part-measurement-template.service.js';
import { SelfInspectionPaperImportService } from '../self-inspection-paper-import.service.js';
import { SelfInspectionPaperQrCodec } from '../self-inspection-paper-qr-codec.js';
import { SelfInspectionPaperReportIssueService } from '../self-inspection-paper-report-issue.service.js';
import {
  buildSelfInspectionPaperReportPagePlans,
  listSelfInspectionPaperPageItemIds
} from '../self-inspection-paper-report-planner.js';
import { updateSelfInspectionEntry } from '../self-inspection/use-cases/operator-entry.js';

const { tx, prisma } = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    selfInspectionItemInvalidation: { findUnique: vi.fn() },
    csvDashboardRow: { findUnique: vi.fn() },
    selfInspectionSession: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    productionScheduleOrderSupplement: { findFirst: vi.fn() },
    selfInspectionLotEntry: {
      findUnique: vi.fn(), findFirst: vi.fn(), findUniqueOrThrow: vi.fn(),
      create: vi.fn(), update: vi.fn(), updateMany: vi.fn()
    },
    selfInspectionMeasurementValueRevision: { createMany: vi.fn() },
    selfInspectionMeasurementValue: { create: vi.fn(), update: vi.fn(), createMany: vi.fn(), deleteMany: vi.fn() },
    selfInspectionInspectorEntry: { findUnique: vi.fn() },
    selfInspectionMeasurementActorAuthentication: { findUnique: vi.fn() },
    selfInspectionRegistrationPolicyConfig: { findUnique: vi.fn() },
    selfInspectionMeasurementOperation: { create: vi.fn() },
    selfInspectionPaperOcrReview: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    selfInspectionPaperReport: { update: vi.fn(), updateMany: vi.fn(), create: vi.fn(), findUniqueOrThrow: vi.fn() },
    selfInspectionPaperReportPage: { count: vi.fn(), createMany: vi.fn() }
  };
  return {
    tx,
    prisma: {
      $transaction: vi.fn(async (run: (db: typeof tx) => unknown) => run(tx)),
      selfInspectionPaperReport: { findUnique: vi.fn() },
      csvDashboardRow: { findFirst: vi.fn() },
      employee: { findFirst: vi.fn() },
      measuringInstrumentTag: { findUnique: vi.fn() },
      partMeasurementTemplate: { findFirst: vi.fn() },
      productionScheduleOrderSupplement: { findFirst: vi.fn() }
    }
  };
});

vi.mock('../../../lib/prisma.js', () => ({ prisma }));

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

describe('normalizeTemplateItemValueKind', () => {
  const pipeThread = {
    sortOrder: 0, datumSurface: '—', measurementLabel: 'ネジ穴深さ', measurementPoint: 'ネジ穴深さ 管用',
    valueKind: 'judgement' as const
  };
  const specification = { nominalValue: 10, lowerLimit: 9.95, upperLimit: 10.05 };

  it.each(['穴径', '内径'])('allows %s judgement with or without a specification', (measurementLabel) => {
    const gauge = { ...pipeThread, measurementLabel, measurementPoint: measurementLabel };
    expect(normalizeTemplateItemValueKind(gauge)).toBe('JUDGEMENT');
    expect(normalizeTemplateItemValueKind({ ...gauge, ...specification })).toBe('JUDGEMENT');
    expect(normalizeTemplateItemValueKind({ ...gauge, ...specification, valueKind: 'numeric' })).toBe('NUMERIC');
  });

  it('preserves the pipe-thread restrictions and rejects other judgement labels', () => {
    expect(normalizeTemplateItemValueKind(pipeThread)).toBe('JUDGEMENT');
    for (const item of [
      { ...pipeThread, ...specification },
      { ...pipeThread, depthMode: 'through' as const },
      { ...pipeThread, measurementPoint: 'ネジ穴深さ M8' },
      { ...pipeThread, measurementLabel: '外径', measurementPoint: '外径' }
    ]) {
      expect(() => normalizeTemplateItemValueKind(item)).toThrow(expect.objectContaining({ statusCode: 400 }));
    }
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
        valueKind: 'NUMERIC' as const,
        lowerLimit: new Prisma.Decimal('1.0'),
        upperLimit: new Prisma.Decimal('2.0')
      }))
    };

    const pages = buildSelfInspectionPaperReportPagePlans(template, 6);

    for (const page of pages) {
      const ids = [...listSelfInspectionPaperPageItemIds(template.items, page.pageNumber)];
      expect(ids.length).toBe((page.markerNoTo ?? 0) - (page.markerNoFrom ?? 0) + 1);
      expect(ids).toContain(`item-${(page.markerNoFrom ?? 0) - 1}`);
      expect(ids).toContain(`item-${(page.markerNoTo ?? 0) - 1}`);
    }
    expect([...listSelfInspectionPaperPageItemIds(template.items, 3)]).toEqual(['item-14']);
    expect(listSelfInspectionPaperPageItemIds(template.items, 4)).toEqual(
      new Set(template.items.slice(0, 14).map((item) => item.id))
    );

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

const judgementItem = {
  ...template.items[0], valueKind: 'JUDGEMENT', lowerLimit: null, upperLimit: null
} as const;

it('requires coordinates for judgement and still requires numeric limits', () => {
  const plan = (item: Parameters<typeof buildSelfInspectionPaperReportPagePlans>[0]['items'][number]) =>
    buildSelfInspectionPaperReportPagePlans({ ...template, selfInspectionMode: 'FULL', items: [item] }, 1);
  expect(plan(judgementItem)).toHaveLength(1);
  expect(() => plan({ ...judgementItem, markerYRatio: null })).toThrow(expect.objectContaining({ statusCode: 409 }));
  expect(() => plan({ ...judgementItem, valueKind: 'NUMERIC' })).toThrow(expect.objectContaining({ statusCode: 409 }));
});

const session = { id: 'session-1', templateId: template.id, template, plannedQuantity: 6, expectedEntryCount: 6 };
const issueInput = {
  templateId: template.id, productNo: 'PO-1', scheduleRowId: 'row-1', fseiban: 'FS-1',
  fhincd: template.fhincd, fhinmei: '品名', resourceCd: template.resourceCd
};

describe('SelfInspectionPaperReportIssueService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prisma.csvDashboardRow.findFirst.mockResolvedValue({ rowData: {
      ProductNo: issueInput.productNo, FSEIBAN: issueInput.fseiban, FHINCD: issueInput.fhincd, FSIGENCD: 'R1'
    } });
    prisma.partMeasurementTemplate.findFirst.mockResolvedValue(template);
    tx.productionScheduleOrderSupplement.findFirst.mockResolvedValue({ plannedQuantity: 6 });
    tx.selfInspectionSession.findUnique.mockResolvedValue(null);
    tx.selfInspectionSession.create.mockImplementation(async ({ data }) => ({ ...session, ...data }));
    tx.selfInspectionItemInvalidation.findUnique.mockResolvedValue(null);
    tx.selfInspectionPaperReport.create.mockResolvedValue({ id: 'report-1' });
  });

  it.each(['SUPERSEDED', 'CANCELLED'])('rejects printing a %s report for an active session', async (status) => {
    prisma.selfInspectionPaperReport.findUnique.mockResolvedValueOnce({ status, session });

    await expect(new SelfInspectionPaperReportIssueService().getPrintReport('report-1'))
      .rejects.toMatchObject({ statusCode: 409 });
  });

  it('issues a paper report with numeric and judgement points', async () => {
    prisma.partMeasurementTemplate.findFirst.mockResolvedValue({
      ...template,
      items: [
        ...template.items,
        { ...judgementItem, id: 'pipe', sortOrder: 1, displayMarker: '2', measurementLabel: 'ネジ穴深さ' },
        { ...judgementItem, id: 'gauge', sortOrder: 2, displayMarker: '3', measurementLabel: '穴径' }
      ]
    });

    await new SelfInspectionPaperReportIssueService().issue(issueInput);
    expect(tx.selfInspectionPaperReportPage.createMany.mock.calls[0]?.[0].data)
      .toEqual(expect.arrayContaining([expect.objectContaining({ markerNoFrom: 1, markerNoTo: 3 })]));
  });

  it('returns a valid report for printing', async () => {
    const report = { status: 'ISSUED', session };
    prisma.selfInspectionPaperReport.findUnique.mockResolvedValueOnce(report);

    await expect(new SelfInspectionPaperReportIssueService().getPrintReport('report-1')).resolves.toBe(report);
  });

  it('initializes both workflow fields when issuing a report for a new session', async () => {
    await new SelfInspectionPaperReportIssueService().issue(issueInput);

    expect(tx.selfInspectionSession.create.mock.calls[0]?.[0].data).toMatchObject({
      decisionWorkflow: 'INSPECTOR_FINAL_JUDGEMENT',
      recordApprovalWorkflowStartedAt: expect.any(Date)
    });
  });

  it.each([
    { decisionWorkflow: 'LEGACY_RECORD_APPROVAL', recordApprovalWorkflowStartedAt: new Date('2026-01-01') },
    { decisionWorkflow: null, recordApprovalWorkflowStartedAt: null }
  ])('leaves the workflow of an existing session unchanged on reissue (%j)', async (workflow) => {
    tx.selfInspectionSession.findUnique.mockResolvedValue({ ...session, ...workflow });

    await new SelfInspectionPaperReportIssueService().issue(issueInput);

    expect(tx.selfInspectionSession.create).not.toHaveBeenCalled();
    expect(tx.selfInspectionSession.update).not.toHaveBeenCalled();
  });

  it('issues a single inspection slot for an order of 2001', async () => {
    prisma.partMeasurementTemplate.findFirst.mockResolvedValue({ ...template, selfInspectionMode: 'SINGLE' });
    tx.productionScheduleOrderSupplement.findFirst.mockResolvedValue({ plannedQuantity: 2001 });

    await new SelfInspectionPaperReportIssueService().issue(issueInput);

    expect(tx.selfInspectionPaperReport.create.mock.calls[0]?.[0].data).toMatchObject({ plannedQuantity: 2001 });
    expect(tx.selfInspectionPaperReportPage.createMany.mock.calls[0]?.[0].data).toEqual([
      expect.objectContaining({ entryIndexFrom: 0, entryIndexTo: 0 })
    ]);
  });

  it.each(['FULL', 'FIRST_LAST', 'FIXED_COUNT'])('rejects an unimportable paper range in %s mode', async (mode) => {
    prisma.partMeasurementTemplate.findFirst.mockResolvedValue({
      ...template, selfInspectionMode: mode, selfInspectionFixedCount: mode === 'FIXED_COUNT' ? 2001 : null
    });
    tx.productionScheduleOrderSupplement.findFirst.mockResolvedValue({ plannedQuantity: 2001 });

    await expect(new SelfInspectionPaperReportIssueService().issue(issueInput)).rejects.toMatchObject({ statusCode: 400 });
    expect(tx.selfInspectionPaperReport.create).not.toHaveBeenCalled();
  });

  it('reissues from the actual-resource template under the schedule-resource session key', async () => {
    const actualTemplate = { ...template, id: 'template-2', resourceCd: 'R2' };
    const existing = { ...session, template: actualTemplate, templateId: actualTemplate.id, resourceCd: 'R2' };
    prisma.partMeasurementTemplate.findFirst.mockResolvedValue(actualTemplate);
    tx.selfInspectionSession.findUnique.mockResolvedValue(existing);

    await new SelfInspectionPaperReportIssueService().issue({
      ...issueInput, templateId: actualTemplate.id, resourceCd: 'R2'
    });

    expect(tx.selfInspectionSession.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { sessionBusinessKey: 'PO-1::CUTTING::R1::row-1' }
    }));
    expect(tx.selfInspectionPaperReport.create.mock.calls[0]?.[0].data).toMatchObject({
      sessionId: existing.id, templateId: actualTemplate.id
    });
    expect(tx.selfInspectionSession.create).not.toHaveBeenCalled();
  });

  it.each([
    ['numeric FSIGENCD', { FSIGENCD: 1 }],
    ['JSON null FSIGENCD', { FSIGENCD: null }],
    ['missing FSIGENCD', { FSIGENCD: undefined }]
  ])('rejects a schedule row with %s as having no resource code', async (_name, override) => {
    prisma.csvDashboardRow.findFirst.mockResolvedValue({ rowData: {
      ProductNo: issueInput.productNo, FSEIBAN: issueInput.fseiban, FHINCD: issueInput.fhincd, ...override
    } });

    await expect(new SelfInspectionPaperReportIssueService().issue(issueInput))
      .rejects.toThrow('日程行の資源CDがありません');
  });

  it.each([
    ['numeric', 10],
    ['padded string', ' 10 ']
  ])('compares a %s FKOJUN against the template FKOJUN', async (_name, fkojun) => {
    prisma.partMeasurementTemplate.findFirst.mockResolvedValue({ ...template, fkojun: '10' });
    prisma.csvDashboardRow.findFirst.mockResolvedValue({ rowData: {
      ProductNo: issueInput.productNo, FSEIBAN: issueInput.fseiban, FHINCD: issueInput.fhincd,
      FSIGENCD: ' R1 ', FKOJUN: fkojun
    } });

    await new SelfInspectionPaperReportIssueService().issue(issueInput);
    expect(tx.selfInspectionPaperReport.create).toHaveBeenCalled();
  });

  it('rejects a template FKOJUN that differs from a JSON null schedule FKOJUN', async () => {
    prisma.partMeasurementTemplate.findFirst.mockResolvedValue({ ...template, fkojun: '10' });
    prisma.csvDashboardRow.findFirst.mockResolvedValue({ rowData: {
      ProductNo: issueInput.productNo, FSEIBAN: issueInput.fseiban, FHINCD: issueInput.fhincd,
      FSIGENCD: 'R1', FKOJUN: null
    } });

    await expect(new SelfInspectionPaperReportIssueService().issue(issueInput))
      .rejects.toThrow('自主検査テンプレートの工順が日程行と一致しません');
  });

  it('rejects starting a session with an unrelated schedule-resource template', async () => {
    const unrelatedTemplate = { ...template, id: 'template-2', resourceCd: 'R2' };
    prisma.partMeasurementTemplate.findFirst.mockResolvedValue(unrelatedTemplate);

    await expect(new SelfInspectionPaperReportIssueService().issue({
      ...issueInput, templateId: unrelatedTemplate.id, resourceCd: 'R2'
    })).rejects.toMatchObject({ statusCode: 400 });

    expect(tx.selfInspectionSession.create).not.toHaveBeenCalled();
    expect(tx.selfInspectionPaperReport.create).not.toHaveBeenCalled();
  });

  it('keeps the schedule-resource key when first issuing for a sibling resource', async () => {
    const baseTemplate = { ...template, siblingGroupId: 'siblings-1' };
    const actualTemplate = { ...baseTemplate, id: 'template-2', resourceCd: 'R2' };
    prisma.partMeasurementTemplate.findFirst
      .mockResolvedValueOnce(baseTemplate)
      .mockResolvedValueOnce(actualTemplate);

    await new SelfInspectionPaperReportIssueService().issue({ ...issueInput, resourceCd: 'R2' });

    expect(tx.selfInspectionSession.create.mock.calls[0]?.[0].data).toMatchObject({
      sessionBusinessKey: 'PO-1::CUTTING::R1::row-1',
      scheduleResourceCd: 'R1',
      resourceCd: 'R2',
      templateId: actualTemplate.id
    });
  });

  it.each([10, null])('reissues the saved session range when the supplement quantity becomes %s', async (plannedQuantity) => {
    tx.productionScheduleOrderSupplement.findFirst.mockResolvedValue({ plannedQuantity });
    tx.selfInspectionSession.findUnique.mockResolvedValue(session);

    await new SelfInspectionPaperReportIssueService().issue(issueInput);

    expect(tx.selfInspectionSession.create).not.toHaveBeenCalled();
    expect(tx.selfInspectionSession.update).not.toHaveBeenCalled();
    expect(tx.selfInspectionPaperReport.create.mock.calls[0]?.[0].data).toMatchObject({ plannedQuantity: 6 });
    expect(tx.selfInspectionPaperReportPage.createMany.mock.calls[0]?.[0].data).toEqual([
      expect.objectContaining({ entryIndexFrom: 0, entryIndexTo: 4 }),
      expect.objectContaining({ entryIndexFrom: 5, entryIndexTo: 5 })
    ]);
  });
});

function confirmedValue(entryIndex: number) {
  return { entryIndex, templateItemId: 'item-1', value: '1.5', overwriteExisting: true };
}

function expectNoImportWrites() {
  for (const write of [
    tx.selfInspectionLotEntry.create, tx.selfInspectionLotEntry.update,
    tx.selfInspectionMeasurementValueRevision.createMany,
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
      pageId: 'page-1',
      page: { id: 'page-1', pageNumber: 2, entryIndexFrom: 0, entryIndexTo: 4 }
    });
    tx.selfInspectionPaperOcrReview.findFirst.mockResolvedValue(null);
    tx.selfInspectionPaperReportPage.count.mockResolvedValue(2);
    tx.selfInspectionPaperOcrReview.findMany.mockResolvedValue([{ pageId: 'page-1' }]);
  });

  function useJudgementTemplate() {
    tx.selfInspectionSession.findUnique.mockResolvedValue({
      ...session, template: { ...template, items: [judgementItem] }
    });
  }

  it('stores paper PASS as a judgement and confirms a new entry', async () => {
    useJudgementTemplate();
    const pass = { ...confirmedValue(0), value: 'PASS' };
    await new SelfInspectionPaperImportService().confirmReview('review-1', { values: [pass] });

    expect(tx.selfInspectionLotEntry.create.mock.calls[0]?.[0].data).toMatchObject({
      persistenceStatus: 'CONFIRMED',
      values: { create: [{ templateItemId: 'item-1', value: null, judgementResult: 'PASS' }] }
    });
    expect(tx.selfInspectionPaperOcrReview.update.mock.calls[0]?.[0].data.confirmedValues).toEqual([pass]);
  });

  it.each([
    { stored: null, overwriteExisting: false, write: 'create' },
    { stored: 'FAIL', overwriteExisting: true, write: 'update' },
    { stored: 'PASS', overwriteExisting: false, write: null },
    { stored: 'FAIL', overwriteExisting: false, write: null }
  ])('applies the existing-value rule to paper PASS ($stored, overwrite=$overwriteExisting)', async ({
    stored, overwriteExisting, write
  }) => {
    useJudgementTemplate();
    tx.selfInspectionLotEntry.findUnique.mockResolvedValue({
      id: 'entry-1', updatedAt: new Date(), persistenceStatus: 'DRAFT',
      values: stored ? [{ id: 'value-1', templateItemId: 'item-1', value: null, judgementResult: stored }] : []
    });
    const imported = new SelfInspectionPaperImportService().confirmReview('review-1', {
      values: [{ ...confirmedValue(0), value: 'PASS', overwriteExisting }]
    });

    if (stored === 'FAIL' && !overwriteExisting) {
      await expect(imported).rejects.toMatchObject({ statusCode: 409 });
      expectNoImportWrites();
      return;
    }
    await imported;
    expect(tx.selfInspectionMeasurementValueRevision.createMany).not.toHaveBeenCalled();
    if (write) {
      expect(tx.selfInspectionMeasurementValue[write].mock.calls[0]?.[0].data)
        .toMatchObject({ value: null, judgementResult: 'PASS' });
    } else {
      expect(tx.selfInspectionMeasurementValue.update).not.toHaveBeenCalled();
    }
    expect(tx.selfInspectionLotEntry.update.mock.calls[0]?.[0].data.persistenceStatus).toBe('CONFIRMED');
  });

  it.each([
    ['FAIL', 'NGは紙から取り込めません。画面で入力してください'],
    [1.5, 'PASS（OK）を指定してください']
  ])('rejects paper judgement value %s before writing', async (value, message) => {
    useJudgementTemplate();
    await expect(new SelfInspectionPaperImportService().confirmReview('review-1', {
      values: [{ ...confirmedValue(0), value }]
    })).rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining(message) });
    expectNoImportWrites();
  });

  it.each([
    ['CONFIRMED', 'OCR_REVIEW', '既に確定済み'],
    ['OCR_REVIEW', 'IMPORTED', '既に取込済み']
  ])('rechecks review and report after waiting for the session lock (%s, %s)', async (status, reportStatus, message) => {
    const read = tx.selfInspectionPaperOcrReview.findUnique;
    read.mockResolvedValueOnce({ status: 'OCR_REVIEW', report: { sessionId: session.id, status: 'OCR_REVIEW' } })
      .mockResolvedValueOnce({ status, report: { sessionId: session.id, status: reportStatus } });

    await expect(new SelfInspectionPaperImportService().confirmReview('review-1', {
      values: [confirmedValue(0)]
    })).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining(message) });
    expect(read.mock.invocationCallOrder[1]).toBeGreaterThan(tx.$queryRaw.mock.invocationCallOrder[0]);
    expect(tx.selfInspectionPaperOcrReview.update).not.toHaveBeenCalled();
    expect(tx.selfInspectionMeasurementValueRevision.createMany).not.toHaveBeenCalled();
  });

  it.each(['PENDING', 'APPROVED'])('archives and clears the %s review on paper overwrite', async (reviewStatus) => {
    const approvedAt = reviewStatus === 'APPROVED' ? new Date(2000) : null;
    const approval = {
      approvedAt, approvedByUserId: approvedAt && 'user-1', approvedByUsername: approvedAt && 'reviewer',
      approvalComment: approvedAt && '確認済み', outOfToleranceAcknowledgedAt: new Date(1000)
    };
    const existingValue = {
      id: 'value-1', templateItemId: 'item-1', value: new Prisma.Decimal('2.5'),
      reviewStatus, ...approval
    };
    tx.selfInspectionLotEntry.findUnique.mockResolvedValue({
      id: 'entry-1', sessionId: session.id, entryIndex: 0, persistenceStatus: 'CONFIRMED',
      updatedAt: new Date(), values: [existingValue]
    });
    tx.selfInspectionMeasurementValue.update.mockImplementationOnce(async ({ data }) =>
      Object.assign(existingValue, data)
    );

    await new SelfInspectionPaperImportService().confirmReview('review-1', { values: [confirmedValue(0)] });

    expect(tx.selfInspectionMeasurementValueRevision.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({
        sessionId: session.id, entryIndex: 0, mode: 'OPERATOR', templateItemId: 'item-1',
        previousValue: new Prisma.Decimal('2.5'), previousReviewStatus: reviewStatus,
        previousApprovedAt: approvedAt, previousApprovedByUserId: approval.approvedByUserId,
        previousApprovedByUsername: approval.approvedByUsername, previousApprovalComment: approval.approvalComment,
        previousOutOfToleranceAcknowledgedAt: approval.outOfToleranceAcknowledgedAt,
        newValue: new Prisma.Decimal('1.5'), paperOcrReviewId: 'review-1'
      })]
    });
    expect(existingValue).toMatchObject({
      value: new Prisma.Decimal('1.5'), reviewStatus: 'NOT_REQUIRED',
      finalReviewStatus: null, outOfToleranceAcknowledgedAt: null,
      approvedAt: null, approvedByUserId: null, approvedByUsername: null, approvalComment: null
    });
  });

  it('rejects a valid session entry index from another page before writing', async () => {
    await expect(new SelfInspectionPaperImportService().confirmReview('review-1', {
      values: [confirmedValue(0), confirmedValue(5)]
    })).rejects.toMatchObject({ statusCode: 400 });

    expectNoImportWrites();
  });

  it('rejects a second confirmation of the same page before writing', async () => {
    tx.selfInspectionPaperOcrReview.findFirst.mockResolvedValue({ id: 'review-0' });

    await expect(new SelfInspectionPaperImportService().confirmReview('review-1', {
      values: [confirmedValue(0)]
    })).rejects.toMatchObject({ statusCode: 409 });

    expectNoImportWrites();
  });

  it('rejects a point on another page even when marker numbers repeat across the page boundary', async () => {
    const points = Array.from({ length: 15 }, (_, index) => ({
      ...template.items[0], id: `p-${String(index).padStart(2, '0')}`,
      displayMarker: String(Math.min(index + 1, 14)), sortOrder: index
    }));
    tx.selfInspectionSession.findUnique.mockResolvedValue({ ...session, template: { ...template, items: points } });

    await expect(new SelfInspectionPaperImportService().confirmReview('review-1', {
      values: [{ ...confirmedValue(0), templateItemId: 'p-14' }]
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

  it.each([
    { otherValue: '1.7', promote: true },
    { otherValue: null, promote: false },
    { otherValue: '2.7', promote: true },
    { otherValue: null, valueKind: 'JUDGEMENT', judgementResult: 'PASS', promote: true },
    { otherValue: null, valueKind: 'JUDGEMENT', judgementResult: 'FAIL', promote: true },
    { otherValue: '1.7', valueKind: 'JUDGEMENT', promote: false },
    { otherValue: '0', depthMode: 'THROUGH', promote: true },
    { otherValue: null, depthMode: 'THROUGH', promote: false }
  ])('promotes an existing draft when all points are filled (%j)', async ({
    otherValue, valueKind = 'NUMERIC', judgementResult = null, depthMode = 'MEASURED', promote
  }) => {
    const updatedAt = new Date('2026-01-01');
    tx.selfInspectionSession.findUnique.mockResolvedValue({
      ...session,
      template: {
        ...template,
        items: [...template.items, { ...template.items[0], id: 'item-2', valueKind, depthMode }]
      }
    });
    tx.selfInspectionLotEntry.findUnique.mockResolvedValue({
      id: 'entry-1',
      persistenceStatus: 'DRAFT',
      updatedAt,
      values: [
        { templateItemId: 'item-1', value: new Prisma.Decimal('1.5') },
        {
          templateItemId: 'item-2',
          value: otherValue == null ? null : new Prisma.Decimal(otherValue),
          judgementResult,
          reviewStatus: 'NOT_REQUIRED'
        }
      ]
    });

    await new SelfInspectionPaperImportService().confirmReview('review-1', { values: [confirmedValue(0)] });

    if (promote) {
      expect(tx.selfInspectionLotEntry.update).toHaveBeenCalledWith({
        where: { id: 'entry-1' },
        data: expect.objectContaining({ persistenceStatus: 'CONFIRMED', updatedAt: expect.any(Date) })
      });
      expect(tx.selfInspectionLotEntry.update.mock.calls[0]?.[0].data.updatedAt.getTime()).toBeGreaterThan(updatedAt.getTime());
    } else {
      expect(tx.selfInspectionLotEntry.update).not.toHaveBeenCalled();
    }
  });

  it('marks untouched out-of-tolerance values pending when confirming a draft', async () => {
    tx.selfInspectionSession.findUnique.mockResolvedValue({
      ...session,
      template: {
        ...template,
        items: [
          ...template.items,
          { ...template.items[0], id: 'item-2' },
          { ...template.items[0], id: 'item-3' }
        ]
      }
    });
    tx.selfInspectionLotEntry.findUnique.mockResolvedValue({
      id: 'entry-1',
      persistenceStatus: 'DRAFT',
      updatedAt: new Date('2026-01-01'),
      values: [
        { templateItemId: 'item-2', value: new Prisma.Decimal('2.7'), reviewStatus: 'NOT_REQUIRED' },
        { templateItemId: 'item-3', value: new Prisma.Decimal('1.7'), reviewStatus: 'NOT_REQUIRED' }
      ]
    });

    await new SelfInspectionPaperImportService().confirmReview('review-1', { values: [confirmedValue(0)] });

    expect(tx.selfInspectionLotEntry.update).toHaveBeenCalledWith({
      where: { id: 'entry-1' },
      data: {
        persistenceStatus: 'CONFIRMED',
        updatedAt: expect.any(Date),
        values: {
          updateMany: {
            where: { templateItemId: { in: ['item-2'] }, reviewStatus: 'NOT_REQUIRED', finalReviewStatus: null },
            data: { reviewStatus: 'PENDING', outOfToleranceAcknowledgedAt: expect.any(Date) }
          }
        }
      }
    });
  });

  it('creates a confirmed entry with no review required for the imported value', async () => {
    await new SelfInspectionPaperImportService().confirmReview('review-1', { values: [confirmedValue(0)] });

    expect(tx.selfInspectionLotEntry.create.mock.calls[0]?.[0].data).toMatchObject({
      persistenceStatus: 'CONFIRMED',
      values: {
        create: [{ templateItemId: 'item-1', value: new Prisma.Decimal('1.5'), reviewStatus: 'NOT_REQUIRED' }]
      }
    });
  });

  it('creates a draft when the first paper page fills only part of a new entry', async () => {
    tx.selfInspectionSession.findUnique.mockResolvedValue({
      ...session,
      template: { ...template, items: [...template.items, { ...template.items[0], id: 'item-2' }] }
    });

    await new SelfInspectionPaperImportService().confirmReview('review-1', { values: [confirmedValue(0)] });

    expect(tx.selfInspectionLotEntry.create.mock.calls[0]?.[0].data).toMatchObject({ persistenceStatus: 'DRAFT' });
  });

  it('rejects paper confirmation using an inactive employee tag before saving', async () => {
    prisma.employee.findFirst.mockResolvedValue({
      id: 'employee-1', displayName: '社員', nfcTagUid: 'inactive-tag', status: 'INACTIVE'
    });
    prisma.measuringInstrumentTag.findUnique.mockResolvedValue(null);

    await expect(new SelfInspectionPaperImportService().confirmReview('review-1', {
      values: [confirmedValue(0)], employeeTagUid: 'inactive-tag'
    })).rejects.toMatchObject({ statusCode: 403 });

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
    tx.selfInspectionLotEntry.update.mockImplementation(async ({ data }) => Object.assign(entry, data, { values: entry.values }));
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
