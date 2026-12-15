import { randomUUID } from 'node:crypto';
import { env } from '../../config/env.js';
import { ApiError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { createHttpSpeechToTextAdapter } from '../inference/adapters/http-speech-to-text.adapter.js';
import { SpeechToTextUpstreamError, type SpeechToTextPort } from '../inference/ports/speech-to-text.port.js';
import { PROCEDURE_SPEECH_HINTS, SPEECH_CHAT_CONTEXT, toWhisperPrompt } from './procedure-speech-hints.js';
import { speechCandidates, type ReadingIndex, type SpeechReplacement } from './procedure-speech-reading.js';
import { rememberSpeechDecision, type Alternative } from './procedure-speech-voice-turns.js';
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
export const MATCH_BUDGET_MS = 100;
const CANDIDATE_EVENT = 'assembly_procedure_speech_homophone_candidate';
let scoringBusy = false;

const SCORE_EVENT = 'assembly_procedure_speech_homophone_scored';

async function scheduleScoring(
  scorerOverride: SpeechSentenceScorer | null | undefined,
  candidates: ReturnType<typeof speechCandidates>['toScore'],
  prior: typeof candidates[number],
  voiceTurnId: string
) {
  if (scoringBusy) {
    logger.info({ voiceTurnId, reason: 'skipped', scoringMs: 0 }, SCORE_EVENT);
    return;
  }
  scoringBusy = true;
  // 応答後に開始する。リクエスト終了後も採点専用の期限まで続ける。
  await new Promise<void>(resolve => setImmediate(resolve));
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
    if (scores[best] === scores[next]) {
      result = { reason: 'tie' };
      return;
    }
    const llm = candidates[best];
    result = {
      llmText: llm.text, llmReplacements: llm.replacements, agreed: llm.text === prior.text,
      scoreMargin: Math.round((scores[best] - scores[next]) * 100) / 100
    };
    return llm.text;
  } catch {
    if (controller.signal.aborted) result = { reason: 'timeout' };
  } finally {
    clearTimeout(timer);
    scoringBusy = false;
    logger.info({ voiceTurnId, ...result, scoringMs: Math.round(performance.now() - start) }, SCORE_EVENT);
  }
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

/** 文字起こしの後の聞き違いの直し。本番と声の評価が同じ手順を使う。 */
export function correctSpeech(heard: string, index: ReadingIndex) {
  const started = performance.now();
  const candidates = speechCandidates(heard, index);
  const matchMs = Math.round((performance.now() - started) * 100) / 100;
  if (matchMs > MATCH_BUDGET_MS) return { reason: 'timeout' as const, matchMs };
  if (candidates.ranked.length < 2) return { reason: 'none' as const, matchMs };
  const { chosen, ranked } = candidates;
  // 元の聞き取りを候補の先頭に残す。
  const alternatives = ranked.filter(c => c !== chosen)
    .sort((a, b) => Number(b.text === heard) - Number(a.text === heard))
    .slice(0, 2).map(c => ({ text: c.text, replacements: pairsBetween(chosen.replacements, c.replacements) }));
  return { ...candidates, matchMs, alternatives };
}


export class ProcedureSpeechToTextService {
  constructor(private readonly port?: SpeechToTextPort | null, private readonly scorer?: SpeechSentenceScorer | null, private readonly getIndex = getSpeechIndex) {}

  async isAvailable(): Promise<boolean> {
    try { return await (this.port === undefined ? createHttpSpeechToTextAdapter() : this.port)?.isHealthy() ?? false; }
    catch { return false; }
  }

  async transcribe(audio: Buffer, contentType: string, signal: AbortSignal, hintKey?: string,
    onHeard?: (heard: string) => void): Promise<{ text: string; alternatives?: Alternative[] }> {
    try {
      signal.throwIfAborted();
      if (audio.length > PROCEDURE_AUDIO_MAX_BYTES) throw procedureSpeechToTextError(413);
      const port = this.port === undefined ? createHttpSpeechToTextAdapter() : this.port;
      if (!port) throw procedureSpeechToTextError(503);
      let prompt: string | undefined;
      try {
        if (env.PROCEDURE_SPEECH_TO_TEXT_HINTS_ENABLED && (hintKey === 'procedure-assembly' || hintKey === 'procedure-grinding' || hintKey === 'kiosk-navigation' || hintKey === SPEECH_CHAT_CONTEXT)) {
          prompt = toWhisperPrompt(PROCEDURE_SPEECH_HINTS[hintKey]);
        }
      } catch { /* Vocabulary hints must never interrupt dictation. */ }
      const recognitionStarted = performance.now();
      const text = await port.transcribe(audio, contentType, signal, prompt);
      const recognitionMs = Math.round(performance.now() - recognitionStarted);
      signal.throwIfAborted();
      const heard = text.trim();
      // 聞き違いを直す前の文。声の評価で、直しが効いたのか最初から正しかったのかを分けるために残す。
      onHeard?.(heard);
      try {
        const coverage = repetitionCoverage(heard);
        // Counts Whisper loops in production without keeping the words.
        if (coverage >= REPETITION_LOOP_COVERAGE) logger.warn({ context: hintKey ?? null, coverage, chars: heard.length, recognitionMs }, 'assembly_procedure_speech_repetition_loop');
      } catch { /* Measurement must never interrupt dictation. */ }
      if (hintKey === SPEECH_CHAT_CONTEXT) {
        const voiceTurnId = randomUUID();
        const fields = { context: hintKey, voiceTurnId, heard, recognitionMs };
        const fallback = (reason: string, matchMs = 0) => {
          const matched = reason === 'none';
          logger.info({ ...fields, chosen: matched ? 'none' : 'skipped', reason, returned: heard,
            decisionStage: 'heard', priorMargin: null, matchMs }, CANDIDATE_EVENT);
          rememberSpeechDecision(heard, undefined, matched ? { voiceTurnId } : null);
          return { text: heard };
        };
        try {
          if (!env.PROCEDURE_SPEECH_TO_TEXT_HINTS_ENABLED) return fallback('disabled');
          const index = this.getIndex();
          if (!index?.readings.size) return fallback('noIndex');
          const correction = correctSpeech(heard, index);
          if (!('alternatives' in correction)) return fallback(correction.reason, correction.matchMs);
          const { pairs, chosen, toScore, priorMargin, matchMs, alternatives } = correction;
          logger.info({
            ...fields, replacements: pairs, chosen: chosen.text === heard ? 'heard' : 'replaced', returned: chosen.text,
            chosenReplacements: chosen.replacements, decisionStage: toScore.length > 1 ? 'uncertain' : 'prior',
            priorMargin, matchMs, wordCount: index.words.size
          }, CANDIDATE_EVENT);
          const score = toScore.length > 1 ? scheduleScoring(this.scorer, toScore, chosen, voiceTurnId) : undefined;
          rememberSpeechDecision(chosen.text, alternatives, { voiceTurnId, score });
          return { text: chosen.text, alternatives };
        } catch { return fallback('failed'); }
      }
      signal.throwIfAborted();
      return { text: heard };
    } catch (error) {
      // 上流が音声の形式を断った 415 は 400 として返す(研削アプリはこれで WAV に送り直す)。
      const upstream = error instanceof SpeechToTextUpstreamError ? (error.status === 415 ? 400 : error.status) : null;
      const status = signal.aborted ? 499 : upstream !== null && [400, 413, 429].includes(upstream) ? upstream : error instanceof ApiError ? error.statusCode : 503;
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
