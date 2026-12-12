import { getInferenceRuntime } from '../inference/inference-runtime.js';

export type SpeechSentenceScorer = (sentences: readonly string[], signal: AbortSignal) => Promise<number[]>;

export const GRINDING_CHAT_SCORING_PREFIX = '工場の研削工程(平面研削盤で部品を削る工程)の作業者が、研削の予定・着完・進捗・履歴・担当や、製番・伝票の検索について業務チャットに声で質問した文:\n';

type EchoLogprobs = { token_logprobs: (number | null)[]; text_offset: number[] };

/** Sums the log-probability of the sentence tokens only: the prefix and the last (generated) token are excluded. */
export function sumSentenceLogprob(prefixLength: number, logprobs: EchoLogprobs): number {
  const { token_logprobs: values, text_offset: offsets } = logprobs;
  let sum = 0;
  let counted = 0;
  for (let i = 0; i < values.length - 1; i++) {
    const value = values[i];
    if (value === null || value === undefined || !(offsets[i] >= prefixLength)) continue;
    sum += value;
    counted++;
  }
  // No sentence token means the response did not score the sentence; 0 would beat every real score.
  return counted > 0 ? sum : Number.NaN;
}

export function createBusinessLlmSentenceScorer(prefix: string, fetchImpl: typeof fetch = fetch): SpeechSentenceScorer | null {
  let resolved: ReturnType<ReturnType<typeof getInferenceRuntime>['router']['resolve']>;
  try {
    resolved = getInferenceRuntime().router.resolve('business_hermes');
  } catch {
    return null;
  }
  const { provider, model } = resolved;
  if (!provider.baseUrl || !provider.sharedToken) return null;
  const { baseUrl, sharedToken } = provider;
  return async (sentences, signal) => {
    const response = await fetchImpl(new URL('/v1/completions', baseUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-LLM-Token': sharedToken },
      body: JSON.stringify({ model, prompt: sentences.map(s => prefix + s), max_tokens: 1, echo: true, logprobs: 0, temperature: 0 }),
      signal
    });
    if (!response.ok) throw new Error(`scoring failed: ${response.status}`);
    const data = await response.json() as { choices?: { index?: number; logprobs?: EchoLogprobs }[] };
    const choices = Array.isArray(data.choices) ? [...data.choices].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)) : [];
    if (choices.length !== sentences.length || choices.some((choice, i) => choice.index !== i)) throw new Error('scoring result mismatch');
    return choices.map(choice => {
      const score = choice.logprobs ? sumSentenceLogprob(prefix.length, choice.logprobs) : Number.NaN;
      if (!Number.isFinite(score)) throw new Error('scoring result invalid');
      return score;
    });
  };
}
