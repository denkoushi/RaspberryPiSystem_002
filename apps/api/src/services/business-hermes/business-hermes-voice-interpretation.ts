import { questionTerms } from '../assembly/kiosk-operation-guide.service.js';
import { getSpeechHintWords, SPEECH_CHAT_CONTEXT } from '../assembly/procedure-speech-hints.js';
import { speechCandidates } from '../assembly/procedure-speech-reading.js';
import { addSpeechVocabulary, getSpeechIndex } from '../assembly/procedure-speech-vocabulary.js';
import { applySourceCandidateSelection } from './business-hermes-mcp.service.js';
import { businessHermesSourceDefinitionList } from './business-hermes-source-adapters.js';
import { voicePatterns, voiceWords, type VoiceQuestionType } from './business-hermes-voice-patterns.js';
import type { VoiceRouteInput } from './business-hermes-voice-router.js';
import { localVoiceRoute, type BusinessHermesVoiceUnderstanding, type VoiceReading } from './business-hermes-voice-understanding.js';
import { compactVoiceText, READABLE_PERIODS } from './business-hermes-voice-vocabulary.js';

type Slot = typeof voicePatterns[VoiceQuestionType]['fields'][number];
type Candidate = {
  question: string;
  via: 'heard' | 'speech' | 'reading';
  type: VoiceQuestionType;
  reading: VoiceReading;
  source: 'fast' | 'vocabulary' | 'subject';
  term?: string;
  score: number;
  confidence: number;
};

export type VoiceChoice = {
  original: string;
  candidates: Candidate[];
  field: Slot | 'type' | 'term';
  options: string[];
  confirmed: string[];
};

export type VoiceDecision = {
  status: 'decided' | 'clarify' | 'unsupported';
  best: Candidate;
  candidates: Candidate[];
  choice?: VoiceChoice;
  confirmed?: boolean;
  original: string;
};

function readings(input: VoiceRouteInput) {
  const texts = new Map<string, Candidate['via']>([[input.message, 'heard']]);
  if (!input.repetitionLoop) {
    for (const { text } of input.speechAlternatives ?? []) if (!texts.has(text)) texts.set(text, 'speech');
    const index = getSpeechIndex();
    if (index && input.message.length <= 400) {
      // Bound roster lookups, including when several homophones have many combinations.
      const { ranked } = speechCandidates(input.message, index);
      for (const { text } of ranked.filter(c => c.replacements.length).slice(0, 3)) {
        if (!texts.has(text)) texts.set(text, 'reading');
      }
    }
  }
  return texts;
}

const definitions = businessHermesSourceDefinitionList();
const speechWords = new Set<string>();
for (const hint of getSpeechHintWords(SPEECH_CHAT_CONTEXT)) addSpeechVocabulary(speechWords, hint);
const businessWords = new Set([
  ...speechWords,
  ...Object.values(voicePatterns).flatMap(pattern => [...pattern.subject.flat(), ...pattern.qualifiers]),
  ...definitions.flatMap(source => [
    ...source.requestHints,
    ...source.fields.filter(field => field.searchable).flatMap(field => field.meaning.match(/\p{Script=Han}{2,}/gu) ?? [])
  ])
].map(compactVoiceText));

function businessTerms(text: string) {
  const terms = new Set<string>();
  for (const word of businessWords) if (text.includes(word)) terms.add(word);
  // The live roster can be large. Look up whole terms, never a shared stem of a department.
  const index = getSpeechIndex();
  if (index) for (const word of questionTerms(text)) {
    if (index.words.has(word) || index.words.has(compactVoiceText(word))) terms.add(compactVoiceText(word));
  }
  return terms;
}

// Retain the subject for the record worker even when the vocabulary cannot read every condition.
// Never send an incomplete board query to the fixed, current board answer.
function fallback(message: string, subjects: VoiceQuestionType[], known: boolean, loop?: boolean): VoiceQuestionType {
  const text = compactVoiceText(message);
  const hints = definitions.filter(d => d.requestHints.some(h => text.includes(h)));
  const comparison = voiceWords.complex.test(text);
  if (loop && !comparison) return 'unclear';
  if (subjects.length > 1 || (comparison && known)) return 'complex';
  const subject = subjects[0] ?? hints[0]?.kind;
  if (subject === 'nonconformity' || subject === 'record_search' || subject === 'work_instruction' ||
    subject === 'operation_guide') return subject;
  return subject || known ? 'complex' : 'unsupported';
}

function values(candidate: Candidate, field: VoiceChoice['field']): string[] {
  if (field === 'term') return candidate.term ? [candidate.term] : [];
  if (field === 'type') return [voicePatterns[candidate.type].restatement];
  const { conditions, resolution } = candidate.reading;
  const resolved = resolution?.fields.find(f => f.field === field);
  if (resolved?.status === 'ambiguous') return resolved.candidates.map(c => c.value);
  const value = conditions[field];
  // requestedResultLimit also supplies a default when no count was spoken.
  if (field === 'limit') return voiceWords.count.test(candidate.question.normalize('NFKC')) ? [value + '件'] : [];
  return value === undefined ? [] : [String(value)];
}

function literal(original: string, candidate: Candidate, field: Slot, value: string) {
  const match = candidate.reading.resolution?.fields.find(f => f.field === field)?.candidates.find(c => c.value === value);
  // An explicit correction can resume the previous utterance with its original conditions.
  const heard = compactVoiceText(candidate.via === 'heard' ? candidate.question : original);
  if (match) return match.matchedTerms.some(term =>
    compactVoiceText(value).includes(compactVoiceText(term)) && heard.includes(compactVoiceText(term)));
  if (field === 'limit') return candidate.question.normalize('NFKC').match(voiceWords.count)?.[1] === heard.match(voiceWords.count)?.[1];
  return heard.includes(compactVoiceText(value));
}

type Interpretation = { candidate: Candidate; text: string; words: Set<string>; hasSubject: boolean };

function isCondition({ candidate }: Interpretation, word: string) {
  return READABLE_PERIODS.includes(word) || voicePatterns[candidate.type].fields.some(field =>
    values(candidate, field).some(value => compactVoiceText(value).includes(word)));
}

function ambiguousTarget(first: Interpretation, next: Interpretation, word: string, other: string, before: string, after: string) {
  if (first.candidate.type !== 'complex' || next.candidate.type !== 'complex') return true;
  // A common aggregate request or a uniquely recognized subject/phrase already
  // gives the complex route a scope. Do not interrupt it for a modifier alone.
  if (voiceWords.complex.test(first.text) || first.hasSubject !== next.hasSubject) return false;
  const phrase = (reading: Interpretation, term: string) => [...reading.words].some(hint =>
    speechWords.has(hint) && hint.length > term.length && hint.includes(term));
  if (phrase(first, word) !== phrase(next, other)) return false;
  // Distinguish the topic/object of an action from a condition marked by で.
  if (!before && !after || /[をはが]$/u.test(before)) return true;
  if (before.endsWith('で') || after.startsWith('で')) return false;
  return [...first.words].some(w => !READABLE_PERIODS.includes(w) && (before.includes(w) || after.includes(w)));
}

// Compare whole words at the same position. A common character may belong to
// both words, and alternatives need not carry replacement offsets.
function markDisputedTerms([first, ...others]: Interpretation[]) {
  if (!first || !others.length) return;
  const { text, words } = first;
  for (const word of [...words].sort((a, b) => a.length - b.length)) {
    if (isCondition(first, word)) continue;
    for (let pos = text.indexOf(word); pos >= 0; pos = text.indexOf(word, pos + word.length)) {
      const before = text.slice(0, pos);
      const after = text.slice(pos + word.length);
      for (const next of others) {
        if (!next.text.startsWith(before) || !next.text.endsWith(after)) continue;
        const other = next.text.slice(pos, next.text.length - after.length);
        if (other === word || !next.words.has(other) || isCondition(next, other)) continue;
        if (!ambiguousTarget(first, next, word, other, before, after)) continue;
        first.candidate.term = word;
        next.candidate.term = other;
      }
      if (first.candidate.term) return;
    }
  }
}

function decide(original: string, candidates: Candidate[], confirmed: string[] = []): VoiceDecision {
  const best = candidates[0]!;
  const result = { original, candidates, best, confirmed: confirmed.length > 0 };
  if (best.type === 'unsupported') return { ...result, status: 'unsupported' };
  for (const field of ['term', 'type', ...voicePatterns[best.type].fields] as const) {
    if (confirmed.includes(field)) continue;
    const options = [...new Set(candidates.flatMap(c => values(c, field)))];
    if (!options.length) continue;
    if (field === 'originDepartmentName' && options.length > 1) {
      const scoped = candidates.filter(c => c.reading.deviceScope);
      if (scoped.length < candidates.length && new Set(scoped.map(c => c.reading.deviceScope)).size === 1) return decide(original, scoped, confirmed);
    }
    if (options.length === 1) {
      const value = options[0]!;
      const matching = candidates.filter(c => values(c, field).includes(value));
      if (field === 'type' || field === 'term' || matching.some(c => literal(original, c, field, value) ||
        (field === 'originDepartmentName' && c.reading.deviceScope === value))) {
        if (!matching.includes(best)) return decide(original, matching, confirmed);
        continue;
      }
    }
    return { ...result, status: 'clarify', choice: { original, candidates, field, options: options.slice(0, 5), confirmed } };
  }
  return { ...result, status: 'decided' };
}

export function confirmVoiceChoice(choice: VoiceChoice, option?: string): VoiceDecision {
  const { field, original, candidates, confirmed } = choice;
  if (!option || !choice.options.includes(option)) return { original, best: candidates[0]!, candidates, status: 'clarify', choice };
  const matches = candidates.filter(c => values(c, field).includes(option)).map(candidate => {
    const { reading } = candidate;
    const resolution = reading.resolution;
    const selected = resolution?.fields.find(f => f.field === field && f.status === 'ambiguous')
      ?.candidates.find(c => c.value === option);
    if (!resolution || !selected) return candidate;
    const conditions = { ...reading.conditions, [field]: selected.value };
    if (field === 'originDepartmentName' && selected.code) conditions.originDepartmentCode = selected.code;
    return { ...candidate, reading: { ...reading, conditions, resolution: applySourceCandidateSelection(resolution, [selected]) } };
  });
  return decide(original, matches, [...confirmed, field]);
}

export async function interpretVoice(input: VoiceRouteInput, reader: BusinessHermesVoiceUnderstanding, deviceId?: string) {
  const started = performance.now();
  const texts = readings(input);
  // Two explicit periods in a single utterance also represent two possible readings.
  const periods = READABLE_PERIODS.filter(period => input.message.includes(period));
  if (periods.length > 1 && !voiceWords.complex.test(input.message)) {
    const first = Math.min(...periods.map(p => input.message.indexOf(p)));
    const end = Math.max(...periods.map(p => input.message.indexOf(p) + p.length));
    const span = input.message.slice(first, end);
    if (!/[\p{Script=Han}A-Za-z0-9]/u.test(periods.reduce((s, p) => s.replace(p, ''), span))) {
      texts.delete(input.message);
      for (const period of periods) texts.set(input.message.replace(span, period), 'heard');
    }
  }
  const readingsByScore = await Promise.all([...texts].map(async ([message, via]): Promise<Interpretation> => {
    const local = await localVoiceRoute({ ...input, message, speechAlternatives: undefined }, reader, deviceId);
    const question = local.question;
    const text = compactVoiceText(question);
    const words = businessTerms(text);
    // A roster value introduced only by a reading is a possible condition, not a subject.
    const known = via === 'heard' ? words.size > 0 : [...words].some(word => businessWords.has(word));
    const type = local.route?.type ?? (local.type === 'operation_guide' ? local.type :
      fallback(message, local.subjects, known, input.repetitionLoop));
    const reading = local.reading && type === local.type ? local.reading :
      await local.readAfterRouting(type, question) ?? { conditions: {} };
    const source = local.route ? local.source : 'subject';
    // Rank by a complete parse, then by explained slots. A score never resolves a disputed slot.
    const candidate: Candidate = { question, via, type, reading, source, score: 0, confidence: local.confidence };
    const slots = voicePatterns[type].fields.filter(field => values(candidate, field).length > 0).length;
    candidate.score = type === 'unsupported' ? 0 : (local.route ? 2 : 1) + (slots + local.confidence) / 10;
    return { candidate, text, words, hasSubject: local.subjects.length > 0 };
  }));
  readingsByScore.sort((a, b) => b.candidate.score - a.candidate.score);
  const supported = readingsByScore.filter(r => r.candidate.type !== 'unsupported');
  const complete = supported.filter(r => r.candidate.source !== 'subject');
  // Partial readings must not compete with a complete local interpretation.
  // Keep variants of the same type for the existing condition confirmations.
  markDisputedTerms(complete.length ? complete : supported);
  const eligible = (supported.length ? supported : readingsByScore).map(r => r.candidate)
    .filter(c => !complete.length || complete.some(full => full.candidate.type === c.type));
  const decision = decide(input.message, eligible);
  return { ...decision, candidateMs: performance.now() - started };
}
