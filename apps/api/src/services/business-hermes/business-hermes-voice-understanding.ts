import type { PrismaClient } from '@prisma/client';

import { jstDate, toJstDate } from '../../lib/jst-date.js';
import { logger } from '../../lib/logger.js';
import { bigramCosine, charBigrams } from '../../lib/text-bigrams.js';
import { REPETITION_LOOP_COVERAGE, repetitionCoverage } from '../assembly/procedure-speech-repetition.js';
import {
  applySourceCandidateSelection, BusinessHermesMcpService, requestedResultLimit,
  type BusinessHermesSourceCandidate, type BusinessHermesSourceResolution
} from './business-hermes-mcp.service.js';
import { voicePatterns, voiceWords, VOICE_QUESTION_TYPES, type VoiceQuestionType } from './business-hermes-voice-patterns.js';
import { classifyVocabulary, compactVoiceText, isRepetitionLoop, REPEATED_PHRASE, vocabularySubject, explicitIdentifiers, READABLE_PERIODS, vocabularyWords, voicePeriod } from './business-hermes-voice-vocabulary.js';
import type { VoiceRoute, VoiceRouteInput } from './business-hermes-voice-router.js';

type Example = { type: VoiceQuestionType; key: string; grams: Set<string> };
type Match = { type: VoiceQuestionType; score: number; confidence: number };
type VoiceConditions = {
  originDepartmentName?: string;
  originDepartmentCode?: string;
  partNumber?: string;
  machineName?: string;
  nonconformityNo?: string;
  shootingTarget?: string;
  seiban?: string;
  limit?: number;
  period?: string;
  dateFrom?: string;
  dateTo?: string;
};

export type VoiceReading = {
  conditions: VoiceConditions;
  deviceScope?: string;
  lookupFailed?: boolean;
  resolution?: BusinessHermesSourceResolution;
  /** Content words that neither the type's examples nor the read conditions explain. */
  unexplained?: string[];
};

const compact = compactVoiceText;

// Binary character bigrams. Identifier spelling and the requested quantity belong to the conditions.
function exampleKey(text: string): string {
  return compact(text).replace(/[A-Z0-9_-]*\d[A-Z0-9_-]*/g, '#');
}

// Runs of two or more kanji or katakana carry the subject and the conditions; kana and single characters are phrasing.
function contentWords(text: string): string[] {
  return exampleKey(text).match(/[\p{Script=Han}\p{Script=Katakana}ー]{2,}/gu) ?? [];
}

/** Words of the question that none of the given examples contains. They may change the subject or a condition. */
function unexplained(text: string, keys: readonly string[], readable: readonly string[] = [], matched: readonly string[] = []): string[] {
  // A looked-up term also explains a misheard word around it (機械化 for 機械課), as the lookup already did.
  const words = contentWords(text).filter(word => !keys.some(key => key.includes(word))
    && !readable.some(value => compact(value).includes(word))
    && !matched.some(term => compact(term).length >= 2 && word.includes(compact(term)) && word.length - compact(term).length <= 1));
  if (exampleKey(text).includes('#') && !keys.some(key => key.includes('#'))) words.push('#');
  return words;
}

const NEGATION = /^(?:違う|ちがう|いや|いいえ|そうじゃなく(?:て)?|じゃなくて)$/u;
export function cancelsVoiceChoice(message: string) {
  const text = compact(message).replace(/(?:です|ください)$/u, '');
  return NEGATION.test(text) || /^(?:やめて|取り消し|キャンセル)$/u.test(text);
}

export const LOOKED_UP = ['partNumber', 'originDepartmentName', 'shootingTarget', 'nonconformityNo', 'machineName'] as const;

const bigrams = charBigrams;

const seeds = new Map(VOICE_QUESTION_TYPES.flatMap(type =>
  voicePatterns[type].examples.map(text => [exampleKey(text), type] as const)));

function examples(entries: Map<string, VoiceQuestionType>): Example[] {
  return [...entries].map(([key, type]) => ({ type, key, grams: bigrams(key) }));
}

function nearest(text: string, corpus: Example[]): Match {
  const query = bigrams(exampleKey(text));
  const scores = new Map<VoiceQuestionType, number>();
  for (const { type, grams } of corpus) {
    const cosine = bigramCosine(query, grams);
    if (!cosine) continue;
    scores.set(type, Math.max(scores.get(type) ?? 0, cosine));
  }
  const [best, second] = [...scores].sort((a, b) => b[1] - a[1]);
  const [type, score] = best ?? ['unsupported', 0] as const;
  return { type, score, confidence: score - (second?.[1] ?? 0) };
}

// A question counts as answered only when no rephrase or correction followed it. The LLM's own label is not trusted alone.
const SETTLE_MS = 120_000;
type UserTurn = { consultationId: string; content: string; createdAt: Date };

function wasRephrased(turn: UserTurn, turns: readonly UserTurn[]): boolean {
  const next = turns
    .filter(t => t.consultationId === turn.consultationId && t.createdAt > turn.createdAt)
    .reduce<UserTurn | undefined>((a, t) => (!a || t.createdAt < a.createdAt ? t : a), undefined);
  if (!next || next.createdAt.getTime() - turn.createdAt.getTime() > SETTLE_MS) return false;
  // Short follow-ups are corrections such as 「違う、研削」; similar ones ask the same thing again.
  if (exampleKey(next.content).length <= 10 || NEGATION.test(compact(next.content.split(/[、,，]/u)[0] ?? ''))) return true;
  return bigramCosine(bigrams(exampleKey(turn.content)), bigrams(exampleKey(next.content))) >= 0.5;
}

function periodBounds(period: string, now: Date) {
  const today = toJstDate(now);
  if (period === '今日') return { dateFrom: jstDate(now), dateTo: jstDate(now) };
  if (period !== '先月' && period !== '今月') return {};
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth() - (period === '先月' ? 1 : 0);
  return {
    dateFrom: jstDate(new Date(Date.UTC(year, month, 1))),
    dateTo: jstDate(new Date(Date.UTC(year, month + 1, 0)))
  };
}

function selectDepartment(candidates: readonly BusinessHermesSourceCandidate[],
  device: { name: string; siteKey: string | null; location: string | null; site?: { displayName: string } | null } | null) {
  if (!device) return undefined;
  let remaining = candidates;
  for (const label of [device.siteKey?.trim(), device.site?.displayName.trim(), device.location?.trim(), device.name.trim()]) {
    if (!label || label.length < 2) continue;
    const matches = remaining.filter(c => c.value.includes(label) || label.includes(c.value) || label === c.code);
    if (matches.length === 1) return matches[0];
    if (matches.length) remaining = matches;
  }
  return undefined;
}

export class BusinessHermesVoiceUnderstanding {
  private corpus = examples(seeds);
  private refreshAt = 0;
  private readonly sources?: BusinessHermesMcpService;

  constructor(private readonly db?: PrismaClient) {
    if (db) this.sources = new BusinessHermesMcpService({ db });
  }

  // Refresh off the critical path. Keep the last good examples on a database failure.
  private async refresh() {
    if (!this.db || Date.now() < this.refreshAt) return;
    this.refreshAt = Infinity;
    try {
      const kind = 'business-hermes-learning-v1';
      // All recent user turns, so that the turn after each candidate can be checked for a rephrase.
      const rows = await this.db.businessHermesConsultationMessage.findMany({
        where: { role: 'user' },
        select: { consultationId: true, content: true, searchDiagnostics: true, createdAt: true },
        orderBy: { createdAt: 'desc' }, take: 500
      });
      const settled = Date.now() - SETTLE_MS;
      const entries = new Map(seeds);
      for (const row of rows) {
        if (!Array.isArray(row.searchDiagnostics) || row.createdAt.getTime() > settled) continue;
        if (wasRephrased(row, rows)) continue;
        for (const entry of row.searchDiagnostics) {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry) || entry.kind !== kind
            || entry.status !== 'ready' || entry.needsClarification !== false) continue;
          const route = entry.voiceRoute;
          // A corrected turn stores the correction, not the question it was read as.
          if (!route || typeof route !== 'object' || Array.isArray(route)
            || (route.source !== undefined && route.source !== 'llm') || route.corrected === true) continue;
          const type = VOICE_QUESTION_TYPES.find(t => t === route.type && t !== 'unsupported');
          const key = exampleKey(row.content);
          if (type && type !== 'unclear' && key.length >= 3 && key.length <= 200 && !entries.has(key)) entries.set(key, type);
        }
      }
      this.corpus = examples(entries);
    } catch (error) {
      logger.warn({ err: error }, 'Business Hermes voice examples unavailable');
    } finally {
      this.refreshAt = Date.now() + 60_000;
    }
  }

  private keys(type: VoiceQuestionType) {
    return this.corpus.filter(example => example.type === type).map(example => example.key);
  }

  classify(input: VoiceRouteInput): { route: VoiceRoute | null; confidence: number } {
    void this.refresh();
    const text = compact(input.message);
    const coverage = input.repetitionLoop === false ? 0 : repetitionCoverage(text);
    // Near-complete loops only. Partial repetitions may be comparisons or lists.
    if (coverage >= 0.8 || REPEATED_PHRASE.test(text)) {
      return { route: { type: 'unclear', restatement: voicePatterns.unclear.restatement, correctedQuestion: null }, confidence: 1 };
    }
    if (coverage >= REPETITION_LOOP_COVERAGE) return { route: null, confidence: 0 };
    const correction = input.message.split(/[、,，]/u).map(compact);
    const previous = input.previousQuestion;
    // Only an explicit denial resumes the previous question; 「明日、研削」 is a new question.
    const resume = previous && correction.length === 2 && text.length <= 10 && NEGATION.test(correction[0]!)
      && correction[1]!.length >= 2 && compact(previous).includes(correction[1]!);
    let question = resume ? previous : input.message;
    let match = nearest(question, this.corpus);
    if (!resume) {
      for (const alternative of input.speechAlternatives ?? []) {
        const next = nearest(alternative.text, this.corpus);
        if (next.score > match.score && next.confidence > match.confidence) {
          match = next;
          question = alternative.text;
        }
      }
    }
    const { type, score, confidence } = match;
    // A word that no example of the type contains (切削, 明日, 今週, an identifier) may change the subject or a condition.
    // Words outside the examples are checked in readConditions, after departments and machines are looked up.
    const confident = score >= 0.7 && confidence >= 0.16
      && (type === 'complex' || !voiceWords.complex.test(question));
    return { confidence, route: confident ? {
      type, restatement: voicePatterns[type].restatement, correctedQuestion: question === input.message ? null : question
    } : null };
  }

  // Partial matches are suggestions only. Re-run this lookup when a choice is resumed.
  async suggest(word: string, fields: readonly string[]) {
    fields = LOOKED_UP.filter(field => fields.includes(field));
    if (!this.sources || !this.db || !fields.length) return [];
    try {
      const result = await this.sources.resolveSourceCandidates(word, undefined, fields, true);
      const suggestions = result.fields.filter(f => fields.includes(f.field)).map(f => ({
        ...f, status: 'ambiguous' as const, selected: undefined,
        candidates: f.candidates.filter(c => compact(c.value).includes(word)).map(c => ({ ...c, matchedTerms: [word] }))
      })).filter(f => f.candidates.length);
      if (suggestions.length || !fields.includes('originDepartmentName') || !this.db.employee) return suggestions;
      const rows = await this.db.employee.findMany({
        where: { OR: [{ department: { contains: word } }, { section: { contains: word } }] },
        distinct: ['department', 'section'], select: { department: true, section: true }, take: 6
      });
      const names = [...new Set(rows.flatMap(row => [row.department, row.section])
        .filter((name): name is string => Boolean(name && compact(name).includes(word))))];
      const field = 'originDepartmentName';
      const kind = 'nonconformity' as const;
      return names.length ? [{ field, kind, status: 'ambiguous' as const, truncated: rows.length >= 6,
        candidates: names.map(value => ({ value, field, kind, source: 'Employee', matchedTerms: [word] })) }] : [];
    } catch (error) {
      logger.warn({ err: error }, 'Business Hermes voice suggestions unavailable');
      return [];
    }
  }

  async readConditions(type: VoiceQuestionType, question: string, clientDeviceId?: string, vocabulary = false): Promise<VoiceReading> {
    const fields: readonly string[] = voicePatterns[type].fields;
    const lookup = LOOKED_UP.some(field => fields.includes(field));
    const subject = vocabulary || lookup ? vocabularyWords(type) : [];
    const text = question.normalize('NFKC').toUpperCase();
    const conditions: VoiceConditions = {};
    if (fields.includes('limit')) conditions.limit = requestedResultLimit(text);
    if (fields.includes('period')) {
      const period = voicePeriod(text);
      if (period) Object.assign(conditions, { period }, periodBounds(period, new Date()));
    }
    const seiban = text.match(/製番\s*([A-Z0-9][A-Z0-9_-]{2,})/)?.[1];
    if (fields.includes('seiban') && seiban) conditions.seiban = seiban;
    if (!lookup) {
      if (type === 'complex' || type === 'unclear') return { conditions };
      // Split adjacent dictionary words before grouping runs of kanji. Full coverage is
      // still required by classifyVocabulary, including particles and qualifiers.
      const remainder = [...subject].sort((a, b) => b.length - a.length).reduce((rest, word) => rest.replaceAll(word, ' '), text);
      return { conditions, unexplained: unexplained(remainder, this.keys(type)) };
    }
    try {
      const [source, device] = await Promise.all([
        this.sources?.resolveSourceCandidates(text, undefined, fields) ?? {
          version: 1 as const, request: text, terms: [], requestedKinds: [], requestedLimit: requestedResultLimit(text),
          unresolvedConditions: [], fields: [], ambiguous: false
        },
        this.db && clientDeviceId && fields.includes('originDepartmentName') ? this.db.clientDevice.findUnique({
          where: { id: clientDeviceId }, select: { name: true, siteKey: true, location: true, site: { select: { displayName: true } } }
        }) : null
      ]);
      let resolution: BusinessHermesSourceResolution = { ...source, requestedLimit: conditions.limit ?? source.requestedLimit,
        ...(conditions.dateFrom ? { dateFrom: conditions.dateFrom, dateTo: conditions.dateTo } : {}) };
      let deviceScope: string | undefined;
      const department = source.fields.find(f => f.field === 'originDepartmentName');
      if (department?.status === 'ambiguous' && !department.truncated) {
        const byDevice = selectDepartment(department.candidates, device);
        const selected = byDevice ?? (department.candidates.length === 1 ? department.candidates[0] : undefined);
        if (selected) {
          resolution = applySourceCandidateSelection(resolution, [selected]);
          if (resolution.fields.some(f => f.field === department.field && f.status !== 'resolved')) return { conditions, lookupFailed: true };
          deviceScope = byDevice?.value;
        }
      }
      for (const { field, selected } of resolution.fields) {
        if (!selected || !fields.includes(field)) continue;
        Object.assign(conditions, { [field]: selected.value });
        if (field === 'originDepartmentName' && selected.code) conditions.originDepartmentCode = selected.code;
      }
      // An explicit identifier can also have zero active records. Keep its exact filter.
      const { partNumber: part, nonconformityNo: number } = explicitIdentifiers(text);
      if (part && fields.includes('partNumber')) {
        conditions.partNumber = part;
        if (conditions.nonconformityNo === part && !number) delete conditions.nonconformityNo;
      }
      if (number && fields.includes('nonconformityNo')) {
        conditions.nonconformityNo = number;
        if (conditions.partNumber === number && !part) delete conditions.partNumber;
      }
      // Every candidate counts as read, including an ambiguous department that is asked back.
      const candidates = resolution.fields.flatMap(({ candidates, selected }) => [...candidates, ...(selected ? [selected] : [])]);
      const matched = candidates.flatMap(c => c.matchedTerms);
      const read = [...subject, ...(vocabulary && conditions.machineName ? [voiceWords.machine] : []), ...candidates.flatMap(c => [c.value, ...c.matchedTerms]),
      ...(fields.includes('period') ? READABLE_PERIODS : []),
      ...(conditions.partNumber ? ['品番'] : []), ...(conditions.nonconformityNo ? [voiceWords.number] : [])];
      const keys = this.keys(type);
      if (vocabulary && (conditions.partNumber || conditions.nonconformityNo || (conditions.limit && voiceWords.count.test(text)))) keys.push('#');
      const unread = unexplained(text, keys, read, matched);
      return { conditions, resolution, deviceScope, ...(unread.length ? { unexplained: unread } : {}) };
    } catch (error) {
      logger.warn({ err: error }, 'Business Hermes voice candidate lookup failed');
      return { conditions, lookupFailed: true, unexplained: unexplained(text, this.keys(type), subject) };
    }
  }
}

/** 主題を見つけた後は、条件不足や読み残しを例文の近さで補わない。 */
export async function localVoiceRoute(input: VoiceRouteInput, reader?: BusinessHermesVoiceUnderstanding, clientDeviceId?: string) {
  const message = input.message;
  if (input.repetitionLoop === undefined) input = { ...input, repetitionLoop: isRepetitionLoop(message) };
  const subjects = reader ? vocabularySubject(input) : [];
  const subject = subjects.length === 1 ? subjects[0] : undefined;
  const fast = subjects.length ? undefined : reader?.classify(input);
  const type = subject ?? fast?.route?.type;
  const question = fast?.route?.correctedQuestion ?? message;
  let candidateMs = 0;
  const read = async (kind: VoiceQuestionType, text: string, vocabulary = false) => {
    const start = performance.now();
    const result = await reader?.readConditions(kind, text, clientDeviceId, vocabulary);
    candidateMs += performance.now() - start;
    return result;
  };
  const reading = type ? await read(type, question, Boolean(subject)) : undefined;
  const route = subject ? classifyVocabulary(input, reading, subjects) : fast?.route;
  return {
    route: reading?.unexplained?.length ? null : route ?? null, reading, question,
    source: subject ? 'vocabulary' as const : 'fast' as const, confidence: subject && route && !reading?.unexplained?.length ? 1 : fast?.confidence ?? 0,
    subjects, type,
    get candidateMs() { return candidateMs; },
    readAfterRouting: (kind: VoiceQuestionType, text: string) =>
      kind === type && text === question ? reading : read(kind, text)
  };
}
