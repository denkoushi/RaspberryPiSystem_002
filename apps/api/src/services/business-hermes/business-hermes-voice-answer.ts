import type { PrismaClient } from '@prisma/client';

import { logger } from '../../lib/logger.js';
import { REPETITION_LOOP_COVERAGE, repetitionCoverage } from '../assembly/procedure-speech-repetition.js';
import type { BusinessHermesGroundedSearch, BusinessHermesMcpService } from './business-hermes-mcp.service.js';
import { BusinessHermesVoiceUnderstanding, type VoiceReading } from './business-hermes-voice-understanding.js';
import { BusinessHermesGrindingAnswer } from './business-hermes-grinding-answer.js';
import { BusinessHermesVoiceRouter, type VoiceRoute, type VoiceRouteInput } from './business-hermes-voice-router.js';

export type BusinessHermesVoiceInput = { speechAlternatives?: VoiceRouteInput['speechAlternatives'] };

export type VoiceTurn = {
  route: VoiceRoute | null;
  /** 聞き違いや直しを読み替えた質問。読み替えが無ければ元の発言。 */
  question: string;
  /** Hermes を通さずに答える種類か。 */
  direct: boolean;
  reading?: VoiceReading;
  diagnostic: { type: VoiceRoute['type'] | null; elapsedMs: number; corrected: boolean; repetitionLoop?: true;
    source: 'fast' | 'llm'; confidence: number; understandingMs: number; conditions: VoiceReading['conditions']; firstSentenceMs?: number };
};

export type VoiceMeasurement = { startedAt: string; voiceRoute?: VoiceTurn['diagnostic'] };

export function markVoiceSentence(measurement?: VoiceMeasurement) {
  if (measurement?.voiceRoute) {
    measurement.voiceRoute.firstSentenceMs ??= Math.max(0, Date.now() - Date.parse(measurement.startedAt));
  }
}

export async function prepareVoiceAnswer(
  answer: Pick<BusinessHermesVoiceAnswer, 'directText'>,
  turn: VoiceTurn | undefined,
  clientDeviceId: string | undefined,
  measurement?: VoiceMeasurement
) {
  const voiceText = turn?.direct ? await answer.directText(turn, clientDeviceId) : null;
  if (voiceText) markVoiceSentence(measurement);
  const resolution = turn?.reading?.resolution;
  let departmentCandidate: BusinessHermesGroundedSearch | undefined;
  if (turn?.route?.type === 'nonconformity' && resolution?.ambiguous
    && resolution.fields.some(field => field.field === 'originDepartmentName' && field.status === 'ambiguous')) {
    departmentCandidate = { resolution, conditions: null, result: null, evidence: [] };
  }
  return { voiceText, departmentCandidate };
}

export function resolveWithVoiceReading(
  resolver: Pick<BusinessHermesMcpService, 'resolveAndSearch'>,
  request: string,
  context?: Readonly<Record<string, unknown>>,
  turn?: VoiceTurn
) {
  // A failed route is read as 'complex' only as a guess, and a complex question needs Hermes's wider lookup (partial part numbers).
  const resolution = turn?.route && turn.route.type !== 'complex' ? turn.reading?.resolution : undefined;
  return resolution
    ? resolver.resolveAndSearch(request, context, resolution)
    : resolver.resolveAndSearch(request, context);
}

export const VOICE_UNSUPPORTED_ANSWER = 'この質問にはまだ声で答えられません。研削の予定、研削に着いている部品、不適合、作業要領、画面の操作なら答えられます。';
export const VOICE_UNCLEAR_ANSWER = 'うまく聞き取れませんでした。もう一度、短く言ってください。';
const DIRECT_TYPES: ReadonlyArray<VoiceRoute['type']> = ['grinding_schedule', 'grinding_arrived', 'operation_guide', 'unclear', 'unsupported'];

type StoreContext<R, C> = {
  db: PrismaClient;
  get: (consultationId: string) => Promise<C | null>;
  failure: (consultationId: string, reasonCode: string) => Promise<R>;
  appendReceipt: (route: string, question: string) => void;
};

type VoiceReadyResponse<C> = {
  status: 'ready'; message: string; evidence: never[]; evidenceVisible: false; evidenceVisibleIds: string[]; recordIds: string[];
  needsClarification: boolean; clarificationMessage: string | null; consultationId: string; consultation: C;
};

/**
 * 研削アプリの声の質問の受付。確信が低いときだけ業務 LLM に振り分けを依頼し、決まった種類は画面と同じ読み取りから答える。
 * 振り分けに失敗したときや対象外の種類は、呼び出し側が今の経路(Hermes)へ回す。
 */
export class BusinessHermesVoiceAnswer {
  private readonly router: Pick<BusinessHermesVoiceRouter, 'route'>;
  private readonly grinding: Pick<BusinessHermesGrindingAnswer, 'answer'>;

  private readonly understanding?: BusinessHermesVoiceUnderstanding;

  constructor(deps: { db?: PrismaClient; router?: Pick<BusinessHermesVoiceRouter, 'route'>; grinding?: Pick<BusinessHermesGrindingAnswer, 'answer'> } = {}) {
    if (deps.db) this.understanding = new BusinessHermesVoiceUnderstanding(deps.db);
    this.router = deps.router ?? new BusinessHermesVoiceRouter();
    this.grinding = deps.grinding ?? new BusinessHermesGrindingAnswer();
  }

  /** measurement には振り分けの種類と時間を voiceRoute として残す(本番の記録で前後を比べるため)。 */
  async route(input: { message: string; voice: BusinessHermesVoiceInput; clientDeviceId?: string; history: ReadonlyArray<{ role: string; content: string }>; signal?: AbortSignal;
    measurement?: Record<string, unknown> }): Promise<VoiceTurn> {
    return record(await this.classify(input.message, input.voice, input.history, input.signal, input.clientDeviceId), input.measurement);
  }

  /**
   * 声の振り分けを通らない質問(声の印が無い、聞き返しや選択の途中)のうち、Whisper の繰り返し崩れの疑いがあるものだけ
   * 業務 LLM に確かめ、意味が通らない(unclear)ならすぐ聞き直す turn を返す。それ以外は null で、今の経路のまま。
   * 崩れた文のまま資料を探して 52 秒かかった(2026-12-12)ため。列挙・比較の質問も繰り返しが多いので、数字だけでは決めない。
   */
  async repetitionTurn(input: { message: string; history: ReadonlyArray<{ role: string; content: string }>; signal?: AbortSignal;
    measurement?: Record<string, unknown> }): Promise<VoiceTurn | null> {
    if (!isRepetitionLoop(input.message)) return null;
    const turn = await this.classify(input.message, undefined, input.history, input.signal);
    return turn.route?.type === 'unclear' ? record(turn, input.measurement) : null;
  }

  private async classify(message: string, voice: BusinessHermesVoiceInput | undefined, history: ReadonlyArray<{ role: string; content: string }>,
    signal: AbortSignal | undefined, clientDeviceId?: string): Promise<VoiceTurn> {
    const started = performance.now();
    const repetitionLoop = isRepetitionLoop(message);
    const previousQuestion = history.slice().reverse().find((entry) => entry.role === 'user' && !isRepetitionLoop(entry.content))?.content;
    const input = { message, speechAlternatives: voice?.speechAlternatives,
      ...(previousQuestion ? { previousQuestion } : {}), ...(repetitionLoop ? { repetitionLoop } : {}), signal };
    const reader = voice && this.understanding;
    const fast = reader?.classify({ ...input, repetitionLoop });
    const classified = performance.now();
    let route = fast?.route ?? await this.router.route(input);
    let question = route?.correctedQuestion ?? message;
    const readingStarted = performance.now();
    let reading = await reader?.readConditions(route?.type ?? 'complex', question, clientDeviceId);
    let finished = performance.now();
    let source: 'fast' | 'llm' = fast?.route ? 'fast' : 'llm';
    // A fast guess stands only if every word of the question was read as its subject or a condition.
    let readingMs = finished - readingStarted;
    if (reader && source === 'fast' && reading?.unexplained?.length) {
      route = await this.router.route(input);
      question = route?.correctedQuestion ?? message;
      const rereadStarted = performance.now();
      reading = await reader.readConditions(route?.type ?? 'complex', question, clientDeviceId);
      finished = performance.now();
      readingMs = finished - rereadStarted;
      source = 'llm';
    }
    const type = route?.type;
    const direct = type === 'nonconformity' || type === 'grinding_schedule' || type === 'grinding_arrived'
      ? reading?.canAnswerDirectly === true || (!reading && type !== 'nonconformity')
      : type !== undefined && DIRECT_TYPES.includes(type);
    return {
      route, question, reading,
      direct,
      diagnostic: { type: route?.type ?? null, elapsedMs: finished - started, corrected: Boolean(route?.correctedQuestion),
        source, confidence: fast?.confidence ?? 0,
        understandingMs: (classified - started) + readingMs, conditions: reading?.conditions ?? {},
        ...(repetitionLoop ? { repetitionLoop: true as const } : {}) }
    };
  }

  async directText(turn: VoiceTurn, clientDeviceId: string | undefined): Promise<string | null> {
    const type = turn.route?.type;
    if (type === 'nonconformity' && turn.reading && this.understanding) {
      if (!turn.reading.canAnswerDirectly) return null;
      try {
        return await this.understanding.nonconformities(turn.question, turn.reading);
      } catch (error) {
        logger.warn({ err: error }, 'Business Hermes voice nonconformity search failed');
        return null;
      }
    }
    if (type === 'unsupported') return VOICE_UNSUPPORTED_ANSWER;
    if (type === 'unclear') return VOICE_UNCLEAR_ANSWER;
    if (type !== 'grinding_schedule' && type !== 'grinding_arrived') return null;
    try {
      return (await this.grinding.answer(type, clientDeviceId, turn.route!.restatement))?.message ?? null;
    } catch (error) {
      logger.warn({ err: error }, 'Business Hermes voice grinding answer failed');
      return null;
    }
  }

  async store<R, C>(context: StoreContext<R, C>, consultationId: string, answer: string, turn: VoiceTurn,
    measurement: { answerMessageId?: string } | undefined, title: string | undefined): Promise<R | VoiceReadyResponse<C>> {
    const route = `voice_${turn.route?.type ?? 'unknown'}`;
    const answerMessage = await context.db.businessHermesConsultationMessage.create({ data: {
      consultationId, role: 'assistant', content: answer, evidence: [],
      searchDiagnostics: [{ kind: 'business-hermes-route-v1', route, direct: true }]
    } });
    context.appendReceipt(route, turn.question);
    if (measurement) measurement.answerMessageId = answerMessage.id;
    await context.db.businessHermesConsultation.update({ where: { id: consultationId }, data: {
      // An unclear turn keeps Hermes's open question so the next answer still continues it; a garbled text never becomes the title.
      ...(title && turn.route?.type !== 'unclear' ? { title: title.slice(0, 200) } : {}),
      ...(turn.route?.type === 'unclear' ? {} : { openQuestions: [] }) } });
    const updated = await context.get(consultationId);
    if (!updated) return context.failure(consultationId, 'HERMES_CONSULTATION_NOT_FOUND');
    return { status: 'ready' as const, message: answer, evidence: [], evidenceVisible: false, evidenceVisibleIds: [], recordIds: [],
      needsClarification: false, clarificationMessage: null, consultationId, consultation: updated };
  }
}

function isRepetitionLoop(text: string): boolean {
  return repetitionCoverage(text) >= REPETITION_LOOP_COVERAGE;
}

// Voice skips the choice step, so the turn is timed as an answer.
function record(turn: VoiceTurn, measurement: Record<string, unknown> | undefined): VoiceTurn {
  if (measurement) { measurement.voiceRoute = turn.diagnostic; measurement.phase = 'answer'; }
  return turn;
}
