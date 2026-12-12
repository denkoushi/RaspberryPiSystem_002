import type { PrismaClient } from '@prisma/client';

import { logger } from '../../lib/logger.js';
import { REPETITION_LOOP_COVERAGE, repetitionCoverage } from '../assembly/procedure-speech-repetition.js';
import { BusinessHermesGrindingAnswer } from './business-hermes-grinding-answer.js';
import { BusinessHermesVoiceRouter, type VoiceRoute, type VoiceRouteInput } from './business-hermes-voice-router.js';

export type BusinessHermesVoiceInput = { speechAlternatives?: VoiceRouteInput['speechAlternatives'] };

export type VoiceTurn = {
  route: VoiceRoute | null;
  /** 聞き違いや直しを読み替えた質問。読み替えが無ければ元の発言。 */
  question: string;
  /** Hermes を通さずに答える種類か。 */
  direct: boolean;
  diagnostic: { type: VoiceRoute['type'] | null; elapsedMs: number; corrected: boolean; repetitionLoop?: true };
};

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
  needsClarification: false; clarificationMessage: null; consultationId: string; consultation: C;
};

/**
 * 研削アプリの声の質問の受付。業務 LLM で種類に振り分け、決まった種類は画面と同じ読み取りから答える。
 * 振り分けに失敗したときや対象外の種類は、呼び出し側が今の経路(Hermes)へ回す。
 */
export class BusinessHermesVoiceAnswer {
  private readonly router: Pick<BusinessHermesVoiceRouter, 'route'>;
  private readonly grinding: Pick<BusinessHermesGrindingAnswer, 'answer'>;

  constructor(deps: { router?: Pick<BusinessHermesVoiceRouter, 'route'>; grinding?: Pick<BusinessHermesGrindingAnswer, 'answer'> } = {}) {
    this.router = deps.router ?? new BusinessHermesVoiceRouter();
    this.grinding = deps.grinding ?? new BusinessHermesGrindingAnswer();
  }

  /** measurement には振り分けの種類と時間を voiceRoute として残す(本番の記録で前後を比べるため)。 */
  async route(input: { message: string; voice: BusinessHermesVoiceInput; history: ReadonlyArray<{ role: string; content: string }>; signal?: AbortSignal;
    measurement?: Record<string, unknown> }): Promise<VoiceTurn> {
    const started = performance.now();
    // A Whisper repetition loop is answered at once: searching material with it took 52 s on 2026-12-12.
    const repetitionLoop = repetitionCoverage(input.message) >= REPETITION_LOOP_COVERAGE;
    const previousQuestion = input.history.slice().reverse().find((entry) => entry.role === 'user')?.content;
    const route: VoiceRoute | null = repetitionLoop ? { type: 'unclear', restatement: '聞き取れなかった発言', correctedQuestion: null }
      : await this.router.route({ message: input.message, speechAlternatives: input.voice.speechAlternatives,
        ...(previousQuestion ? { previousQuestion } : {}), signal: input.signal });
    const turn: VoiceTurn = {
      route,
      question: route?.correctedQuestion ?? input.message,
      direct: route !== null && DIRECT_TYPES.includes(route.type),
      diagnostic: { type: route?.type ?? null, elapsedMs: performance.now() - started, corrected: Boolean(route?.correctedQuestion),
        ...(repetitionLoop ? { repetitionLoop: true as const } : {}) }
    };
    // Voice skips the choice step, so the turn is timed as an answer.
    if (input.measurement) { input.measurement.voiceRoute = turn.diagnostic; input.measurement.phase = 'answer'; }
    return turn;
  }

  /** 研削と対象外の答えの文。null は今の経路へ戻す(拠点が分からない・読み取り失敗・他の種類)。 */
  async directText(turn: VoiceTurn, clientDeviceId: string | undefined): Promise<string | null> {
    const type = turn.route?.type;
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
      ...(title ? { title: title.slice(0, 200) } : {}), openQuestions: [] } });
    const updated = await context.get(consultationId);
    if (!updated) return context.failure(consultationId, 'HERMES_CONSULTATION_NOT_FOUND');
    return { status: 'ready' as const, message: answer, evidence: [], evidenceVisible: false, evidenceVisibleIds: [], recordIds: [],
      needsClarification: false, clarificationMessage: null, consultationId, consultation: updated };
  }
}

let sharedVoiceAnswer: BusinessHermesVoiceAnswer | undefined;
export function defaultVoiceAnswer(): BusinessHermesVoiceAnswer {
  sharedVoiceAnswer ??= new BusinessHermesVoiceAnswer();
  return sharedVoiceAnswer;
}
