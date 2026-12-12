import { describe, expect, it, vi } from 'vitest';

import { BusinessHermesVoiceRouter } from './business-hermes-voice-router.js';

const complete = (rawText: string) => vi.fn().mockResolvedValue({ rawText });
const runtimeFake = () => ({ getMode: () => 'on_demand' as const, ensureReady: vi.fn().mockResolvedValue(undefined), release: vi.fn().mockResolvedValue(undefined) });

describe('BusinessHermesVoiceRouter', () => {
  it('returns the type, restatement and corrected question', async () => {
    const router = new BusinessHermesVoiceRouter({ completion: { complete: complete('{"type":"grinding_schedule","restatement":"研削の今の予定","question":"今日の研削の予定は"}') } as never, runtime: null });
    expect(await router.route({ message: '今日の検索の予定は' })).toEqual({
      type: 'grinding_schedule', restatement: '研削の今の予定', correctedQuestion: '今日の研削の予定は'
    });
  });

  it('treats a question equal to the message or null as not corrected', async () => {
    for (const question of ['"今日の予定は"', 'null']) {
      const router = new BusinessHermesVoiceRouter({ completion: { complete: complete(`{"type":"complex","restatement":"予定","question":${question}}`) } as never, runtime: null });
      expect((await router.route({ message: '今日の予定は' }))?.correctedQuestion).toBeNull();
    }
  });

  it('parses fenced json output', async () => {
    const router = new BusinessHermesVoiceRouter({ completion: { complete: complete('```json\n{"type":"unsupported","restatement":"天気","question":null}\n```') } as never, runtime: null });
    expect(await router.route({ message: '天気は' })).toMatchObject({ type: 'unsupported', restatement: '天気' });
  });

  it.each(['not json', '{"type":"invented","restatement":"x","question":null}', '{"type":"complex","restatement":"","question":null}'])('returns null for %s', async (raw) => {
    const router = new BusinessHermesVoiceRouter({ completion: { complete: complete(raw) } as never, runtime: null });
    expect(await router.route({ message: 'q' })).toBeNull();
  });

  it('returns null when the completion never settles within the timeout', async () => {
    const complete = vi.fn(({ signal }: { signal: AbortSignal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))));
    const router = new BusinessHermesVoiceRouter({ completion: { complete } as never, runtime: null, timeoutMs: 50 });
    expect(await router.route({ message: 'q' })).toBeNull();
  });

  it('prepares the runtime once and releases it once on success', async () => {
    const runtime = runtimeFake();
    const router = new BusinessHermesVoiceRouter({ completion: { complete: complete('{"type":"complex","restatement":"集計","question":null}') } as never, runtime });
    expect(await router.route({ message: 'q' })).not.toBeNull();
    expect(runtime.ensureReady).toHaveBeenCalledTimes(1);
    expect(runtime.ensureReady).toHaveBeenCalledWith('business_hermes');
    expect(runtime.release).toHaveBeenCalledTimes(1);
  });

  it('releases the lease after a slow runtime becomes ready past the timeout', async () => {
    let ready!: () => void;
    const runtime = { getMode: () => 'on_demand' as const, ensureReady: vi.fn(() => new Promise<void>((resolve) => { ready = resolve; })), release: vi.fn().mockResolvedValue(undefined) };
    const completion = { complete: vi.fn() };
    const router = new BusinessHermesVoiceRouter({ completion: completion as never, runtime, timeoutMs: 20 });
    expect(await router.route({ message: 'q' })).toBeNull();
    expect(completion.complete).not.toHaveBeenCalled();
    expect(runtime.release).not.toHaveBeenCalled();
    ready();
    await vi.waitFor(() => expect(runtime.release).toHaveBeenCalledTimes(1));
  });

  it('puts the speech alternatives and the previous question in the prompt', async () => {
    const completion = { complete: complete('{"type":"complex","restatement":"x","question":null}') };
    const router = new BusinessHermesVoiceRouter({ completion: completion as never, runtime: null });
    await router.route({ message: '違う、検索', speechAlternatives: [{ text: '違う、研削', replacements: [] }, { text: '違う、健作', replacements: [] }], previousQuestion: '今日の予定は' });
    const user = (completion.complete.mock.calls[0]![0] as { messages: Array<{ role: string; content: string }> }).messages.find((m) => m.role === 'user')!.content;
    expect(user).toContain('発言: 違う、検索');
    expect(user).toContain('聞き違いの候補1: 違う、研削');
    expect(user).toContain('聞き違いの候補2: 違う、健作');
    expect(user).toContain('直前の質問: 今日の予定は');
  });
});
