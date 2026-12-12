import { PROCEDURE_SPEECH_HINTS } from '../../procedure-speech-hints.js';

// Copied verbatim from the prompt line in transcribeProcedureMeeting (http-meeting-transcription.adapter.ts, origin/main).
export function buildLegacyMeetingSpeechPrompt(): string {
  return [PROCEDURE_SPEECH_HINTS['procedure-assembly'], PROCEDURE_SPEECH_HINTS['procedure-grinding']].join('、').slice(0, 2000);
}
