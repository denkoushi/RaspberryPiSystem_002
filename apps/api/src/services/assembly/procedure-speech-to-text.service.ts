import { env } from '../../config/env.js';
import { ApiError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { createHttpSpeechToTextAdapter } from '../inference/adapters/http-speech-to-text.adapter.js';
import { SpeechToTextUpstreamError, type SpeechToTextPort } from '../inference/ports/speech-to-text.port.js';
import { PROCEDURE_SPEECH_HINTS, toWhisperPrompt } from './procedure-speech-hints.js';
import { speechCandidates, type SpeechReplacement } from './procedure-speech-reading.js';
import { getSpeechIndex } from './procedure-speech-vocabulary.js';
import { REPETITION_LOOP_COVERAGE, repetitionCoverage } from './procedure-speech-repetition.js';
import { createBusinessLlmSentenceScorer, GRINDING_CHAT_SCORING_PREFIX, type SpeechSentenceScorer } from './procedure-speech-rescorer.js';

export const PROCEDURE_AUDIO_MAX_BYTES = 2_000_000;
export function procedureSpeechToTextError(status: number): ApiError {
  const kind = status === 429 ? 'BUSY' : status === 413 ? 'TOO_LARGE' : status === 400 ? 'INVALID' : 'UNAVAILABLE';
  const message = kind === 'BUSY' ? '混んでいます' : kind === 'TOO_LARGE' ? '長すぎます' : kind === 'INVALID' ? '音声データが正しくありません' : '音声認識が動いていません';
  return new ApiError(status, message, undefined, `ASSEMBLY_PROCEDURE_SPEECH_TO_TEXT_${kind}`);
}

const SCORING_TIMEOUT_MS = 1500;
const MATCH_BUDGET_MS = 100;
const CANDIDATE_EVENT = 'assembly_procedure_speech_homophone_candidate';
let scoringBusy = false;

function scheduleScoring(
  scorerOverride: SpeechSentenceScorer | null | undefined,
  candidates: ReturnType<typeof speechCandidates>['toScore'],
  prior: typeof candidates[number],
  fields: Record<string, unknown>
) {
  if (scoringBusy) {
    logger.info({ ...fields, reason: 'skipped', scoringMs: 0 }, CANDIDATE_EVENT);
    return;
  }
  scoringBusy = true;
  // 応答後に開始する。リクエスト終了後も採点専用の期限まで続ける。
  setImmediate(async () => {
    const start = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SCORING_TIMEOUT_MS);
    let result: Record<string, unknown> = { reason: 'failed' };
    try {
      const scorer = scorerOverride === undefined ? createBusinessLlmSentenceScorer(GRINDING_CHAT_SCORING_PREFIX) : scorerOverride;
      if (!scorer) {
        result = { reason: 'unavailable' };
        return;
      }
      const aborted = new Promise<never>((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
      });
      const scores = await Promise.race([scorer(candidates.map(c => c.text), controller.signal), aborted]);
      if (scores.length !== candidates.length || !scores.every(Number.isFinite)) return;
      const [best, next] = scores.map((_, i) => i).sort((a, b) => scores[b] - scores[a]);
      const llm = candidates[best];
      result = {
        llmReplacements: llm.replacements, agreed: llm.text === prior.text,
        scoreMargin: Math.round((scores[best] - scores[next]) * 100) / 100
      };
    } catch {
      if (controller.signal.aborted) result = { reason: 'timeout' };
    } finally {
      clearTimeout(timer);
      scoringBusy = false;
      logger.info({ ...fields, ...result, scoringMs: Math.round(performance.now() - start) }, CANDIDATE_EVENT);
    }
  });
}

function pairsBetween(from: readonly SpeechReplacement[], to: readonly SpeechReplacement[]) {
  // 同じ表記でも位置が違えば別の変更。APIには従来どおり文字列の組だけを返す。
  const starts = new Set([...from, ...to].map(p => p.start));
  return [...starts].sort((a, b) => a - b).flatMap(start => {
    const a = from.find(p => p.start === start);
    const b = to.find(p => p.start === start);
    const before = a?.to ?? b!.from;
    const after = b?.to ?? a!.from;
    return before === after ? [] : [{ from: before, to: after }];
  });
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
          const { pairs, ranked, toScore, priorMargin } = speechCandidates(heard, index);
          const matchMs = Math.round((performance.now() - started) * 100) / 100;
          const wordCount = index.words.size;
          // A slow match must not delay the answer: skip the correction and keep the heard text.
          if (matchMs > MATCH_BUDGET_MS || ranked.length < 2) {
            logger.info({ context: hintKey, chosen: matchMs > MATCH_BUDGET_MS ? 'skipped' : 'none', recognitionMs, matchMs, wordCount }, CANDIDATE_EVENT);
            return { text: heard };
          }
          const chosen = ranked[0];
          const fields = {
            context: hintKey, replacements: pairs, chosen: chosen.text === heard ? 'heard' : 'replaced',
            chosenReplacements: chosen.replacements, decisionStage: 'prior', priorMargin, recognitionMs, matchMs, wordCount
          };
          if (toScore.length > 1) scheduleScoring(this.scorer, toScore, chosen, fields);
          else logger.info(fields, CANDIDATE_EVENT);
          const alternatives = ranked.filter(c => c !== chosen)
            .sort((a, b) => Number(b.text === heard) - Number(a.text === heard))
            .slice(0, 2).map(c => ({ text: c.text, replacements: pairsBetween(chosen.replacements, c.replacements) }));
          return { text: chosen.text, alternatives };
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
