import type { PrismaClient } from '@prisma/client';

import { jstDate, toJstDate } from '../../lib/jst-date.js';
import { logger } from '../../lib/logger.js';
import { REPETITION_LOOP_COVERAGE, repetitionCoverage } from '../assembly/procedure-speech-repetition.js';
import { MACHINE_SHOP_DEPARTMENT_CODE } from '../scaw-stfutekigo/scaw-stfutekigo-read.service.js';
import {
  applySourceCandidateSelection, BusinessHermesMcpService, requestedResultLimit,
  type BusinessHermesGroundedSearch, type BusinessHermesSourceCandidate, type BusinessHermesSourceResolution
} from './business-hermes-mcp.service.js';
import { voicePatterns, VOICE_QUESTION_TYPES, type VoiceQuestionType } from './business-hermes-voice-patterns.js';
import type { VoiceRoute, VoiceRouteInput } from './business-hermes-voice-router.js';

type Example = { type: VoiceQuestionType; key: string; grams: Set<string> };
type Match = { type: VoiceQuestionType; score: number; confidence: number };
export type VoiceConditions = {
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
  resolution?: BusinessHermesSourceResolution;
  canAnswerDirectly?: boolean;
  /** Content words that neither the type's examples nor the read conditions explain. */
  unexplained?: string[];
  grounding?: BusinessHermesGroundedSearch;
};

function compact(text: string): string {
  return text.normalize('NFKC').toUpperCase().replace(/[\s、。，,.!?！？「」・…]/gu, '');
}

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
const READABLE_PERIODS = ['今日', '今月', '先月', '最近'];
const LOOKED_UP = ['partNumber', 'originDepartmentName', 'shootingTarget', 'nonconformityNo', 'machineName'] as const;

function bigrams(text: string): Set<string> {
  const grams = new Set<string>();
  for (let i = 1; i < text.length; i++) grams.add(text.slice(i - 1, i + 1));
  return grams;
}

const seeds = new Map(VOICE_QUESTION_TYPES.flatMap(type =>
  voicePatterns[type].examples.map(text => [exampleKey(text), type] as const)));

function examples(entries: Map<string, VoiceQuestionType>): Example[] {
  return [...entries].map(([key, type]) => ({ type, key, grams: bigrams(key) }));
}

function nearest(text: string, corpus: Example[]): Match {
  const query = bigrams(exampleKey(text));
  const scores = new Map<VoiceQuestionType, number>();
  for (const { type, grams } of corpus) {
    let overlap = 0;
    for (const gram of grams) if (query.has(gram)) overlap++;
    if (!overlap) continue;
    const cosine = overlap / Math.sqrt(query.size * grams.size);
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
  const a = bigrams(exampleKey(turn.content));
  const b = bigrams(exampleKey(next.content));
  let overlap = 0;
  for (const gram of b) if (a.has(gram)) overlap++;
  return a.size > 0 && b.size > 0 && overlap / Math.sqrt(a.size * b.size) >= 0.5;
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
  const owner = remaining.filter(c => c.code === MACHINE_SHOP_DEPARTMENT_CODE);
  return owner.length === 1 ? owner[0] : undefined;
}

export class BusinessHermesVoiceUnderstanding {
  private corpus = examples(seeds);
  private refreshAt = 0;
  private readonly sources: BusinessHermesMcpService;

  constructor(private readonly db: PrismaClient) {
    this.sources = new BusinessHermesMcpService({ db });
  }

  // Refresh off the critical path. Keep the last good examples on a database failure.
  private async refresh() {
    if (Date.now() < this.refreshAt) return;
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
    if (coverage >= 0.8 || /^(.{1,20})\1{2,}$/u.test(text)) {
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
      && (type === 'complex' || !/何件|比較|比べ|集計/u.test(question));
    return { confidence, route: confident ? {
      type, restatement: voicePatterns[type].restatement, correctedQuestion: question === input.message ? null : question
    } : null };
  }

  async readConditions(type: VoiceQuestionType, question: string, clientDeviceId?: string): Promise<VoiceReading> {
    const fields: readonly string[] = voicePatterns[type].fields;
    const text = question.normalize('NFKC').toUpperCase();
    const conditions: VoiceConditions = {};
    if (fields.includes('limit')) conditions.limit = requestedResultLimit(text);
    if (fields.includes('period')) {
      const period = text.match(/今日|今月|先月|最近/u)?.[0];
      if (period) Object.assign(conditions, { period }, periodBounds(period, new Date()));
    }
    const seiban = text.match(/製番\s*([A-Z0-9][A-Z0-9_-]{2,})/)?.[1];
    if (fields.includes('seiban') && seiban) conditions.seiban = seiban;
    if (!fields.some(field => (LOOKED_UP as readonly string[]).includes(field))) {
      if (type === 'complex' || type === 'unclear') return { conditions };
      // The grinding answers read no condition: 明日, 切削 or a 製番 would be answered as a different question.
      // Learned examples widen recognition (unexplained); only the seed examples define what the fixed answer covers.
      return { conditions, unexplained: unexplained(text, this.keys(type)),
        canAnswerDirectly: !unexplained(text, voicePatterns[type].examples.map(exampleKey)).length };
    }
    try {
      const [source, device] = await Promise.all([
        this.sources.resolveSourceCandidates(text, undefined, fields),
        clientDeviceId && fields.includes('originDepartmentName') ? this.db.clientDevice.findUnique({
          where: { id: clientDeviceId }, select: { name: true, siteKey: true, location: true, site: { select: { displayName: true } } }
        }) : null
      ]);
      let resolution: BusinessHermesSourceResolution = { ...source, requestedLimit: conditions.limit ?? source.requestedLimit,
        ...(conditions.dateFrom ? { dateFrom: conditions.dateFrom, dateTo: conditions.dateTo } : {}) };
      const department = source.fields.find(f => f.field === 'originDepartmentName');
      if (department?.status === 'ambiguous' && !department.truncated) {
        const selected = selectDepartment(department.candidates, device);
        if (selected) resolution = applySourceCandidateSelection(resolution, [selected]);
      }
      for (const { field, selected } of resolution.fields) {
        if (!selected || !fields.includes(field)) continue;
        Object.assign(conditions, { [field]: selected.value });
        if (field === 'originDepartmentName' && selected.code) conditions.originDepartmentCode = selected.code;
      }
      // An explicit identifier can also have zero active records. Keep its exact filter.
      const part = text.match(/品番\s*([A-Z0-9][A-Z0-9_-]{2,})/)?.[1];
      const number = text.match(/不適合番号\s*([A-Z0-9][A-Z0-9_-]*)/)?.[1];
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
      const read = [...candidates.flatMap(c => [c.value, ...c.matchedTerms]),
      ...(fields.includes('period') ? READABLE_PERIODS : []),
      ...(conditions.partNumber ? ['品番'] : []), ...(conditions.nonconformityNo ? ['不適合番号'] : [])];
      const unread = type === 'complex' ? [] : unexplained(text, this.keys(type), read, matched);
      if (unread.length) return { conditions, resolution, unexplained: unread };
      if (type === 'nonconformity' && !resolution.ambiguous) {
        if (resolution.unresolvedConditions.length || /昨日|先週|来月|\d+[年月日週]/u.test(text)
          || (text.match(/先月|今月|今日/g)?.length ?? 0) > 1) {
          return { conditions, resolution };
        }
        const identifiers = text.replace(/\d+\s*件/g, '').match(/[A-Z0-9_-]*\d[A-Z0-9_-]*/g) ?? [];
        const unknownIdentifier = identifiers.some(id => ![conditions.partNumber, conditions.nonconformityNo,
          conditions.machineName?.toUpperCase(), conditions.originDepartmentCode].includes(id));
        // The direct answer covers only what its seed examples ask and the conditions read above. Learned examples widen recognition only.
        const selected = resolution.fields.flatMap(({ selected }) => selected && fields.includes(selected.field) ? [selected] : []);
        const readable = [...READABLE_PERIODS, ...selected.flatMap(c => [c.value, ...c.matchedTerms]),
        ...(conditions.partNumber ? ['品番'] : []), ...(conditions.nonconformityNo ? ['不適合番号'] : [])];
        const seedKeys = voicePatterns.nonconformity.examples.map(exampleKey);
        if (unexplained(text, seedKeys, readable, selected.flatMap(c => c.matchedTerms)).length
          || unknownIdentifier || (!conditions.originDepartmentName && /[課部署](?:の|で|が|は|$)/u.test(text))
          || (!conditions.partNumber && text.includes('品番'))
          || (!conditions.nonconformityNo && text.includes('不適合番号'))
          || text.includes('製番')) {
          return { conditions, resolution };
        }
        return { conditions, resolution, canAnswerDirectly: true };
      }
      return { conditions, resolution };
    } catch (error) {
      logger.warn({ err: error }, 'Business Hermes voice candidate lookup failed');
      return { conditions };
    }
  }

  async nonconformities(question: string, reading: VoiceReading) {
    const { conditions, resolution } = reading;
    const { period, ...filters } = conditions;
    delete filters.seiban;
    const search = await this.sources.resolveAndSearchPlanned(question, { kind: 'nonconformity', ...filters });
    reading.grounding = resolution ? { ...search, resolution } : search;
    const rows = search.evidence;
    const subject = [conditions.originDepartmentName, conditions.partNumber && `品番${conditions.partNumber}`,
      conditions.machineName, conditions.nonconformityNo && `番号${conditions.nonconformityNo}`, period].filter(Boolean);
    const label = [...subject, '不適合'].join('の');
    if (!rows.length) return `${label}はありません。`;
    const total = Number(rows[0]?.sourceResultCount);
    const details = rows.map(row => [
      row.discoveredOn, row.partName ?? row.partNumber, `不適合番号${row.nonconformityNo}`, row.condition,
      row.remarks, row.correctiveContent && `是正内容は${row.correctiveContent}`, row.disposition && `処置は${row.disposition}`
    ].filter(Boolean).join('、'));
    const count = Number.isSafeInteger(total) && total > rows.length ? `全${total}件のうち${rows.length}件です` : `${rows.length}件です`;
    return `${label}${count}。${details.join('。')}。`;
  }
}
