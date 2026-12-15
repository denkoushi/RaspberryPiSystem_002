import type { Prisma, PrismaClient } from '@prisma/client';

import { logger } from '../../lib/logger.js';
import type { BusinessHermesConsultationChatResponse } from './business-hermes-consultation.service.js';
import { snapshotVoicePrefetch, type VoiceMeasurement } from './business-hermes-voice-answer.js';

// Private telemetry, never instructions or proof that the answer is correct.
export type InferenceMeasurement = {
  conversationKey: string;
  startedAt: string;
  elapsedMs?: number;
  runtimeReadyMs?: number;
  searches?: Array<Record<string, unknown>>;
};
export type LearningMeasurement = VoiceMeasurement & {
  kind: 'business-hermes-learning-v1';
  timingBoundary: 'server-through-response-assembly-v1';
  runId: string;
  userMessageId?: string;
  answerMessageId?: string;
  question?: string;
  questionStartedAt?: string;
  purpose?: string;
  contextFingerprint?: string;
  phase?: 'choice' | 'answer';
  recipeId?: string;
  recipeVersion: string;
  prefetchStarted?: boolean;
  answerCache?: 'offered' | 'hit' | 'fallback';
  prefetch: 'none' | 'matched' | 'discarded' | 'adopted' | 'fallback';
  inferences: InferenceMeasurement[];
  sourceGuardFailure?: Record<string, unknown>;
};

export async function persistLearningMeasurement(db: PrismaClient, consultationId: string, measurement: LearningMeasurement,
  started: number, result: BusinessHermesConsultationChatResponse) {
  const completed = { ...snapshotVoicePrefetch(measurement), elapsedMs: performance.now() - started,
    questionToAnswerMs: Math.max(0, Date.now() - Date.parse(measurement.questionStartedAt ?? measurement.startedAt)),
    status: result.status, reasonCode: result.reasonCode ?? null,
    needsClarification: result.needsClarification };
  if (measurement.userMessageId) {
    try {
      // Reuse the existing JSON column. Failures count too; never learn only
      // from the surviving successful answers. No additional model call.
      const currentMessage = await db.businessHermesConsultationMessage.findFirst({
        where: { id: measurement.userMessageId, consultationId, role: 'user' }
      });
      const priorDiagnostics = Array.isArray(currentMessage?.searchDiagnostics)
        ? currentMessage.searchDiagnostics.flatMap((entry) => entry && typeof entry === 'object' && !Array.isArray(entry)
          ? [entry as Record<string, unknown>] : []).filter((entry) => entry.kind !== 'business-hermes-learning-v1') : [];
      await db.businessHermesConsultationMessage.update({
        where: { id: measurement.userMessageId }, data: { searchDiagnostics: [...priorDiagnostics, completed] as Prisma.InputJsonValue }
      });
    } catch (error) {
      logger.warn({ err: error, consultationId, runId: measurement.runId }, 'Business Hermes learning measurement not persisted');
    }
  }
}
