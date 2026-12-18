import { env } from '../../../config/env.js';
import { ApiError } from '../../../lib/errors.js';
import { resolveBusinessRuntimeStartProfile } from '../../inference/config/business-profile-intent.js';
import { getBusinessProfileIntentStore } from '../../inference/config/business-profile-intent-store.js';
import { readPhotoToolEmbeddingHealth } from '../../tools/photo-tool-label/photo-tool-embedding-health.js';

import { executeGatewayRuntimeStartStop } from './dgx-resource.gateway-runtime.executor.js';
import { fetchBusinessModelSwitchCapability, fetchDgxModelProfilesOverview, profileDeclaresVision, type DgxBusinessModelProfile } from './dgx-resource.model-profiles.js';
import {
  executeDgxModelStorageDelete, previewDgxModelStorageDelete,
  type DgxModelStorageDeleteExecuteResult, type DgxModelStorageDeletePreview,
} from './dgx-resource.model-storage-delete.js';
import { createTimeoutSignal, fetchJsonMetrics, probeV1Models } from './dgx-resource.probes.js';
import { waitBusinessReadiness, type BusinessReadinessSnapshot } from './dgx-resource.scenario-readiness.js';
import { enrichDgxModelProfilesStartupFit, isVllmProfile } from './dgx-resource.startup-fit.js';
import type { BusinessReturn, DgxResourceEvent, DgxResourceStateStore } from './dgx-resource.state-store.js';

import type { LocalLlmGateway, LocalLlmRuntimeConfig } from '../local-llm-proxy.service.js';

type ProfileLabel = { id: string; displayName: string };
export type DgxResourceOverview = {
  generatedAt: string;
  business: {
    state: 'ready' | 'ready_mismatch' | 'degraded' | 'down' | 'unconfigured' | 'returning';
    llm: { state: BusinessReadinessSnapshot['llmState'] };
    embedding: ReturnType<typeof readPhotoToolEmbeddingHealth>;
    activeProfile: ProfileLabel | null;
    intendedProfile: ProfileLabel | null;
    matchesIntent: boolean | null;
  };
  metrics: {
    gpuName: string | null;
    modelMemBytes: number | null;
    otherMemBytes: number | null;
    unifiedMemUsedBytes: number | null;
    unifiedMemTotalBytes: number | null;
    gpuUtilPct: number | null;
    temperatureC: number | null;
    powerW: number | null;
  };
  modelProfiles: Array<ProfileLabel & {
    backendLabel: 'vLLM' | 'llama.cpp' | null;
    quantizationLabel: string | null;
    requiredBytes: number | null;
    expectedColdStartSec?: number;
    fitAvailableBytes: number | null;
    censored: boolean | null;
    unavailableKind: 'no_storage' | 'disabled' | 'insufficient_memory' | null;
    supportsVision: boolean;
    isActive: boolean;
    isRecommended: boolean;
    startupFit: 'fits' | 'insufficient' | 'unknown';
    startable: boolean;
    unavailableReasonJa: string | null;
    deletable: boolean;
    storageBytes?: number;
  }>;
  modelProfilesAvailable: boolean;
  businessReturn: BusinessReturn;
  lastDgxChange: { at: string; message: string } | null;
  alerts: Array<{ id: string; messageJa: string }>;
};

export type DgxResourceActionBody =
  | { type: 'RETURN_TO_BUSINESS'; modelProfileId: string }
  | { type: 'STOP_BUSINESS_LLM' }
  | { type: 'PREVIEW_MODEL_STORAGE_DELETE'; modelProfileId: string }
  | { type: 'EXECUTE_MODEL_STORAGE_DELETE'; modelProfileId: string; planFingerprint: string; confirmation: string };

export type DgxResourceActionResult = {
  ok: true;
  message: string;
  businessReturn?: BusinessReturn;
  modelStorageDeletePreview?: DgxModelStorageDeletePreview;
  modelStorageDeleteExecute?: DgxModelStorageDeleteExecuteResult;
};

export type DgxResourceServicePort = {
  getOverview: () => Promise<DgxResourceOverview>;
  executeAction: (body: DgxResourceActionBody) => Promise<DgxResourceActionResult>;
  getEvents: (limit: number) => DgxResourceEvent[];
};

export type DgxResourceServiceDeps = {
  fetchImpl: typeof fetch;
  localLlmGateway: LocalLlmGateway;
  getAdminLocalLlmRuntimeConfig: () => LocalLlmRuntimeConfig;
  stateStore: DgxResourceStateStore;
  probeTimeoutMs: number;
  metricsUrl?: string;
};

function switchProfileAllowed(id: string): boolean {
  if (id === 'business_qwen38_flash_next_orcarouter_fp8_tp2') {
    return env.BUSINESS_DEEPSEEK_SWITCH_ENABLED && env.BUSINESS_QWEN38_SWITCH_ENABLED;
  }
  if (id === 'business_deepseek_v41_flash_1214_tp2') {
    return env.BUSINESS_DEEPSEEK_SWITCH_ENABLED && env.BUSINESS_DS41F_1214_SWITCH_ENABLED;
  }
  return !env.BUSINESS_DEEPSEEK_SWITCH_ENABLED ||
    id === 'business_glm53_flash_fp4_tp2' || id === 'business_deepseek_v41_flash_tp2';
}

function displayName(profile: DgxBusinessModelProfile): string {
  const name = profile.displayNameJa.replace(/^業務\s*/, '').trim();
  return name && profile.displayNameJa !== profile.id ? name : '名称未登録のモデル';
}

const UNPREPARED_REASON = '準備ができていないため起動できません';
function startFailureReason(error: unknown): string {
  const body = error instanceof ApiError && error.details && typeof error.details === 'object'
    ? String((error.details as { body?: unknown }).body ?? '') : '';
  if (body.includes('business_deepseek_unprepared') || body.includes('business_qwen38_unprepared') ||
      body.includes('business_ds41f_1214_unprepared')) {
    return `${UNPREPARED_REASON}。`;
  }
  if (body.includes('business_kit_layout_mismatch')) return `${UNPREPARED_REASON}(起動用の部品の配置が合っていません)。`;
  return 'モデルを読み込めませんでした。DGX との接続や設定を確認して、もう一度お試しください。';
}

function unavailableKind(profile: DgxBusinessModelProfile): DgxResourceOverview['modelProfiles'][number]['unavailableKind'] {
  if (profile.storageStatus === 'missing') return 'no_storage';
  if (!profile.enabled || profile.status !== 'available') return 'disabled';
  if (profile.startupFit?.status === 'insufficient') return 'insufficient_memory';
  return null;
}

function unavailableReason(profile: DgxBusinessModelProfile): string | null {
  if (!profile.businessOrchestrationEligible) return '業務用ではありません';
  const kind = unavailableKind(profile);
  if (kind === 'disabled') return profile.enabled ? '停止中' : '無効';
  return kind ? { no_storage: '保存先なし', insufficient_memory: 'メモリ不足' }[kind] : null;
}

export function createDgxResourceService(deps: DgxResourceServiceDeps): DgxResourceServicePort {
  const store = deps.stateStore;
  const fetchProfiles = () => {
    const config = deps.getAdminLocalLlmRuntimeConfig();
    return fetchDgxModelProfilesOverview({
      baseUrl: config.baseUrl, sharedToken: config.sharedToken,
      businessDeepseekSwitchEnabled: env.BUSINESS_DEEPSEEK_SWITCH_ENABLED,
      businessQwen38SwitchEnabled: env.BUSINESS_QWEN38_SWITCH_ENABLED,
      businessDs41f1214SwitchEnabled: env.BUSINESS_DS41F_1214_SWITCH_ENABLED,
      fetchImpl: deps.fetchImpl, timeoutMs: deps.probeTimeoutMs,
    });
  };
  const selectionAvailable = (modelProfileId?: string) => {
    if (modelProfileId === 'business_qwen38_flash_next_orcarouter_fp8_tp2' && !switchProfileAllowed(modelProfileId)) return Promise.resolve(false);
    if (modelProfileId === 'business_deepseek_v41_flash_1214_tp2' && !switchProfileAllowed(modelProfileId)) return Promise.resolve(false);
    if (!env.BUSINESS_DEEPSEEK_SWITCH_ENABLED) return Promise.resolve(true);
    const config = deps.getAdminLocalLlmRuntimeConfig();
    return fetchBusinessModelSwitchCapability({ baseUrl: config.baseUrl, sharedToken: config.sharedToken,
      fetchImpl: deps.fetchImpl, timeoutMs: deps.probeTimeoutMs, modelProfileId });
  };
  const fetchMetrics = async () => {
    const config = deps.getAdminLocalLlmRuntimeConfig();
    const candidates = deps.metricsUrl?.trim()
      ? [{ url: deps.metricsUrl, headers: undefined }]
      : config.baseUrl
        ? ['/system/metrics', '/v1/system/metrics'].map((path) => ({
          url: new URL(path, config.baseUrl).toString(),
          headers: config.sharedToken ? { 'X-LLM-Token': config.sharedToken } : undefined,
        })) : [];
    for (const candidate of candidates) {
      const metrics = await fetchJsonMetrics(candidate.url, deps.fetchImpl, deps.probeTimeoutMs, candidate.headers);
      if (metrics) return metrics;
    }
    return undefined;
  };
  // 写真処理先の死活は API 再起動で消える観測フラグではなく、その場で確かめる。
  // GET /embed は生きていれば 404 を返す(POST 専用のため)ので 404 も生存扱い。401/403 や不達は failed。
  const probeEmbedding = async (): Promise<'ok' | 'failed' | null> => {
    if (!env.PHOTO_TOOL_EMBEDDING_ENABLED || !env.PHOTO_TOOL_EMBEDDING_URL) return null;
    const { signal, cleanup } = createTimeoutSignal(deps.probeTimeoutMs);
    try {
      const apiKey = env.PHOTO_TOOL_EMBEDDING_API_KEY;
      const response = await deps.fetchImpl(env.PHOTO_TOOL_EMBEDDING_URL, {
        method: 'GET', signal, ...(apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : {}),
      });
      return response.ok || response.status === 404 ? 'ok' : 'failed';
    } catch {
      return 'failed';
    } finally {
      cleanup();
    }
  };
  const collect = async (): Promise<BusinessReadinessSnapshot> => {
    const config = deps.getAdminLocalLlmRuntimeConfig();
    const [gateway, profiles, models] = await Promise.all([
      deps.localLlmGateway.getStatus(), fetchProfiles(),
      config.configured && config.baseUrl && config.sharedToken
        ? probeV1Models(config.baseUrl, config.sharedToken, deps.fetchImpl, deps.probeTimeoutMs)
        : Promise.resolve({ ok: false }),
    ]);
    return {
      llmState: !gateway.configured ? 'unconfigured' : gateway.health.ok && models.ok ? 'ok' : 'down',
      modelProfiles: profiles,
    };
  };
  const acquire = () => {
    if (!store.tryAcquire()) {
      throw new ApiError(409, '別の操作が進行中です。終わるまでお待ちください。', undefined, 'DGX_OPERATION_IN_PROGRESS');
    }
  };
  const finishReturn = async (profile: DgxBusinessModelProfile) => {
    try {
      const start = async (reason: string) => {
        store.setReturnPhase('starting');
        await executeGatewayRuntimeStartStop(deps, 'start', reason, profile.id);
        store.setReturnPhase('checking');
      };
      await start(env.BUSINESS_DEEPSEEK_SWITCH_ENABLED ? 'business-model-selection' : 'return_to_business');
      const ready = await waitBusinessReadiness({
        collect, modelProfileId: profile.id,
        timeoutMs: profile.id === 'business_deepseek_v41_flash_1214_tp2' ? 2_160_000 : env.LOCAL_LLM_RUNTIME_READY_TIMEOUT_MS,
        pollIntervalMs: env.LOCAL_LLM_RUNTIME_HEALTH_POLL_INTERVAL_MS,
        retryStart: () => start(env.BUSINESS_DEEPSEEK_SWITCH_ENABLED ? 'business-model-selection' : 'return_to_business_retry'),
      });
      if (ready === 'failed') throw new Error('DeepSeek 1214 transition failed');
      if (!ready) {
        const reason = 'モデルの準備が時間内に終わりませんでした。状態を確認して、もう一度お試しください。';
        store.finishReturn(reason);
        store.appendEvent(`モデルを起動できませんでした。${reason}`);
        return;
      }
      if (!env.BUSINESS_DEEPSEEK_SWITCH_ENABLED) getBusinessProfileIntentStore().setFromOrchestration(profile.id);
      store.finishReturn(null);
      store.appendEvent(`「${displayName(profile)}」に切り替えました。`);
    } catch (error) {
      const reason = startFailureReason(error);
      store.finishReturn(reason);
      store.appendEvent(`モデルを起動できませんでした。${reason}`);
    } finally {
      store.release();
    }
  };

  return {
    getEvents: (limit) => store.getEvents(Math.min(limit, 20)),
    async getOverview() {
      const [snapshot, metrics, canSelect, canSelectQwen, canSelect1214, embeddingProbe] = await Promise.all([collect(), fetchMetrics(), selectionAvailable(),
        env.BUSINESS_DEEPSEEK_SWITCH_ENABLED && env.BUSINESS_QWEN38_SWITCH_ENABLED
          ? selectionAvailable('business_qwen38_flash_next_orcarouter_fp8_tp2') : Promise.resolve(false),
        selectionAvailable('business_deepseek_v41_flash_1214_tp2'), probeEmbedding()]);
      const profiles = enrichDgxModelProfilesStartupFit(snapshot.modelProfiles, metrics);
      const intendedId = env.BUSINESS_DEEPSEEK_SWITCH_ENABLED ? profiles.activeRuntimeState?.selectedBusinessProfileId : resolveBusinessRuntimeStartProfile({
        businessRuntimeStartProfileId: env.INFERENCE_BUSINESS_RUNTIME_START_PROFILE_ID,
      })?.modelProfileId;
      const label = (id: string | null | undefined): ProfileLabel | null => {
        if (!id) return null;
        const profile = profiles.available.find((item) => item.id === id);
        return { id, displayName: profile ? displayName(profile) : '名称を確認できないモデル' };
      };
      const activeProfile = label(profiles.activeProfileId);
      const intendedProfile = label(intendedId);
      const matchesIntent = intendedId ? profiles.activeProfileId === intendedId : null;
      const observedEmbedding = readPhotoToolEmbeddingHealth();
      // 実処理の失敗記録は、処理先が応答するだけの確認で上書きしない。
      const embedding = embeddingProbe && observedEmbedding.state !== 'failed' ? { ...observedEmbedding, state: embeddingProbe } : observedEmbedding;
      const usedGiB = metrics?.memoryMetricSource === 'compute_apps_memtotal' && metrics.systemMemoryAvailableGiB != null && metrics.unifiedMemoryTotalGiB != null
        ? Math.max(0, metrics.unifiedMemoryTotalGiB - metrics.systemMemoryAvailableGiB) : metrics?.unifiedMemoryUsedGiB;
      const resourceState = profiles.resourceState;
      const changedAt = resourceState ? Date.parse(resourceState.updatedAt) : Number.NaN;
      const changedProfile = resourceState?.modelProfileId
        ? profiles.available.find((item) => item.id === resourceState.modelProfileId) : undefined;
      const changedName = changedProfile ? displayName(changedProfile)
        : resourceState?.displayNameJa?.replace(/^業務\s*/, '').trim();
      const lastDgxChange = resourceState?.owner === 'business' && resourceState.status === 'ready'
        && Number.isFinite(changedAt) && resourceState.modelProfileId && changedName
        ? { at: new Date(changedAt).toISOString(), message: `「${changedName}」に切り替わりました。` } : null;
      const businessReturn = store.getBusinessReturn();
      const state: DgxResourceOverview['business']['state'] = businessReturn.state === 'in_progress' ? 'returning'
        : snapshot.llmState === 'unconfigured' ? 'unconfigured'
          : snapshot.llmState === 'down' ? 'down'
            : embedding.state === 'failed' ? 'degraded'
              : matchesIntent === false ? 'ready_mismatch' : 'ready';
      const alerts: DgxResourceOverview['alerts'] = [];
      if (matchesIntent === false && snapshot.llmState === 'ok' && state !== 'returning') {
        alerts.push({ id: 'model_mismatch', messageJa: `業務の既定は ${intendedProfile!.displayName} です。いまは別のモデルで動いています` });
      }
      if (businessReturn.state === 'failed') {
        alerts.push({ id: 'return_failed', messageJa: `直近の起動に失敗しました。${businessReturn.failureReasonJa}` });
      }
      return {
        generatedAt: new Date().toISOString(),
        business: { state, llm: { state: snapshot.llmState }, embedding, activeProfile, intendedProfile, matchesIntent },
        metrics: {
          gpuName: metrics?.gpuName ?? null,
          modelMemBytes: metrics?.gpuProcessMemoryUsedGiB != null ? metrics.gpuProcessMemoryUsedGiB * 1024 ** 3 : null,
          otherMemBytes: usedGiB != null && metrics?.gpuProcessMemoryUsedGiB != null
            ? Math.max(0, usedGiB - metrics.gpuProcessMemoryUsedGiB) * 1024 ** 3 : null,
          unifiedMemUsedBytes: usedGiB != null ? usedGiB * 1024 ** 3 : null,
          unifiedMemTotalBytes: metrics?.unifiedMemoryTotalGiB != null ? metrics.unifiedMemoryTotalGiB * 1024 ** 3 : null,
          gpuUtilPct: metrics?.gpuUtilPct ?? null, temperatureC: metrics?.gpuTemperatureC ?? null,
          powerW: metrics?.gpuPowerDrawW ?? null,
        },
        modelProfiles: profiles.available.filter((profile) => profile.businessOrchestrationEligible).map((profile) => ({
          id: profile.id, displayName: displayName(profile),
          ...(profile.id === 'business_deepseek_v41_flash_1214_tp2' && profile.expectedColdStartSec
            ? { expectedColdStartSec: profile.expectedColdStartSec } : {}),
          backendLabel: isVllmProfile(profile) ? 'vLLM' as const
            : profile.runtimeProfile?.engine === 'llama.cpp' ? 'llama.cpp' as const : null,
          quantizationLabel: profile.quantization ?? profile.runtimeProfile?.vllm?.quantization
            ?? (profile.format && !['safetensors', 'gguf'].includes(profile.format.toLowerCase()) ? profile.format : null),
          requiredBytes: profile.startupFit?.requiredGiB != null ? profile.startupFit.requiredGiB * 1024 ** 3 : null,
          fitAvailableBytes: profile.startupFit?.availableGiB != null ? profile.startupFit.availableGiB * 1024 ** 3 : null,
          censored: profile.censored ?? null, unavailableKind: unavailableKind(profile),
          supportsVision: profileDeclaresVision(profile), isActive: profiles.activeProfileId === profile.id,
          isRecommended: profile.recommended,
          startupFit: profile.startupFit?.status === 'fits' ? 'fits' as const
            : profile.startupFit?.status === 'insufficient' ? 'insufficient' as const : 'unknown' as const,
          startable: canSelect && (profile.id !== 'business_qwen38_flash_next_orcarouter_fp8_tp2' || canSelectQwen) &&
            (profile.id !== 'business_deepseek_v41_flash_1214_tp2' || canSelect1214) &&
            switchProfileAllowed(profile.id) && unavailableReason(profile) === null,
          unavailableReasonJa: unavailableReason(profile),
          deletable: profile.deleteProtection?.canDelete === true && !profile.deleteProtection.protected && profiles.activeProfileId !== profile.id,
        })),
        modelProfilesAvailable: profiles.status === 'ok', businessReturn, lastDgxChange, alerts,
      };
    },
    async executeAction(body) {
      acquire();
      let backgroundOwnsLock = false;
      try {
        if (body.type === 'RETURN_TO_BUSINESS') {
          if (!(await selectionAvailable(body.modelProfileId))) {
            throw new ApiError(409, 'DGX のモデル切替が利用できません。', undefined, 'DGX_BUSINESS_SWITCH_UNAVAILABLE');
          }
          const [catalog, metrics] = await Promise.all([fetchProfiles(), fetchMetrics()]);
          const profiles = enrichDgxModelProfilesStartupFit(catalog, metrics);
          if (profiles.status !== 'ok') {
            throw new ApiError(503, 'モデル一覧を取得できません。少し待ってお試しください。', undefined, 'DGX_MODEL_PROFILES_UNAVAILABLE');
          }
          const profile = profiles.available.find((item) => item.id === body.modelProfileId);
          if (!profile) throw new ApiError(400, '選んだモデルが見つかりません。', undefined, 'DGX_MODEL_PROFILE_UNKNOWN');
          if (!switchProfileAllowed(profile.id)) throw new ApiError(409, 'このモデルは切替対象ではありません。', undefined, 'DGX_MODEL_PROFILE_UNAVAILABLE');
          const reason = unavailableReason(profile);
          if (reason) throw new ApiError(409, `このモデルは起動できません（${reason}）。`, undefined, 'DGX_MODEL_PROFILE_UNAVAILABLE');
          const businessReturn = store.startReturn(profile.id);
          store.appendEvent(`「${displayName(profile)}」を読み込んでいます。`);
          backgroundOwnsLock = true;
          void finishReturn(profile);
          return { ok: true, message: 'モデルを読み込んでいます。', businessReturn };
        }
        if (body.type === 'STOP_BUSINESS_LLM') {
          store.appendEvent('業務 LLM を止めています。');
          await executeGatewayRuntimeStartStop(deps, 'stop_force', 'stop_business_llm');
          store.appendEvent('業務 LLM を止めました。');
          return { ok: true, message: '業務 LLM を止めました。' };
        }
        const catalog = await fetchProfiles();
        if (catalog.status !== 'ok') throw new ApiError(503, 'モデル一覧を取得できません。', undefined, 'DGX_MODEL_PROFILES_UNAVAILABLE');
        const profile = catalog.available.find((item) => item.id === body.modelProfileId && item.businessOrchestrationEligible);
        if (!profile) throw new ApiError(400, '選んだ業務モデルが見つかりません。', undefined, 'DGX_MODEL_PROFILE_UNKNOWN');
        const options = {
          baseUrl: deps.getAdminLocalLlmRuntimeConfig().baseUrl, fetchImpl: deps.fetchImpl,
          timeoutMs: deps.probeTimeoutMs, modelProfileId: body.modelProfileId,
        };
        if (body.type === 'PREVIEW_MODEL_STORAGE_DELETE') {
          const preview = await previewDgxModelStorageDelete(options);
          store.appendEvent(`「${displayName(profile)}」の保存先を削除できるか確認しました。`);
          return { ok: true, message: '削除の確認ができました。', modelStorageDeletePreview: preview };
        }
        store.appendEvent(`「${displayName(profile)}」の保存先を削除しています。`);
        const result = await executeDgxModelStorageDelete({ ...options, planFingerprint: body.planFingerprint, confirmation: body.confirmation });
        store.appendEvent(`「${displayName(profile)}」の保存先を削除しました。`);
        return { ok: true, message: 'モデルの保存先を削除しました。', modelStorageDeleteExecute: result };
      } catch (error) {
        const message = body.type === 'RETURN_TO_BUSINESS' ? 'モデルの起動を開始できませんでした。'
          : body.type === 'STOP_BUSINESS_LLM' ? '業務 LLM を止められませんでした。'
            : 'モデル保存先の操作を完了できませんでした。';
        store.appendEvent(message);
        throw error;
      } finally {
        if (!backgroundOwnsLock) store.release();
      }
    },
  };
}
