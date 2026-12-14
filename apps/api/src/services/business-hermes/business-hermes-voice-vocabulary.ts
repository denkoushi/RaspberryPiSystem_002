import { REPETITION_LOOP_COVERAGE, repetitionCoverage } from '../assembly/procedure-speech-repetition.js';
import { voicePatterns, voiceWords, VOICE_QUESTION_TYPES, type VoiceQuestionType } from './business-hermes-voice-patterns.js';
import type { VoiceRoute, VoiceRouteInput } from './business-hermes-voice-router.js';
import type { VoiceReading } from './business-hermes-voice-understanding.js';

export const READABLE_PERIODS = ['今日', '今月', '先月', '最近'];
const PERIOD_PATTERN = new RegExp(READABLE_PERIODS.join('|'), 'u');
export function voicePeriod(text: string) {
  return text.match(PERIOD_PATTERN)?.[0];
}

const numberPattern = new RegExp(voiceWords.number + String.raw`\s*([A-Z0-9][A-Z0-9_-]*)`, 'u');
export function explicitIdentifiers(text: string) {
  return {
    partNumber: text.match(/品番\s*([A-Z0-9][A-Z0-9_-]{2,})/)?.[1],
    nonconformityNo: text.match(numberPattern)?.[1]
  };
}

const { phrasing } = voiceWords;
/** 声の質問の比べ方を1つにそろえる(NFKC・大文字・空白と句読点を外す)。 */
export function compactVoiceText(text: string): string {
  return text.normalize('NFKC').toUpperCase().replace(/[\s、。，,.!?！？「」・…]/gu, '');
}
const normalize = compactVoiceText;
/** 同じ句がそのまま3回以上続く発言。 */
export const REPEATED_PHRASE = /^(.{1,20})\1{2,}$/u;
/** Whisper の繰り返し崩れの疑い。声の振り分けのどの段もこれで見分ける。 */
export function isRepetitionLoop(text: string): boolean {
  return repetitionCoverage(text) >= REPETITION_LOOP_COVERAGE;
}

// 名簿を引く前に主題を絞る。同じ発言に二つの主題があれば、条件で片方を消さない。
export function vocabularySubject(input: VoiceRouteInput): VoiceQuestionType[] {
  const text = normalize(input.message);
  if ((input.repetitionLoop ?? isRepetitionLoop(text)) || REPEATED_PHRASE.test(text) || voiceWords.complex.test(text)) return [];
  return VOICE_QUESTION_TYPES.filter(type => {
    const groups = voicePatterns[type].subject;
    return groups.length && groups.every(group => group.some(word => text.includes(word)));
  });
}

export function vocabularyWords(type: VoiceQuestionType) {
  const pattern = voicePatterns[type];
  return [...pattern.subject.flat(), ...pattern.qualifiers];
}

export function classifyVocabulary(input: VoiceRouteInput, reading?: VoiceReading, subjects = vocabularySubject(input)): VoiceRoute | null {
  const [type] = subjects;
  if (!type || subjects.length !== 1) return null;
  const pattern = voicePatterns[type];
  const fields: readonly string[] = pattern.fields;
  const words = [...vocabularyWords(type), ...phrasing];
  const conditions = new Map<string, string>();
  const text = input.message.normalize('NFKC').toUpperCase();
  const { partNumber, nonconformityNo } = reading?.conditions ?? explicitIdentifiers(text);
  if (partNumber && fields.includes('partNumber')) conditions.set('品番' + partNumber, 'partNumber');
  if (nonconformityNo && fields.includes('nonconformityNo')) conditions.set(voiceWords.number + nonconformityNo, 'nonconformityNo');
  if (fields.includes('period')) {
    const period = reading ? reading.conditions.period : voicePeriod(text);
    if (period && (period === '今日' || !fields.includes('seiban'))) conditions.set(period, 'period');
  }
  // 件数の値と上限は readConditions の requestedResultLimit に任せる。
  if (fields.includes('limit')) {
    const count = text.match(voiceWords.count)?.[1];
    if (count) conditions.set(`${count}件`, 'limit');
  }
  for (const { field, candidates, selected } of reading?.resolution?.fields ?? []) {
    if (!fields.includes(field) || (!selected && field !== 'originDepartmentName')) continue;
    for (const candidate of selected ? [selected] : candidates) {
      for (const term of candidate.matchedTerms) {
        const value = normalize(term);
        if (!value || !normalize(candidate.value).includes(value)) continue;
        conditions.set(value, field);
        if (field === 'machineName') conditions.set(voiceWords.machine + value, field);
      }
    }
  }

  const dictionary = [...words, ...conditions.keys()].sort((a, b) => b.length - a.length);
  const seen = new Set<string>();
  let rest = normalize(text);
  while (rest) {
    const word = dictionary.find(term => rest.startsWith(term));
    if (!word) return null;
    const field = conditions.get(word);
    if (seen.has(field ?? word) && !phrasing.includes(word)) return null;
    seen.add(field ?? word);
    if (field === 'nonconformityNo' && word.startsWith(voiceWords.number)) seen.add(voiceWords.numberSubject);
    rest = rest.slice(word.length);
  }
  if (!pattern.subject.every(group => group.some(word => seen.has(word)))) return null;
  if ('requireAny' in pattern && !pattern.requireAny.some(key => seen.has(key))) return null;
  return { type, restatement: pattern.restatement, correctedQuestion: null };
}
