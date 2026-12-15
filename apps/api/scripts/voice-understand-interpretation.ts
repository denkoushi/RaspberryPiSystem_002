import { env } from '../src/config/env.js';
import { getSpeechHintWords, SPEECH_CHAT_CONTEXT } from '../src/services/assembly/procedure-speech-hints.js';
import { buildReadingIndex } from '../src/services/assembly/procedure-speech-reading.js';
import { correctSpeech } from '../src/services/assembly/procedure-speech-to-text.service.js';
import { addSpeechVocabulary, getSpeechIndex, readSpeechVocabulary, refreshSpeechVocabulary } from '../src/services/assembly/procedure-speech-vocabulary.js';
import { BusinessHermesVoiceUnderstanding } from '../src/services/business-hermes/business-hermes-voice-understanding.js';
import { interpretVoice } from '../src/services/business-hermes/business-hermes-voice-interpretation.js';

// VOICE_UNDERSTAND_DB=1 と DATABASE_URL で、本番と同じく部署などの照会と読みの索引を DB から取る。
const db = process.env.VOICE_UNDERSTAND_DB === '1' && process.env.DATABASE_URL
  ? (await import('../src/lib/prisma.js')).prisma : undefined;
const reader = new BusinessHermesVoiceUnderstanding(db);
const words = new Set<string>();
for (const hint of getSpeechHintWords(SPEECH_CHAT_CONTEXT)) addSpeechVocabulary(words, hint);
if (db) await refreshSpeechVocabulary(() => readSpeechVocabulary(db), db);
const index = db ? getSpeechIndex() : await buildReadingIndex(words);

export async function understand({ heard, previousQuestion }: { heard: string; previousQuestion?: string }) {
  const start = performance.now();
  const original = heard.trim();
  let message = original;
  let speechAlternatives;
  // 本番の文字起こしと同じ聞き違いの直し(procedure-speech-to-text の correctSpeech)を通す。
  if (env.PROCEDURE_SPEECH_TO_TEXT_HINTS_ENABLED && index?.readings.size) {
    const correction = correctSpeech(original, index);
    if ('chosen' in correction && correction.chosen) {
      message = correction.chosen.text;
      speechAlternatives = correction.alternatives;
    }
  }
  const d = await interpretVoice({ message, speechAlternatives, previousQuestion }, reader);
  const type = d.best.type;
  const outcome = d.status === 'unsupported' ? 'decline' : d.status === 'clarify' || type === 'unclear' ? 'clarify'
    : type === 'complex' ? 'llm' : type === 'unsupported' ? 'decline' : 'answer';
  return { text: d.best.question, outcome, type, conditions: d.best.reading.conditions, options: d.choice?.options, ms: performance.now() - start } as const;
}
