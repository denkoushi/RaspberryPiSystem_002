import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NoMatchingMessageError } from '../../backup/storage/gmail-storage.provider.js';
import { CsvDashboardStorage } from '../../../lib/csv-dashboard-storage.js';
import { logger } from '../../../lib/logger.js';
import { ApiError } from '../../../lib/errors.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../../production-schedule/constants.js';
import { CsvDashboardImportService } from '../csv-dashboard-import.service.js';
import {
  SCAW_STFUTEKIGO_DASHBOARD_ID,
  SCAW_STFUTEKIGO_SUBJECT_PATTERN,
} from '../../scaw-stfutekigo/constants.js';

const { findUniqueMock, upsertMock, findFirstMock, updateMock, createMock } = vi.hoisted(() => ({
  findUniqueMock: vi.fn(),
  upsertMock: vi.fn(),
  findFirstMock: vi.fn(),
  updateMock: vi.fn(),
  createMock: vi.fn(),
}));

vi.mock('../../../lib/prisma.js', () => ({
  prisma: {
    csvDashboard: {
      findUnique: findUniqueMock,
      upsert: upsertMock,
    },
    csvDashboardIngestRun: {
      create: createMock,
      findFirst: findFirstMock,
      update: updateMock,
    },
  },
}));

vi.mock('../../../lib/csv-dashboard-storage.js', () => ({
  CsvDashboardStorage: { saveRawCsv: vi.fn().mockResolvedValue('/tmp/raw.csv') },
}));

vi.mock('../../../lib/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

describe('CsvDashboardImportService ingest behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findUniqueMock.mockResolvedValue({
      id: 'dashboard-1',
      enabled: true,
      gmailSubjectPattern: 'FKOBAINO',
    });
    upsertMock.mockResolvedValue(undefined);
    findFirstMock.mockResolvedValue({ id: 'ingest-run-1', errorMessage: null });
    updateMock.mockResolvedValue(undefined);
    createMock.mockResolvedValue({ id: 'empty-run-1' });
  });

  function setupMessages(contents: string[], dashboardId = 'dashboard-1') {
    const service = new CsvDashboardImportService() as any;
    const receivedAt = new Date('2026-09-02T01:23:45.000Z');
    service.subjectPatternProvider = { listEnabledPatterns: vi.fn().mockResolvedValue(['FKOBAINO']) };
    service.sourceService = {
      downloadCsv: vi.fn().mockResolvedValue(contents.map((content, index) => ({
        buffer: Buffer.from(content),
        messageId: `message-${String(index + 1).padStart(6, '0')}`,
        messageSubject: 'FKOBAINO',
        receivedAt,
      }))),
    };
    service.ingestor = {
      ingestFromGmail: vi.fn().mockResolvedValue({
        ingestRunId: 'normal-run-1', rowsProcessed: 2, rowsAdded: 1, rowsSkipped: 1,
      }),
    };
    service.postIngestService = { runAfterSuccessfulIngest: vi.fn().mockResolvedValue({}) };
    service.measuringInstrumentLoanEventService = { projectEventsFromCsv: vi.fn() };
    const storageProvider = {
      markAsRead: vi.fn().mockResolvedValue(undefined),
      trashMessage: vi.fn().mockResolvedValue(undefined),
    };
    const ingest = () => service.ingestTargets({ provider: 'gmail', storageProvider, dashboardIds: [dashboardId] });
    return { service, storageProvider, receivedAt, ingest };
  }

  describe('Gmail post-ingest batching', () => {
    const messages = ['h1,h2\na,1\n', 'h1,h2\nb,2\n', 'h1,h2\nc,3\n'];
    const messageIds = ['message-000001', 'message-000002', 'message-000003'];

    function setupBatch(dashboardId: string = PRODUCTION_SCHEDULE_DASHBOARD_ID) {
      const batch = setupMessages(messages, dashboardId);
      const ingestFromGmail = batch.service.ingestor.ingestFromGmail;
      const postIngest = batch.service.postIngestService.runAfterSuccessfulIngest;
      const runs = messageIds.map((messageId, index) => ({
        ingestRunId: 'run-' + messageId,
        rowsProcessed: index + 1,
        rowsAdded: index + 1,
        rowsSkipped: 0,
      }));
      ingestFromGmail.mockImplementation(async (_id: string, _csv: string, messageId: string) =>
        runs[messageIds.indexOf(messageId)]
      );
      return { ...batch, ingestFromGmail, postIngest, runs };
    }

    it('recalculates once after the third schedule ingest, then completes Gmail processing', async () => {
      const { ingest, ingestFromGmail, postIngest, storageProvider, runs } = setupBatch();
      const result = await ingest();

      expect(ingestFromGmail).toHaveBeenCalledTimes(3);
      expect(postIngest).toHaveBeenCalledExactlyOnceWith({
        dashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        ingestSource: 'gmail',
        ingestRunId: runs[2].ingestRunId,
        rowsProcessed: 3,
      });
      expect(ingestFromGmail.mock.invocationCallOrder[2]).toBeLessThan(postIngest.mock.invocationCallOrder[0]);
      expect(postIngest.mock.invocationCallOrder[0]).toBeLessThan(storageProvider.trashMessage.mock.invocationCallOrder[0]);
      expect(storageProvider.trashMessage.mock.calls).toEqual(messageIds.map((id) => [id]));
      expect(storageProvider.markAsRead.mock.calls).toEqual(messageIds.map((id) => [id]));
      expect(result[PRODUCTION_SCHEDULE_DASHBOARD_ID]).toMatchObject({
        rowsProcessed: 6,
        rowsAdded: 6,
        rowsSkipped: 0,
        debug: { postProcessedMessageIdSuffixes: ['000001', '000002', '000003'] },
      });
      expect(logger.info).toHaveBeenCalledWith(
        { dashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, messageCount: 3, skippedCount: 2 },
        '[CsvDashboardImportService] Coalesced Gmail post-ingest'
      );
    });

    it('still recalculates once when recording a mid-batch ingest failure also fails', async () => {
      const { ingest, ingestFromGmail, postIngest, runs } = setupBatch();
      const ingestError = new Error('db write failed');
      ingestFromGmail.mockImplementation(async (_id: string, _csv: string, messageId: string) => {
        if (messageId === 'message-000002') throw ingestError;
        return runs[messageIds.indexOf(messageId)];
      });
      findFirstMock.mockImplementation(async (args: { where: { messageId: string } }) => {
        if (args.where.messageId === 'message-000002') throw new Error('audit write failed');
        return { id: 'ingest-run-1', errorMessage: null };
      });

      await expect(ingest()).rejects.toBe(ingestError);
      expect(postIngest).toHaveBeenCalledExactlyOnceWith({
        dashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        ingestSource: 'gmail',
        ingestRunId: runs[2].ingestRunId,
        rowsProcessed: 3,
      });
    });

    it('leaves all schedule messages unread on post-ingest failure and retries on the next batch', async () => {
      const { ingest, ingestFromGmail, postIngest, storageProvider } = setupBatch();
      // Even errors normally classified as non-retriable CSV failures must leave the batch intact.
      const error = new ApiError(400, 'CSV header mismatch', undefined, 'CSV_HEADER_MISMATCH');
      postIngest.mockRejectedValueOnce(error);

      await expect(ingest()).rejects.toBe(error);
      expect(postIngest).toHaveBeenCalledTimes(1);
      expect(storageProvider.trashMessage).not.toHaveBeenCalled();
      expect(storageProvider.markAsRead).not.toHaveBeenCalled();

      await ingest();
      expect(ingestFromGmail).toHaveBeenCalledTimes(6);
      expect(postIngest).toHaveBeenCalledTimes(2);
      expect(storageProvider.trashMessage.mock.calls).toEqual(messageIds.map((id) => [id]));
      expect(storageProvider.markAsRead.mock.calls).toEqual(messageIds.map((id) => [id]));
    });

    it('keeps post-ingest between successive imports for a dashboard outside the batch list', async () => {
      const { ingest, ingestFromGmail, postIngest, runs } = setupBatch('dashboard-1');
      await ingest();

      expect(postIngest).toHaveBeenCalledTimes(3);
      runs.forEach((run, index) => {
        expect(postIngest).toHaveBeenNthCalledWith(index + 1, {
          dashboardId: 'dashboard-1',
          ingestSource: 'gmail',
          ingestRunId: run.ingestRunId,
          rowsProcessed: run.rowsProcessed,
        });
        const postOrder = postIngest.mock.invocationCallOrder[index];
        expect(ingestFromGmail.mock.invocationCallOrder[index]).toBeLessThan(postOrder);
        if (index < runs.length - 1) {
          expect(postOrder).toBeLessThan(ingestFromGmail.mock.invocationCallOrder[index + 1]);
        }
      });
    });

    it.each([
      { failed: 1, lastSuccess: 2 },
      { failed: 2, lastSuccess: 1 },
    ])('recalculates successful imports once when schedule ingest at index $failed fails', async ({ failed, lastSuccess }) => {
      const { ingest, ingestFromGmail, postIngest, storageProvider, runs } = setupBatch();
      const error = new Error('ingest failed');
      for (const run of runs.slice(0, failed)) {
        ingestFromGmail.mockResolvedValueOnce(run);
      }
      ingestFromGmail.mockRejectedValueOnce(error);

      await expect(ingest()).rejects.toBe(error);
      expect(ingestFromGmail).toHaveBeenCalledTimes(3);
      expect(postIngest).toHaveBeenCalledExactlyOnceWith({
        dashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        ingestSource: 'gmail',
        ingestRunId: runs[lastSuccess].ingestRunId,
        rowsProcessed: runs[lastSuccess].rowsProcessed,
      });
      expect(ingestFromGmail.mock.invocationCallOrder[2]).toBeLessThan(postIngest.mock.invocationCallOrder[0]);
      const completed = messageIds.filter((_, index) => index !== failed).map((id) => [id]);
      expect(storageProvider.trashMessage.mock.calls).toEqual(completed);
      expect(storageProvider.markAsRead.mock.calls).toEqual(completed);
    });

    it('keeps the last nonzero schedule ingest pending across a trailing header-only CSV', async () => {
      const { ingest, postIngest, runs, storageProvider } = setupBatch();
      runs[2].rowsProcessed = 0;
      runs[2].rowsAdded = 0;

      await ingest();
      expect(postIngest).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        ingestRunId: runs[1].ingestRunId,
        rowsProcessed: 2,
      }));
      expect(storageProvider.trashMessage).toHaveBeenCalledTimes(3);
    });

    it('skips recalculation when the schedule batch contains only header-only and empty CSVs', async () => {
      const { service, ingest, storageProvider } = setupMessages(['h1,h2\n', ''], PRODUCTION_SCHEDULE_DASHBOARD_ID);
      service.ingestor.ingestFromGmail.mockResolvedValue({
        ingestRunId: 'header-only-run', rowsProcessed: 0, rowsAdded: 0, rowsSkipped: 0,
      });

      await ingest();
      expect(service.postIngestService.runAfterSuccessfulIngest).not.toHaveBeenCalled();
      expect(createMock).toHaveBeenCalledTimes(1);
      expect(storageProvider.trashMessage).toHaveBeenCalledTimes(2);
    });
  });

  it.each(['\uFEFF', '', '\n', '\r\n\r\n'])('skips empty CSV %j and post-processes Gmail', async (content) => {
    const { service, storageProvider, receivedAt, ingest } = setupMessages([content]);
    const result = await ingest();

    expect(service.ingestor.ingestFromGmail).not.toHaveBeenCalled();
    expect(CsvDashboardStorage.saveRawCsv).not.toHaveBeenCalled();
    expect(service.postIngestService.runAfterSuccessfulIngest).not.toHaveBeenCalled();
    expect(service.measuringInstrumentLoanEventService.projectEventsFromCsv).not.toHaveBeenCalled();
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(createMock).toHaveBeenCalledWith({ data: {
      csvDashboardId: 'dashboard-1',
      status: 'COMPLETED',
      messageId: 'message-000001',
      messageSubject: 'FKOBAINO',
      csvFilePath: null,
      sourceReceivedAt: receivedAt,
      rowsProcessed: 0, rowsAdded: 0, rowsSkipped: 0,
      completedAt: expect.any(Date),
      errorMessage: '[ingest-audit] postProcessState=skipped_empty reason=empty CSV (no header row, no data rows)',
    } });
    expect(updateMock).not.toHaveBeenCalled();
    expect(storageProvider.markAsRead).toHaveBeenCalledExactlyOnceWith('message-000001');
    expect(storageProvider.trashMessage).toHaveBeenCalledExactlyOnceWith('message-000001');
    expect(result['dashboard-1']).toMatchObject({
      rowsProcessed: 0, rowsAdded: 0, rowsSkipped: 0,
      debug: {
        skippedEmptyMessageIdSuffixes: ['000001'],
        postProcessedMessageIdSuffixes: ['000001'],
        postProcessStateByMessageIdSuffix: { '000001': 'skipped_empty' },
        failedMessageIdSuffixes: [],
      },
    });
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      { dashboardId: 'dashboard-1', messageId: 'message-000001', sizeBytes: Buffer.byteLength(content), postProcessState: 'skipped_empty' },
      '[CsvDashboardImportService] Empty CSV skipped (no header row, no data rows)'
    );
  });

  it('aggregates only normal CSV rows when empty and normal messages arrive together', async () => {
    const { service, storageProvider, ingest } = setupMessages(['\uFEFF', 'h1,h2\nv1,v2\n']);
    const result = await ingest();
    expect(service.ingestor.ingestFromGmail).toHaveBeenCalledTimes(1);
    expect(service.ingestor.ingestFromGmail).toHaveBeenCalledWith(
      'dashboard-1', 'h1,h2\nv1,v2\n', 'message-000002', 'FKOBAINO', '/tmp/raw.csv', expect.any(Date)
    );
    expect(CsvDashboardStorage.saveRawCsv).toHaveBeenCalledTimes(1);
    expect(storageProvider.trashMessage).toHaveBeenCalledTimes(2);
    expect(result['dashboard-1']).toMatchObject({
      rowsProcessed: 2, rowsAdded: 1, rowsSkipped: 1,
      debug: {
        skippedEmptyMessageIdSuffixes: ['000001'],
        postProcessStateByMessageIdSuffix: { '000001': 'skipped_empty', '000002': 'completed' },
        failedMessageIdSuffixes: [],
      },
    });
  });

  it('fails and retains the message when trashMessage fails for empty CSV', async () => {
    const { service, storageProvider, ingest } = setupMessages(['\uFEFF']);
    storageProvider.trashMessage.mockRejectedValue(new Error('insufficient Gmail scope'));
    await expect(ingest()).rejects.toThrow('insufficient Gmail scope');
    expect(storageProvider.markAsRead).not.toHaveBeenCalled();
    expect(storageProvider.trashMessage).toHaveBeenCalledTimes(1);
    expect(service.ingestor.ingestFromGmail).not.toHaveBeenCalled();
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: 'ingest-run-1' },
      data: { errorMessage: '[ingest-audit] postProcessState=failed reason=insufficient Gmail scope' },
    });
  });

  it.each([
    ['', 'skipped_empty'],
    ['h1,h2\nv1,v2\n', 'completed'],
  ])('keeps %j successful when markAsRead fails after trashMessage', async (content, state) => {
    const { storageProvider, ingest } = setupMessages([content]);
    const error = new Error('mark read failed');
    storageProvider.markAsRead.mockRejectedValue(error);

    const result = await ingest();

    expect(storageProvider.trashMessage).toHaveBeenCalledExactlyOnceWith('message-000001');
    expect(storageProvider.markAsRead).toHaveBeenCalledExactlyOnceWith('message-000001');
    expect(storageProvider.trashMessage.mock.invocationCallOrder[0]).toBeLessThan(
      storageProvider.markAsRead.mock.invocationCallOrder[0]
    );
    expect(result['dashboard-1'].debug).toMatchObject({
      postProcessedMessageIdSuffixes: ['000001'],
      postProcessStateByMessageIdSuffix: { '000001': state },
      failedMessageIdSuffixes: [],
      postProcessErrorByMessageIdSuffix: { '000001': { step: 'markAsRead', error: 'mark read failed' } },
    });
    expect(logger.warn).toHaveBeenCalledWith(
      { err: error, dashboardId: 'dashboard-1', messageId: 'message-000001' },
      '[CsvDashboardImportService] Failed to mark trashed message as read'
    );
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('trashes a successfully imported message before marking it read', async () => {
    const { storageProvider, ingest } = setupMessages(['h1,h2\nv1,v2\n']);
    await ingest();
    expect(storageProvider.trashMessage.mock.invocationCallOrder[0]).toBeLessThan(
      storageProvider.markAsRead.mock.invocationCallOrder[0]
    );
  });

  it('passes zero data rows of a header-only CSV to the post-ingest step', async () => {
    const { service, ingest } = setupMessages(['h1,h2\n']);
    service.ingestor.ingestFromGmail.mockResolvedValue({
      ingestRunId: 'header-only-run', rowsProcessed: 0, rowsAdded: 0, rowsSkipped: 0,
    });
    await ingest();
    expect(service.ingestor.ingestFromGmail).toHaveBeenCalledTimes(1);
    expect(service.postIngestService.runAfterSuccessfulIngest).toHaveBeenCalledWith(
      expect.objectContaining({ ingestRunId: 'header-only-run', rowsProcessed: 0 })
    );
  });

  it('returns empty result when no matching Gmail message exists', async () => {
    const service = new CsvDashboardImportService() as any;
    service.subjectPatternProvider = {
      listEnabledPatterns: vi.fn().mockResolvedValue(['FKOBAINO']),
    };
    service.sourceService = {
      downloadCsv: vi.fn().mockRejectedValue(new NoMatchingMessageError('subject:FKOBAINO')),
    };

    const result = await service.ingestTargets({
      provider: 'gmail',
      storageProvider: {},
      dashboardIds: ['dashboard-1'],
    });

    expect(result).toEqual({});
  });

  it('ensures missing FKOBAINO dashboard before ingest subject resolution', async () => {
    const service = new CsvDashboardImportService() as any;
    service.subjectPatternProvider = {
      listEnabledPatterns: vi.fn().mockResolvedValue(['FKOBAINO']),
    };
    service.sourceService = {
      downloadCsv: vi.fn().mockResolvedValue([]),
    };

    await service.ingestTargets({
      provider: 'gmail',
      storageProvider: {},
      dashboardIds: ['c3d4e5f6-a7b8-49c0-d1e2-f3a4b5c6d7e8'],
    });

    expect(upsertMock).toHaveBeenCalledTimes(1);
    expect(upsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'c3d4e5f6-a7b8-49c0-d1e2-f3a4b5c6d7e8' },
      })
    );
  });

  it('fails the run when trashMessage fails after rows are ingested', async () => {
    const markAsRead = vi.fn().mockResolvedValue(undefined);
    const trashMessage = vi.fn().mockRejectedValue(new Error('insufficient Gmail scope'));
    const service = new CsvDashboardImportService() as any;
    service.subjectPatternProvider = {
      listEnabledPatterns: vi.fn().mockResolvedValue(['FKOBAINO']),
    };
    service.sourceService = {
      downloadCsv: vi.fn().mockResolvedValue([
        { buffer: Buffer.from('h1,h2\nv1,v2\n'), messageId: 'message-123456', messageSubject: 'FKOBAINO' },
      ]),
    };
    service.ingestor = {
      ingestFromGmail: vi.fn().mockResolvedValue({
        ingestRunId: 'ingest-run-1',
        rowsProcessed: 1,
        rowsAdded: 1,
        rowsSkipped: 0,
      }),
    };
    service.postIngestService = {
      runAfterSuccessfulIngest: vi.fn().mockResolvedValue({}),
    };

    await expect(
      service.ingestTargets({
        provider: 'gmail',
        storageProvider: { markAsRead, trashMessage },
        dashboardIds: ['dashboard-1'],
      })
    ).rejects.toThrow('insufficient Gmail scope');

    expect(markAsRead).not.toHaveBeenCalled();
    expect(trashMessage).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ postProcessError: { step: 'trashMessage', error: 'insufficient Gmail scope' } }),
      '[CsvDashboardImportService] CSV dashboard ingestion failed for message'
    );
  });

  it('resolves when a non-retriable message is trashed and another message succeeds', async () => {
    const markAsRead = vi.fn().mockResolvedValue(undefined);
    const trashMessage = vi.fn().mockResolvedValue(undefined);
    const service = new CsvDashboardImportService() as any;
    service.subjectPatternProvider = {
      listEnabledPatterns: vi.fn().mockResolvedValue(['生産日程_三島_研削工程']),
    };
    service.sourceService = {
      downloadCsv: vi
        .fn()
        .mockResolvedValueOnce([
          { buffer: Buffer.from('bad-header\nx\n'), messageId: 'message-bad-000001', messageSubject: '生産日程_三島_研削工程' },
          { buffer: Buffer.from('ok-header\nx\n'), messageId: 'message-good-000002', messageSubject: '生産日程_三島_研削工程' },
        ])
        .mockResolvedValueOnce([]),
    };
    service.ingestor = {
      ingestFromGmail: vi
        .fn()
        .mockRejectedValueOnce(new ApiError(400, 'CSV header mismatch', undefined, 'CSV_HEADER_MISMATCH'))
        .mockResolvedValueOnce({
          ingestRunId: 'ingest-run-2',
          rowsProcessed: 10,
          rowsAdded: 10,
          rowsSkipped: 0,
        }),
    };
    service.postIngestService = {
      runAfterSuccessfulIngest: vi.fn().mockResolvedValue({}),
    };

    await expect(
      service.ingestTargets({
        provider: 'gmail',
        storageProvider: { markAsRead, trashMessage },
        dashboardIds: ['dashboard-1'],
      })
    ).resolves.toMatchObject({
      'dashboard-1': {
        rowsProcessed: 10,
        rowsAdded: 10,
        rowsSkipped: 0,
      },
    });

    expect(updateMock).toHaveBeenCalledWith(expect.objectContaining({
      data: { errorMessage: expect.stringContaining('postProcessState=disposed_non_retriable') },
    }));
    expect(trashMessage).toHaveBeenCalledTimes(2);
    expect(markAsRead).toHaveBeenCalledTimes(1);
  });

  it('accepts only the exact fixed subject and forwards the Gmail received time', async () => {
    const receivedAt = new Date('2026-09-02T01:23:45.000Z');
    findUniqueMock.mockResolvedValue({
      id: SCAW_STFUTEKIGO_DASHBOARD_ID,
      enabled: true,
      gmailSubjectPattern: SCAW_STFUTEKIGO_SUBJECT_PATTERN,
    });
    const service = new CsvDashboardImportService() as any;
    service.subjectPatternProvider = {
      listEnabledPatterns: vi.fn().mockResolvedValue([SCAW_STFUTEKIGO_SUBJECT_PATTERN]),
    };
    service.unifiedMailboxFetcher = {
      fetchBySubjectPatterns: vi.fn().mockResolvedValue({
        [SCAW_STFUTEKIGO_SUBJECT_PATTERN]: [
          {
            buffer: Buffer.from('exact'),
            messageId: 'message-exact',
            messageSubject: ` ${SCAW_STFUTEKIGO_SUBJECT_PATTERN.toUpperCase()} `,
            receivedAt,
          },
          {
            buffer: Buffer.from('near'),
            messageId: 'message-near',
            messageSubject: `${SCAW_STFUTEKIGO_SUBJECT_PATTERN}_backup`,
            receivedAt: new Date('2026-09-02T01:24:45.000Z'),
          },
        ],
      }),
    };
    service.ingestor = {
      ingestFromGmail: vi.fn().mockResolvedValue({
        ingestRunId: 'ingest-run-1',
        rowsProcessed: 1,
        rowsAdded: 1,
        rowsSkipped: 0,
      }),
    };
    service.postIngestService = { runAfterSuccessfulIngest: vi.fn().mockResolvedValue({}) };

    await service.ingestTargets({
      provider: 'gmail',
      storageProvider: {
        downloadAllBySubjectPatterns: vi.fn(),
        markAsRead: vi.fn().mockResolvedValue(undefined),
        trashMessage: vi.fn().mockResolvedValue(undefined),
      },
      dashboardIds: [SCAW_STFUTEKIGO_DASHBOARD_ID],
    });

    expect(service.ingestor.ingestFromGmail).toHaveBeenCalledTimes(1);
    expect(service.ingestor.ingestFromGmail).toHaveBeenCalledWith(
      SCAW_STFUTEKIGO_DASHBOARD_ID,
      'exact',
      'message-exact',
      expect.any(String),
      expect.any(String),
      receivedAt
    );
    expect(service.postIngestService.runAfterSuccessfulIngest).toHaveBeenCalledWith(
      expect.objectContaining({ ingestRunId: 'ingest-run-1', rowsProcessed: 1 })
    );
  });

  it.each(['[ItemlistRaspi-photo] 2', '[Procedure-material] DFD1'])('skips dedicated mail %s before other ingestion', async (ownedSubject) => {
    const service = new CsvDashboardImportService() as any;
    service.subjectPatternProvider = {
      listEnabledPatterns: vi.fn().mockResolvedValue(['CSV Import']),
    };
    service.unifiedMailboxFetcher = {
      fetchBySubjectPatterns: vi.fn().mockResolvedValue({
        'CSV Import': [{
          buffer: Buffer.from('{"schema_version":1}'),
          messageId: 'inventory-message',
          messageSubject: ownedSubject,
        }],
      }),
    };
    service.ingestor = { ingestFromGmail: vi.fn() };

    const result = await service.ingestTargets({
      provider: 'gmail',
      storageProvider: { downloadAllBySubjectPatterns: vi.fn() },
      dashboardIds: ['dashboard-1'],
    });

    expect(service.ingestor.ingestFromGmail).not.toHaveBeenCalled();
    expect(result['dashboard-1'].debug.downloadedMessageIdSuffixes).toEqual([]);
  });
});
