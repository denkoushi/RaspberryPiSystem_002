import { performance } from 'node:perf_hooks';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HttpOnDemandLocalLlmRuntimeController } from '../http-on-demand-local-llm-runtime.controller.js';
import { resetMainLocalLlmRuntimeControlQueueForTests } from '../local-llm-runtime-command-queue.js';

const defaultRuntimeIntentEnv = { runtimeStartProfileEnabled: false };

const testProvider = {
  id: 'dgx_primary',
  baseUrl: 'http://llm:38081',
  sharedToken: 'llm',
  timeoutMs: 60_000,
  defaultModel: 'system-prod-primary',
};

describe('HttpOnDemandLocalLlmRuntimeController', () => {
  beforeEach(() => {
    resetMainLocalLlmRuntimeControlQueueForTests();
  });
  it('starts once and polls chat completions until ready for admin console chat', async () => {
    let chatN = 0;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/runtime/start') && init?.method === 'POST') {
        return new Response('', { status: 200 });
      }
      if (url.includes('/v1/chat/completions') && init?.method === 'POST') {
        chatN += 1;
        return new Response('ok\n', { status: chatN >= 2 ? 200 : 503 });
      }
      if (url.includes('/runtime/stop') && init?.method === 'POST') {
        return new Response('', { status: 200 });
      }
      return new Response('nope', { status: 404 });
    }) as unknown as typeof fetch;

    const c = new HttpOnDemandLocalLlmRuntimeController({
      fetchImpl,
      startUrl: 'http://ubuntu/runtime/start',
      stopUrl: 'http://ubuntu/runtime/stop',
      controlToken: 'ctrl',
      healthCheckBaseUrl: 'http://llm:38081',
      llmToken: 'llm',
      readyProbeModels: {
        admin_console_chat: 'qwen-ready',
      },
      readyTimeoutMs: 30_000,
      startRequestTimeoutMs: 10_000,
      stopRequestTimeoutMs: 10_000,
      healthPollIntervalMs: 1,
      runtimeIntentEnv: defaultRuntimeIntentEnv,
      provider: testProvider,
    });

    await c.ensureReady('admin_console_chat');
    expect(chatN).toBeGreaterThanOrEqual(2);
    await c.release('admin_console_chat');
    const posts = fetchImpl.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts.length).toBe(4);
  });

  it('polls optionalSimpleHealthProbeUrl with GET when set', async () => {
    let healthN = 0;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/aux/start') && init?.method === 'POST') {
        return new Response('', { status: 200 });
      }
      if (url.endsWith('/agent/health') && init?.method === 'GET') {
        healthN += 1;
        return new Response('ok', { status: healthN >= 2 ? 200 : 503 });
      }
      if (url.includes('/aux/stop') && init?.method === 'POST') {
        return new Response('', { status: 200 });
      }
      return new Response('nope', { status: 404 });
    }) as unknown as typeof fetch;

    const c = new HttpOnDemandLocalLlmRuntimeController({
      fetchImpl,
      startUrl: 'http://ubuntu/aux/start',
      stopUrl: 'http://ubuntu/aux/stop',
      controlToken: 'ctrl',
      healthCheckBaseUrl: 'http://unused/',
      llmToken: '',
      optionalSimpleHealthProbeUrl: 'http://gw/agent/health',
      readyTimeoutMs: 30_000,
      startRequestTimeoutMs: 10_000,
      stopRequestTimeoutMs: 10_000,
      healthPollIntervalMs: 1,
      runtimeIntentEnv: defaultRuntimeIntentEnv,
      provider: testProvider,
    });

    await c.ensureReady('photo_label');
    expect(healthN).toBeGreaterThanOrEqual(2);
    await c.release('photo_label');
    expect(fetchImpl.mock.calls.some(([u]) => String(u).endsWith('/aux/stop'))).toBe(true);
  });

  it('concurrent ensureReady shares one start', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/start') && init?.method === 'POST') {
        return new Response('', { status: 200 });
      }
      if (url.includes('/v1/chat/completions') && init?.method === 'POST') {
        return new Response('ok\n', { status: 200 });
      }
      if (url.includes('/stop') && init?.method === 'POST') {
        return new Response('', { status: 200 });
      }
      return new Response('nope', { status: 404 });
    }) as unknown as typeof fetch;

    const c = new HttpOnDemandLocalLlmRuntimeController({
      fetchImpl,
      startUrl: 'http://ubuntu/start',
      stopUrl: 'http://ubuntu/stop',
      controlToken: 'ctrl',
      healthCheckBaseUrl: 'http://llm:38081/',
      llmToken: 't',
      readyProbeModels: {
        photo_label: 'photo-model',
        document_summary: 'summary-model',
        admin_console_chat: 'admin-model',
      },
      readyTimeoutMs: 30_000,
      startRequestTimeoutMs: 10_000,
      stopRequestTimeoutMs: 10_000,
      healthPollIntervalMs: 1,
      runtimeIntentEnv: defaultRuntimeIntentEnv,
      provider: testProvider,
    });

    await Promise.all([
      c.ensureReady('photo_label'),
      c.ensureReady('document_summary'),
      c.ensureReady('admin_console_chat'),
    ]);
    const startPosts = fetchImpl.mock.calls.filter(
      ([u, init]) => String(u).includes('/start') && init?.method === 'POST'
    );
    expect(startPosts.length).toBe(1);
    await c.release('photo_label');
    expect(
      fetchImpl.mock.calls.filter(([u, init]) => String(u).includes('/stop') && init?.method === 'POST').length
    ).toBe(0);
    await c.release('document_summary');
    expect(
      fetchImpl.mock.calls.filter(([u, init]) => String(u).includes('/stop') && init?.method === 'POST').length
    ).toBe(0);
    await c.release('admin_console_chat');
    expect(
      fetchImpl.mock.calls.filter(([u, init]) => String(u).includes('/stop') && init?.method === 'POST').length
    ).toBe(1);
  });

  it('fails immediately when ready probe returns auth error', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/start') && init?.method === 'POST') {
        return new Response('', { status: 200 });
      }
      if (url.includes('/v1/chat/completions') && init?.method === 'POST') {
        return new Response('forbidden', { status: 403 });
      }
      return new Response('nope', { status: 404 });
    }) as unknown as typeof fetch;

    const c = new HttpOnDemandLocalLlmRuntimeController({
      fetchImpl,
      startUrl: 'http://ubuntu/start',
      stopUrl: 'http://ubuntu/stop',
      controlToken: 'ctrl',
      healthCheckBaseUrl: 'http://llm:38081/',
      llmToken: 'bad-token',
      readyProbeModels: {
        document_summary: 'summary-model',
      },
      readyTimeoutMs: 30_000,
      startRequestTimeoutMs: 10_000,
      stopRequestTimeoutMs: 10_000,
      healthPollIntervalMs: 1,
      runtimeIntentEnv: defaultRuntimeIntentEnv,
      provider: testProvider,
    });

    await expect(c.ensureReady('document_summary')).rejects.toThrow(
      'LocalLlmRuntimeControl: ready probe auth failed HTTP 403'
    );
  });

  it('skips stop when shouldSuppressStop returns true for use case', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/start') && init?.method === 'POST') {
        return new Response('', { status: 200 });
      }
      if (url.includes('/v1/chat/completions') && init?.method === 'POST') {
        return new Response('ok\n', { status: 200 });
      }
      if (url.includes('/stop') && init?.method === 'POST') {
        return new Response('', { status: 200 });
      }
      return new Response('nope', { status: 404 });
    }) as unknown as typeof fetch;

    const c = new HttpOnDemandLocalLlmRuntimeController({
      fetchImpl,
      startUrl: 'http://ubuntu/start',
      stopUrl: 'http://ubuntu/stop',
      controlToken: 'ctrl',
      healthCheckBaseUrl: 'http://llm:38081/',
      llmToken: 't',
      readyProbeModels: { admin_console_chat: 'm' },
      readyTimeoutMs: 30_000,
      startRequestTimeoutMs: 10_000,
      stopRequestTimeoutMs: 10_000,
      healthPollIntervalMs: 1,
      shouldSuppressStop: (_useCase) => true,
      runtimeIntentEnv: defaultRuntimeIntentEnv,
      provider: testProvider,
    });

    await c.ensureReady('admin_console_chat');
    await c.release('admin_console_chat');
    expect(
      fetchImpl.mock.calls.filter(([u, init]) => String(u).includes('/stop') && init?.method === 'POST').length
    ).toBe(0);
  });

  it('includes modelProfileId in start body when runtime start profile is enabled', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/start') && init?.method === 'POST') {
        return new Response('', { status: 200 });
      }
      if (url.includes('/system/model-profiles') && init?.method === 'GET') {
        return new Response(
          JSON.stringify({
            ok: true,
            activeProfileId: 'business_qwen36_27b_nvfp4',
            state: { runtimeReadyCapabilities: ['text', 'vision'], visionReadyReason: 'vision' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/v1/chat/completions') && init?.method === 'POST') {
        return new Response('ok\n', { status: 200 });
      }
      if (url.includes('/stop') && init?.method === 'POST') {
        return new Response('', { status: 200 });
      }
      return new Response('nope', { status: 404 });
    }) as unknown as typeof fetch;

    const c = new HttpOnDemandLocalLlmRuntimeController({
      fetchImpl,
      startUrl: 'http://ubuntu/start',
      stopUrl: 'http://ubuntu/stop',
      controlToken: 'ctrl',
      healthCheckBaseUrl: 'http://llm:38081/',
      llmToken: 't',
      readyProbeModels: { photo_label: 'photo-model' },
      readyTimeoutMs: 30_000,
      startRequestTimeoutMs: 10_000,
      stopRequestTimeoutMs: 10_000,
      healthPollIntervalMs: 1,
      runtimeIntentEnv: {
        runtimeStartProfileEnabled: true,
        photoLabelRuntimeStartProfileId: 'business_qwen35_35b_gguf',
      },
      provider: {
        ...testProvider,
        runtimeStartProfileId: 'business_qwen36_27b_nvfp4',
      },
    });

    await c.ensureReady('photo_label');
    const startPost = fetchImpl.mock.calls.find(
      ([u, init]) => String(u).includes('/start') && init?.method === 'POST'
    );
    expect(startPost).toBeDefined();
    const body = JSON.parse(String(startPost?.[1]?.body ?? '{}'));
    expect(body.reason).toBe('photo_label');
    expect(body.modelProfileId).toBe('business_qwen36_27b_nvfp4');
    await c.release('photo_label');
  });

  it('fails photo_label when profile sent but vision capability is missing', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/start') && init?.method === 'POST') {
        return new Response('', { status: 200 });
      }
      if (url.includes('/system/model-profiles') && init?.method === 'GET') {
        return new Response(
          JSON.stringify({
            ok: true,
            activeProfileId: 'business_qwen35_35b_gguf',
            state: { runtimeReadyCapabilities: ['text'], visionReadyReason: 'mmproj_missing' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/v1/chat/completions') && init?.method === 'POST') {
        return new Response('ok\n', { status: 200 });
      }
      return new Response('nope', { status: 404 });
    }) as unknown as typeof fetch;

    const c = new HttpOnDemandLocalLlmRuntimeController({
      fetchImpl,
      startUrl: 'http://ubuntu/start',
      stopUrl: 'http://ubuntu/stop',
      controlToken: 'ctrl',
      healthCheckBaseUrl: 'http://llm:38081/',
      llmToken: 't',
      readyProbeModels: { photo_label: 'photo-model' },
      readyTimeoutMs: 200,
      startRequestTimeoutMs: 10_000,
      stopRequestTimeoutMs: 10_000,
      healthPollIntervalMs: 1,
      runtimeIntentEnv: {
        runtimeStartProfileEnabled: true,
        businessRuntimeStartProfileId: 'business_qwen35_35b_gguf',
      },
      provider: testProvider,
    });

    await expect(c.ensureReady('photo_label')).rejects.toThrow(/lacks vision runtime capability/);
  });

  it('runs photo_label vision readiness even when document_summary warmed the shared controller', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/start') && init?.method === 'POST') {
        return new Response('', { status: 200 });
      }
      if (url.includes('/system/model-profiles') && init?.method === 'GET') {
        return new Response(
          JSON.stringify({
            ok: true,
            activeProfileId: 'business_qwen35_35b_gguf',
            state: { runtimeReadyCapabilities: ['text'], visionReadyReason: 'mmproj_missing' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/v1/chat/completions') && init?.method === 'POST') {
        return new Response('ok\n', { status: 200 });
      }
      return new Response('nope', { status: 404 });
    }) as unknown as typeof fetch;

    const c = new HttpOnDemandLocalLlmRuntimeController({
      fetchImpl,
      startUrl: 'http://ubuntu/start',
      stopUrl: 'http://ubuntu/stop',
      controlToken: 'ctrl',
      healthCheckBaseUrl: 'http://llm:38081/',
      llmToken: 't',
      readyProbeModels: {
        photo_label: 'photo-model',
        document_summary: 'summary-model',
      },
      readyTimeoutMs: 200,
      startRequestTimeoutMs: 10_000,
      stopRequestTimeoutMs: 10_000,
      healthPollIntervalMs: 1,
      runtimeIntentEnv: {
        runtimeStartProfileEnabled: true,
        businessRuntimeStartProfileId: 'business_qwen35_35b_gguf',
      },
      provider: testProvider,
    });

    await c.ensureReady('document_summary');
    await expect(c.ensureReady('photo_label')).rejects.toThrow(/lacks vision runtime capability/);
    await c.release('photo_label');
    await c.release('document_summary');
  });
});


describe('DGX business selection authority', () => {
  it.each([
    ['document_summary', 'business_glm53_flash_fp4_tp2', false],
    ['document_summary', 'business_deepseek_v41_flash_tp2', false],
    ['photo_label', 'business_deepseek_v41_flash_tp2', false],
    ['document_summary', 'business_qwen38_flash_next_orcarouter_fp8_tp2', true],
    ['photo_label', 'business_qwen38_flash_next_orcarouter_fp8_tp2', true],
    ['document_summary', 'business_qwen38_flash_next_orcarouter_fp8_tp2', false],
    ['document_summary', 'business_deepseek_v41_flash_1214_tp2', false, true],
    ['document_summary', 'business_deepseek_v41_flash_1214_tp2', false, false],
  ] as const)('restores %s selected %s with Qwen=%s and 1214=%s', async (useCase, selected, qwenEnabled, ds1214Enabled = false) => {
    resetMainLocalLlmRuntimeControlQueueForTests();
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      if (String(input).endsWith('/system/model-profiles')) return Response.json({ activeProfileId: selected,
        state: { selectedBusinessProfileId: selected, selectionRevision: 9,
          businessTransition: 'ready', runtimeReadyCapabilities: ['text'] } });
      return new Response('ok', { status: 200 });
    });
    const deps = { fetchImpl, startUrl: 'http://cp.test/start', stopUrl: 'http://cp.test/stop', controlToken: 'ctrl',
      healthCheckBaseUrl: 'http://cp.test', llmToken: 'business', readyTimeoutMs: 1000, startRequestTimeoutMs: 1000,
      stopRequestTimeoutMs: 1000, healthPollIntervalMs: 1,
      runtimeIntentEnv: { runtimeStartProfileEnabled: true, businessDeepseekSwitchEnabled: true, businessQwen38SwitchEnabled: qwenEnabled,
        businessDs41f1214SwitchEnabled: ds1214Enabled,
        businessRuntimeStartProfileId: 'old-glm', photoLabelRuntimeStartProfileId: 'photo-glm' },
      provider: { ...testProvider, runtimeStartProfileId: 'provider-glm' } };
    // A new instance after API restart still restores the DGX-selected profile.
    for (let restart = 0; restart < 2; restart += 1) {
      const controller = new HttpOnDemandLocalLlmRuntimeController(deps);
      if (selected === 'business_qwen38_flash_next_orcarouter_fp8_tp2' && !qwenEnabled) {
        await expect(controller.ensureReady(useCase)).rejects.toThrow('Qwen runtime is disabled');
      } else if (selected === 'business_deepseek_v41_flash_1214_tp2' && !ds1214Enabled) {
        await expect(controller.ensureReady(useCase)).rejects.toThrow('DeepSeek 1214 runtime is disabled');
      } else if (useCase === 'photo_label') await expect(controller.ensureReady(useCase)).rejects.toThrow('lacks vision');
      else await controller.ensureReady(useCase);
    }
    const calls = fetchImpl.mock.calls.filter(([url]) => String(url).endsWith('/start'));
    expect(calls).toHaveLength(2);
    expect(fetchImpl.mock.calls[0][0]).toBe('http://cp.test/start');
    for (const [, init] of calls) expect(JSON.parse(String(init?.body))).toEqual({ reason: 'business-restore' });
  });

  const ds1214 = 'business_deepseek_v41_flash_1214_tp2';
  it.each([
    [ds1214, true, 2_160_000],
    ['business_deepseek_v41_flash_tp2', true, 1000],
    [null, true, 2_160_000],
    ['business_glm53_flash_fp4_tp2', false, 1000],
  ] as const)('uses the deadline for selection=%s enabled=%s', async (selected, enabled, timeout) => {
    resetMainLocalLlmRuntimeControlQueueForTests();
    let now = 0;
    let probes = 0;
    let reads = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      const controller = new HttpOnDemandLocalLlmRuntimeController({
        fetchImpl: async (url) => {
          if (String(url).endsWith('/start')) return new Response('ok');
          if (String(url).endsWith('/system/model-profiles')) {
            reads++;
            if (!selected) throw new Error('DGX unavailable');
            return Response.json({ state: { selectedBusinessProfileId: selected, selectionRevision: 1,
              businessTransition: 'loading' } });
          }
          now = ++probes === 1 ? timeout - 1 : probes === 2 ? timeout : 3_000_000;
          return new Response('', { status: 503 });
        },
        startUrl: 'http://cp.test/start', stopUrl: 'http://cp.test/stop', controlToken: 'ctrl',
        healthCheckBaseUrl: 'http://cp.test', llmToken: 'business', readyTimeoutMs: 1000,
        startRequestTimeoutMs: 1000, stopRequestTimeoutMs: 1000, healthPollIntervalMs: 1,
        runtimeIntentEnv: { runtimeStartProfileEnabled: true, businessDeepseekSwitchEnabled: true,
          businessDs41f1214SwitchEnabled: enabled }, provider: testProvider,
      });
      await expect(controller.ensureReady('document_summary')).rejects.toThrow('did not become healthy in time');
      expect(probes).toBe(2);
      if (!enabled) expect(reads).toBe(0);
    } finally {
      clock.mockRestore();
    }
  });

  it('aborts the 1214 health wait when DGX reports failed', async () => {
    resetMainLocalLlmRuntimeControlQueueForTests();
    let probes = 0;
    const controller = new HttpOnDemandLocalLlmRuntimeController({
      fetchImpl: async (url) => {
        if (String(url).endsWith('/start')) return new Response('ok');
        if (String(url).endsWith('/system/model-profiles')) {
          return Response.json({ state: { selectedBusinessProfileId: ds1214, selectionRevision: 1,
            businessTransition: probes ? 'failed' : 'loading' } });
        }
        probes++;
        return new Response('', { status: 503 });
      },
      startUrl: 'http://cp.test/start', stopUrl: 'http://cp.test/stop', controlToken: 'ctrl',
      healthCheckBaseUrl: 'http://cp.test', llmToken: 'business', readyTimeoutMs: 1000,
      startRequestTimeoutMs: 1000, stopRequestTimeoutMs: 1000, healthPollIntervalMs: 1,
      runtimeIntentEnv: { runtimeStartProfileEnabled: true, businessDeepseekSwitchEnabled: true,
        businessDs41f1214SwitchEnabled: true }, provider: testProvider,
    });
    await expect(controller.ensureReady('document_summary')).rejects.toThrow('1214 transition failed');
    expect(probes).toBe(1);
  });
});


describe('business Qwen fixed profile gate', () => {
  it.each([false, true])('rejects fixed Qwen when DeepSeek is off, Qwen flag=%s', async (qwenEnabled) => {
    resetMainLocalLlmRuntimeControlQueueForTests();
    const fetchImpl = vi.fn(async () => new Response('ok'));
    const controller = new HttpOnDemandLocalLlmRuntimeController({
      fetchImpl, startUrl: 'http://cp.test/start', stopUrl: 'http://cp.test/stop', controlToken: 'ctrl',
      healthCheckBaseUrl: 'http://cp.test', llmToken: 'business', readyTimeoutMs: 1000, startRequestTimeoutMs: 1000,
      stopRequestTimeoutMs: 1000, healthPollIntervalMs: 1,
      runtimeIntentEnv: { runtimeStartProfileEnabled: true, businessDeepseekSwitchEnabled: false,
        businessQwen38SwitchEnabled: qwenEnabled, businessRuntimeStartProfileId: 'business_qwen38_flash_next_orcarouter_fp8_tp2' },
      provider: testProvider,
    });
    await expect(controller.ensureReady('document_summary')).rejects.toThrow('Qwen runtime is disabled');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});


describe('business DeepSeek 1214 fixed profile gate', () => {
  it.each([false, true])('rejects fixed DeepSeek 1214 when DeepSeek is off, DeepSeek 1214 flag=%s', async (ds1214Enabled) => {
    resetMainLocalLlmRuntimeControlQueueForTests();
    const fetchImpl = vi.fn(async () => new Response('ok'));
    const controller = new HttpOnDemandLocalLlmRuntimeController({
      fetchImpl, startUrl: 'http://cp.test/start', stopUrl: 'http://cp.test/stop', controlToken: 'ctrl',
      healthCheckBaseUrl: 'http://cp.test', llmToken: 'business', readyTimeoutMs: 1000, startRequestTimeoutMs: 1000,
      stopRequestTimeoutMs: 1000, healthPollIntervalMs: 1,
      runtimeIntentEnv: { runtimeStartProfileEnabled: true, businessDeepseekSwitchEnabled: false,
        businessDs41f1214SwitchEnabled: ds1214Enabled, businessRuntimeStartProfileId: 'business_deepseek_v41_flash_1214_tp2' },
      provider: testProvider,
    });
    await expect(controller.ensureReady('document_summary')).rejects.toThrow('DeepSeek 1214 runtime is disabled');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});


describe('business restore without catalog preflight', () => {
  it.each([{}, { state: {} }, { state: { selectedBusinessProfileId: 'unknown', selectionRevision: 1, businessTransition: 'ready' } }])(
    'posts restore before checking a legacy catalog: %j', async (catalog) => {
      resetMainLocalLlmRuntimeControlQueueForTests();
      const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json(catalog));
      const controller = new HttpOnDemandLocalLlmRuntimeController({
        fetchImpl, startUrl: 'http://cp.test/start', stopUrl: 'http://cp.test/stop', controlToken: 'ctrl',
        healthCheckBaseUrl: 'http://cp.test', llmToken: 'business', readyTimeoutMs: 1000, startRequestTimeoutMs: 1000,
        stopRequestTimeoutMs: 1000, healthPollIntervalMs: 1,
        runtimeIntentEnv: { runtimeStartProfileEnabled: true, businessDeepseekSwitchEnabled: true, businessQwen38SwitchEnabled: false },
        provider: testProvider,
      });
      await expect(controller.ensureReady('document_summary')).rejects.toThrow('selected business runtime is unavailable');
      expect(fetchImpl.mock.calls[0][0]).toBe('http://cp.test/start');
      expect(fetchImpl.mock.calls[0][1]?.method).toBe('POST');
      expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))).toEqual({ reason: 'business-restore' });
    });
});
