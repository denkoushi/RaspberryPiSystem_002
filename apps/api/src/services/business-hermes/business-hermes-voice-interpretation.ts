import { isHallucination } from '../assembly/procedure-meeting-live/hallucination.js';
import { questionTerms } from '../assembly/kiosk-operation-guide.service.js';
import { getSpeechHintWords, SPEECH_CHAT_CONTEXT } from '../assembly/procedure-speech-hints.js';
import { speechCandidates } from '../assembly/procedure-speech-reading.js';
import { addSpeechVocabulary, getSpeechIndex } from '../assembly/procedure-speech-vocabulary.js';
import { applySourceCandidateSelection } from './business-hermes-mcp.service.js';
import { businessHermesSourceDefinitionList } from './business-hermes-source-adapters.js';
import { voicePatterns, voiceWords, VOICE_QUESTION_TYPES, type VoiceQuestionType } from './business-hermes-voice-patterns.js';
import type { VoiceRouteInput } from './business-hermes-voice-router.js';
import { localVoiceRoute, LOOKED_UP, type BusinessHermesVoiceUnderstanding, type VoiceReading } from './business-hermes-voice-understanding.js';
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

export const fieldNames: Record<Slot, string> = {
  originDepartmentName: '部署', partNumber: '品番', nonconformityNo: voiceWords.number, machineName: voiceWords.machine,
  shootingTarget: '撮影対象', period: '期間', limit: '件数', seiban: '製番'
};

export type VoiceChoice = {
  field: Slot | 'type' | 'term' | 'target';
  noun?: string;
  options: string[];
  candidates: (Pick<Candidate, 'question' | 'type' | 'via'> & Pick<VoiceReading, 'conditions'>)[];
  prompt?: string;
};

export type PendingVoiceChoice = VoiceChoice & { original: string; confirmed: string[]; repeated: boolean };

export type VoiceDecision = {
  status: 'decided' | 'clarify' | 'unsupported';
  best: Candidate;
  candidates: Candidate[];
  choice?: VoiceChoice;
  confirmed?: boolean;
  original: string;
};

// STT puts the raw transcript first when the prior changed it. Only undo a
// verifiable substitution back to a word outside the reading dictionary.
function heardInput(input: VoiceRouteInput) {
  const [first, ...other] = input.speechAlternatives ?? [];
  const index = getSpeechIndex();
  if (!first || !index || input.repetitionLoop || first.text.length > 400 ||
    !first.replacements.some(pair => !index.words.has(pair.to)) ||
    speechCandidates(first.text, index).chosen.text !== input.message) return input;
  return { ...input, message: first.text, speechAlternatives: [{ text: input.message, replacements: [] }, ...other] };
}

// Leave relative dates outside READABLE_PERIODS in the original question for the record planner.
function relativePeriod(word: string) {
  return /^(?:一昨日|昨日|今日|明日|明後日|(?:先々|先|今|来|再来)(?:週|月)|一昨年|去年|昨年|今年|本年|来年|再来年)$/u
    .test(word.replace(/\s+/gu, ''));
}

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
  if (!known && !subjects.length && !hints.length && /[:：]$/u.test(text) && !/[\p{Script=Han}A-Z0-9]/u.test(text)) return 'unclear';
  if (subjects.length > 1 || (comparison && known)) return 'complex';
  const subject = subjects[0] ?? hints[0]?.kind;
  if (subject === 'nonconformity' || subject === 'record_search' || subject === 'work_instruction' ||
    subject === 'operation_guide') return subject;
  return subject || known ? 'complex' : 'unsupported';
}

function values(candidate: Candidate, field: VoiceChoice['field']): string[] {
  if (field === 'target') return [];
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

export function termDescription(term: string) {
  const meaning = definitions.flatMap(d => d.fields).find(f => f.meaning.startsWith(term + '。'))?.meaning;
  return meaning?.split('。')[1];
}

const narrow = '候補が多いので、もう少し詳しく言ってください。';

function clarify(original: string, candidates: Candidate[], field: VoiceChoice['field'], options: string[], prompt?: string, noun?: string): VoiceDecision {
  const saved = candidates.map(({ question, type, via, reading }) => ({ question, type, via, conditions: reading.conditions }));
  return { original, candidates, best: candidates[0]!, status: 'clarify', choice: { field, options, candidates: saved, prompt, noun } };
}

// Source identifiers and board keys are different from filters such as a period or a count.
const identifiers = voicePatterns.complex.fields.filter(field => field === 'seiban' || definitions.some(source =>
  source.candidateFields.some(f => f.name === field) &&
  (source.identity.lookup.includes(field) || source.relationKeys.some(r => r.key === field))));

const demonstrative = /(?:この|その|あの)([\p{Script=Han}\p{Script=Katakana}ー]+)/u;
const identifierValue = /^[A-Z0-9][A-Z0-9_-]*$/u;

function operationObject(text: string) {
  const match = text.match(/^([\p{Script=Han}\p{Script=Katakana}ー]+?)(?:済み|[はが](?:[\p{Script=Han}]+済み|終わ)|([のを])([\p{Script=Han}]+))/u);
  if (!match) return;
  const [, noun, particle, action] = match;
  if (!noun || !businessTerms(text).has(noun)) return;
  if (!particle || (action && !READABLE_PERIODS.includes(action) &&
    (particle === 'の' ? speechWords.has(action) : speechWords.has(noun) && businessWords.has(action)))) return noun;
}

function missingTarget(candidate: Candidate, previousRecordIds?: readonly string[]) {
  const { type, question } = candidate;
  if (type === 'unclear' || type === 'unsupported' || type === 'operation_guide') return;
  const text = compactVoiceText(question);
  const reference = text.match(demonstrative);
  const pointed = reference?.[1];
  if (!pointed && (candidate.source !== 'subject' || voiceWords.complex.test(text))) return;
  const fields = voicePatterns[type].fields.filter(field => identifiers.includes(field));
  const named = fields.find(field => text.startsWith(fieldNames[field]) && /^[のでをはが]/u.test(text.slice(fieldNames[field].length)));
  const noun = pointed ?? (named && fieldNames[named]) ?? operationObject(text);
  if (!noun || READABLE_PERIODS.includes(noun) || fields.some(field => values(candidate, field).length)) return;
  // A dictionary noun may carry its own number without a dedicated condition field.
  const after = text.slice(text.indexOf(noun) + noun.length).replace(/^番号/u, '');
  if (/^[A-Z0-9_-]*\d(?![0-9]|件)/u.test(after) || /[A-Z0-9_-]*\d[A-Z0-9_-]*の$/u.test(text.slice(0, text.indexOf(noun)))) return;
  const source = definitions.find(d => d.requestHints.includes(noun) ||
    (d.kind !== 'system_operation_guide' && voicePatterns[d.kind].subject.flat().some(word => word === noun)));
  // Keep a record search scoped by a preceding modifier or the preceding answer.
  if (reference && source && (previousRecordIds?.some(id => id.startsWith(source.kind + ':')) ||
    (type === source.kind && text.slice(0, reference.index).endsWith('の')))) return;
  const field = fields.find(key => fieldNames[key] === noun) ??
    fields.find(key => source?.identity.lookup.includes(key));
  return { field: field ?? 'target' as const, noun };
}

function missingSlot(candidate: Candidate, original: string) {
  // A complex question goes to inference with its own wording; asking for one slot would not answer it.
  if (candidate.type === 'complex' || candidate.type === 'unclear') return;
  const pattern = voicePatterns[candidate.type];
  const text = compactVoiceText(candidate.question);
  const requested = [compactVoiceText(original), text];
  const fields = pattern.fields.filter(field => !pattern.qualifiers.some(word => word === fieldNames[field]));
  const named = fields.find(field => !values(candidate, field).length && (
    requested.some(s => field === 'limit' ? /\d+件/u.test(s) : s.includes(fieldNames[field]))
    || (field === 'period' && candidate.reading.resolution?.unresolvedConditions.includes('date'))));
  if (named) return named;
  if (!('requireAny' in pattern) || !pattern.requireAny.every(key => key in fieldNames)
    || fields.some(field => values(candidate, field).length)) return;
  // A free search phrase or a procedure title can itself be the search target.
  const rest = [...pattern.subject.flat(), ...pattern.qualifiers, ...voiceWords.phrasing]
    .sort((a, b) => b.length - a.length).reduce((s, word) => s.replaceAll(word, ''), text);
  if (!rest && !pattern.examples.some(example => compactVoiceText(example) === text)) return fields[0];
}

// Complex combines several patterns. Only a subject actually mentioned in the
// question supplies lookup fields, even when the request is an aggregate.
const lookupPatterns = VOICE_QUESTION_TYPES.filter(type => type !== 'complex').map(type => {
  const pattern = voicePatterns[type];
  const fields: readonly Slot[] = pattern.fields;
  const hints = definitions.find(source => source.kind === type)?.requestHints ?? [];
  return { type, subjects: [...pattern.subject.flat(), ...hints], fields: fields.filter(key => LOOKED_UP.some(field => field === key)) };
}).filter(pattern => pattern.fields.length);

type UnverifiedTerm = { word: string; fields: Slot[] };

function unverified({ type, reading, question }: Candidate): UnverifiedTerm | undefined {
  if (!reading.unexplained?.length) return;
  const fields: readonly Slot[] = voicePatterns[type].fields;
  const text = compactVoiceText(question);
  const patterns = lookupPatterns.filter(pattern => type === pattern.type || (type === 'complex'
    && pattern.subjects.some(subject => text.includes(subject))));
  const lookup = fields.filter(key => patterns.some(pattern => pattern.fields.includes(key)));
  if (!lookup.length) return;
  for (const word of reading.unexplained) {
    if (fields.some(field => fieldNames[field] === word) || (fields.includes('period') && relativePeriod(word))) continue;
    if (reading.resolution?.fields.some(f => f.selected?.matchedTerms.includes(word))) continue;
    if (word === '#') {
      const identifier = text.match(/[A-Z0-9_-]*\d[A-Z0-9_-]*/u)?.[0];
      if (identifier && !Object.values(reading.conditions).includes(identifier) && !voiceWords.count.test(question)) {
        return { word: identifier, fields: lookup };
      }
      continue;
    }
    const before = text.slice(0, text.indexOf(word));
    const named = lookup.find(key => before.endsWith(fieldNames[key]) || before.endsWith(fieldNames[key] + 'は'));
    if (named) return { word, fields: [named] };
    if (businessWords.has(word) || word.match(voiceWords.complex)?.[0] === word) continue;
    // A modifier of a record subject can be a value. Its predicate or the
    // object being asked about (不適合の担当は…) is not a missing filter.
    const after = text.slice(before.length + word.length);
    if (/^(?:の|で|から|と)/u.test(after) && patterns.some(pattern => pattern.subjects.some(subject => after.includes(subject)))) {
      return { word, fields: lookup };
    }
  }
}

async function suggestField(reader: BusinessHermesVoiceUnderstanding, candidate: Candidate, term: UnverifiedTerm) {
  const { reading } = candidate;
  const { resolution } = reading;
  if (!resolution || reading.lookupFailed) return;
  const fields = term.fields.filter(key => !values(candidate, key).length);
  const suggestions = await reader.suggest(term.word, fields);
  const field = fields.find(key => suggestions.some(f => f.field === key));
  if (!field) return;
  const matches = suggestions.filter(f => f.field === field);
  reading.resolution = { ...resolution, ambiguous: true, fields: [...resolution.fields, ...matches] };
  return field;
}

async function decide(reader: BusinessHermesVoiceUnderstanding, original: string, candidates: Candidate[],
  confirmed: string[] = [], previousRecordIds?: readonly string[]): Promise<VoiceDecision> {
  const best = candidates[0]!;
  const result = { original, candidates, best, confirmed: confirmed.length > 0 };
  if (best.type === 'unsupported') return { ...result, status: 'unsupported' };
  // 名簿の照会が失敗したときは、どの語でも確かめられないので、語を聞き返す前に照会の失敗を伝える。
  if (candidates.some(c => c.reading.lookupFailed)) return clarify(original, candidates, 'type', [], '条件を確認できませんでした。もう一度言ってください。');
  const term = unverified(best);
  if (term) {
    const prompt = '『' + term.word + '』はどれのことですか。';
    const field = await suggestField(reader, best, term);
    if (!field) return clarify(original, candidates, 'term', [], prompt);
    const options = [...new Set(values(best, field))];
    if (options.length > 5 || best.reading.resolution?.fields.some(f => f.field === field && f.truncated)) {
      return clarify(original, candidates, field, [], prompt + narrow);
    }
    return clarify(original, candidates, field, options, prompt);
  }
  for (const field of ['term', 'type', ...voicePatterns[best.type].fields] as const) {
    if (confirmed.includes(field)) continue;
    const options = [...new Set(candidates.flatMap(c => values(c, field)))];
    if (options.length > 5 || candidates.some(c => c.reading.resolution?.fields.some(f => f.field === field && f.truncated))) {
      return clarify(original, candidates, field, [], narrow);
    }
    if (!options.length) continue;
    if (field === 'originDepartmentName' && options.length > 1) {
      const scoped = candidates.filter(c => c.reading.deviceScope);
      if (scoped.length < candidates.length && new Set(scoped.map(c => c.reading.deviceScope)).size === 1) return decide(reader, original, scoped, confirmed, previousRecordIds);
    }
    if (options.length === 1) {
      const value = options[0]!;
      const matching = candidates.filter(c => values(c, field).includes(value));
      if (field === 'type' || field === 'term' || matching.some(c =>
        (!c.reading.resolution?.fields.some(f => f.field === field && f.status === 'ambiguous') && literal(original, c, field, value)) ||
        (field === 'originDepartmentName' && c.reading.deviceScope === value))) {
        if (!matching.includes(best)) return decide(reader, original, matching, confirmed, previousRecordIds);
        continue;
      }
    }
    return clarify(original, candidates, field, options);
  }
  const target = missingTarget(best, previousRecordIds);
  if (target) return clarify(original, candidates, target.field, [], undefined, target.noun);
  const missing = missingSlot(best, original);
  if (missing) return clarify(original, candidates, missing, []);
  return { ...result, status: 'decided' };
}

// Recheck the authorized candidates on resume. Never persist a roster or trust an old selection.
function selectValue(candidate: Candidate, field: string, value: string) {
  const { reading } = candidate;
  const resolution = reading.resolution;
  if (!resolution) return true;
  const targets = resolution.fields.filter(f => f.field === field && f.status === 'ambiguous');
  if (!targets.length) return true;
  const selected = targets.flatMap(f => f.candidates.filter(c => c.value === value));
  const updated = applySourceCandidateSelection(resolution, selected);
  if (updated.fields.some(f => f.field === field && f.status !== 'resolved')) return false;
  reading.resolution = updated;
  Object.assign(reading.conditions, { [field]: value });
  if (field === 'originDepartmentName' && selected[0]?.code) reading.conditions.originDepartmentCode = selected[0].code;
  return true;
}

export async function confirmVoiceChoice(choice: PendingVoiceChoice, option: string, reader: BusinessHermesVoiceUnderstanding, deviceId?: string) {
  const { field, original, confirmed } = choice;
  const filling = !choice.options.length && field !== 'term' && field !== 'type';
  const label = filling && field !== 'target' ? fieldNames[field] : choice.noun;
  if (choice.noun && label) {
    if (option.startsWith(label)) option = option.slice(label.length);
    option = option.replace(/^番号/u, '');
    if (!identifierValue.test(option) || (field === 'target' && !/\d/u.test(option))) return;
  }
  const candidates = await Promise.all(choice.candidates.map(async ({ question, type, via, conditions }): Promise<Candidate> => {
    if (filling && label) {
      if (choice.noun) question = question.replace(demonstrative, '$1');
      const value = field === 'period' || field === 'limit' ? option : label + ' ' + option;
      question = question.includes(label) ? question.replace(label, () => value) : value + 'の' + question;
    }
    const reading = await reader.readConditions(type, question, deviceId);
    const candidate: Candidate = { question, type, via, reading, source: 'subject', confidence: 0, score: 0 };
    for (const key of voicePatterns[type].fields) {
      if (!confirmed.includes(key)) continue;
      const value = conditions[key];
      const term = unverified(candidate);
      if (term && !values(candidate, key).length) await suggestField(reader, candidate, term);
      if (value === undefined || !selectValue(candidate, key, String(value)) || reading.conditions[key] !== value) reading.lookupFailed = true;
    }
    return candidate;
  }));
  if (field === 'term') markDisputedTerms(candidates.map(candidate => {
    const text = compactVoiceText(candidate.question);
    return { candidate, text, words: businessTerms(text), hasSubject: false };
  }));
  if (filling) {
    const matches = candidates.filter(c => field === 'target' || values(c, field).some(value => compactVoiceText(value) === option));
    if (!matches.length) return;
    const current = await decide(reader, original, matches, confirmed);
    if (current.choice?.field === field || matches.some(c => c.reading.lookupFailed ||
      c.reading.resolution?.fields.some(f => f.field === field && f.status === 'ambiguous'))) return current;
    return { ...current, confirmed: true };
  }
  const current = await decide(reader, original, candidates, confirmed);
  if (current.choice?.field !== field || !current.choice.options.includes(option)) {
    return current.choice ? current : clarify(original, candidates, field, [], '候補が変わりました。もう一度言ってください。');
  }
  const matches = candidates.filter(c => values(c, field).includes(option));
  if (!matches.length || !matches.every(c => selectValue(c, field, option))) return clarify(original, candidates, field, [], narrow);
  return { ...await decide(reader, original, matches, [...confirmed, field]), confirmed: true };
}

// The record worker has a dedicated department filter. Other DB choices must be in its question.
export function confirmedQuestion({ question, reading }: Candidate) {
  for (const { field, selected, candidates } of reading.resolution?.fields ?? []) {
    if (!selected || field === 'originDepartmentName') continue;
    const text = question.normalize('NFKC');
    const upper = text.toUpperCase();
    if (upper.includes(selected.value.toUpperCase())) {
      // More than one complete identifier can be present in the same utterance.
      const alternatives = candidates.map(c => c.value.toUpperCase()).filter(value => upper.includes(value));
      if (alternatives.length > 1) {
        const start = Math.min(...alternatives.map(v => upper.indexOf(v)));
        const end = Math.max(...alternatives.map(v => upper.indexOf(v) + v.length));
        const rest = alternatives.reduce((s, v) => s.replace(v, ''), upper.slice(start, end));
        if (/^[\s\p{P}\p{Script=Hiragana}]*$/u.test(rest)) question = text.slice(0, start) + selected.value + text.slice(end);
        else for (const value of alternatives) {
          if (!selected.value.toUpperCase().includes(value)) question = question.replace(text.slice(upper.indexOf(value), upper.indexOf(value) + value.length), '');
        }
      }
      continue;
    }
    const term = [...selected.matchedTerms].sort((a, b) => b.length - a.length)
      .find(t => t && upper.includes(t.toUpperCase()));
    const at = term ? upper.indexOf(term.toUpperCase()) : -1;
    question = term ? text.slice(0, at) + selected.value + text.slice(at + term.length)
      : text + ' ' + fieldNames[field as Slot] + ' ' + selected.value;
  }
  return question;
}

export async function interpretVoice(input: VoiceRouteInput & { previousRecordIds?: readonly string[] }, reader: BusinessHermesVoiceUnderstanding, deviceId?: string) {
  const started = performance.now();
  input = heardInput(input);
  const garbled = isHallucination(input.message);
  const texts = readings(garbled ? { ...input, repetitionLoop: true } : input);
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
  const candidates = await Promise.all([...texts].map(async ([message, via]): Promise<Candidate> => {
    const local = await localVoiceRoute({ ...input, message, speechAlternatives: undefined }, reader, deviceId);
    const question = local.question;
    const text = compactVoiceText(question);
    const words = businessTerms(text);
    // A roster value introduced only by a reading is a possible condition, not a subject.
    const known = via === 'heard' ? words.size > 0 : [...words].some(word => businessWords.has(word));
    const type = garbled ? 'unclear' : local.route?.type ?? (local.type === 'operation_guide' ? local.type :
      fallback(message, local.subjects, known, input.repetitionLoop));
    const reading = local.reading && type === local.type ? local.reading :
      await local.readAfterRouting(type, question) ?? { conditions: {} };
    const source = local.route ? local.source : 'subject';
    // Rank by a complete parse, then by explained slots. A score never resolves a disputed slot.
    const candidate: Candidate = { question, via, type, reading, source, score: 0, confidence: local.confidence };
    const slots = voicePatterns[type].fields.filter(field => values(candidate, field).length > 0).length;
    candidate.score = type === 'unsupported' ? 0 : (local.route ? 2 : 1) + (slots + local.confidence) / 10;
    return candidate;
  }));
  candidates.sort((a, b) => b.score - a.score);
  const heard = candidates.filter(c => c.via === 'heard');
  const complete = candidates.filter(c => c.source !== 'subject' && c.type !== 'unsupported' && c.type !== 'unclear'
    && !c.reading.lookupFailed && !c.reading.resolution?.unresolvedConditions.length
    && !missingSlot(c, input.message) && !missingTarget(c, input.previousRecordIds));
  const best = complete.find(c => c.via === 'heard') ?? (unverified(heard[0]!) ? heard[0]! : complete[0] ?? heard[0]!);
  // Keep alternatives for actual slot choices, never for a competing partial wording.
  const eligible = candidates.filter(c => {
    if (c === best || c.type !== best.type) return false;
    if (c.via === 'heard') return true;
    return complete.includes(c) && voicePatterns[c.type].fields.some(field =>
      values(c, field).some(value => !values(best, field).includes(value)));
  });
  eligible.unshift(best);
  return { ...await decide(reader, input.message, eligible, [], input.previousRecordIds), candidateMs: performance.now() - started };
}
