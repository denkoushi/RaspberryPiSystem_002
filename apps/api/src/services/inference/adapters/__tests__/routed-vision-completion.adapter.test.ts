import { describe, expect, it, vi } from 'vitest';

import type { InferenceProviderDefinition } from '../../config/inference-provider.types.js';
import { InferenceRouter } from '../../routing/inference-router.js';
import { RoutedVisionCompletionAdapter } from '../routed-vision-completion.adapter.js';

const provider: InferenceProviderDefinition = {
  id: 'default',
  baseUrl: 'http://127.0.0.1:9',
  sharedToken: 'secret',
  timeoutMs: 5000,
  defaultModel: 'test-model',
};

const baseRouter = () =>
  new InferenceRouter({
    providers: [provider],
    routes: {
      photo_label: { providerId: 'default' },
      business_hermes: { providerId: 'default' },
      security_review: { providerId: 'default' },
      document_summary: { providerId: 'default' },
      admin_console_chat: { providerId: 'default' },
    },
  });

describe('RoutedVisionCompletionAdapter', () => {
  it('uses existing background admission for vision and preserves caller cancellation', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    const router = new InferenceRouter({ providers: [{ ...provider, defaultModel: 'system-prod-primary' }], routes: {
      photo_label: { providerId: 'default' }, business_hermes: { providerId: 'default' }, security_review: { providerId: 'default' }, document_summary: { providerId: 'default' },
      admin_console_chat: { providerId: 'default' },
    } });
    const adapter = new RoutedVisionCompletionAdapter({ router, fetchImpl, useCase: 'photo_label', getMaxTokens: () => 100, getTemperature: () => 0 });
    const controller = new AbortController();
    await expect(adapter.complete({ userText: '写真', imageBytes: Buffer.from('jpeg'), mimeType: 'image/jpeg', background: true, signal: controller.signal })).rejects.toThrow('deferred');
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)).model).toBe('dgx-background-preparation');
    controller.abort();
    expect(fetchImpl.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });
  it('does not follow a redirect when rejectRedirects is set', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 307, headers: { Location: 'https://example.com/' } }));
    const adapter = new RoutedVisionCompletionAdapter({ router: baseRouter(), fetchImpl, useCase: 'photo_label', getMaxTokens: () => 100, getTemperature: () => 0 });
    await expect(adapter.complete({ userText: '写真', imageBytes: Buffer.from('jpeg'), mimeType: 'image/jpeg', rejectRedirects: true })).rejects.toThrow('HTTP 307');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[1]?.redirect).toBe('manual');
    await adapter.complete({ userText: '写真', imageBytes: Buffer.from('jpeg'), mimeType: 'image/jpeg' }).catch(() => undefined);
    expect(fetchImpl.mock.calls[1]?.[1]).not.toHaveProperty('redirect');
  });
  it('sends response_format only when jsonOutput is requested', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '{"dimensions": []}' } }] }), { status: 200 })
    );
    const adapter = new RoutedVisionCompletionAdapter({ router: baseRouter(), fetchImpl, useCase: 'photo_label', getMaxTokens: () => 100, getTemperature: () => 0 });
    await adapter.complete({ userText: '図面', imageBytes: Buffer.from('jpeg'), mimeType: 'image/jpeg', jsonOutput: true, timeoutMs: 115_000 });
    await adapter.complete({ userText: '写真', imageBytes: Buffer.from('jpeg'), mimeType: 'image/jpeg' });
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)).response_format).toEqual({ type: 'json_object' });
    expect(JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body))).not.toHaveProperty('response_format');
  });
  it('returns assistant text on 200', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: '  ドリル  ' } }],
      }),
    })) as unknown as typeof fetch;

    const adapter = new RoutedVisionCompletionAdapter({
      router: baseRouter(),
      fetchImpl,
      useCase: 'photo_label',
      getMaxTokens: () => 100,
      getTemperature: () => 0.1,
    });

    const out = await adapter.complete({
      imageBytes: Buffer.from([0xff, 0xd8, 0xff]),
      mimeType: 'image/jpeg',
      userText: '何の工具？',
    });

    expect(out.rawText).toBe('ドリル');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('uses per-request max_tokens and temperature when provided', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: 'a' } }],
      }),
    })) as unknown as typeof fetch;

    const adapter = new RoutedVisionCompletionAdapter({
      router: baseRouter(),
      fetchImpl,
      useCase: 'photo_label',
      getMaxTokens: () => 100,
      getTemperature: () => 0.1,
    });

    await adapter.complete({
      imageBytes: Buffer.from([0xff]),
      mimeType: 'image/jpeg',
      userText: 'x',
      maxTokens: 24,
      temperature: 0.05,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    const body = JSON.parse(init.body as string) as { max_tokens: number; temperature: number };
    expect(body.max_tokens).toBe(24);
    expect(body.temperature).toBe(0.05);
  });

  it('retries once on image load/decode 400 with reencode then succeeds', async () => {
    const reencode = vi.fn(async () => Buffer.from('jpeg-bytes'));
    let call = 0;
    const fetchImpl = vi.fn(async () => {
      call += 1;
      if (call === 1) {
        return {
          ok: false,
          status: 400,
          text: async () => 'Failed to load image: cannot identify image file',
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: '再送後の応答' } }],
        }),
      };
    }) as unknown as typeof fetch;

    const adapter = new RoutedVisionCompletionAdapter({
      router: baseRouter(),
      fetchImpl,
      useCase: 'photo_label',
      getMaxTokens: () => 100,
      getTemperature: () => 0.1,
      reencodeImageBufferForVlmFallback: reencode,
    });

    const out = await adapter.complete({
      imageBytes: Buffer.from([1, 2, 3]),
      mimeType: 'image/jpeg',
      userText: 'test',
    });

    expect(reencode).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(out.rawText).toBe('再送後の応答');
  });

  it('retries once on pixel limit 400 with smaller maxEdge reencode', async () => {
    const reencode = vi.fn(async (_buf: Buffer, _mime: string, opts?: { maxEdge?: number }) => {
      expect(opts?.maxEdge).toBe(384);
      return Buffer.from('jpeg-384');
    });
    let call = 0;
    const fetchImpl = vi.fn(async () => {
      call += 1;
      if (call === 1) {
        return {
          ok: false,
          status: 400,
          text: async () => 'image pixel limit exceeded for vision input',
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: 'ok-after-resize' } }],
        }),
      };
    }) as unknown as typeof fetch;

    const adapter = new RoutedVisionCompletionAdapter({
      router: baseRouter(),
      fetchImpl,
      useCase: 'photo_label',
      getMaxTokens: () => 100,
      getTemperature: () => 0.1,
      reencodeImageBufferForVlmFallback: reencode,
    });

    const out = await adapter.complete({
      imageBytes: Buffer.from([1, 2, 3]),
      mimeType: 'image/png',
      userText: 't',
    });
    expect(out.rawText).toBe('ok-after-resize');
    expect(reencode).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('does not retry on non-decode 400', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 400,
      text: async () => 'some other client error',
    })) as unknown as typeof fetch;

    const adapter = new RoutedVisionCompletionAdapter({
      router: baseRouter(),
      fetchImpl,
      useCase: 'photo_label',
      getMaxTokens: () => 100,
      getTemperature: () => 0.1,
    });

    await expect(
      adapter.complete({
        imageBytes: Buffer.from([1]),
        mimeType: 'image/jpeg',
        userText: 't',
      })
    ).rejects.toThrow(/400/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('does not retry on 502', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 502,
      text: async () => 'bad gateway',
    })) as unknown as typeof fetch;

    const adapter = new RoutedVisionCompletionAdapter({
      router: baseRouter(),
      fetchImpl,
      useCase: 'photo_label',
      getMaxTokens: () => 100,
      getTemperature: () => 0.1,
    });

    await expect(
      adapter.complete({
        imageBytes: Buffer.from([1]),
        mimeType: 'image/jpeg',
        userText: 't',
      })
    ).rejects.toThrow(/502/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('uses reasoning when content is empty', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: '', reasoning: 'ラベル推論' } }],
      }),
    })) as unknown as typeof fetch;

    const adapter = new RoutedVisionCompletionAdapter({
      router: baseRouter(),
      fetchImpl,
      useCase: 'photo_label',
      getMaxTokens: () => 100,
      getTemperature: () => 0.1,
    });

    const out = await adapter.complete({
      imageBytes: Buffer.from([0xff, 0xd8, 0xff]),
      mimeType: 'image/jpeg',
      userText: 'x',
    });
    expect(out.rawText).toBe('ラベル推論');
  });
});
