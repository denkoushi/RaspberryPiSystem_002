import { env } from '../../config/env.js';
import { ApiError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { createHttpSpeechToTextAdapter } from '../inference/adapters/http-speech-to-text.adapter.js';
import { SpeechToTextUpstreamError, type SpeechToTextPort } from '../inference/ports/speech-to-text.port.js';
import { PROCEDURE_SPEECH_HINTS, toWhisperPrompt } from './procedure-speech-hints.js';
import { matchReadings } from './procedure-speech-reading.js';
import { getSpeechIndex } from './procedure-speech-vocabulary.js';
import { REPETITION_LOOP_COVERAGE, repetitionCoverage } from './procedure-speech-repetition.js';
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
const MATCH_BUDGET_MS = 100;

function subsetsBySize(pairs: readonly Pair[]): Pair[][] {
  const subsets: Pair[][] = [];
  for (let mask = 1; mask < 1 << pairs.length; mask++) subsets.push(pairs.filter((_, i) => mask & (1 << i)));
  return subsets.sort((a, b) => a.length - b.length);
}

/** Pairs that turn `from` (resolved with fromPairs) into `to` (resolved with toPairs); both come from the same heard text. */
function pairsBetween(fromPairs: readonly Pair[], toPairs: readonly Pair[]): Pair[] {
  const changes: Pair[] = [];
  for (const pair of fromPairs) {
    const target = toPairs.find(p => p.from === pair.from)?.to ?? pair.from;
    if (pair.to !== target) changes.push({ from: pair.to, to: target });
  }
  return [...changes, ...toPairs.filter(p => !fromPairs.some(q => q.from === p.from))];
}

function pickBest(candidates: readonly Candidate[], scores: readonly number[]) {
  let best = 0;
  scores.forEach((score, i) => { if (score > scores[best]) best = i; });
  const chosen = candidates[best];
  const others = candidates.map((c, i) => ({ c, i })).filter(({ i }) => i !== best)
    .sort((a, b) => scores[b.i] - scores[a.i] || a.i - b.i);
  // The heard text always stays available when a replacement was chosen.
  const kept = best === 0 ? others.slice(0, 2) : [others.find(o => o.i === 0)!, ...others.filter(o => o.i !== 0).slice(0, 1)];
  // Every replacement is expressed from the returned text to the alternative.
  const alternatives = kept.map(({ c }) => ({ text: c.text, replacements: pairsBetween(chosen.replacements, c.replacements).slice(0, 10) }));
  // How far the chosen sentence is ahead of the next one (log-probability); small values mean the choice is uncertain.
  const scoreMargin = Math.round((scores[best] - scores[others[0].i]) * 100) / 100;
  return { best, chosenReplacements: chosen.replacements, scoreMargin, result: { text: chosen.text, alternatives, scoreMargin } };
}

export class ProcedureSpeechToTextService {
  constructor(private readonly port?: SpeechToTextPort | null, private readonly scorer?: SpeechSentenceScorer | null, private readonly getIndex = getSpeechIndex) {}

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
      const recognitionStarted = performance.now();
      const text = await port.transcribe(audio, contentType, signal, prompt);
      const recognitionMs = Math.round(performance.now() - recognitionStarted);
      signal.throwIfAborted();
      const heard = text.trim();
      try {
        const coverage = repetitionCoverage(heard);
        // Counts Whisper loops in production without keeping the words.
        if (coverage >= REPETITION_LOOP_COVERAGE) logger.warn({ context: hintKey ?? null, coverage, chars: heard.length, recognitionMs }, 'assembly_procedure_speech_repetition_loop');
      } catch { /* Measurement must never interrupt dictation. */ }
      try {
        if (env.PROCEDURE_SPEECH_TO_TEXT_HINTS_ENABLED && hintKey === 'grinding-chat') {
          const index = this.getIndex();
          if (!index || !index.readings.size) return { text: heard };
          const started = performance.now();
          const { instant, pairs, render } = matchReadings(heard, index);
          const matchMs = Math.round((performance.now() - started) * 100) / 100;
          const wordCount = index.words.size;
          // A slow match must not delay the answer: skip the correction and keep the heard text.
          if (matchMs > MATCH_BUDGET_MS || (!instant.length && !pairs.length)) {
            logger.info({ context: hintKey, chosen: matchMs > MATCH_BUDGET_MS ? 'skipped' : 'none', recognitionMs, matchMs, wordCount }, 'assembly_procedure_speech_homophone_candidate');
            return { text: heard };
          }
          if (instant.length && !pairs.length) {
            logger.info({ context: hintKey, replacements: instant, chosen: 'instant', recognitionMs, matchMs, wordCount }, 'assembly_procedure_speech_homophone_candidate');
            return { text: render([]), alternatives: [{ text: heard, replacements: pairsBetween(instant, []).slice(0, 10) }] };
          }
          if (pairs.length) {
            const base = render([]);
            const candidates: Candidate[] = [{ text: base, replacements: [] }];
            for (const subset of subsetsBySize(pairs)) {
              if (new Set(subset.map(p => p.from)).size !== subset.length) continue;
              const candidate = render(subset);
              if (!candidates.some(c => c.text === candidate)) candidates.push({ text: candidate, replacements: subset });
            }
            if (candidates.length > 1) {
              const scorer = this.scorer === undefined ? createBusinessLlmSentenceScorer(GRINDING_CHAT_SCORING_PREFIX) : this.scorer;
              let outcome: ReturnType<typeof pickBest> | null = null;
              let reason: 'unavailable' | 'failed' | 'timeout' = 'unavailable';
              const scoringStarted = performance.now();
              if (scorer) {
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), SCORING_TIMEOUT_MS);
                reason = 'failed';
                const combined = AbortSignal.any([signal, controller.signal]);
                try {
                  const aborted = new Promise<never>((_, reject) => combined.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
                  // A later caller abort must not surface as an unhandled rejection once scoring has finished.
                  aborted.catch(() => {});
                  const scores = await Promise.race([scorer(candidates.map(c => c.text), combined), aborted]);
                  if (scores.length === candidates.length && scores.every(Number.isFinite)) outcome = pickBest(candidates, scores);
                } catch { /* Falls back below. */ } finally { clearTimeout(timer); }
                if (!outcome && controller.signal.aborted) reason = 'timeout';
              }
              if (outcome) {
                logger.info({ context: hintKey, replacements: pairs, chosen: outcome.best === 0 ? 'heard' : 'replaced', chosenReplacements: outcome.chosenReplacements, scoreMargin: outcome.scoreMargin, recognitionMs, matchMs, wordCount, scoringMs: Math.round(performance.now() - scoringStarted) }, 'assembly_procedure_speech_homophone_candidate');
                return outcome.result;
              }
              // A caller abort is not a scoring failure; the request ends as 499 below.
              if (!signal.aborted) logger.warn({ context: hintKey, reason, recognitionMs, scoringMs: Math.round(performance.now() - scoringStarted) }, 'assembly_procedure_speech_homophone_scoring_failed');
            }
            if (!signal.aborted) {
              logger.info({ context: hintKey, replacements: pairs, chosen: 'heard', recognitionMs, matchMs, wordCount }, 'assembly_procedure_speech_homophone_candidate');
              const alternative = candidates[candidates.length - 1];
              return { text: base, alternatives: [alternative] };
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
