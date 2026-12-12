import { env } from '../../config/env.js';
import { ApiError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { createHttpSpeechToTextAdapter } from '../inference/adapters/http-speech-to-text.adapter.js';
import { SpeechToTextUpstreamError, type SpeechToTextPort } from '../inference/ports/speech-to-text.port.js';
import { getSpeechHintWords, PROCEDURE_SPEECH_HINTS, toWhisperPrompt } from './procedure-speech-hints.js';
import { PROCEDURE_SPEECH_HOMOPHONES } from './procedure-speech-homophones.generated.js';
import { resolveDomainHomophones } from './procedure-speech-homophones.js';

export const PROCEDURE_AUDIO_MAX_BYTES = 2_000_000;
export function procedureSpeechToTextError(status: number): ApiError {
  const kind = status === 429 ? 'BUSY' : status === 413 ? 'TOO_LARGE' : status === 400 ? 'INVALID' : 'UNAVAILABLE';
  const message = kind === 'BUSY' ? '混んでいます' : kind === 'TOO_LARGE' ? '長すぎます' : kind === 'INVALID' ? '音声データが正しくありません' : '音声認識が動いていません';
  return new ApiError(status, message, undefined, `ASSEMBLY_PROCEDURE_SPEECH_TO_TEXT_${kind}`);
}

export class ProcedureSpeechToTextService {
  constructor(private readonly port?: SpeechToTextPort | null) {}

  async isAvailable(): Promise<boolean> {
    try { return await (this.port === undefined ? createHttpSpeechToTextAdapter() : this.port)?.isHealthy() ?? false; }
    catch { return false; }
  }

  async transcribe(audio: Buffer, contentType: string, signal: AbortSignal, hintKey?: string): Promise<{ text: string; alternatives?: { text: string; replacements: { from: string; to: string }[] }[] }> {
    try {
      signal.throwIfAborted();
      if (audio.length > PROCEDURE_AUDIO_MAX_BYTES) throw procedureSpeechToTextError(413);
      const port = this.port === undefined ? createHttpSpeechToTextAdapter() : this.port;
      if (!port) throw procedureSpeechToTextError(503);
      let prompt: string | undefined;
      try {
        if (env.PROCEDURE_SPEECH_TO_TEXT_HINTS_ENABLED && (hintKey === 'procedure-assembly' || hintKey === 'procedure-grinding' || hintKey === 'kiosk-navigation' || hintKey === 'grinding-chat')) {
          prompt = toWhisperPrompt(PROCEDURE_SPEECH_HINTS[hintKey]);
        }
      } catch { /* Vocabulary hints must never interrupt dictation. */ }
      const text = await port.transcribe(audio, contentType, signal, prompt);
      signal.throwIfAborted();
      const heard = text.trim();
      try {
        if (env.PROCEDURE_SPEECH_TO_TEXT_HINTS_ENABLED && hintKey && Object.hasOwn(PROCEDURE_SPEECH_HOMOPHONES, hintKey)) {
          const context = hintKey as keyof typeof PROCEDURE_SPEECH_HOMOPHONES;
          const resolved = resolveDomainHomophones(heard, PROCEDURE_SPEECH_HOMOPHONES[context].entries, getSpeechHintWords(context));
          if (resolved.text !== heard) {
            logger.info({ context: hintKey, replacements: resolved.replacements }, 'assembly_procedure_speech_homophone_candidate');
            // The chat accepts at most 10 pairs per alternative.
            return { text: heard, alternatives: [{ text: resolved.text, replacements: resolved.replacements.slice(0, 10) }] };
          }
        }
      } catch { /* Homophone correction must never interrupt dictation. */ }
      return { text: heard };
    } catch (error) {
      const status = signal.aborted ? 499 : error instanceof SpeechToTextUpstreamError && [400, 413, 429].includes(error.status) ? error.status : error instanceof ApiError ? error.statusCode : 503;
      const safe = procedureSpeechToTextError(status);
      if (status === 429 && error instanceof SpeechToTextUpstreamError) {
        const value = error.retryAfter;
        safe.details = { retryAfter: value && /^[1-9]\d?$/.test(value) ? Number(value) : 2 };
      }
      logger.warn({ status, code: safe.code, aborted: signal.aborted }, 'assembly_procedure_speech_to_text_failed');
      throw safe;
    }
  }
}
