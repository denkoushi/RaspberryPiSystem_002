import { probeBusinessLocalLlmAvailability } from '../system/local-llm-availability.js';
import type { Prisma, PrismaClient } from '@prisma/client';

import { projectTrustedEvidence, evidenceKey, type ConsultationEvidence } from './business-hermes-evidence.js';
import { logger } from '../../lib/logger.js';
import { groundedAnswerMessage, type BusinessHermesGroundedSearch, type BusinessHermesSourceCandidate, type BusinessHermesMcpService } from './business-hermes-mcp.service.js';
import { hermesPrincipal, type HermesPrincipal, type HermesSearchTrialService, type HermesTrialAnswer, type VoiceSearchPrefetch } from './hermes-search-trial.service.js';
import { createReceiptLog, type ReceiptLog } from './hermes-search-receipt-log.js';
import { isOperationHowToQuestion, type KioskOperationGuideIndex } from '../assembly/kiosk-operation-guide.service.js';
import type { GuideFamily } from '../assembly/kiosk-operation-guide-subject.js';
import type { BusinessHermesConsultationCaller } from './business-hermes-consultation-owner.js';
import { interpretVoice, confirmVoiceChoice, confirmedQuestion, fieldNames, termDescription, type PendingVoiceChoice, type VoiceDecision, type VoiceChoice } from './business-hermes-voice-interpretation.js';
import { voicePatterns, voiceWords } from './business-hermes-voice-patterns.js';
import { compactVoiceText, isRepetitionLoop, vocabularySubject } from './business-hermes-voice-vocabulary.js';
import { cancelsVoiceChoice, BusinessHermesVoiceUnderstanding, type VoiceReading } from './business-hermes-voice-understanding.js';
import { BusinessHermesGrindingAnswer } from './business-hermes-grinding-answer.js';
import type { PrebuiltStatus } from './business-hermes-prebuilt-answer.js';
import { BusinessHermesVoiceRouter, type VoiceRoute, type VoiceRouteInput } from './business-hermes-voice-router.js';

export type BusinessHermesVoiceInput = {
  voiceLateAnswer?: boolean;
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
  retry?: string;
  reading?: VoiceReading;
  decision?: VoiceDecision;
  prefetch?: RecordPrefetch;
  diagnostic: { type: VoiceRoute['type'] | null; elapsedMs: number; corrected: boolean; repetitionLoop?: true;
    prebuilt?: PrebuiltStatus; answerMs?: number; candidateMs?: number;
    source: 'vocabulary' | 'fast' | 'subject' | 'llm'; confidence: number; understandingMs: number; conditions: VoiceReading['conditions']; firstSentenceMs?: number };
};

export type VoiceMeasurement = {
  acknowledgementMs?: number;
  lateAnswerMs?: number;
  lateAnswerStatus?: 'ready' | 'failed' | 'cancelled';
  voiceLateAnswer?: boolean;
  startedAt: string;
  voiceRoute?: VoiceTurn['diagnostic'];
  searchMs?: number;
  voicePrefetch?: 'used' | 'discarded' | 'failed' | 'none';
  voicePrefetchWaitMs?: number;
  voicePrefetchElapsedAtResponseMs?: number;
  voicePrefetchPlanSource?: VoiceMeasurement['planSource'];
  voicePrefetchMs?: number;
  planSource?: 'fast' | 'planner' | 'refine';
};

export type VoiceRecordSearch = Pick<HermesSearchTrialService, 'isEnabled' | 'answer'>;
type AnswerTurn = { question: string; retry?: string; route: Pick<VoiceRoute, 'type'> | null; deviceScope?: string; department?: { value: string; term: string } };

type VoiceRecords = { worker: VoiceRecordSearch | undefined; caller: BusinessHermesConsultationCaller; consultationId: string };
type RecordPrefetch = {
  department?: AnswerTurn['department'];
  session: VoiceSearchPrefetch;
  result: Promise<HermesTrialAnswer | null>;
  timing: Pick<VoiceMeasurement, 'searchMs' | 'planSource'>;
  started: number;
};

function departmentFilter(candidate: BusinessHermesSourceCandidate) {
  return { value: candidate.value, term: [...candidate.matchedTerms].sort((a, b) => b.length - a.length)[0] ?? candidate.value };
}

/** worker が無い・無効・失敗・混雑のときは null。呼ぶ側は今の経路で答える。 */
async function searchVoiceRecords(
  worker: VoiceRecordSearch, request: AnswerTurn, consultationId: string, principal: HermesPrincipal,
  measurement?: Pick<VoiceMeasurement, 'searchMs' | 'planSource'>, prefetch?: VoiceSearchPrefetch
): Promise<HermesTrialAnswer | null> {
  const started = performance.now();
  try {
    const { question, route, department } = request;
    const result = await worker.answer(question, `voice:${consultationId}`, undefined, { principal, ...(prefetch ? { prefetch } : {}),
      ...(route?.type === 'nonconformity' ? { sourceHint: route.type } : {}), ...(department ? { department } : {}) });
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

function startRecordPrefetch(records: VoiceRecords, question: string, reading: VoiceReading): RecordPrefetch | undefined {
  const { worker, caller, consultationId } = records;
  if (!worker || !reading.resolution) return;
  const field = reading.resolution.fields.find(f => f.field === 'originDepartmentName');
  if (field?.status === 'ambiguous') return;
  const department = field?.selected && departmentFilter(field.selected);
  const session: VoiceSearchPrefetch = {};
  const timing = {};
  const started = performance.now();
  const result = searchVoiceRecords(worker, { question, route: { type: 'nonconformity' }, department },
    consultationId, hermesPrincipal(caller), timing, session);
  return { department, session, timing, result, started };
}

const discarded = new WeakMap<VoiceMeasurement, RecordPrefetch>();

export function snapshotVoicePrefetch<T extends VoiceMeasurement>(measurement: T): T {
  const pending = discarded.get(measurement);
  if (!pending) return measurement;
  discarded.delete(measurement);
  if (pending.session.skipped) { measurement.voicePrefetch = 'none'; return measurement; }
  measurement.voicePrefetchPlanSource = pending.timing.planSource;
  if (pending.timing.searchMs !== undefined) measurement.voicePrefetchMs = pending.timing.searchMs;
  else measurement.voicePrefetchElapsedAtResponseMs = Math.round(performance.now() - pending.started);
  return measurement;
}

async function useRecordPrefetch(turn: VoiceTurn | undefined, request: AnswerTurn | undefined, measurement?: VoiceMeasurement) {
  const pending = turn?.prefetch;
  if (turn && measurement) measurement.voicePrefetch = 'none';
  if (!pending || pending.session.skipped) return;
  const matches = request?.route?.type === 'nonconformity' && turn.route?.correctedQuestion === null && turn.reading?.resolution
    && request.question === turn.question && request.department?.value === pending.department?.value
    && request.department?.term === pending.department?.term;
  if (!matches) {
    if (measurement) {
      measurement.voicePrefetch = 'discarded';
      discarded.set(measurement, pending);
      if (pending.timing.searchMs !== undefined) snapshotVoicePrefetch(measurement);
    }
    return;
  }
  const start = performance.now();
  const result = await pending.result;
  if (pending.session.skipped) return;
  if (measurement) {
    measurement.voicePrefetch = result ? 'used' : 'failed';
    measurement.voicePrefetchMs = pending.timing.searchMs;
    measurement.voicePrefetchPlanSource = pending.timing.planSource;
    measurement.voicePrefetchWaitMs = Math.round(performance.now() - start);
    measurement.searchMs = measurement.voicePrefetchWaitMs;
    if (result) measurement.planSource = pending.timing.planSource;
  }
  return { result, commit: result ? pending.session.commit : undefined };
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
  guideFollowUp?: boolean,
  records?: VoiceRecords
) {
  const choice = turn?.decision?.choice;
  const voiceText = turn?.retry ?? (!choice && turn?.direct ? await answer.directText(turn, clientDeviceId) : null);
  if (voiceText) markVoiceSentence(measurement);
  const type = turn?.route?.type;
  const worker = records?.worker?.isEnabled() ? records.worker : undefined;
  const department = turn?.reading?.resolution?.fields.find(field => field.field === 'originDepartmentName')?.selected;
  const recordRequest = !voiceText && !choice && !guideFollowUp && turn && worker && (type === 'nonconformity' || type === 'record_search')
    ? { question: turn.question, route: turn.route, deviceScope: turn.reading?.deviceScope, department: department && departmentFilter(department) }
    : undefined;
  const prefetched = await useRecordPrefetch(turn, recordRequest, measurement);
  const recordResult = prefetched ? prefetched.result : (recordRequest && records && worker ? await searchVoiceRecords(worker, recordRequest,
    records.consultationId, hermesPrincipal(records.caller), measurement) : null);
  // recordFallback: a record question the worker did not answer goes to the existing path as it is in production.
  const recordType = type === 'nonconformity' || type === 'work_instruction' || type === 'record_search';
  return { voiceText, choice, commit: prefetched?.commit, recordRequest: recordResult ? recordRequest : undefined, recordResult, recordFallback: recordType && !recordResult };
}

export function resolveWithVoiceReading(
  resolver: Pick<BusinessHermesMcpService, 'resolveAndSearch'>,
  request: string,
  context?: Readonly<Record<string, unknown>>,
  turn?: VoiceTurn
) {
  // Keep the wider lookup for complex questions unless it would lose a resolved scope.
  const resolution = turn?.route && (turn.route.type !== 'complex' || turn.reading?.deviceScope || turn.decision?.confirmed)
    ? turn.reading?.resolution : undefined;
  return resolution
    ? resolver.resolveAndSearch(request, context, resolution)
    : resolver.resolveAndSearch(request, context);
}

/** 聞き返しへの返事を、候補と突き合わせる形にそろえる(空白・記号を除き、文末の「です」「でお願いします」「お願いします」を外す)。 */
function spokenReply(message: string) {
  return compactVoiceText(message).replace(/(?:です|でお願いします|お願いします)$/u, '');
}

export const VOICE_UNSUPPORTED_ANSWER = 'この質問にはまだ声で答えられません。研削の予定、研削に着いている部品、不適合、作業要領、画面の操作なら答えられます。';
export const VOICE_UNCLEAR_ANSWER = 'うまく聞き取れませんでした。もう一度、短く言ってください。';
// The board is current, site-wide and positive. Check the utterance as well as any rewritten question.
function outsideGrindingBoard(question: string) {
  const text = question.normalize('NFKC').replace(/\s/gu, '').replaceAll('研削工程', '研削');
  return /な(?:い|く|かった|し)|ません|ずに|以外|除[くいき]|未|無|じゃな|ではな/u.test(text)
    || /[a-z0-9]|[年月週]|[昨明翌先後前一二三四五六七八九十]日|[火水木金土日]曜|あした|あす|きのう|午[前後]/iu.test(text)
    || /切削|組[立付]|旋削|溶接|検査|工程|工場|[課係]|品番|図番|製番(?:付|つき|指定)/u.test(text);
}

const DIRECT_TYPES: ReadonlyArray<VoiceRoute['type']> = ['grinding_schedule', 'grinding_arrived', 'operation_guide', 'unclear', 'unsupported'];

type StoreContext<R, C> = {
  db: PrismaClient;
  get: (consultationId: string) => Promise<C | null>;
  failure: (consultationId: string, reasonCode: string) => Promise<R>;
  appendReceipt: (route: string, question: string) => void;
};

type VoiceReadyResponse<C> = {
  status: 'ready'; message: string; evidence: ConsultationEvidence[]; evidenceVisible: false; evidenceVisibleIds: string[]; recordIds: string[];
  needsClarification: boolean; clarificationMessage: string | null; consultationId: string; consultation: C;
};

function decisionTurn(decision: VoiceDecision, elapsedMs: number): VoiceTurn {
  const { type, reading, source, confidence } = decision.best;
  const question = decision.choice ? decision.original : decision.confirmed ? confirmedQuestion(decision.best) : decision.best.question;
  const correctedQuestion = question !== decision.original ? question : null;
  const direct = type === 'grinding_schedule' || type === 'grinding_arrived'
    ? !outsideGrindingBoard(decision.original) && !outsideGrindingBoard(question)
    : DIRECT_TYPES.includes(type);
  return {
    route: { type, restatement: voicePatterns[type].restatement, correctedQuestion },
    question, reading, decision, direct: !decision.choice && direct,
    diagnostic: { type, elapsedMs, corrected: Boolean(correctedQuestion), source, confidence,
      candidateMs: Math.round(elapsedMs), understandingMs: elapsedMs, conditions: reading.conditions }
  };
}

/** 音声は手元の読みと情報源だけで振り分ける。 */
export class BusinessHermesVoiceAnswer {
  private readonly router: Pick<BusinessHermesVoiceRouter, 'route'>;
  private readonly grinding: Pick<BusinessHermesGrindingAnswer, 'answer'>;

  private readonly understanding: BusinessHermesVoiceUnderstanding;

  constructor(deps: { db?: PrismaClient; router?: Pick<BusinessHermesVoiceRouter, 'route'>; grinding?: Pick<BusinessHermesGrindingAnswer, 'answer'> } = {}) {
    this.understanding = new BusinessHermesVoiceUnderstanding(deps.db);
    this.router = deps.router ?? new BusinessHermesVoiceRouter();
    this.grinding = deps.grinding ?? new BusinessHermesGrindingAnswer();
  }

  /** measurement には振り分けの種類と時間を voiceRoute として残す(本番の記録で前後を比べるため)。 */
  async route(input: { message: string; voice: BusinessHermesVoiceInput; clientDeviceId?: string; history: ReadonlyArray<{ role: string; content: string; recordIds?: readonly string[]; searchDiagnostics?: ReadonlyArray<Record<string, unknown>> }>; signal?: AbortSignal;
    pendingVoice?: PendingVoiceChoice; selection?: { option: string };
    records?: VoiceRecords; measurement?: Record<string, unknown> }): Promise<VoiceTurn> {
    const { message, voice, history, records, pendingVoice, selection } = input;
    const reply = spokenReply(message);
    const filling = pendingVoice && !pendingVoice.options.length && pendingVoice.prompt === voiceQuestion({ ...pendingVoice, prompt: undefined })
      && !cancelsVoiceChoice(message);
    if (pendingVoice && (selection || filling)) {
      const started = performance.now();
      const decision = await confirmVoiceChoice(pendingVoice, selection?.option ?? reply, this.understanding, input.clientDeviceId);
      if (decision) {
        const resumed = decisionTurn(decision, performance.now() - started);
        const repeated = pendingVoice.repeated && decision.choice && voiceQuestion(decision.choice) === pendingVoice.prompt;
        return record(repeated ? retryTurn(resumed) : resumed, input.measurement);
      }
    }
    const repetitionLoop = isRepetitionLoop(message);
    const previousQuestion = history.slice().reverse().find(entry => entry.role === 'user' && !isRepetitionLoop(entry.content))?.content;
    const last = history.at(-1);
    const decision = await interpretVoice({ message, speechAlternatives: voice.speechAlternatives, previousQuestion, repetitionLoop,
      previousRecordIds: last?.role === 'assistant' ? last.recordIds : undefined }, this.understanding, input.clientDeviceId);
    const turn = decisionTurn(decision, decision.candidateMs);
    const text = compactVoiceText(message);
    if (pendingVoice && cancelsVoiceChoice(message)) return record(retryTurn(turn), input.measurement);
    if (pendingVoice && decision.best.type === 'unclear') return record(retryTurn(turn, VOICE_UNCLEAR_ANSWER), input.measurement);
    const fragment = decision.best.type === 'unsupported' ||
      (decision.best.type === 'complex' && !voiceWords.complex.test(text) && !vocabularySubject({ message }).length);
    if (pendingVoice && !decision.choice && decision.best.source === 'subject'
      && fragment && !/[はかてす？?]$/u.test(message)) {
      // A fragment that did not form a new question may be prompted once more.
      if (pendingVoice.repeated) return record(retryTurn(turn), input.measurement);
      return record(decisionTurn({ ...decision, choice: pendingVoice, status: 'clarify' }, decision.candidateMs), input.measurement);
    }
    if (pendingVoice?.repeated && decision.choice && voiceQuestion(decision.choice) === last?.content) {
      return record(retryTurn(turn), input.measurement);
    }
    if (last?.role === 'assistant' && last.searchDiagnostics?.some(item => item.kind === 'business-hermes-route-v1'
      && item.direct === false && (item.route === 'voice_nonconformity' || item.route === 'voice_record_search'))
      && !decision.choice && text.length <= 20 && fragment) {
      if (/^(?:第?[\d一二三四五六七八九十]+(?:件目|番目)|(?:もっと|もう少し)?詳しく|(?:その|この|前の|次の|同じ|続き|詳細))/u.test(text)) {
        const best = { ...decision.best, type: 'record_search' as const, question: message, reading: { conditions: {} } };
        return record(decisionTurn({ ...decision, status: 'decided', best }, decision.candidateMs), input.measurement);
      }
      if (decision.status === 'unsupported' && decision.best.source === 'subject') {
        return record(retryTurn(turn, 'どの件についてですか。'), input.measurement);
      }
    }
    if (repetitionLoop) turn.diagnostic.repetitionLoop = true;
    if (!decision.choice && !turn.route?.correctedQuestion && decision.best.source === 'subject' && decision.best.type === 'nonconformity'
      && records?.worker?.isEnabled() && !input.signal?.aborted) {
      turn.prefetch = startRecordPrefetch(records, turn.question, decision.best.reading);
    }
    return record(turn, input.measurement);
  }

  /**
   * 声の振り分けを通らない質問(声の印が無い、聞き返しや選択の途中)のうち、Whisper の繰り返し崩れの疑いがあるものだけ
   * 業務 LLM に確かめ、意味が通らない(unclear)ならすぐ聞き直す turn を返す。それ以外は null で、今の経路のまま。
   * 崩れた文のまま資料を探して 52 秒かかった(2026-12-12)ため。列挙・比較の質問も繰り返しが多いので、数字だけでは決めない。
   */
  async repetitionTurn(input: { message: string; history: ReadonlyArray<{ role: string; content: string }>; signal?: AbortSignal;
    measurement?: Record<string, unknown> }): Promise<VoiceTurn | null> {
    if (!isRepetitionLoop(input.message)) return null;
    // Only unmarked (screen) input retains the original LLM repetition check.
    const started = performance.now();
    const previousQuestion = input.history.slice().reverse().find(entry => entry.role === 'user' && !isRepetitionLoop(entry.content))?.content;
    const route = await this.router.route({ message: input.message, previousQuestion, repetitionLoop: true, signal: input.signal });
    if (route?.type !== 'unclear') return null;
    return record({ route, question: route.correctedQuestion ?? input.message, direct: true,
      diagnostic: { type: route.type, elapsedMs: performance.now() - started, corrected: Boolean(route.correctedQuestion),
        source: 'llm', confidence: 0, understandingMs: 0, conditions: {}, repetitionLoop: true } }, input.measurement);
  }

  async directText(turn: VoiceTurn, clientDeviceId: string | undefined): Promise<string | null> {
    const type = turn.route?.type;
    if (type === 'unsupported') return VOICE_UNSUPPORTED_ANSWER;
    if (type === 'unclear') return VOICE_UNCLEAR_ANSWER;
    if (type !== 'grinding_schedule' && type !== 'grinding_arrived') return null;
    const started = performance.now();
    try {
      return (await this.grinding.answer(type, clientDeviceId, turn.route!.restatement, turn.diagnostic))?.message ?? null;
    } catch (error) {
      logger.warn({ err: error }, 'Business Hermes voice grinding answer failed');
      return null;
    } finally {
      turn.diagnostic.answerMs = Math.round(performance.now() - started);
    }
  }

  async store<R, C>(context: StoreContext<R, C>, consultationId: string, answer: string, turn: AnswerTurn,
    measurement: { answerMessageId?: string } | undefined, title: string | undefined, search?: HermesTrialAnswer): Promise<R | VoiceReadyResponse<C>> {
    const evidence = search ? voiceEvidence(search) : [];
    const recordIds = evidence.map(evidenceKey);
    const needsClarification = Boolean(turn.retry) || search?.status === 'clarification';
    const route = `voice_${turn.route?.type ?? 'unknown'}`;
    const answerMessage = await context.db.businessHermesConsultationMessage.create({ data: {
      consultationId, role: 'assistant', content: answer,
      evidence: search ? { items: evidence, visible: false, visibleIds: [], recordIds } as Prisma.InputJsonValue : [],
      searchDiagnostics: [{ kind: 'business-hermes-route-v1', route, direct: !search }]
    } });
    if (!search) context.appendReceipt(route, turn.question);
    if (measurement) measurement.answerMessageId = answerMessage.id;
    await context.db.businessHermesConsultation.update({ where: { id: consultationId }, data: {
      // An unclear turn keeps Hermes's open question so the next answer still continues it; a garbled text never becomes the title.
      ...(title && turn.route?.type !== 'unclear' ? { title: title.slice(0, 200) } : {}),
      ...(turn.route?.type === 'unclear' && !turn.retry ? {} : { openQuestions: [] }) } });
    const updated = await context.get(consultationId);
    if (!updated) return context.failure(consultationId, 'HERMES_CONSULTATION_NOT_FOUND');
    return { status: 'ready' as const, message: answer, evidence, evidenceVisible: false, evidenceVisibleIds: [], recordIds,
      needsClarification, clarificationMessage: needsClarification ? answer : null, consultationId, consultation: updated };
  }
}


// Voice skips the choice step, so the turn is timed as an answer.
function record(turn: VoiceTurn, measurement: Record<string, unknown> | undefined): VoiceTurn {
  if (measurement) { measurement.voiceRoute = turn.diagnostic; measurement.phase = 'answer'; }
  return turn;
}

function retryTurn(turn: VoiceTurn, retry = 'もう一度言ってください。'): VoiceTurn {
  return { ...turn, retry, direct: true, decision: undefined, route: { type: 'unclear', correctedQuestion: null, restatement: voicePatterns.unclear.restatement },
    diagnostic: { ...turn.diagnostic, type: 'unclear' } };
}

export const VOICE_CHOICE_KIND = 'business-hermes-voice-choice-v1';
const CONFIRMED_KIND = 'business-hermes-voice-confirmed-v1';

export function pendingVoiceChoice(messages: ReadonlyArray<{ role: string; content: string; searchDiagnostics: unknown }>): PendingVoiceChoice | undefined {
  const previous = messages.at(-2);
  if (previous?.role !== 'user' || !Array.isArray(previous.searchDiagnostics)) return;
  const choice = previous.searchDiagnostics.find(item => item?.kind === VOICE_CHOICE_KIND)?.choice as VoiceChoice | undefined;
  if (!choice) return;
  const repeated = messages.at(-3)?.content === messages.at(-1)?.content;
  let original = previous.content;
  const confirmed: string[] = [];
  for (let i = messages.length - 2; i >= 0; i -= 2) {
    const user = messages[i]!;
    const answer = Array.isArray(user.searchDiagnostics) && user.searchDiagnostics.find(item => item?.kind === CONFIRMED_KIND);
    if (answer) { confirmed.push(answer.field); original = answer.original; }
    else if (messages[i - 1]?.content !== messages[i + 1]?.content) { original = user.content; break; }
  }
  return { ...choice, original, confirmed, repeated, prompt: messages.at(-1)?.content };
}

export function spokenVoiceSelection(choice: VoiceChoice, prompt: string, message: string) {
  const term = spokenReply(message);
  if (!term || cancelsVoiceChoice(message)) return;
  const exact = choice.options.find(option => compactVoiceText(option) === term);
  if (exact) return { prompt, option: exact };
  const ordinal = term.match(/^([1-5])番(?:目)?$/u);
  const index = ordinal ? Number(ordinal[1]) - 1 : /^(最初|前のほう)$/u.test(term) ? 0
    : /^(最後|後の(?:ほう|方))$/u.test(term) ? choice.options.length - 1
    : choice.options.length === 1 && /^(はい|そう|それで)$/u.test(term) ? 0 : -1;
  if (choice.options[index]) return { prompt, option: choice.options[index] };
  const matches = choice.options.filter(option => compactVoiceText(option).includes(term));
  if (matches.length === 1 && term.length >= 2) return { prompt, option: matches[0]! };
}

export function voiceQuestion({ field, options, prompt, noun }: VoiceChoice) {
  if (prompt) return prompt;
  if (noun) return 'どの' + noun + 'ですか。';
  if (!options.length && field !== 'type' && field !== 'term' && field !== 'target') return 'どの' + fieldNames[field] + 'ですか。';
  if (field === 'term') {
    const numbered = options.map((term, index) => {
      const description = termDescription(term);
      return (index + 1) + '番 ' + term + (description ? '（' + description + '）' : '');
    });
    return numbered.join('、') + (options.length === 2 ? ' のどちらですか。' : ' のどれですか。') + '番号で答えてください。';
  }
  if (options.length === 1) return options[0] + 'でよいですか。';
  if (field === 'originDepartmentName') {
    const factories = options.map(option => option.match(/^(.+?工場)/u)?.[1]);
    const section = options[0]?.split(/工場|部/u).at(-1);
    if (section && options.length === 2 && factories.every(Boolean) && new Set(factories).size === 2
      && options.every(option => option.endsWith(section))) return factories.join('と') + 'のどちらの' + section + 'ですか。';
  }
  return options.length === 2 ? options.join('と') + 'のどちらですか。' : options.join('、') + 'のどれですか。';
}

// Pair only records returned by the worker, in display order. Never infer IDs from the answer text.
function voiceEvidence(result: HermesTrialAnswer) {
  const records = result.display?.records;
  const items = result.recordIds.map((key, index) => {
    const record = records?.length === result.recordIds.length ? records[index] : undefined;
    const fields = record?.fields ?? [];
    const values = Object.fromEntries(fields.map(field => [field.label, field.value]));
    const kind = key.split(':')[0]!;
    const title = values.不適合番号 || values.手順書名 || record?.sourceLabel || kind;
    return {
      kind, id: key.slice(kind.length + 1), title, partNumber: values.品番, partName: values.品名, machineName: values.機械名,
      nonconformityNo: values.不適合番号, discoveredOn: values.発見日, originDepartmentName: values.起因部署,
      condition: values.不適合内容, remarks: values.備考, disposition: values.処置内容, correctiveContent: values.個別是正内容,
      text: values.不適合内容 || fields.map(field => field.label + ': ' + field.value).join('\n') ||
        (result.recordIds.length === 1 ? result.answer : title)
    };
  });
  return projectTrustedEvidence(items, new Set(), true);
}

function spokenRecords(result: HermesTrialAnswer, request: AnswerTurn) {
  const records = result.display?.records;
  if (result.status !== 'completed' || !records?.length || result.receipt?.plan &&
    (result.receipt.plan as { breakdown?: string }).breakdown) {
    return request.deviceScope ? request.deviceScope + 'の検索結果です。' + result.answer : result.answer;
  }
  const first = records[0]!;
  const label = records.every(record => record.sourceLabel === first.sourceLabel) ? first.sourceLabel : '記録';
  const department = request.department ? request.department.value + 'の' : '';
  const total = result.display?.coverage?.total;
  const count = total && total > records.length ? total + '件中' + records.length + '件を表示中' : records.length + '件';
  const summaries = records.map(({ fields }, index) => {
    const date = fields.find(field => field.role === 'date')?.value.replace(/^\d{4}-0?(\d+)-0?(\d+)$/u, '$1月$2日');
    const body = fields.find(field => field.role === 'body' && field.value.trim())?.value.trim().split(/[。！？!?\r\n]/u)[0];
    const detail = body && body.length > 48 ? body.slice(0, 48) + '…' : body;
    const summary = [date, detail].filter(Boolean).join('、');
    return summary ? (index + 1) + '件目は' + summary : '';
  });
  const lead = department + label + 'は' + count + (summaries[0] ? 'で、' + summaries[0] : '') + 'です';
  return [lead, ...summaries.slice(1)].filter(Boolean).join('。') + '。\n' + result.answer;
}

/** 声の記録検索を文字の記録検索と同じ worker で答えた結果を記録する。worker が使えないときは prepareVoiceAnswer が今の経路へ回す。 */
export async function answerVoiceRecords<R extends { status: string }, C>(context: StoreContext<R, C>, voiceAnswer: Pick<BusinessHermesVoiceAnswer, 'store'>, input: {
  result: HermesTrialAnswer; consultationId: string; request: AnswerTurn; commit?: () => void;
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
  const saved = await voiceAnswer.store(context, consultationId, spokenRecords(result, request), request, measurement, input.title, result);
  if (!input.signal?.aborted && saved.status === 'ready') input.commit?.();
  return saved;
}

/** 声の質問1つの時間を1行に残す。端末で測った長さ(voiceTiming)があれば同じ行に載せる。 */
export function logVoiceTiming(consultationId: string, voice: BusinessHermesVoiceInput,
  measurement: VoiceMeasurement & { userMessageId?: string; runId?: string }, receivedAt: string,
  result?: { status: string; message: string | null; clarificationMessage?: string | null }) {
  let firstSentenceMs: number | undefined;
  if (result?.status === 'ready' && (result.message || result.clarificationMessage)) {
    markVoiceSentence(measurement);
    firstSentenceMs = measurement.voiceRoute?.firstSentenceMs ?? Math.max(0, Date.now() - Date.parse(receivedAt));
  }
  const route = measurement.voiceRoute;
  const timing = voice.timing;
  snapshotVoicePrefetch(measurement);
  logger.info({
    voiceLateAnswer: measurement.voiceLateAnswer ?? false,
    acknowledgementMs: measurement.acknowledgementMs, lateAnswerMs: measurement.lateAnswerMs,
    lateAnswerStatus: measurement.lateAnswerStatus,
    kind: 'voice-timing', status: result?.status ?? 'error', utteranceId: timing?.utteranceId ?? null,
    speechEndToSendMs: timing?.speechEndToSendMs ?? null, transcribeMs: timing?.transcribeMs ?? null,
    consultationId, userMessageId: measurement.userMessageId ?? null, runId: measurement.runId ?? null,
    receivedAt, routeMs: route ? Math.round(route.elapsedMs) : null, source: route?.source ?? null,
    type: route?.type ?? null, searchMs: measurement.searchMs ?? null, planSource: measurement.planSource ?? null,
    voicePrefetch: measurement.voicePrefetch ?? 'none', voicePrefetchMs: measurement.voicePrefetchMs ?? null,
    candidateMs: route?.candidateMs ?? null, voicePrefetchWaitMs: measurement.voicePrefetchWaitMs ?? null,
    voicePrefetchElapsedAtResponseMs: measurement.voicePrefetchElapsedAtResponseMs ?? null,
    voicePrefetchPlanSource: measurement.voicePrefetchPlanSource ?? null,
    prebuilt: route?.prebuilt ?? null, answerMs: route?.answerMs ?? null,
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

// The read-only probe has a two-second network deadline. Leave room for storage and the response.
export async function voiceInferenceAvailable() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      probeBusinessLocalLlmAvailability().catch(() => false),
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 350); })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function storeUnavailableVoiceAnswer<R, C>(
  answer: Pick<BusinessHermesVoiceAnswer, 'store'>, context: StoreContext<R, C>, consultationId: string,
  message: string, turn: VoiceTurn | undefined, measurement: { answerMessageId?: string } | undefined,
  firstQuestion: boolean, signal: AbortSignal
) {
  signal.throwIfAborted();
  return answer.store(context, consultationId, 'いまは詳しく調べられません。' + VOICE_UNSUPPORTED_ANSWER,
    turn ?? { question: message, route: null }, measurement, firstQuestion ? message : undefined);
}

export function voiceRecordSummary(turn?: VoiceTurn, grounding?: BusinessHermesGroundedSearch) {
  if (!grounding?.conditions || !grounding.result || !turn?.route ||
    !['nonconformity', 'work_instruction', 'record_search'].includes(turn.route.type)) return null;
  const summary = groundedAnswerMessage(grounding, { recordCount: grounding.evidence.length, recordView: 'detail' });
  return summary ? { status: 'completed', output_text: JSON.stringify({ message: summary, needsClarification: false }) } : null;
}

export function voiceDisplayAnswer(answer: string, turn?: VoiceTurn, measurement?: VoiceMeasurement) {
  const scope = turn?.reading?.deviceScope;
  const displayAnswer = (scope ? scope + 'について、' : '') + answer;
  markVoiceSentence(measurement);
  return displayAnswer;
}

export function voiceChoiceDiagnostics(choice: VoiceChoice | undefined, pendingVoice: PendingVoiceChoice | undefined,
  selection: { option: string; prompt: string } | undefined, message: string, voiceTurn?: VoiceTurn) {
  return [
    ...(choice ? [{ kind: VOICE_CHOICE_KIND, choice: { field: choice.field, options: choice.options, candidates: choice.candidates, ...(choice.noun ? { noun: choice.noun } : {}) } }] : []),
    ...(pendingVoice && voiceTurn?.decision?.confirmed ? [{
      kind: CONFIRMED_KIND, original: pendingVoice.original, field: pendingVoice.field, prompt: pendingVoice.prompt, reply: message,
      option: selection?.option ?? spokenReply(message), question: confirmedQuestion(voiceTurn.decision.best), type: voiceTurn.route?.type,
      via: voiceTurn.decision.best.via, conditions: voiceTurn.reading?.conditions
    }] : [])
  ];
}

export function askVoiceChoice<R>(choice: VoiceChoice, measurement: VoiceMeasurement | undefined,
  ask: (prompt: string, options: string[]) => R) {
  const prompt = voiceQuestion(choice);
  markVoiceSentence(measurement);
  return ask(prompt, choice.options);
}

export async function selectVoiceTurn(
  answer: Pick<BusinessHermesVoiceAnswer, 'route'> & Partial<Pick<BusinessHermesVoiceAnswer, 'repetitionTurn'>>,
  input: Omit<Parameters<BusinessHermesVoiceAnswer['route']>[0], 'voice'> & {
    voice?: BusinessHermesVoiceInput; scanValue?: string;
    canRoute: () => boolean;
  }
) {
  const { pendingVoice, voice, selection, scanValue, message, history, signal, measurement, clientDeviceId, records } = input;
  if (pendingVoice && (voice || selection)) return answer.route({ ...input, voice: voice ?? {} });
  if (selection || scanValue) return undefined;
  if (voice) return input.canRoute() ? answer.route({ message, voice, clientDeviceId, history, signal, measurement, records }) : undefined;
  // A garbled Whisper loop is asked again on the other paths too; the app does not mark every voice question yet.
  return await answer.repetitionTurn?.({ message, history, signal, measurement }) ?? undefined;
}
