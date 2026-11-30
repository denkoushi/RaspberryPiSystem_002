import { env } from '../../config/env.js';
import { CronBatchJob } from '../../lib/cron-batch-job.js';
import { logger } from '../../lib/logger.js';
import { runProcedureDocumentFeedbackLearning } from './procedure-document-feedback-learning.service.js';

const scheduler = new CronBatchJob({
  enabled: () => env.PROCEDURE_DOCUMENT_FEEDBACK_ENABLED === 'true',
  cron: () => env.PROCEDURE_DOCUMENT_FEEDBACK_LEARNING_CRON,
  timeoutMs: 60 * 60_000,
  run: signal => runProcedureDocumentFeedbackLearning({ signal }),
  onDone: ({ ratingCount, selected, compared, saved }) => {
    logger.info({ ratingCount, selected, compared, saved }, 'procedure_document_feedback_learning_completed');
  },
  onError: (error, signal) => {
    if (!signal.aborted || signal.reason?.name === 'TimeoutError') logger.warn({ errorName: error instanceof Error ? error.name : 'unknown' }, 'procedure_document_feedback_learning_failed');
  },
});

export const getProcedureDocumentFeedbackLearningScheduler = () => scheduler;
