import { env } from '../../config/env.js';
import { ApiError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { createHttpSpeechToTextAdapter } from '../inference/adapters/http-speech-to-text.adapter.js';
import { SpeechToTextUpstreamError, type SpeechToTextPort } from '../inference/ports/speech-to-text.port.js';
import { getSpeechHintWords, PROCEDURE_SPEECH_HINTS, toWhisperPrompt } from './procedure-speech-hints.js';
import { PROCEDURE_SPEECH_HOMOPHONES } from './procedure-speech-homophones.generated.js';
import { resolveDomainHomophones, type ProcedureSpeechHomophone } from './procedure-speech-homophones.js';
import { createBusinessLlmSentenceScorer, GRINDING_CHAT_SCORING_PREFIX, type SpeechSentenceScorer } from './procedure-speech-rescorer.js';

export const PROCEDURE_AUDIO_MAX_BYTES = 2_000_000;
export function procedureSpeechToTextError(status: number): ApiError {
  const kind = status === 429 ? 'BUSY' : status === 413 ? 'TOO_LARGE' : status === 400 ? 'INVALID' : 'UNAVAILABLE';
  const message = kind === 'BUSY' ? '混んでいます' : kind === 'TOO_LARGE' ? '長すぎます' : kind === 'INVALID' ? '音声データが正しくありません' : '音声認識が動いていません';
  return new ApiError(status, message, undefined, `ASSEMBLY_PROCEDURE_SPEECH_TO_TEXT_${kind}`);
}

type Pair = { from: string; to: string };
type Candidate = { text: string; replacements: Pair[] };
const SCORING_TIMEOUT_MS = 1500;

function subsetsBySize(pairs: readonly Pair[]): Pair[][] {
  const subsets: Pair[][] = [];
  for (let mask = 1; mask < 1 << pairs.length; mask++) subsets.push(pairs.filter((_, i) => mask & (1 << i)));
  return subsets.sort((a, b) => a.length - b.length);
}

function pickBest(candidates: readonly Candidate[], scores: readonly number[]) {
  let best = 0;
  scores.forEach((score, i) => { if (score > scores[best]) best = i; });
  const chosen = candidates[best];
  const alternatives = candidates.map((c, i) => ({ c, i })).filter(({ i }) => i !== best)
    .sort((a, b) => scores[b.i] - scores[a.i] || a.i - b.i).slice(0, 2)
    .map(({ c, i }) => ({
      text: c.text,
      replacements: (i === 0 ? chosen.replacements.map(p => ({ from: p.to, to: p.from })) : c.replacements).slice(0, 10)
    }));
  // How far the chosen sentence is ahead of the next one (log-probability); small values mean the choice is uncertain.
  const scoreMargin = Math.round((scores[best] - Math.max(...scores.filter((_, i) => i !== best))) * 100) / 100;
  return { best, scoreMargin, result: { text: chosen.text, alternatives, scoreMargin } };
}

export class ProcedureSpeechToTextService {
  constructor(private readonly port?: SpeechToTextPort | null, private readonly scorer?: SpeechSentenceScorer | null) {}

  async isAvailable(): Promise<boolean> {
    try { return await (this.port === undefined ? createHttpSpeechToTextAdapter() : this.port)?.isHealthy() ?? false; }
    catch { return false; }
  }

  async transcribe(audio: Buffer, contentType: string, signal: AbortSignal, hintKey?: string): Promise<{ text: string; alternatives?: { text: string; replacements: { from: string; to: string }[] }[]; scoreMargin?: number }> {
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
          const entries = PROCEDURE_SPEECH_HOMOPHONES[context].entries;
          const domainWords = getSpeechHintWords(context);
          const resolved = resolveDomainHomophones(heard, entries, domainWords);
          if (resolved.text !== heard) {
            const pairs = resolved.replacements.slice(0, 3);
            // The chat accepts at most 10 pairs per alternative.
            const fallback = { text: heard, alternatives: [{ text: resolved.text, replacements: resolved.replacements.slice(0, 10) }] };
            const candidates: Candidate[] = [{ text: heard, replacements: [] }];
            for (const subset of subsetsBySize(pairs)) {
              const restricted = entries.flatMap((e): ProcedureSpeechHomophone[] => {
                const heardForms = e.heard.filter(h => subset.some(p => p.from === h && p.to === e.word));
                return heardForms.length ? [{ ...e, heard: heardForms }] : [];
              });
              const candidate = resolveDomainHomophones(heard, restricted, domainWords);
              if (!candidates.some(c => c.text === candidate.text)) candidates.push({ text: candidate.text, replacements: candidate.replacements });
            }
            if (candidates.length > 1) {
              const scorer = hintKey === 'grinding-chat' ? (this.scorer === undefined ? createBusinessLlmSentenceScorer(GRINDING_CHAT_SCORING_PREFIX) : this.scorer) : null;
              let outcome: ReturnType<typeof pickBest> | null = null;
              if (scorer) {
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), SCORING_TIMEOUT_MS);
                const combined = AbortSignal.any([signal, controller.signal]);
                try {
                  const aborted = new Promise<never>((_, reject) => combined.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
                  // A later caller abort must not surface as an unhandled rejection once scoring has finished.
                  aborted.catch(() => {});
                  const scores = await Promise.race([scorer(candidates.map(c => c.text), combined), aborted]);
                  if (scores.length === candidates.length && scores.every(Number.isFinite)) outcome = pickBest(candidates, scores);
                } catch { /* Falls back below. */ } finally { clearTimeout(timer); }
              }
              if (outcome) {
                logger.info({ context: hintKey, replacements: pairs, chosen: outcome.best === 0 ? 'heard' : 'replaced', scoreMargin: outcome.scoreMargin }, 'assembly_procedure_speech_homophone_candidate');
                return outcome.result;
              }
              logger.warn({ context: hintKey, reason: scorer ? 'failed' : 'unavailable' }, 'assembly_procedure_speech_homophone_scoring_failed');
            }
            if (!signal.aborted) {
              logger.info({ context: hintKey, replacements: pairs, chosen: 'heard' }, 'assembly_procedure_speech_homophone_candidate');
              return fallback;
            }
          }
        }
      } catch { /* Homophone correction must never interrupt dictation. */ }
      signal.throwIfAborted();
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
