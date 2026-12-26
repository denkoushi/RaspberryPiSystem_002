import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../config/env/load-dotenv.js', () => ({}));
vi.mock('../../../tools/photo-tool-label/photo-tool-embedding-health.js', () => ({ readPhotoToolEmbeddingHealth: vi.fn() }));

import { env } from '../../../../config/env.js';
import { getBusinessProfileIntentStore } from '../../../inference/config/business-profile-intent-store.js';
import { readPhotoToolEmbeddingHealth } from '../../../tools/photo-tool-label/photo-tool-embedding-health.js';
import { DgxResourceStateStore } from '../dgx-resource.state-store.js';
import { createDgxResourceService } from '../dgx-resource.service.js';
import type { MetricsPayload } from '../dgx-resource.probes.js';

function setup() {
  const stateStore = new DgxResourceStateStore(50);
  const profile = {
    id: 'model-a', displayNameJa: '業務モデル A', backend: 'blue', servedAlias: 'business',
    censored: true, enabled: true, status: 'available', businessOrchestrationEligible: true, recommended: true,
    runtimeProfile: { engine: 'vllm', vllm: { gpuMemoryUtilization: 0.5 } },
    deleteProtection: { canDelete: true, protected: false, reasons: [] },
  };
  const upstream = {
    profiles: [profile], activeProfileId: 'model-a' as string | null, state: { backend: 'blue' }, resourceState: null as unknown,
  };
  const status = { configured: true, timeoutMs: 1000, health: { ok: true } };
  let modelsOk = true;
  let startOk = true;
  let metrics: MetricsPayload = { unifiedMemoryUsedGiB: 32, unifiedMemoryTotalGiB: 128, startupFreeMemoryGiB: 80, gpuUtilPct: 23, gpuTemperatureC: 45, gpuPowerDrawW: 60 };
  const fetchImpl = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/system/business-model-switch-capability')) return Response.json({ enabled: true, contractVersion: 1 });
    if (url.endsWith('/start')) return new Response('', { status: startOk ? 200 : 500 });
    if (url.endsWith('/stop-force')) return new Response('');
    if (url.endsWith('/system/model-profiles')) return Response.json(upstream);
    if (url.endsWith('/v1/models')) return Response.json({ data: [] }, { status: modelsOk ? 200 : 503 });
    if (url.endsWith('/system/metrics')) return Response.json(metrics);
    if (url.endsWith('/model-storage-delete/preview')) return Response.json({
      ok: true, modelProfileId: 'model-a', displayNameJa: '業務モデル A', canDelete: true,
      blockedReasons: [], storagePath: '/models/a', resolvedStoragePath: '/models/a',
      requiredConfirmation: 'DELETE model-a', planFingerprint: 'f'.repeat(64),
    });
    if (url.endsWith('/model-storage-delete/execute')) return Response.json({ ok: true, ...JSON.parse(String(init?.body)) });
    return new Response('', { status: 404 });
  });
  const deps = {
    fetchImpl, stateStore, probeTimeoutMs: 1000,
    localLlmGateway: { getStatus: vi.fn(async () => status), createChatCompletion: vi.fn() },
    getAdminLocalLlmRuntimeConfig: () => ({ configured: true, baseUrl: 'http://dgx.test', sharedToken: 'test-token', timeoutMs: 1000 }),
  };
  return {
    svc: createDgxResourceService(deps), deps, stateStore, profile, upstream, status, fetchImpl,
    setModelsOk: (value: boolean) => { modelsOk = value; }, setStartOk: (value: boolean) => { startOk = value; },
    setMetrics: (value: MetricsPayload) => { metrics = value; },
    setFreeMemory: (value: number) => { metrics = { ...metrics, startupFreeMemoryGiB: value }; },
  };
}

const original = {
  BUSINESS_DEEPSEEK_SWITCH_ENABLED: env.BUSINESS_DEEPSEEK_SWITCH_ENABLED,
  BUSINESS_QWEN38_SWITCH_ENABLED: env.BUSINESS_QWEN38_SWITCH_ENABLED,
  BUSINESS_DS41F_1214_SWITCH_ENABLED: env.BUSINESS_DS41F_1214_SWITCH_ENABLED,
  LOCAL_LLM_RUNTIME_MODE: env.LOCAL_LLM_RUNTIME_MODE,
  LOCAL_LLM_RUNTIME_CONTROL_START_URL: env.LOCAL_LLM_RUNTIME_CONTROL_START_URL,
  LOCAL_LLM_RUNTIME_CONTROL_STOP_URL: env.LOCAL_LLM_RUNTIME_CONTROL_STOP_URL,
  LOCAL_LLM_RUNTIME_CONTROL_TOKEN: env.LOCAL_LLM_RUNTIME_CONTROL_TOKEN,
  LOCAL_LLM_RUNTIME_READY_TIMEOUT_MS: env.LOCAL_LLM_RUNTIME_READY_TIMEOUT_MS,
  LOCAL_LLM_RUNTIME_HEALTH_POLL_INTERVAL_MS: env.LOCAL_LLM_RUNTIME_HEALTH_POLL_INTERVAL_MS,
  INFERENCE_BUSINESS_RUNTIME_START_PROFILE_ID: env.INFERENCE_BUSINESS_RUNTIME_START_PROFILE_ID,
  INFERENCE_BUSINESS_PROFILE_INTENT_FILE_PATH: env.INFERENCE_BUSINESS_PROFILE_INTENT_FILE_PATH,
};
beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(env, {
    BUSINESS_DEEPSEEK_SWITCH_ENABLED: false,
    BUSINESS_QWEN38_SWITCH_ENABLED: false,
    BUSINESS_DS41F_1214_SWITCH_ENABLED: false,
    LOCAL_LLM_RUNTIME_MODE: 'on_demand',
    LOCAL_LLM_RUNTIME_CONTROL_START_URL: 'http://dgx.test/start',
    LOCAL_LLM_RUNTIME_CONTROL_STOP_URL: 'http://dgx.test/stop',
    LOCAL_LLM_RUNTIME_CONTROL_TOKEN: 'test-token',
    LOCAL_LLM_RUNTIME_READY_TIMEOUT_MS: 100,
    LOCAL_LLM_RUNTIME_HEALTH_POLL_INTERVAL_MS: 10,
    INFERENCE_BUSINESS_RUNTIME_START_PROFILE_ID: undefined,
    INFERENCE_BUSINESS_PROFILE_INTENT_FILE_PATH: undefined,
  });
  getBusinessProfileIntentStore().clearForTests();
  vi.mocked(readPhotoToolEmbeddingHealth).mockReturnValue({ state: 'not_observed', lastSuccessAt: null, lastFailureAt: null, lastErrorBrief: null });
});
afterEach(() => {
  Object.assign(env, original);
  getBusinessProfileIntentStore().clearForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('business overview', () => {
  it.each([
    ['in use', () => Response.json({ contractVersion: 1, otherUse: { resumeAt: '2026-12-26T03:18:00Z' } }), { resumeAt: '2026-12-26T03:18:00Z' }],
    ['404', () => new Response('', { status: 404 }), null],
    ['unreachable', () => { throw new TypeError('offline'); }, null],
  ] as const)('reads other use: %s', async (_name, usage, expected) => {
    const test = setup();
    const base = test.fetchImpl.getMockImplementation()!;
    test.fetchImpl.mockImplementation(async (input, init) => String(input).endsWith('/system/usage') ? usage() : base(input, init));
    expect((await test.svc.getOverview()).business).toMatchObject({ state: 'ready', otherUse: expected });
  });
  it.each(['not_observed', 'disabled', 'ok'] as const)('is ready with embedding %s', async (state) => {
    vi.mocked(readPhotoToolEmbeddingHealth).mockReturnValue({ state, lastSuccessAt: null, lastFailureAt: null, lastErrorBrief: null });
    const { svc } = setup();
    const overview = await svc.getOverview();
    expect(overview.business.state).toBe('ready');
    expect(overview.business.matchesIntent).toBeNull();
    expect(overview.metrics).toEqual({ gpuName: null, modelMemBytes: null, otherMemBytes: null, unifiedMemUsedBytes: 32 * 1024 ** 3, unifiedMemTotalBytes: 128 * 1024 ** 3, gpuUtilPct: 23, temperatureC: 45, powerW: 60 });
  });
  it('reports mismatch without replacing the intended model', async () => {
    getBusinessProfileIntentStore().setFromOrchestration('model-b');
    const overview = await setup().svc.getOverview();
    expect(overview.business).toMatchObject({ state: 'ready_mismatch', matchesIntent: false, intendedProfile: { id: 'model-b' }, activeProfile: { id: 'model-a' } });
    expect(getBusinessProfileIntentStore().getModelProfileId()).toBe('model-b');
    expect(overview.alerts[0]?.messageJa).toContain('いまは別のモデルで動いています');
    expect(JSON.stringify(overview.alerts)).not.toContain('model-b');
  });
  it('matches the configured business intent without changing resolver precedence', async () => {
    getBusinessProfileIntentStore().setFromOrchestration('model-b');
    env.INFERENCE_BUSINESS_RUNTIME_START_PROFILE_ID = 'model-a';
    expect((await setup().svc.getOverview()).business).toMatchObject({ state: 'ready', matchesIntent: true });
  });
  it('degrades on embedding failure ahead of model mismatch', async () => {
    getBusinessProfileIntentStore().setFromOrchestration('model-b');
    vi.mocked(readPhotoToolEmbeddingHealth).mockReturnValue({ state: 'failed', lastSuccessAt: null, lastFailureAt: new Date().toISOString(), lastErrorBrief: '処理に失敗しました' });
    expect((await setup().svc.getOverview()).business.state).toBe('degraded');
  });
  it.each(['gateway', 'models'] as const)('is down if %s does not respond', async (probe) => {
    const test = setup();
    if (probe === 'gateway') test.status.health.ok = false;
    else test.setModelsOk(false);
    expect((await test.svc.getOverview()).business.state).toBe('down');
  });
  it('is unconfigured when no gateway is configured', async () => {
    const test = setup(); test.status.configured = false;
    expect((await test.svc.getOverview()).business.state).toBe('unconfigured');
  });
  it('prioritizes returning even when the LLM is unconfigured', async () => {
    const test = setup(); test.status.configured = false; test.stateStore.startReturn('model-a');
    expect((await test.svc.getOverview()).business.state).toBe('returning');
  });
  it('hides non-business profiles and never probes auxiliary workloads', async () => {
    const test = setup();
    test.upstream.profiles.push({ ...test.profile, id: 'personal-model', businessOrchestrationEligible: false });
    const overview = await test.svc.getOverview();
    expect(overview.modelProfiles.map((p) => p.id)).toEqual(['model-a']);
    expect(test.fetchImpl.mock.calls.map(([url]) => String(url))).toEqual(expect.arrayContaining([
      'http://dgx.test/system/model-profiles', 'http://dgx.test/v1/models', 'http://dgx.test/system/metrics', 'http://dgx.test/system/usage',
    ]));
    expect(test.fetchImpl).toHaveBeenCalledTimes(4);
  });
  it('returns null metrics and unavailable model list on failed optional reads', async () => {
    const test = setup(); test.fetchImpl.mockResolvedValue(new Response('', { status: 503 }));
    const overview = await test.svc.getOverview();
    expect(overview.modelProfilesAvailable).toBe(false);
    expect(Object.values(overview.metrics).every((value) => value === null)).toBe(true);
  });
});

describe('business actions', () => {
  it('returns in progress immediately, then records intent only after stable readiness', async () => {
    const test = setup();
    const result = await test.svc.executeAction({ type: 'RETURN_TO_BUSINESS', modelProfileId: 'model-a' });
    expect(result.businessReturn?.state).toBe('in_progress');
    expect(getBusinessProfileIntentStore().get()).toBeNull();
    await vi.advanceTimersByTimeAsync(20);
    expect(test.stateStore.getBusinessReturn()).toMatchObject({ state: 'succeeded', profileId: 'model-a', failureReasonJa: null });
    expect(getBusinessProfileIntentStore().get()).toMatchObject({ modelProfileId: 'model-a', source: 'orchestration' });
    const posts = test.fetchImpl.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(String(posts[0]?.[0])).toBe('http://dgx.test/start');
    expect(JSON.parse(String(posts[0]?.[1]?.body))).toMatchObject({ modelProfileId: 'model-a' });
    expect(test.svc.getEvents(8)[0]?.message).toBe('「モデル A」に切り替えました。');
  });
  it('shares running state between service instances and rejects duplicate requests before validation', async () => {
    const test = setup();
    const first = test.svc.executeAction({ type: 'RETURN_TO_BUSINESS', modelProfileId: 'model-a' });
    const second = createDgxResourceService(test.deps);
    await expect(second.executeAction({ type: 'RETURN_TO_BUSINESS', modelProfileId: 'model-a' })).rejects.toMatchObject({ statusCode: 409 });
    await first;
    expect((await second.getOverview()).businessReturn.state).toBe('in_progress');
    await expect(second.executeAction({ type: 'STOP_BUSINESS_LLM' })).rejects.toMatchObject({ statusCode: 409 });
    await vi.advanceTimersByTimeAsync(20);
  });
  it('records a safe failure and preserves prior intent when start fails', async () => {
    const test = setup(); test.setStartOk(false);
    getBusinessProfileIntentStore().setFromOrchestration('model-b');
    await test.svc.executeAction({ type: 'RETURN_TO_BUSINESS', modelProfileId: 'model-a' });
    await vi.advanceTimersByTimeAsync(1);
    expect(test.stateStore.getBusinessReturn().state).toBe('failed');
    expect(getBusinessProfileIntentStore().getModelProfileId()).toBe('model-b');
    expect((await test.svc.getOverview()).alerts.some((alert) => alert.id === 'return_failed')).toBe(true);
    expect(test.stateStore.getBusinessReturn().failureReasonJa).not.toMatch(/http|token|500|start/);
  });
  it('retries start exactly once and times out if the active model never matches', async () => {
    const test = setup(); test.upstream.activeProfileId = 'different';
    await test.svc.executeAction({ type: 'RETURN_TO_BUSINESS', modelProfileId: 'model-a' });
    await vi.advanceTimersByTimeAsync(120);
    expect(test.stateStore.getBusinessReturn().state).toBe('failed');
    expect(test.stateStore.getBusinessReturn().failureReasonJa).toContain('時間内');
    expect(getBusinessProfileIntentStore().get()).toBeNull();
    expect(test.fetchImpl.mock.calls.filter(([url]) => String(url).endsWith('/start'))).toHaveLength(2);
    await expect(test.svc.executeAction({ type: 'STOP_BUSINESS_LLM' })).resolves.toMatchObject({ ok: true });
  });
  it.each(['missing', 'disabled', 'unavailable', 'personal', 'memory'] as const)('rejects a non-startable profile: %s', async (reason) => {
    const test = setup();
    if (reason === 'disabled') test.profile.enabled = false;
    if (reason === 'unavailable') test.profile.status = 'unavailable';
    if (reason === 'personal') test.profile.businessOrchestrationEligible = false;
    if (reason === 'memory') { test.setFreeMemory(1); test.upstream.activeProfileId = null; }
    await expect(test.svc.executeAction({ type: 'RETURN_TO_BUSINESS', modelProfileId: reason === 'missing' ? 'unknown' : 'model-a' })).rejects.toMatchObject({ statusCode: reason === 'missing' ? 400 : 409 });
    expect(test.fetchImpl.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
    expect(test.stateStore.getBusinessReturn().state).toBe('idle');
  });
  it('stops only the business gateway with stop-force', async () => {
    const test = setup();
    await test.svc.executeAction({ type: 'STOP_BUSINESS_LLM' });
    expect(test.fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(test.fetchImpl.mock.calls[0]?.[0])).toBe('http://dgx.test/stop-force');
    expect(test.svc.getEvents(8)[0]?.message).toBe('業務 LLM を止めました。');
  });
  it('logs stop failures without raw upstream errors', async () => {
    const test = setup(); test.fetchImpl.mockRejectedValue(new Error('https://secret.test?token=secret'));
    await expect(test.svc.executeAction({ type: 'STOP_BUSINESS_LLM' })).rejects.toThrow();
    expect(test.svc.getEvents(8)[0]?.message).toBe('業務 LLM を止められませんでした。');
  });
  it('preserves the storage deletion preview and execute contract', async () => {
    const test = setup();
    const preview = await test.svc.executeAction({ type: 'PREVIEW_MODEL_STORAGE_DELETE', modelProfileId: 'model-a' });
    expect(preview.modelStorageDeletePreview?.requiredConfirmation).toBe('DELETE model-a');
    await test.svc.executeAction({ type: 'EXECUTE_MODEL_STORAGE_DELETE', modelProfileId: 'model-a', planFingerprint: 'f'.repeat(64), confirmation: 'DELETE model-a' });
    const call = test.fetchImpl.mock.calls.find(([url]) => String(url).endsWith('/execute'));
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ modelProfileId: 'model-a', planFingerprint: 'f'.repeat(64), confirmation: 'DELETE model-a' });
    expect(test.svc.getEvents(8)[0]?.message).toBe('「モデル A」の保存先を削除しました。');
  });
});


describe('switch console overview', () => {
  it.each(['業務 モデル A', '業務　モデル A', '業務モデル A', 'モデル A'])('strips the business prefix: %s', async (name) => {
    const test = setup(); test.profile.displayNameJa = name;
    const data = await test.svc.getOverview();
    expect(data.modelProfiles[0]?.displayName).toBe('モデル A');
    expect(data.business.activeProfile?.displayName).toBe('モデル A');
    expect(data.business.intendedProfile).toBeNull();
  });
  it.each([
    [{ unifiedMemoryUsedGiB: 90, gpuProcessMemoryUsedGiB: 80 }, 80, 10],
    [{ unifiedMemoryUsedGiB: 70, gpuProcessMemoryUsedGiB: 80 }, 80, 0],
    [{ unifiedMemoryUsedGiB: 90 }, null, null],
    [{ gpuProcessMemoryUsedGiB: 80 }, 80, null],
  ])('reports memory breakdown %j', async (metrics, model, other) => {
    const test = setup(); test.setMetrics(metrics);
    expect((await test.svc.getOverview()).metrics).toMatchObject({
      modelMemBytes: model == null ? null : model * 1024 ** 3,
      otherMemBytes: other == null ? null : other * 1024 ** 3,
    });
  });
  it.each([
    [{ storageStatus: 'missing', status: 'unavailable' }, 'no_storage', '保存先なし'],
    [{ enabled: false }, 'disabled', '無効'],
    [{ status: 'unavailable' }, 'disabled', '停止中'],
    [{ status: 'unknown' }, 'disabled', '停止中'],
    [{}, 'insufficient_memory', 'メモリ不足'],
  ])('classifies unavailable models %j', async (fields, kind, reason) => {
    const test = setup(); Object.assign(test.profile, fields); test.upstream.activeProfileId = null; test.setFreeMemory(1);
    expect((await test.svc.getOverview()).modelProfiles[0]).toMatchObject({
      censored: true, unavailableKind: kind, unavailableReasonJa: reason, startable: false,
      requiredBytes: 64 * 1024 ** 3, fitAvailableBytes: 1024 ** 3,
    });
  });
  it('keeps the censorship unknown when the DGX does not state it', async () => {
    const test = setup(); Reflect.deleteProperty(test.profile, 'censored');
    expect((await test.svc.getOverview()).modelProfiles[0]).toMatchObject({ censored: null });
  });
  it('reclaims the active model memory for a switch through the existing start contract', async () => {
    const test = setup(); test.setFreeMemory(1);
    test.upstream.profiles.push({ ...test.profile, id: 'model-b' });
    const data = await test.svc.getOverview();
    expect(data.modelProfiles.map((profile) => profile.startupFit)).toEqual(['fits', 'fits']);
    expect(data.modelProfiles[1]).toMatchObject({ fitAvailableBytes: 65 * 1024 ** 3, requiredBytes: 64 * 1024 ** 3, unavailableKind: null });
    await test.svc.executeAction({ type: 'RETURN_TO_BUSINESS', modelProfileId: 'model-b' });
    test.upstream.activeProfileId = 'model-b';
    await vi.advanceTimersByTimeAsync(20);
    expect(test.fetchImpl.mock.calls.filter(([url]) => String(url).endsWith('/stop-force'))).toHaveLength(0);
    expect(test.stateStore.getBusinessReturn()).toMatchObject({ state: 'succeeded', phase: null });
  });
  it('derives memory use from system availability and labels control-server vLLM profiles', async () => {
    const test = setup();
    test.setMetrics({ unifiedMemoryTotalGiB: 121.6, systemMemoryAvailableGiB: 4.6, unifiedMemoryUsedGiB: 76, gpuProcessMemoryUsedGiB: 76, memoryMetricSource: 'compute_apps_memtotal' });
    Object.assign(test.profile, { format: 'EXL3', runtimeProfile: { engine: 'control-server', vllm: { gpuMemoryUtilization: 0.5 } } });
    const data = await test.svc.getOverview();
    expect(data.metrics.unifiedMemUsedBytes! / 1024 ** 3).toBeCloseTo(117);
    expect(data.metrics.otherMemBytes! / 1024 ** 3).toBeCloseTo(41);
    expect(data.modelProfiles[0]).toMatchObject({ backendLabel: 'vLLM', quantizationLabel: 'EXL3' });
    Object.assign(test.profile, { runtimeProfile: { engine: 'other' } });
    expect((await test.svc.getOverview()).modelProfiles[0]?.backendLabel).toBeNull();
    test.setMetrics({ unifiedMemoryTotalGiB: 121.6, systemMemoryAvailableGiB: 4.6, unifiedMemoryUsedGiB: 76, gpuProcessMemoryUsedGiB: 76, memoryMetricSource: 'gpu_memory' });
    expect((await test.svc.getOverview()).metrics.unifiedMemUsedBytes! / 1024 ** 3).toBeCloseTo(76);
  });
  it.each([[200, 'ok'], [404, 'ok'], [401, 'failed'], [500, 'failed']] as const)('probes the embedding URL: %i is %s', async (status, state) => {
    const test = setup();
    Object.assign(env, { PHOTO_TOOL_EMBEDDING_ENABLED: true, PHOTO_TOOL_EMBEDDING_URL: 'http://dgx.test:38081/embed' });
    try {
      const base = test.fetchImpl.getMockImplementation()!;
      test.fetchImpl.mockImplementation(async (input, init) => String(input).endsWith('/embed') ? new Response('', { status }) : base(input, init));
      expect((await test.svc.getOverview()).business.embedding.state).toBe(state);
      vi.mocked(readPhotoToolEmbeddingHealth).mockReturnValue({ state: 'failed', lastSuccessAt: null, lastFailureAt: new Date().toISOString(), lastErrorBrief: '処理に失敗しました' });
      expect((await test.svc.getOverview()).business.embedding.state).toBe('failed');
      test.fetchImpl.mockImplementation(async (input, init) => { if (String(input).endsWith('/embed')) throw new Error('down'); return base(input, init); });
      expect((await test.svc.getOverview()).business.embedding.state).toBe('failed');
    } finally {
      Object.assign(env, { PHOTO_TOOL_EMBEDDING_ENABLED: false, PHOTO_TOOL_EMBEDDING_URL: undefined });
    }
  });
  it('exposes the last DGX-side change and a specific start failure reason', async () => {
    const test = setup();
    test.upstream.resourceState = { owner: 'business', status: 'ready', updatedAt: '2026-12-14T03:00:00.000Z', action: 'start', reason: null,
      modelProfileId: 'model-a', displayNameJa: '業務 モデル A', backend: 'blue', guaranteeLevel: null };
    expect((await test.svc.getOverview()).lastDgxChange).toEqual({ at: '2026-12-14T03:00:00.000Z', message: '「モデル A」に切り替わりました。' });
    test.upstream.resourceState = null;
    expect((await test.svc.getOverview()).lastDgxChange).toBeNull();
    const base = test.fetchImpl.getMockImplementation()!;
    test.fetchImpl.mockImplementation(async (input, init) => String(input).endsWith('/start')
      ? new Response('{"error":"business_deepseek_unprepared"}', { status: 409 }) : base(input, init));
    await test.svc.executeAction({ type: 'RETURN_TO_BUSINESS', modelProfileId: 'model-a' });
    await vi.advanceTimersByTimeAsync(1);
    expect(test.stateStore.getBusinessReturn().failureReasonJa).toBe('準備ができていないため起動できません。');
    test.fetchImpl.mockImplementation(async (input, init) => String(input).endsWith('/start')
      ? Response.json({ error: 'business_waiting_turn' }, { status: 503 }) : base(input, init));
    await test.svc.executeAction({ type: 'RETURN_TO_BUSINESS', modelProfileId: 'model-a' });
    await vi.advanceTimersByTimeAsync(1);
    expect(test.stateStore.getBusinessReturn()).toMatchObject({ state: 'idle', failureReasonJa: null });
    expect(test.svc.getEvents(1)[0]?.message).toBe('モデルを起動できませんでした。AI は別の用途で使用中です。まもなく再開します。');
  });
  it('limits events to the latest twenty', () => {
    const test = setup();
    for (let i = 0; i < 25; i++) test.stateStore.appendEvent(`操作 ${i}`);
    expect(test.svc.getEvents(100)).toHaveLength(20);
    expect(test.svc.getEvents(100)[0]?.message).toBe('操作 24');
  });
  it('exposes starting until start is accepted, checking while waiting, then null', async () => {
    const test = setup();
    const fetch = test.fetchImpl.getMockImplementation()!;
    let accept!: () => void;
    const accepted = new Promise<void>((resolve) => { accept = resolve; });
    test.fetchImpl.mockImplementation(async (url, init) => {
      if (String(url).endsWith('/start')) await accepted;
      return fetch(url, init);
    });
    const result = await test.svc.executeAction({ type: 'RETURN_TO_BUSINESS', modelProfileId: 'model-a' });
    expect(result.businessReturn).toMatchObject({ state: 'in_progress', phase: 'starting' });
    expect((await test.svc.getOverview()).businessReturn.phase).toBe('starting');
    accept();
    await vi.advanceTimersByTimeAsync(0);
    expect(test.stateStore.getBusinessReturn().phase).toBe('checking');
    await vi.advanceTimersByTimeAsync(20);
    expect(test.stateStore.getBusinessReturn()).toMatchObject({ state: 'succeeded', phase: null });
  });
});


describe('business switch capability gate', () => {
  it('off does not request capability or expose the new manifest', async () => {
    const test = setup();
    test.upstream.profiles.push({ ...test.profile, id: 'business_deepseek_v41_flash_tp2' });
    expect((await test.svc.getOverview()).modelProfiles.map((p) => p.id)).toEqual(['model-a']);
    expect(test.fetchImpl.mock.calls.some(([url]) => String(url).includes('switch-capability'))).toBe(false);
  });
  it('one-sided enable closes selection before a start request and disables the existing list', async () => {
    env.BUSINESS_DEEPSEEK_SWITCH_ENABLED = true;
    const test = setup();
    test.fetchImpl.mockImplementation(async () => new Response('', { status: 404 }));
    expect((await test.svc.getOverview()).modelProfiles.every((p) => !p.startable)).toBe(true);
    await expect(test.svc.executeAction({ type: 'RETURN_TO_BUSINESS', modelProfileId: 'model-a' })).rejects.toMatchObject({ statusCode: 409 });
    expect(test.fetchImpl.mock.calls.some(([url]) => String(url).endsWith('/start'))).toBe(false);
    expect(test.stateStore.getBusinessReturn().state).not.toBe('in_progress');
  });
  it('uses explicit selection reason and leaves the Pi intent store alone', async () => {
    env.BUSINESS_DEEPSEEK_SWITCH_ENABLED = true;
    getBusinessProfileIntentStore().setFromOrchestration('stale-env-glm');
    const test = setup();
    const modelProfileId = 'business_glm53_flash_fp4_tp2';
    test.profile.id = modelProfileId;
    test.upstream.activeProfileId = modelProfileId;
    await expectSuccessfulSelection(test, modelProfileId);
    expect(getBusinessProfileIntentStore().getModelProfileId()).toBe('stale-env-glm');
  });
});


const ds1214 = 'business_deepseek_v41_flash_1214_tp2';
const qwen = 'business_qwen38_flash_next_orcarouter_fp8_tp2';

function setupSupportedModel(id: string, censored: boolean) {
  env.BUSINESS_DEEPSEEK_SWITCH_ENABLED = true;
  env.BUSINESS_QWEN38_SWITCH_ENABLED = true;
  env.BUSINESS_DS41F_1214_SWITCH_ENABLED = true;
  const test = setup();
  Object.assign(test.profile, { id, censored });
  test.upstream.activeProfileId = id;
  const originalFetch = test.fetchImpl.getMockImplementation()!;
  test.fetchImpl.mockImplementation(async (input, init) => String(input).endsWith('/system/business-model-switch-capability')
    ? Response.json({ enabled: true, contractVersion: 1, supportedBusinessProfileIds: [id] }) : originalFetch(input, init));
  return test;
}

async function expectSuccessfulSelection(test: ReturnType<typeof setup>, id: string) {
  await test.svc.executeAction({ type: 'RETURN_TO_BUSINESS', modelProfileId: id });
  await vi.runAllTimersAsync();
  const call = test.fetchImpl.mock.calls.find(([url]) => String(url).endsWith('/start'));
  expect(JSON.parse(String(call?.[1]?.body))).toEqual({ reason: 'business-model-selection', modelProfileId: id });
  expect(test.stateStore.getBusinessReturn().state).toBe('succeeded');
}

describe.each([
  [qwen, 'BUSINESS_QWEN38_SWITCH_ENABLED', false],
  [ds1214, 'BUSINESS_DS41F_1214_SWITCH_ENABLED', true],
] as const)('business selection gate %s', (id, flag, censored) => {
  it.each([[false, false], [false, true], [true, false]])('rejects model with flags %s/%s', async (deepseek, enabled) => {
    env.BUSINESS_DEEPSEEK_SWITCH_ENABLED = deepseek;
    env[flag] = enabled;
    const test = setup(); test.profile.id = id;
    expect((await test.svc.getOverview()).modelProfiles).toEqual([]);
    await expect(test.svc.executeAction({ type: 'RETURN_TO_BUSINESS', modelProfileId: id })).rejects.toMatchObject({ statusCode: 409 });
    expect(test.fetchImpl.mock.calls.some(([url]) => String(url).endsWith('/start'))).toBe(false);
  });
  it('rejects model on old CP while keeping GLM/DeepSeek selectable', async () => {
    env.BUSINESS_DEEPSEEK_SWITCH_ENABLED = true;
    env[flag] = true;
    const test = setup(); test.profile.id = id; test.profile.censored = censored;
    test.upstream.profiles.push(...['business_glm53_flash_fp4_tp2', 'business_deepseek_v41_flash_tp2']
      .map((id) => ({ ...test.profile, id, censored: true })));
    const profiles = (await test.svc.getOverview()).modelProfiles;
    expect(profiles.map((p) => [p.id, p.startable, p.censored])).toEqual([
      [id, false, censored], ['business_glm53_flash_fp4_tp2', true, true], ['business_deepseek_v41_flash_tp2', true, true],
    ]);
    await expect(test.svc.executeAction({ type: 'RETURN_TO_BUSINESS', modelProfileId: id })).rejects.toMatchObject({ statusCode: 409 });
    expect(test.fetchImpl.mock.calls.some(([url]) => String(url).endsWith('/start'))).toBe(false);
  });
  it('reads capability once per overview and again for selection', async () => {
    const test = setupSupportedModel(id, censored);
    const other = id === qwen ? ds1214 : qwen;
    test.upstream.profiles.push({ ...test.profile, id: other }, { ...test.profile, id: 'business_deepseek_v41_flash_tp2' });
    if (id === ds1214) {
      Object.assign(test.upstream.state, { selectedBusinessProfileId: id, selectionRevision: 1, businessTransition: 'ready' });
    }
    const capabilityCalls = () => test.fetchImpl.mock.calls.filter(([url]) => String(url).endsWith('/system/business-model-switch-capability'));
    expect((await test.svc.getOverview()).modelProfiles).toMatchObject([
      { id, censored, startable: true }, { id: other, startable: false }, { id: 'business_deepseek_v41_flash_tp2', startable: true },
    ]);
    expect(capabilityCalls()).toHaveLength(1);
    await expectSuccessfulSelection(test, id);
    expect(capabilityCalls()).toHaveLength(2);
  });
});

describe('business DeepSeek 1214 selection gate', () => {
  it.each([true, false])('waits for CP handoff without prematurely probing, interrupt=%s', async (interrupt) => {
    const test = setupSupportedModel(ds1214, true);
    Object.assign(test.upstream.state, { selectedBusinessProfileId: ds1214, selectionRevision: 1, businessTransition: 'ready' });
    const originalFetch = test.fetchImpl.getMockImplementation()!;
    let starts = 0;
    test.fetchImpl.mockImplementation(async (url, init) => {
      if (String(url).endsWith('/start') && ++starts === 1) {
        return Response.json({ action: 'business-preemption-pending' }, { status: 202, headers: { 'Retry-After': '2' } });
      }
      return originalFetch(url, init);
    });
    await test.svc.executeAction({ type: 'RETURN_TO_BUSINESS', modelProfileId: ds1214 });
    await vi.advanceTimersByTimeAsync(1999);
    expect(starts).toBe(1);
    expect(test.stateStore.getBusinessReturn().phase).toBe('starting');
    if (interrupt) await test.svc.executeAction({ type: 'STOP_BUSINESS_LLM' });
    await vi.runAllTimersAsync();
    expect(starts).toBe(interrupt ? 1 : 2);
    expect(test.stateStore.getBusinessReturn().state).toBe(interrupt ? 'idle' : 'succeeded');
  });

  it('retains a failed 1214 reason and clears it on stop', async () => {
    const test = setupSupportedModel(ds1214, true);
    Object.assign(test.upstream.state, { selectedBusinessProfileId: ds1214, selectionRevision: 1,
      businessTransition: 'failed', businessFailureReason: 'business_rank_exited' });
    await test.svc.executeAction({ type: 'RETURN_TO_BUSINESS', modelProfileId: ds1214 });
    await vi.runAllTimersAsync();
    expect(test.stateStore.getBusinessReturn().failureReasonJa).toContain('推論プロセス');
    await test.svc.executeAction({ type: 'STOP_BUSINESS_LLM' });
    expect(test.stateStore.getBusinessReturn()).toMatchObject({ state: 'idle', failureReasonJa: null });
  });

  it('interrupts readiness without a late retry or completion', async () => {
    const test = setupSupportedModel(ds1214, true);
    await test.svc.executeAction({ type: 'RETURN_TO_BUSINESS', modelProfileId: ds1214 });
    await vi.advanceTimersByTimeAsync(20);
    expect(test.stateStore.getBusinessReturn().phase).toBe('checking');
    await test.svc.executeAction({ type: 'STOP_BUSINESS_LLM' });
    await vi.runAllTimersAsync();
    expect(test.fetchImpl.mock.calls.filter(([url]) => String(url).endsWith('/start'))).toHaveLength(1);
    expect(test.stateStore.getBusinessReturn().state).toBe('idle');
  });

  it.each([undefined, 'loading', 'failed'])('checks 1214 transition %s before accepting healthy probes', async (transition) => {
    const test = setupSupportedModel(ds1214, true);
    if (transition) Object.assign(test.upstream.state, {
      selectedBusinessProfileId: ds1214, selectionRevision: 1, businessTransition: transition,
    });
    env.LOCAL_LLM_RUNTIME_HEALTH_POLL_INTERVAL_MS = 900_000;
    const started = Date.now();
    await test.svc.executeAction({ type: 'RETURN_TO_BUSINESS', modelProfileId: ds1214 });
    await vi.runAllTimersAsync();
    const result = test.stateStore.getBusinessReturn();
    expect(result.state).toBe('failed');
    if (transition === 'failed') {
      expect(Date.now() - started).toBeLessThan(900_000);
      expect(result.failureReasonJa).not.toContain('時間内');
      expect(test.fetchImpl.mock.calls.filter(([url]) => String(url).endsWith('/start'))).toHaveLength(1);
    } else {
      expect(result.failureReasonJa).toContain('時間内');
      expect(Date.now() - started).toBe(69 * 60_000);
    }
  });

  it.each([
    [false, 'available', false],
    [undefined, 'available', false],
    [true, 'unavailable', false],
    [true, 'available', true],
  ] as const)('checks 1214 enabled=%s and status=%s', async (enabled, status, startable) => {
    const test = setupSupportedModel(ds1214, true);
    Object.assign(test.profile, { enabled, status, expectedColdStartSec: 1800 });
    Object.assign(test.upstream.state, {
      selectedBusinessProfileId: ds1214, selectionRevision: 1, businessTransition: 'ready',
    });
    expect((await test.svc.getOverview()).modelProfiles[0]).toMatchObject({ id: ds1214, expectedColdStartSec: 1800, startable });
    if (!startable) {
      await expect(test.svc.executeAction({ type: 'RETURN_TO_BUSINESS', modelProfileId: ds1214 })).rejects.toMatchObject({ statusCode: 409 });
      return;
    }
    // The second ready observation arrives after the normal 100 ms timeout.
    env.LOCAL_LLM_RUNTIME_HEALTH_POLL_INTERVAL_MS = 1_800_000;
    await expectSuccessfulSelection(test, ds1214);
  });
});
