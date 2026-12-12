import { z } from 'zod';

import { logger } from '../../lib/logger.js';
import { getInferenceRuntime } from '../inference/inference-runtime.js';
import { getLocalLlmRuntimeController } from '../inference/runtime/get-local-llm-runtime-controller.js';
import type { LocalLlmRuntimeControllerPort } from '../inference/runtime/local-llm-runtime-control.port.js';
import type { TextCompletionPort } from '../inference/ports/text-completion.port.js';

/**
 * 声の質問を、業務 LLM(今動いているモデルのどれでも)に1回だけ聞いて種類に振り分ける。
 * 答えは作らない。種類が決まらない・壊れた・遅いときは null を返し、呼び出し側は今の経路へ戻す。
 */
export const VOICE_QUESTION_TYPES = [
  'grinding_schedule',
  'grinding_arrived',
  'nonconformity',
  'work_instruction',
  'operation_guide',
  'complex',
  'unsupported'
] as const;
export type VoiceQuestionType = typeof VOICE_QUESTION_TYPES[number];

export type VoiceRoute = {
  type: VoiceQuestionType;
  /** 受け取った質問の言い直し(20字ほど)。最初の一文に使う。 */
  restatement: string;
  /** 聞き違いの候補から選び直した質問。元の発言のままなら null。 */
  correctedQuestion: string | null;
};

export type VoiceRouteInput = {
  message: string;
  speechAlternatives?: ReadonlyArray<{ text: string; replacements: ReadonlyArray<{ from: string; to: string }> }>;
  /** 同じ相談の直前の利用者の質問。「違う、研削」のような直しを読むため。 */
  previousQuestion?: string;
  signal?: AbortSignal;
};

export const VOICE_ROUTE_TIMEOUT_MS = 3_000;

const routeSchema = z.object({
  type: z.enum(VOICE_QUESTION_TYPES),
  restatement: z.string().trim().min(1).max(60),
  question: z.string().trim().max(400).nullish()
});

const SYSTEM_PROMPT = `工場の業務チャットの受付係です。声で受け取った質問を次の種類のどれか1つに分け、JSON だけを返します。答えは書きません。
種類:
- grinding_schedule: 研削の予定・研削の順番・研削で次にやる部品や製番
- grinding_arrived: 研削工程に着いている(届いている、待っている)部品
- nonconformity: 品番や部品の不適合、その原因や処置
- work_instruction: 品番や工程の作業要領・要領書・作業手順
- operation_guide: このシステムの画面やアプリの操作のやり方
- complex: 上の種類の集計・比較や、複数の種類にまたがる質問
- unsupported: 上のどれにも当たらない
声の聞き違いに注意します。「検索」「健作」「県作」は工場では「研削」の聞き違いのことが多いです。聞き違いの候補が付いていれば、工場の質問として意味の通る方を選びます。
直前の質問があり、今の発言が「違う、研削」「そうじゃなくて〜」のような直しなら、直前の質問を直した質問として扱います。
restatement: 受け取った質問を20字以内で言い直す(例「研削の今の予定」)。
question: 聞き違いや直しで質問を読み替えたときだけ、読み替えた質問。読み替えなければ null。
返す形: {"type":"...","restatement":"...","question":null}`;

function userPrompt(input: VoiceRouteInput): string {
  const lines = [`発言: ${input.message}`];
  for (const [index, alternative] of (input.speechAlternatives ?? []).entries()) {
    lines.push(`聞き違いの候補${index + 1}: ${alternative.text}`);
  }
  if (input.previousQuestion) lines.push(`直前の質問: ${input.previousQuestion}`);
  return lines.join('\n');
}

export class BusinessHermesVoiceRouter {
  constructor(private readonly deps: {
    completion?: TextCompletionPort;
    runtime?: LocalLlmRuntimeControllerPort | null;
    timeoutMs?: number;
  } = {}) {}

  async route(input: VoiceRouteInput): Promise<VoiceRoute | null> {
    const timeoutMs = this.deps.timeoutMs ?? VOICE_ROUTE_TIMEOUT_MS;
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (input.signal?.aborted) return null;
    input.signal?.addEventListener('abort', onAbort, { once: true });
    // The budget covers waiting for the model to be ready; a cold model falls through.
    const timer = setTimeout(onAbort, timeoutMs);
    const runtime = this.deps.runtime === undefined ? getLocalLlmRuntimeController() : this.deps.runtime;
    let held = false;
    try {
      if (runtime) {
        const ready = runtime.ensureReady('business_hermes');
        try {
          await raceAbort(ready, controller.signal);
          held = true;
        } catch (error) {
          // The shared preparation still finishes for its own lease accounting; release it then.
          void ready.then(() => runtime.release('business_hermes'), () => undefined).catch(() => undefined);
          throw error;
        }
      }
      const generated = await (this.deps.completion ?? getInferenceRuntime().createTextCompletionPort()).complete({
        useCase: 'business_hermes', maxTokens: 150, temperature: 0, enableThinking: false, jsonOutput: true,
        signal: controller.signal, timeoutMs,
        messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: userPrompt(input) }]
      });
      controller.signal.throwIfAborted();
      const parsed = routeSchema.parse(JSON.parse(generated.rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')));
      const corrected = parsed.question?.trim();
      return {
        type: parsed.type,
        restatement: parsed.restatement,
        correctedQuestion: corrected && corrected !== input.message ? corrected : null
      };
    } catch (error) {
      logger.info({ err: error instanceof Error ? error.name : 'unknown' }, 'Business Hermes voice route fell back');
      return null;
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', onAbort);
      if (held && runtime) await runtime.release('business_hermes').catch(() => undefined);
    }
  }
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value); },
      (error) => { signal.removeEventListener('abort', onAbort); reject(error); }
    );
  });
}
