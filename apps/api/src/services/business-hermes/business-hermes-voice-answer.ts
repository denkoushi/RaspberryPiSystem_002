import type { PrismaClient } from '@prisma/client';

import { logger } from '../../lib/logger.js';
import { REPETITION_LOOP_COVERAGE, repetitionCoverage } from '../assembly/procedure-speech-repetition.js';
import type { BusinessHermesSourceCandidate, BusinessHermesSourceResolution, BusinessHermesGroundedSearch, BusinessHermesMcpService } from './business-hermes-mcp.service.js';
import type { HermesPrincipal, HermesSearchTrialService, HermesTrialAnswer } from './hermes-search-trial.service.js';
import { createReceiptLog, type ReceiptLog } from './hermes-search-receipt-log.js';
import { isOperationHowToQuestion, type KioskOperationGuideIndex } from '../assembly/kiosk-operation-guide.service.js';
import type { GuideFamily } from '../assembly/kiosk-operation-guide-subject.js';
import type { BusinessHermesConsultationCaller } from './business-hermes-consultation-owner.js';
import { BusinessHermesVoiceUnderstanding, type VoiceReading } from './business-hermes-voice-understanding.js';
import { BusinessHermesGrindingAnswer } from './business-hermes-grinding-answer.js';
import { BusinessHermesVoiceRouter, type VoiceRoute, type VoiceRouteInput } from './business-hermes-voice-router.js';

export type BusinessHermesVoiceInput = {
  speechAlternatives?: VoiceRouteInput['speechAlternatives'];
  /** 端末で測った長さ(ms)。speechEndToSendMs は transcribeMs を含む。 */
  timing?: { utteranceId: string; speechEndToSendMs: number; transcribeMs: number };
};

export type VoiceTurn = {
  route: VoiceRoute | null;
  /** 聞き違いや直しを読み替えた質問。読み替えが無ければ元の発言。 */
  question: string;
  /** 検索を経ずに決まった答えを返す種類か。 */
  direct: boolean;
  reading?: VoiceReading;
  diagnostic: { type: VoiceRoute['type'] | null; elapsedMs: number; corrected: boolean; repetitionLoop?: true;
    source: 'fast' | 'llm'; confidence: number; understandingMs: number; conditions: VoiceReading['conditions']; firstSentenceMs?: number };
};

export type VoiceMeasurement = {
  startedAt: string;
  voiceRoute?: VoiceTurn['diagnostic'];
  searchMs?: number;
  planSource?: 'fast' | 'planner' | 'refine';
};

export type VoiceRecordSearch = Pick<HermesSearchTrialService, 'isEnabled' | 'answer'>;
type AnswerTurn = { question: string; route: Pick<VoiceRoute, 'type'> | null };

export function withDepartment(question: string, candidate: BusinessHermesSourceCandidate) {
  // Keep the original conditions, replacing just the matched department with its authorized full name.
  const normalized = question.normalize('NFKC');
  const upper = normalized.toUpperCase();
  const term = [...candidate.matchedTerms].sort((a, b) => b.length - a.length)
    .find(value => upper.includes(value.toUpperCase()));
  if (!term || upper.includes(candidate.value.toUpperCase())) return question;
  const start = upper.indexOf(term.toUpperCase());
  const rest = normalized.slice(start + term.length);
  // A partial match inside a longer word is not a license to discard or rewrite the rest of it.
  if (/^[\p{Script=Han}\p{Script=Katakana}]/u.test(rest)) return candidate.value + ' ' + question;
  return normalized.slice(0, start) + candidate.value + rest;
}

// The worker catalog has no work instructions, so only these voice types are searched there.
const VOICE_SOURCE_HINTS: Partial<Record<VoiceRoute['type'], string | null>> = { nonconformity: 'nonconformity', record_search: null };

export function voiceRecordsReady(worker: VoiceRecordSearch | undefined): worker is VoiceRecordSearch {
  return Boolean(worker?.isEnabled());
}

/** worker が無い・無効・失敗・混雑のときは null。呼ぶ側は今の経路で答える。 */
export async function searchVoiceRecords(
  worker: VoiceRecordSearch, question: string, consultationId: string, principal: HermesPrincipal,
  measurement?: VoiceMeasurement, sourceHint?: string | null
): Promise<HermesTrialAnswer | null> {
  const started = performance.now();
  try {
    const result = await worker.answer(question, `voice:${consultationId}`, undefined, { principal, ...(sourceHint ? { sourceHint } : {}) });
    const source = result.receipt?.planSource;
    if (measurement && (source === 'fast' || source === 'planner' || source === 'refine')) measurement.planSource = source;
    return result.status === 'unavailable' ? null : result;
  } catch (error) {
    logger.warn({ err: error, consultationId }, 'Voice record search failed; answering on the existing path');
    return null;
  } finally {
    if (measurement) measurement.searchMs = Math.round(performance.now() - started);
  }
}

export function markVoiceSentence(measurement?: VoiceMeasurement) {
  if (measurement?.voiceRoute) {
    measurement.voiceRoute.firstSentenceMs ??= Math.max(0, Date.now() - Date.parse(measurement.startedAt));
  }
}

export async function prepareVoiceAnswer(
  answer: Pick<BusinessHermesVoiceAnswer, 'directText'>,
  turn: VoiceTurn | undefined,
  clientDeviceId: string | undefined,
  measurement?: VoiceMeasurement,
  // option: the department chosen after a spoken record search asked back. guideFollowUp: the turn continues an operation guide.
  pending?: { messages: Parameters<typeof selectedVoiceDepartment>[0]; option: string | undefined; guideFollowUp: boolean },
  records?: { worker: VoiceRecordSearch | undefined; caller: BusinessHermesConsultationCaller; consultationId: string }
) {
  const voiceText = turn?.direct ? await answer.directText(turn, clientDeviceId) : null;
  if (voiceText) markVoiceSentence(measurement);
  const resolution = turn?.reading?.resolution;
  let departmentCandidate: BusinessHermesGroundedSearch | undefined;
  let recordTurn: AnswerTurn | undefined;
  const type = turn?.route?.type;
  const worker = records?.worker;
  if (turn && type && type in VOICE_SOURCE_HINTS && voiceRecordsReady(worker)) {
    const department = resolution?.fields.find(field => field.field === 'originDepartmentName');
    if (resolution && department?.status === 'ambiguous') {
      departmentCandidate = { resolution: { ...resolution, request: turn.question, ambiguous: true }, conditions: null, result: null, evidence: [] };
    } else {
      const question = department?.selected ? withDepartment(turn.question, department.selected) : turn.question;
      recordTurn = { question, route: turn.route };
    }
  }
  const recordRequest = !voiceRecordsReady(worker) ? undefined : pending?.option ? selectedVoiceDepartment(pending.messages, pending.option)
    : pending?.guideFollowUp ? undefined : recordTurn;
  const recordResult = recordRequest && records && voiceRecordsReady(worker) ? await searchVoiceRecords(worker, recordRequest.question,
    records.consultationId, voicePrincipal(records.caller), measurement, VOICE_SOURCE_HINTS[recordRequest.route?.type ?? 'record_search']) : null;
  // recordFallback: a record question the worker did not answer goes to the existing path as it is in production.
  const recordType = type === 'nonconformity' || type === 'work_instruction' || type === 'record_search';
  return { voiceText, departmentCandidate, recordRequest: recordResult ? recordRequest : undefined, recordResult, recordFallback: recordType && !recordResult };
}

function voicePrincipal(caller: BusinessHermesConsultationCaller): HermesPrincipal {
  return { kind: caller.kind === 'device' ? 'kiosk' : caller.role === 'ADMIN' ? 'admin' : caller.role === 'MANAGER' ? 'manager' : 'viewer' };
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
 * 記録検索は共有 worker に渡し、複雑な相談や振り分け失敗は Hermes に任せる。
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
    const direct = type === 'grinding_schedule' || type === 'grinding_arrived'
      ? reading?.canAnswerDirectly === true || !reading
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

  async store<R, C>(context: StoreContext<R, C>, consultationId: string, answer: string, turn: AnswerTurn,
    measurement: { answerMessageId?: string } | undefined, title: string | undefined, search?: HermesTrialAnswer): Promise<R | VoiceReadyResponse<C>> {
    const needsClarification = search?.status === 'clarification';
    const route = `voice_${turn.route?.type ?? 'unknown'}`;
    const answerMessage = await context.db.businessHermesConsultationMessage.create({ data: {
      consultationId, role: 'assistant', content: answer, evidence: [],
      searchDiagnostics: [{ kind: 'business-hermes-route-v1', route, direct: !search }]
    } });
    if (!search) context.appendReceipt(route, turn.question);
    if (measurement) measurement.answerMessageId = answerMessage.id;
    await context.db.businessHermesConsultation.update({ where: { id: consultationId }, data: {
      // An unclear turn keeps Hermes's open question so the next answer still continues it; a garbled text never becomes the title.
      ...(title && turn.route?.type !== 'unclear' ? { title: title.slice(0, 200) } : {}),
      ...(turn.route?.type === 'unclear' ? {} : { openQuestions: [] }) } });
    const updated = await context.get(consultationId);
    if (!updated) return context.failure(consultationId, 'HERMES_CONSULTATION_NOT_FOUND');
    return { status: 'ready' as const, message: answer, evidence: [], evidenceVisible: false, evidenceVisibleIds: [], recordIds: [],
      needsClarification, clarificationMessage: needsClarification ? answer : null, consultationId, consultation: updated };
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

// A choice following a spoken department question completes that same record search.
export function selectedVoiceDepartment(
  messages: ReadonlyArray<{ role: string; searchDiagnostics: ReadonlyArray<Record<string, unknown>> }>, option: string
) {
  const previous = messages.at(-2);
  if (previous?.role !== 'user') return;
  const diagnostic = previous.searchDiagnostics.find(item =>
    item.kind === 'business-hermes-source-resolution-v1' && item.voiceRecord === true);
  const resolution = diagnostic?.resolution as BusinessHermesSourceResolution | undefined;
  const department = resolution?.fields.find(field => field.field === 'originDepartmentName');
  const selected = department?.candidates.find(candidate => candidate.value === option);
  if (resolution && selected) return {
    question: withDepartment(resolution.request, selected), route: { type: 'record_search' as const }
  };
}

/** 声の記録検索を文字の記録検索と同じ worker で答えた結果を記録する。worker が使えないときは prepareVoiceAnswer が今の経路へ回す。 */
export async function answerVoiceRecords<R, C>(context: StoreContext<R, C>, voiceAnswer: Pick<BusinessHermesVoiceAnswer, 'store'>, input: {
  result: HermesTrialAnswer; consultationId: string; request: AnswerTurn;
  measurement?: VoiceMeasurement & { answerMessageId?: string }; signal?: AbortSignal; receiptLog?: Pick<ReceiptLog, 'append'>;
  requestId: string; title: string | undefined;
}): Promise<R | VoiceReadyResponse<C>> {
  const { consultationId, request, measurement, result } = input;
  if (input.signal?.aborted) return context.failure(consultationId, 'HERMES_TIMEOUT');
  if (result.receipt) void input.receiptLog?.append({
    requestId: input.requestId, sessionId: consultationId, recordIds: result.recordIds,
    hermesReceipt: { ...result.receipt, question: request.question }
  });
  markVoiceSentence(measurement);
  return voiceAnswer.store(context, consultationId, result.answer, request, measurement, input.title, result);
}

/** 声の質問1つの時間を1行に残す。端末で測った長さ(voiceTiming)があれば同じ行に載せる。 */
export function logVoiceTiming(consultationId: string, voice: BusinessHermesVoiceInput,
  measurement: VoiceMeasurement & { userMessageId?: string; runId?: string }, receivedAt: string,
  result: { status: string; message: string | null }) {
  let firstSentenceMs: number | undefined;
  if (result.status === 'ready' && result.message) {
    markVoiceSentence(measurement);
    firstSentenceMs = measurement.voiceRoute?.firstSentenceMs ?? Math.max(0, Date.now() - Date.parse(receivedAt));
  }
  const route = measurement.voiceRoute;
  const timing = voice.timing;
  logger.info({
    kind: 'voice-timing', utteranceId: timing?.utteranceId ?? null,
    speechEndToSendMs: timing?.speechEndToSendMs ?? null, transcribeMs: timing?.transcribeMs ?? null,
    consultationId, userMessageId: measurement.userMessageId ?? null, runId: measurement.runId ?? null,
    receivedAt, routeMs: route ? Math.round(route.elapsedMs) : null, source: route?.source ?? null,
    type: route?.type ?? null, searchMs: measurement.searchMs ?? null, planSource: measurement.planSource ?? null,
    firstSentenceMs: firstSentenceMs ?? null
  }, 'Business Hermes voice timing');
}

let sharedReceiptLog: ReturnType<typeof createReceiptLog> | undefined;
/** 本番の相談サービス(DB を注入しない)が声の記録検索の receipt を書く先。最初に使うときに作る。 */
export function voiceReceiptLog() {
  return sharedReceiptLog ??= createReceiptLog();
}

// 製品の手順の質問に出る言葉。配膳の場所などの操作説明の見出し語でもあるので、これがあれば操作説明へ回さない。
const PRODUCT_WORD_PATTERN = /品番|製番|図番|機種|部品|工程|材料|製造オーダー|移動票|現品票/u;

/** 声の質問が操作説明に当たるときの画面の系統。当たらなければ undefined。 */
export async function voiceGuideFamilies(turn: VoiceTurn | undefined,
  guide: Pick<KioskOperationGuideIndex, 'matchStrength' | 'familyMatchStrength' | 'bestSection'>,
  resolveFamilies: (question: string) => Promise<GuideFamily[]>): Promise<GuideFamily[] | undefined> {
  const question = turn?.question;
  if (!question) return undefined;
  if (turn.route?.type === 'operation_guide') {
    const families = await resolveFamilies(question);
    return guide.matchStrength(question, { families }) !== 'none' ? families : undefined;
  }
  if (turn.route?.type !== 'work_instruction' || !isOperationHowToQuestion(question) || PRODUCT_WORD_PATTERN.test(question)) return undefined;
  // The router takes チップの登録手順 for a work instruction. Only a subject registered in the kiosk whose own
  // screens match goes to the guide; a product procedure (品番 … のチップの交換手順) stays on the source search.
  const families = await resolveFamilies(question);
  return guide.familyMatchStrength(question, families) !== 'none' && guide.bestSection(question, { families }) ? families : undefined;
}
