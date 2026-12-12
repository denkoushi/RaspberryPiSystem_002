import { afterEach, describe, expect, it, vi } from 'vitest';

import * as inferenceRuntime from '../../inference/inference-runtime.js';
import { createBusinessLlmSentenceScorer, sumSentenceLogprob } from '../procedure-speech-rescorer.js';

const signal = new AbortController().signal;
const mockRuntime = (resolve: () => unknown) => vi.spyOn(inferenceRuntime, 'getInferenceRuntime').mockReturnValue({ router: { resolve } } as never);
const choice = (index: number, lp: number) => ({ index, logprobs: { token_logprobs: [null, -9, lp, -7], text_offset: [0, 0, 2, 3] } });
afterEach(() => vi.restoreAllMocks());

describe('sumSentenceLogprob', () => {
  it('excludes the last token, nulls and prefix tokens', () => {
    expect(sumSentenceLogprob(2, { token_logprobs: [null, -1, -2, -3, -4, -5], text_offset: [0, 1, 2, 3, 4, 5] })).toBe(-9);
    expect(sumSentenceLogprob(2, { token_logprobs: [-1, null, -3], text_offset: [0, 2, 3] })).toBeNaN();
  });
});

describe('createBusinessLlmSentenceScorer', () => {
  const provider = { baseUrl: 'http://business:38081/path', sharedToken: 'tok' };
  it('posts the exact request and sorts choices by index', async () => {
    const resolve = vi.fn().mockReturnValue({ provider, model: 'm-1' });
    mockRuntime(resolve);
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [choice(1, -2), choice(0, -1)] })));
    const scorer = createBusinessLlmSentenceScorer('P:', fetchImpl)!;
    expect(await scorer(['a', 'b'], signal)).toEqual([-1, -2]);
    expect(resolve).toHaveBeenCalledExactlyOnceWith('business_hermes');
    const [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toBe('http://business:38081/v1/completions');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', 'X-LLM-Token': 'tok' });
    expect(init.signal).toBe(signal);
    expect(JSON.parse(init.body)).toEqual({ model: 'm-1', prompt: ['P:a', 'P:b'], max_tokens: 1, echo: true, logprobs: 0, temperature: 0 });
  });
  it('throws on HTTP errors and wrong choice counts', async () => {
    mockRuntime(() => ({ provider, model: 'm' }));
    const bad = createBusinessLlmSentenceScorer('P', vi.fn().mockResolvedValue(new Response('x', { status: 503 })))!;
    await expect(bad(['a'], signal)).rejects.toThrow();
    const short = createBusinessLlmSentenceScorer('P', vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [choice(0, -1)] }))))!;
    await expect(short(['a', 'b'], signal)).rejects.toThrow();
    const badIndex = createBusinessLlmSentenceScorer('P', vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [choice(0, -1), choice(0, -2)] }))))!;
    await expect(badIndex(['a', 'b'], signal)).rejects.toThrow();
    const unscored = createBusinessLlmSentenceScorer('P', vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ index: 0, logprobs: { token_logprobs: [null, -1], text_offset: [0, 0] } }] }))))!;
    await expect(unscored(['a'], signal)).rejects.toThrow();
  });
  it('returns null when resolve throws or the provider is incomplete', () => {
    mockRuntime(() => { throw new Error('none'); });
    expect(createBusinessLlmSentenceScorer('P')).toBeNull();
    mockRuntime(() => ({ provider: { baseUrl: 'http://x' }, model: 'm' }));
    expect(createBusinessLlmSentenceScorer('P')).toBeNull();
  });
});
