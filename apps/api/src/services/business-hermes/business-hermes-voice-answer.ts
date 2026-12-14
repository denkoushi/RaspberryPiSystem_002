import type { Prisma, PrismaClient } from '@prisma/client';

import { projectTrustedEvidence, evidenceKey, type ConsultationEvidence } from './business-hermes-evidence.js';
import { logger } from '../../lib/logger.js';
import { REPETITION_LOOP_COVERAGE, repetitionCoverage } from '../assembly/procedure-speech-repetition.js';
import type { BusinessHermesSourceCandidate, BusinessHermesSourceResolution, BusinessHermesGroundedSearch, BusinessHermesMcpService } from './business-hermes-mcp.service.js';
import { hermesPrincipal, type HermesPrincipal, type HermesSearchTrialService, type HermesTrialAnswer, type VoiceSearchPrefetch } from './hermes-search-trial.service.js';
import { createReceiptLog, type ReceiptLog } from './hermes-search-receipt-log.js';
import { isOperationHowToQuestion, type KioskOperationGuideIndex } from '../assembly/kiosk-operation-guide.service.js';
import type { GuideFamily } from '../assembly/kiosk-operation-guide-subject.js';
import type { BusinessHermesConsultationCaller } from './business-hermes-consultation-owner.js';
import { BusinessHermesVoiceUnderstanding, localVoiceRoute, type VoiceReading } from './business-hermes-voice-understanding.js';
import { BusinessHermesGrindingAnswer } from './business-hermes-grinding-answer.js';
import type { PrebuiltStatus } from './business-hermes-prebuilt-answer.js';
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
  prefetch?: RecordPrefetch;
  diagnostic: { type: VoiceRoute['type'] | null; elapsedMs: number; corrected: boolean; repetitionLoop?: true;
    prebuilt?: PrebuiltStatus; answerMs?: number; candidateMs?: number;
    source: 'vocabulary' | 'fast' | 'llm'; confidence: number; understandingMs: number; conditions: VoiceReading['conditions']; firstSentenceMs?: number };
};

export type VoiceMeasurement = {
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
type AnswerTurn = { question: string; route: Pick<VoiceRoute, 'type'> | null; department?: { value: string; term: string } };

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
  // option: the department chosen after a spoken record search asked back. guideFollowUp: the turn continues an operation guide.
  pending?: { messages: VoiceHistory; option: string | undefined; guideFollowUp: boolean },
  records?: VoiceRecords
) {
  const voiceText = turn?.direct ? await answer.directText(turn, clientDeviceId) : null;
  if (voiceText) markVoiceSentence(measurement);
  const resolution = turn?.reading?.resolution;
  let departmentCandidate: BusinessHermesGroundedSearch | undefined;
  let recordTurn: AnswerTurn | undefined;
  const type = turn?.route?.type;
  const worker = records?.worker?.isEnabled() ? records.worker : undefined;
  if (turn && worker && (type === 'nonconformity' || type === 'record_search')) {
    const department = resolution?.fields.find(field => field.field === 'originDepartmentName');
    if (resolution && department?.status === 'ambiguous') {
      departmentCandidate = { resolution: { ...resolution, request: turn.question, ambiguous: true }, conditions: null, result: null, evidence: [] };
    } else {
      recordTurn = { question: turn.question, route: turn.route, department: department?.selected && departmentFilter(department.selected) };
    }
  }
  const recordRequest = !worker ? undefined : pending?.option ? selectedVoiceDepartment(pending.messages, pending.option)
    : pending?.guideFollowUp ? undefined : recordTurn;
  const prefetched = await useRecordPrefetch(turn, recordRequest === recordTurn ? recordRequest : undefined, measurement);
  const recordResult = prefetched ? prefetched.result : (recordRequest && records && worker ? await searchVoiceRecords(worker, recordRequest,
    records.consultationId, hermesPrincipal(records.caller), measurement) : null);
  // recordFallback: a record question the worker did not answer goes to the existing path as it is in production.
  const recordType = type === 'nonconformity' || type === 'work_instruction' || type === 'record_search';
  return { voiceText, departmentCandidate, commit: prefetched?.commit, recordRequest: recordResult ? recordRequest : undefined, recordResult, recordFallback: recordType && !recordResult };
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
    records?: VoiceRecords; measurement?: Record<string, unknown> }): Promise<VoiceTurn> {
    return record(await this.classify(input.message, input.voice, input.history, input.signal, input.clientDeviceId, input.records), input.measurement);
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
    signal: AbortSignal | undefined, clientDeviceId?: string, records?: VoiceRecords): Promise<VoiceTurn> {
    const started = performance.now();
    const repetitionLoop = isRepetitionLoop(message);
    const previousQuestion = history.slice().reverse().find((entry) => entry.role === 'user' && !isRepetitionLoop(entry.content))?.content;
    const input = { message, speechAlternatives: voice?.speechAlternatives,
      ...(previousQuestion ? { previousQuestion } : {}), ...(repetitionLoop ? { repetitionLoop } : {}), signal };
    const local = await localVoiceRoute({ ...input, repetitionLoop }, voice && this.understanding, clientDeviceId);
    let { route, question, reading } = local;
    const source = route ? local.source : 'llm';
    let understandingMs = performance.now() - started;
    let prefetch: RecordPrefetch | undefined;
    if (!route) {
      const routing = this.router.route(input);
      if (local.initial && records?.worker?.isEnabled() && !signal?.aborted) prefetch = startRecordPrefetch(records, message, local.initial);
      route = await routing;
      question = route?.correctedQuestion ?? message;
      const rereadStarted = performance.now();
      reading = await local.readAfterRouting(route?.type ?? 'complex', question);
      understandingMs += performance.now() - rereadStarted;
    }
    const finished = performance.now();
    const type = route?.type;
    const direct = type === 'grinding_schedule' || type === 'grinding_arrived'
      ? !outsideGrindingBoard(message) && !outsideGrindingBoard(question)
      : type !== undefined && DIRECT_TYPES.includes(type);
    const turn: VoiceTurn = {
      route, question, reading, prefetch,
      direct,
      diagnostic: { type: route?.type ?? null, elapsedMs: finished - started, corrected: Boolean(route?.correctedQuestion),
        source, confidence: local.confidence, candidateMs: Math.round(local.candidateMs),
        understandingMs, conditions: reading?.conditions ?? {},
        ...(repetitionLoop ? { repetitionLoop: true as const } : {}) }
    };
    if (source === 'vocabulary' && process.env.BUSINESS_HERMES_VOICE_SHADOW_ROUTE !== '0') {
      shadowRoutes.set(turn.diagnostic, () => this.router.route({ ...input, signal: undefined }));
    }
    return turn;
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
    const needsClarification = search?.status === 'clarification';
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
      ...(turn.route?.type === 'unclear' ? {} : { openQuestions: [] }) } });
    const updated = await context.get(consultationId);
    if (!updated) return context.failure(consultationId, 'HERMES_CONSULTATION_NOT_FOUND');
    return { status: 'ready' as const, message: answer, evidence, evidenceVisible: false, evidenceVisibleIds: [], recordIds,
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

type VoiceHistory = ReadonlyArray<{ role: string; searchDiagnostics: ReadonlyArray<Record<string, unknown>> }>;

function pendingVoiceSearch(messages: VoiceHistory) {
  const previous = messages.at(-2);
  if (previous?.role !== 'user') return;
  return previous.searchDiagnostics.find(item =>
    item.kind === 'business-hermes-source-resolution-v1' && item.voiceRecord === true);
}

export function spokenDepartmentSelection(messages: VoiceHistory, confirmation: { prompt: string; options?: readonly string[] }, message: string) {
  if (!pendingVoiceSearch(messages)) return;
  const term = message.normalize('NFKC').replace(/[\s。、!?]/gu, '').replace(/(?:です|でお願いします|お願いします)$/u, '');
  if (!term) return;
  const matches = confirmation.options?.filter(option => option.normalize('NFKC').includes(term));
  if (matches?.length === 1) return { prompt: confirmation.prompt, option: matches[0]! };
}

export function departmentQuestion(options: readonly string[] = []) {
  const factories = options.map(option => option.match(/^(.+?工場)/u)?.[1]);
  const section = options[0]?.split(/工場|部/u).at(-1);
  if (section && options.length === 2 && factories.every(Boolean) && new Set(factories).size === 2
    && options.every(option => option.endsWith(section))) return factories.join('と') + 'のどちらの' + section + 'ですか。';
  return options.join('、') + 'のどれですか。';
}

function selectedVoiceDepartment(messages: VoiceHistory, option: string): AnswerTurn | undefined {
  const diagnostic = pendingVoiceSearch(messages);
  const resolution = diagnostic?.resolution as BusinessHermesSourceResolution | undefined;
  const department = resolution?.fields.find(field => field.field === 'originDepartmentName');
  const selected = department?.candidates.find(candidate => candidate.value === option);
  if (resolution && selected) return {
    question: resolution.request, department: departmentFilter(selected),
    route: { type: diagnostic?.voiceType === 'nonconformity' ? 'nonconformity' : 'record_search' }
  };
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
    (result.receipt.plan as { breakdown?: string }).breakdown) return result.answer;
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

const shadowRoutes = new WeakMap<VoiceTurn['diagnostic'], () => Promise<VoiceRoute | null>>();

/** 声の質問1つの時間を1行に残す。端末で測った長さ(voiceTiming)があれば同じ行に載せる。 */
export function logVoiceTiming(consultationId: string, voice: BusinessHermesVoiceInput,
  measurement: VoiceMeasurement & { userMessageId?: string; runId?: string }, receivedAt: string,
  result?: { status: string; message: string | null }) {
  let firstSentenceMs: number | undefined;
  if (result?.status === 'ready' && result.message) {
    markVoiceSentence(measurement);
    firstSentenceMs = measurement.voiceRoute?.firstSentenceMs ?? Math.max(0, Date.now() - Date.parse(receivedAt));
  }
  const route = measurement.voiceRoute;
  const timing = voice.timing;
  const shadow = route && shadowRoutes.get(route);
  if (route && shadow && result?.status === 'ready') {
    shadowRoutes.delete(route);
    const ids = { consultationId, userMessageId: measurement.userMessageId, vocabularyType: route.type };
    setImmediate(async () => {
      const start = performance.now();
      let llmType = null;
      try { llmType = (await shadow())?.type ?? null; } catch { /* 計測だけの失敗 */ }
      logger.info({ ...ids, llmType, llmMs: Math.round(performance.now() - start) }, 'Business Hermes voice shadow route');
    });
  }
  snapshotVoicePrefetch(measurement);
  logger.info({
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
