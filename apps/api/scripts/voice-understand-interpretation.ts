import { env } from '../src/config/env.js';
import { getSpeechHintWords, SPEECH_CHAT_CONTEXT } from '../src/services/assembly/procedure-speech-hints.js';
import { buildReadingIndex, speechCandidates } from '../src/services/assembly/procedure-speech-reading.js';
import { addSpeechVocabulary } from '../src/services/assembly/procedure-speech-vocabulary.js';
import { BusinessHermesVoiceUnderstanding } from '../src/services/business-hermes/business-hermes-voice-understanding.js';
import { interpretVoice } from '../src/services/business-hermes/business-hermes-voice-interpretation.js';

const reader = new BusinessHermesVoiceUnderstanding(undefined);
const words = new Set<string>();
for (const hint of getSpeechHintWords(SPEECH_CHAT_CONTEXT)) addSpeechVocabulary(words, hint);
const index = await buildReadingIndex(words);

export async function understand({ heard, previousQuestion }: { heard: string; previousQuestion?: string }) {
  const start = performance.now();
  const original = heard.trim();
  let message = original;
  let speechAlternatives;
  if (env.PROCEDURE_SPEECH_TO_TEXT_HINTS_ENABLED && index?.readings.size) {
    const { chosen, ranked } = speechCandidates(original, index);
    if (ranked.length >= 2) {
      message = chosen.text;
      speechAlternatives = ranked.filter(c => c !== chosen)
        .sort((a, b) => Number(b.text === original) - Number(a.text === original))
        .slice(0, 2).map(c => ({ text: c.text, replacements: [] }));
    }
  }
  const d = await interpretVoice({ message, speechAlternatives, previousQuestion }, reader);
  const type = d.best.type;
  const outcome = d.status === 'unsupported' ? 'decline' : d.status === 'clarify' || type === 'unclear' ? 'clarify'
    : type === 'complex' ? 'llm' : type === 'unsupported' ? 'decline' : 'answer';
  return { text: d.best.question, outcome, type, conditions: d.best.reading.conditions, options: d.choice?.options, ms: performance.now() - start } as const;
}
