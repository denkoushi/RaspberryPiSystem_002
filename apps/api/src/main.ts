import { buildServer } from './app.js';
import { logger } from './lib/logger.js';
import { env } from './config/env.js';
import { startSchedulerRuntime } from './bootstrap/scheduler-leader.js';
import { isCandidateValidationMode } from './bootstrap/candidate-validation.js';
import { prisma } from './lib/prisma.js';
import { startSpeechVocabulary } from './services/assembly/procedure-speech-vocabulary.js';

let fatalHandlersRegistered = false;

function sanitizeFatalError(value: unknown): Record<string, unknown> {
  if (value instanceof Error) {
    const record: Record<string, unknown> = {
      name: value.name,
      message: value.message,
      stack: value.stack
    };
    const code = (value as { code?: unknown }).code;
    if (typeof code === 'string' || typeof code === 'number') {
      record.code = code;
    }
    return record;
  }
  return {
    type: typeof value,
    message: String(value).slice(0, 500)
  };
}

function registerFatalHandlers(): void {
  if (fatalHandlersRegistered) return;
  fatalHandlersRegistered = true;
  let exiting = false;
  const handleFatal = (event: 'uncaught_exception' | 'unhandled_rejection', value: unknown): void => {
    const shouldExit = !exiting;
    if (shouldExit) {
      exiting = true;
      process.exitCode = 1;
      setTimeout(() => process.exit(1), 100);
    }
    try {
      const safeErr = sanitizeFatalError(value);
      if (event === 'uncaught_exception') {
        logger.fatal({ event, err: safeErr }, 'Uncaught exception');
      } else {
        logger.error({ event, err: safeErr }, 'Unhandled promise rejection');
      }
      (logger as { flush?: () => void }).flush?.();
    } catch {
      // Ensure the scheduled exit still runs even if logging fails.
    }
  };
  process.on('uncaughtException', (err) => {
    handleFatal('uncaught_exception', err);
  });
  process.on('unhandledRejection', (reason) => {
    handleFatal('unhandled_rejection', reason);
  });
}

if (process.env['NODE_ENV'] !== 'test') {
  registerFatalHandlers();
  buildServer()
    .then(async (app) => {
      await app.listen({ port: env.PORT, host: env.HOST });
      logger.info({ address: `http://${env.HOST}:${env.PORT}` }, 'API server listening');

      // Every process reads the boards once by itself, before a deploy switches the terminals to it.
      app.planningBoardWarmup.start(isCandidateValidationMode());
      // Every process that answers voice requests builds its own business vocabulary in the background.
      const stopSpeechVocabulary = env.PROCEDURE_SPEECH_TO_TEXT_HINTS_ENABLED ? startSpeechVocabulary(prisma) : null;

      const schedulerRuntime = isCandidateValidationMode() ? null : await startSchedulerRuntime(app);
      if (schedulerRuntime === null) {
        logger.info('Candidate validation mode: background schedulers are disabled');
      }

      // Graceful shutdown (best-effort)
      const shutdown = async (signal: string) => {
        try {
          logger.info({ signal }, 'Shutting down API server');
          stopSpeechVocabulary?.();
          await Promise.all([app.planningBoardWarmup.stop(), schedulerRuntime?.stop()]);
          await app.close();
        } catch (err) {
          logger.warn({ err, signal }, 'Failed during shutdown');
        } finally {
          process.exit(0);
        }
      };

      process.once('SIGINT', () => void shutdown('SIGINT'));
      process.once('SIGTERM', () => void shutdown('SIGTERM'));
    })
    .catch((err) => {
      logger.error({ err }, 'Failed to start API server');
      process.exit(1);
    });
}
