import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';

import { authorizeRoles } from '../../lib/auth.js';
import { saveVoiceMarks, voiceElapsedMs, voiceMarks } from '../../services/voice-eval/voice-utterance-store.js';
import { prisma } from '../../lib/prisma.js';
import { assertConsultationWritable } from '../../services/business-hermes/business-hermes-consultation-owner.js';
import { logger } from '../../lib/logger.js';
import { authorizeKioskClientKeyOrJwtRoles } from '../../lib/kiosk-document-auth.js';
import {
  BUSINESS_HERMES_CHAT_SCOPES,
  BusinessHermesChatService,
  type BusinessHermesChatUserMessage
} from '../../services/business-hermes/business-hermes-chat.service.js';
import { BusinessHermesService, BUSINESS_HERMES_EVENT_CODES } from '../../services/business-hermes/business-hermes.service.js';
import {
  BusinessHermesConsultationService,
  type BusinessHermesConsultationCaller
} from '../../services/business-hermes/business-hermes-consultation.service.js';
import type { requireClientDevice } from '../kiosk/shared.js';
import { createReceiptLog, type ReceiptLog } from '../../services/business-hermes/hermes-search-receipt-log.js';
import { recordVoiceQuestionTurn } from '../../services/assembly/procedure-speech-voice-turns.js';

const paramsSchema = z.object({ id: z.string().guid() });
const guideBodySchema = z.object({
  uiRevision: z.string().trim().min(1).max(512),
  eventCode: z.enum(BUSINESS_HERMES_EVENT_CODES)
});
const suggestionsQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) });
const chatBodySchema = z.object({
  scope: z.enum(BUSINESS_HERMES_CHAT_SCOPES).default('both'),
  partNumber: z.string().trim().min(1).max(200).optional(),
  shootingTarget: z.string().trim().min(1).max(200).optional(),
  messages: z.array(z.object({
    role: z.enum(['user', 'assistant']),
    content: z.string().trim().min(1).max(4_000)
  })).min(1).max(12).optional(),
  consultationId: z.string().guid().optional(),
  message: z.string().trim().min(1).max(4_000).optional(),
  selection: z.object({
    prompt: z.string().trim().min(1).max(500),
    option: z.string().trim().min(1).max(120)
  }).optional(),
  scanValue: z.string().trim().min(1).max(500).optional(),
  // 研削アプリの声の質問。inputMode=voice のときは選択肢の段を飛ばし、質問の種類に振り分けて答える。
  // 聞き違いの候補(例: 検索→研削)は振り分けの手がかりにだけ使う。
  inputMode: z.enum(['voice']).optional(),
  voiceLateAnswer: z.boolean().optional(),
  speechAlternatives: z.array(z.object({
    text: z.string().trim().min(1).max(4_000),
    replacements: z.array(z.object({
      from: z.string().trim().min(1).max(40),
      to: z.string().trim().min(1).max(40)
    }).strict()).max(10)
  }).strict()).max(3).optional(),
  // 端末で測った長さ(ms)。speechEndToSendMs は話し終わりから送信までの全体で、transcribeMs を含む。
  voiceTiming: z.object({
    utteranceId: z.string().trim().min(1).max(100),
    speechEndToSendMs: voiceElapsedMs,
    transcribeMs: voiceElapsedMs
  }).strict().optional()
}).strict().superRefine((body, ctx) => {
  if (body.voiceLateAnswer && body.inputMode !== 'voice') ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['inputMode'], message: 'voiceLateAnswer requires inputMode=voice' });
  if (body.speechAlternatives && !body.consultationId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['consultationId'], message: 'speechAlternatives requires consultation chat' });
  if (body.voiceTiming && body.inputMode !== 'voice') ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['inputMode'], message: 'voiceTiming requires inputMode=voice' });
  if (body.inputMode && !body.consultationId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['consultationId'], message: 'inputMode requires consultation chat' });
  if (body.consultationId && !body.message) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['message'], message: 'message is required for consultation chat' });
  if (!body.consultationId && !body.messages) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['messages'], message: 'messages is required for legacy chat' });
  if (body.scanValue && !body.consultationId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['consultationId'], message: 'scanValue requires consultation chat' });
});
const consultationCreateSchema = z.object({ title: z.string().trim().min(1).max(200).optional() }).strict();
const consultationPatchSchema = z.object({ title: z.string().trim().max(200).nullable().optional(), relatedIdentifiers: z.array(z.string().trim().min(1).max(500)).max(50).optional() }).strict();

type RequireClientDevice = typeof requireClientDevice;

export type BusinessHermesRouteDeps = {
  receiptLog?: ReceiptLog;
  requireClientDevice: RequireClientDevice;
  service?: BusinessHermesService;
  chatService?: Pick<BusinessHermesChatService, 'chat'>;
  consultationService?: Pick<BusinessHermesConsultationService, 'list' | 'create' | 'get' | 'update' | 'chat' | 'cancel'>
    & Partial<Pick<BusinessHermesConsultationService, 'getPage' | 'isEnabled' | 'feedback' | 'waitVoiceAnswer'>>;
  recordVoiceTurn?: typeof recordVoiceQuestionTurn;
};

// The web app sends both headers. Preserve the signed-in actor for approval.
async function authorizeConsultationAs(request: FastifyRequest, reply: FastifyReply, roles: Array<'ADMIN' | 'MANAGER' | 'VIEWER'>): Promise<void> {
  if (request.headers.authorization) {
    await authorizeRoles(...roles)(request, reply);
  } else {
    await authorizeKioskClientKeyOrJwtRoles(request, reply, roles);
  }
}

async function authorizeConsultation(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  await authorizeConsultationAs(request, reply, ['ADMIN', 'MANAGER', 'VIEWER']);
}

/** Writes: kiosk device keys, or ADMIN/MANAGER users. */
async function authorizeConsultationWrite(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  await authorizeConsultationAs(request, reply, ['ADMIN', 'MANAGER']);
}

export async function registerBusinessHermesRoutes(
  app: FastifyInstance,
  deps: BusinessHermesRouteDeps
): Promise<void> {
  const service = deps.service ?? new BusinessHermesService();
  const chatService = deps.chatService ?? new BusinessHermesChatService({ hermes: service });
  const consultationService = deps.consultationService ?? new BusinessHermesConsultationService({ receiptLog: deps.receiptLog ?? createReceiptLog() });
  const recordVoiceTurn = deps.recordVoiceTurn ?? recordVoiceQuestionTurn;

  const consultationCaller = async (request: FastifyRequest): Promise<BusinessHermesConsultationCaller> => {
    if (request.headers.authorization && request.user) {
      return { kind: 'user', userId: request.user.id, role: request.user.role };
    }
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    return { kind: 'device', clientDeviceId: clientDevice.id };
  };

  app.get('/assembly/business-hermes/consultations', {
    preHandler: async (request, reply) => {
      await authorizeConsultation(request, reply);
    }
  }, async () => ({ consultations: await consultationService.list(), enabled: typeof consultationService.isEnabled === 'function' ? consultationService.isEnabled() : true }));

  app.post('/assembly/business-hermes/consultations', {
    preHandler: async (request, reply) => {
      await authorizeConsultationWrite(request, reply);
    }
  }, async (request) => {
    const body = consultationCreateSchema.parse(request.body ?? {});
    const caller = await consultationCaller(request);
    return { consultation: await consultationService.create({ title: body.title,
      ...(caller.kind === 'user' ? { createdByUserId: caller.userId } : { createdByClientDeviceId: caller.clientDeviceId }) }) };
  });

  app.get('/assembly/business-hermes/consultations/:id', {
    preHandler: async (request, reply) => {
      await authorizeConsultation(request, reply);
    }
  }, async (request, reply) => {
    const params = paramsSchema.parse(request.params);
    const query = z.object({ messageCursor: z.string().guid().optional() }).parse(request.query ?? {});
    const consultation = typeof consultationService.getPage === 'function'
      ? await consultationService.getPage(params.id, query.messageCursor)
      : await consultationService.get(params.id);
    if (!consultation) return reply.code(404).send({ code: 'BUSINESS_HERMES_CONSULTATION_NOT_FOUND' });
    return { consultation };
  });

  app.get('/assembly/business-hermes/consultations/:id/voice-answers/:pendingAnswerId', {
    preHandler: authorizeConsultation,
    config: { rateLimit: { max: 12, timeWindow: '1 minute' } }
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id, pendingAnswerId } = paramsSchema.extend({ pendingAnswerId: z.string() }).parse(request.params);
    const { waitMs } = z.object({ waitMs: z.coerce.number().int().nonnegative().default(20_000) }).parse(request.query);
    const controller = new AbortController();
    const onClose = () => controller.abort();
    reply.raw.once('close', onClose);
    try {
      const answer = await consultationService.waitVoiceAnswer?.(id, pendingAnswerId, await consultationCaller(request),
        Math.min(waitMs, 25_000), controller.signal);
      if (answer === undefined) return reply.code(404).send({ code: 'BUSINESS_HERMES_VOICE_ANSWER_NOT_FOUND' });
      if (answer === null) return reply.code(204).send();
      return answer;
    } finally {
      reply.raw.off('close', onClose);
    }
  });

  app.post('/assembly/business-hermes/consultations/:id/cancel', {
    preHandler: async (request, reply) => {
      await authorizeConsultationWrite(request, reply);
    }
  }, async (request) => {
    const { id } = paramsSchema.parse(request.params);
    return { cancelled: await consultationService.cancel(id, await consultationCaller(request)) };
  });

  app.patch('/assembly/business-hermes/consultations/:id', {
    preHandler: async (request, reply) => {
      await authorizeConsultationWrite(request, reply);
    }
  }, async (request, reply) => {
    const params = paramsSchema.parse(request.params);
    const body = consultationPatchSchema.parse(request.body ?? {});
    const consultation = await consultationService.update(params.id, body, await consultationCaller(request));
    if (!consultation) return reply.code(404).send({ code: 'BUSINESS_HERMES_CONSULTATION_NOT_FOUND' });
    return { consultation };
  });

  app.post('/assembly/business-hermes/consultations/:id/feedback', {
    preHandler: async (request, reply) => {
      await authorizeConsultationWrite(request, reply);
    }, config: { rateLimit: { max: 30, timeWindow: '1 minute' } }
  }, async (request, reply) => {
    const { id } = paramsSchema.parse(request.params);
    const body = z.object({ messageId: z.string().guid(), verdict: z.enum(['helpful', 'unhelpful']) }).strict().parse(request.body);
    const recorded = await consultationService.feedback?.(id, body.messageId, body.verdict, await consultationCaller(request));
    if (!recorded) return reply.code(409).send({ code: 'HERMES_FEEDBACK_NOT_RECORDED' });
    return { recorded: true };
  });

  app.post('/assembly/business-hermes/consultations/:id/voice-timing', {
    preHandler: async (request, reply) => {
      await authorizeConsultationWrite(request, reply);
    }, config: { rateLimit: { max: 30, timeWindow: '1 minute' } }
  }, async (request, reply) => {
    const { id } = paramsSchema.parse(request.params);
    const ttsStartAfterResponseMs = voiceElapsedMs;
    const body = z.union([
      z.object({
        utteranceId: z.string().uuid(),
        ttsStartAfterResponseMs: ttsStartAfterResponseMs.optional(),
        marks: voiceMarks
      }).strict(),
      z.object({ utteranceId: z.string().trim().min(1).max(100), ttsStartAfterResponseMs }).strict()
    ]).parse(request.body);
    if (!await assertConsultationWritable(prisma, id, await consultationCaller(request))) {
      return reply.code(404).send({ code: 'BUSINESS_HERMES_CONSULTATION_NOT_FOUND' });
    }
    logger.info({ kind: 'voice-timing-tts', consultationId: id, ...body }, 'Business Hermes voice timing');
    if ('marks' in body) await saveVoiceMarks(body.utteranceId, body.marks, id);
    return reply.code(204).send();
  });

  app.post('/assembly/business-hermes/chat', {
    preHandler: async (request, reply) => {
      await authorizeConsultationWrite(request, reply);
    },
    config: { rateLimit: { max: 12, timeWindow: '1 minute' } }
  }, async (request, reply) => {
    const body = chatBodySchema.parse(request.body);
    if (body.consultationId && body.message) {
      const abortController = new AbortController();
      const onClose = () => {
        if (!reply.raw.writableEnded) abortController.abort();
      };
      reply.raw.once('close', onClose);
      try {
        const caller = await consultationCaller(request);
        const clientDeviceId = caller.kind === 'device' ? caller.clientDeviceId : undefined;
        // 声の質問は答えを待たずに先に記録する(取りやめてすぐ言い直したときも、聞いた順に並ぶように)。失敗は記録側で warn だけ。
        if (body.inputMode === 'voice') void recordVoiceTurn({ consultationId: body.consultationId, message: body.message, askedAt: new Date(), speechAlternatives: body.speechAlternatives });
        return await consultationService.chat({
          caller,
          ...(clientDeviceId ? { clientDeviceId } : {}),
          consultationId: body.consultationId,
          message: body.message,
          selection: body.selection,
          scanValue: body.scanValue,
          ...(body.inputMode === 'voice' ? { voice: {
            speechAlternatives: body.speechAlternatives,
            ...(body.voiceLateAnswer ? { voiceLateAnswer: true } : {}),
            ...(body.voiceTiming ? { timing: body.voiceTiming } : {})
          } } : {}),
          actor: request.user ? { userId: request.user.id, role: request.user.role } : undefined,
          signal: abortController.signal
        });
      } finally {
        reply.raw.off('close', onClose);
      }
    }
    return chatService.chat({
      ...body,
      messages: body.messages as BusinessHermesChatUserMessage[]
    });
  });

  app.post('/assembly/work-sessions/:id/hermes-guide', { preHandler: async (request) => {
    await deps.requireClientDevice(request.headers['x-client-key']);
  } }, async (request) => {
    const params = paramsSchema.parse(request.params);
    const body = guideBodySchema.parse(request.body);
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    return service.guide({
      sessionId: params.id,
      clientDeviceId: clientDevice.id,
      uiRevision: body.uiRevision,
      eventCode: body.eventCode
    });
  });

  app.get('/assembly/business-hermes/proactive-suggestions', { preHandler: authorizeRoles('ADMIN') }, async (request) => {
    const query = suggestionsQuerySchema.parse(request.query);
    return { suggestions: await service.listProactiveSuggestions(query.limit) };
  });
}
