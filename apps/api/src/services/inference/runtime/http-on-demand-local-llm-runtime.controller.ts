import { performance } from 'node:perf_hooks';

import { logger } from '../../../lib/logger.js';

import { businessWaitingTurn } from '../business-waiting-turn.js';
import type { InferenceProviderDefinition } from '../config/inference-provider.types.js';
import { isBusinessProfileSwitchEnabled, isBusinessRuntimeUseCase, resolveBusinessRuntimeStartProfile } from '../config/business-profile-intent.js';
import {
  DS1214_PROFILE, DS1214_READY_MS, DS1214_REQUEST_MS, postBusinessStart,
  buildRuntimeStartRequestBody,
  fetchDgxActiveModelState,
  assertRuntimeCapabilitiesForUseCase,
  verifyBusinessRuntimeAfterProfileStart,
} from '../config/business-runtime-readiness.js';
import {
  resolveRuntimeStartProfileIdForUseCase,
  shouldSendRuntimeStartProfileId,
  type InferenceRuntimeIntentEnv,
} from '../config/inference-use-case-runtime-intent.js';

import type { LocalLlmRuntimeControllerPort, LocalLlmRuntimeUseCase } from './local-llm-runtime-control.port.js';
import {
  enqueueMainLocalLlmRuntimeControl,
  resolveMainLocalLlmRuntimeControlPriorityForUseCase,
} from './local-llm-runtime-command-queue.js';

const log = logger.child({ component: 'localLlmRuntimeControl' });

export type HttpOnDemandLocalLlmRuntimeControllerDeps = {
  fetchImpl: typeof fetch;
  startUrl: string;
  stopUrl: string;
  controlToken: string;
  /** llama-server の health 確認先（通常は LOCAL_LLM_BASE_URL と同じ） */
  healthCheckBaseUrl: string;
  llmToken: string;
  readyProbeModels?: Partial<Record<LocalLlmRuntimeUseCase, string>>;
  readyTimeoutMs: number;
  startRequestTimeoutMs: number;
  stopRequestTimeoutMs: number;
  healthPollIntervalMs: number;
  /**
   * 設定時は ready 待ちをこの URL への単純 GET（認証ヘッダなし）で行う。
   * Agent コンテナ等、/v1/models と異なるヘルス経路向け。
   */
  optionalSimpleHealthProbeUrl?: string;
  /**
   * true のとき、refCount=0 での release で /stop を送らない（業務/Agent warm 維持・warm 窓など）。
   * 未指定・false は従来どおり停止試行。
   */
  shouldSuppressStop?: (useCase: LocalLlmRuntimeUseCase) => boolean;
  runtimeIntentEnv: InferenceRuntimeIntentEnv;
  /** 業務 on_demand 用。agent_container 経路では未設定 */
  provider?: InferenceProviderDefinition;
};

/**
 * Pi5 から HTTP で Ubuntu 側の起動・停止エンドポイントを叩くオンデマンド制御。
 * 参照カウントで複数用途・連続ジョブが重なっても安全に扱う。
 */
export class HttpOnDemandLocalLlmRuntimeController implements LocalLlmRuntimeControllerPort {
  private refCount = 0;
  private readyPromise: Promise<void> | null = null;

  constructor(private readonly deps: HttpOnDemandLocalLlmRuntimeControllerDeps) {}

  getMode(): 'on_demand' {
    return 'on_demand';
  }

  /** Provider 層の lease 解放判定用（同一 HttpOnDemand インスタンスへの参照カウント） */
  getInFlightRefCount(): number {
    return this.refCount;
  }

  async ensureReady(useCase: LocalLlmRuntimeUseCase): Promise<void> {
    this.refCount += 1;
    if (this.refCount === 1) {
      this.readyPromise = this.startSharedRuntimeUntilHttpHealthy(useCase);
    }
    const p = this.readyPromise;
    if (!p) {
      this.refCount = Math.max(0, this.refCount - 1);
      throw new Error('LocalLlmRuntimeControl: internal state error (missing ready promise)');
    }
    try {
      await p;
      await this.ensureUseCaseProfileReadiness(useCase);
    } catch (err) {
      this.refCount = Math.max(0, this.refCount - 1);
      if (this.refCount === 0) {
        this.readyPromise = null;
      }
      throw err;
    }
  }

  async release(useCase: LocalLlmRuntimeUseCase): Promise<void> {
    this.refCount = Math.max(0, this.refCount - 1);
    if (this.refCount > 0) {
      return;
    }
    this.readyPromise = null;
    if (this.deps.shouldSuppressStop?.(useCase) === true) {
      log.info(
        { useCase, action: 'runtime_stop_suppressed' },
        '[LocalLlmRuntimeControl] stop suppressed (use-case stop policy)'
      );
      return;
    }
    await enqueueMainLocalLlmRuntimeControl(
      `runtime_release:${useCase}`,
      () => this.stopQuietly(useCase),
      resolveMainLocalLlmRuntimeControlPriorityForUseCase(useCase)
    );
  }

  /** 共有 controller の HTTP ready（/start + health probe）。用途別 capability は ensureReady 側で検証する。 */
  private async startSharedRuntimeUntilHttpHealthy(useCase: LocalLlmRuntimeUseCase): Promise<void> {
    const switching = this.usesBusinessSelection(useCase) &&
      isBusinessProfileSwitchEnabled(DS1214_PROFILE, this.deps.runtimeIntentEnv);
    const { started, accepted, is1214 } = await enqueueMainLocalLlmRuntimeControl(`runtime_ensure:${useCase}`, async () => {
      const started = performance.now();
      await this.postStart(useCase, started, switching);
      const accepted = performance.now();
      const is1214 = switching ? await this.check1214Transition() : false;
      if (is1214 === false) await this.pollHealthUntilReady(useCase, started, false);
      return { started, accepted, is1214 };
    }, resolveMainLocalLlmRuntimeControlPriorityForUseCase(useCase));
    // Keep operator stop available during the long wait. CP handoff is already complete.
    if (is1214 !== false) await this.pollHealthUntilReady(useCase, accepted, is1214);
    log.info(
      {
        useCase,
        action: 'runtime_http_ready',
        latencyMs: Math.round(performance.now() - started),
      },
      '[LocalLlmRuntimeControl] runtime HTTP ready (shared)'
    );
  }

  private fetchBusinessState() {
    return fetchDgxActiveModelState({
      fetchImpl: this.deps.fetchImpl,
      modelProfilesBaseUrl: this.deps.healthCheckBaseUrl,
      llmToken: this.deps.llmToken,
      timeoutMs: Math.min(10_000, this.deps.readyTimeoutMs),
    });
  }

  private async check1214Transition(): Promise<boolean | undefined> {
    const current = await this.fetchBusinessState().catch(() => null);
    const state = current?.state;
    // Keep the longer deadline when DGX cannot report the selection yet.
    if (!state?.selectedBusinessProfileId) return undefined;
    if (state.selectedBusinessProfileId !== DS1214_PROFILE) return false;
    if (state.businessTransition === 'idle') throw new Error('LocalLlmRuntimeControl: DeepSeek 1214 stopped');
    if (state.businessTransition === 'failed') {
      throw new Error('LocalLlmRuntimeControl: DeepSeek 1214 transition failed ' + (state.businessFailureReason ?? ''));
    }
    return true;
  }

  private async ensureUseCaseProfileReadiness(useCase: LocalLlmRuntimeUseCase): Promise<void> {
    if (this.usesBusinessSelection(useCase)) {
      const current = await this.fetchBusinessState();
      if (!current.state || current.state.businessTransition !== 'ready' ||
          !current.state.selectedBusinessProfileId || current.activeProfileId !== current.state.selectedBusinessProfileId) {
        throw new Error('LocalLlmRuntimeControl: selected business runtime is unavailable');
      }
      this.assertSwitchEnabled(current.state.selectedBusinessProfileId);
      assertRuntimeCapabilitiesForUseCase(current.state, useCase);
      return;
    }
    const profileId = this.deps.provider
      ? resolveRuntimeStartProfileIdForUseCase(useCase, this.deps.runtimeIntentEnv, this.deps.provider)
      : undefined;
    const sendProfile = shouldSendRuntimeStartProfileId(this.deps.runtimeIntentEnv, profileId);
    if (!sendProfile || !profileId) {
      return;
    }
    const started = performance.now();
    await this.pollProfileReadinessIfNeeded(useCase, started, profileId);
    log.info(
      {
        useCase,
        action: 'runtime_ready',
        modelProfileId: profileId,
        latencyMs: Math.round(performance.now() - started),
      },
      '[LocalLlmRuntimeControl] runtime ready for use case'
    );
  }

  private usesBusinessSelection(useCase: LocalLlmRuntimeUseCase): boolean {
    return Boolean(this.deps.provider && this.deps.runtimeIntentEnv.businessDeepseekSwitchEnabled && isBusinessRuntimeUseCase(useCase));
  }

  private assertSwitchEnabled(id: string): void {
    if (!isBusinessProfileSwitchEnabled(id, this.deps.runtimeIntentEnv)) {
      const model = id === 'business_qwen38_flash_next_orcarouter_fp8_tp2' ? 'Qwen' : 'DeepSeek 1214';
      throw new Error(`LocalLlmRuntimeControl: selected business ${model} runtime is disabled`);
    }
  }

  private async postStart(useCase: LocalLlmRuntimeUseCase, batchStarted: number, switching: boolean): Promise<string | undefined> {
    const profileId = this.deps.provider
      ? resolveRuntimeStartProfileIdForUseCase(useCase, this.deps.runtimeIntentEnv, this.deps.provider)
      : undefined;
    const sendProfile = shouldSendRuntimeStartProfileId(this.deps.runtimeIntentEnv, profileId);
    if (profileId) this.assertSwitchEnabled(profileId);
    const body = this.usesBusinessSelection(useCase) ? { reason: 'business-restore' }
      : buildRuntimeStartRequestBody({ useCase, sendProfile, profileId });
    const profileSource = this.deps.provider
      ? resolveBusinessRuntimeStartProfile(this.deps.runtimeIntentEnv, this.deps.provider)?.source
      : undefined;

    if (profileId && !sendProfile) {
      log.info(
        {
          useCase,
          action: 'runtime_start_profile_shadow',
          modelProfileId: profileId,
          profileSource,
        },
        '[LocalLlmRuntimeControl] runtime start profile intent (shadow only)'
      );
    } else if (sendProfile && profileId) {
      log.info(
        {
          useCase,
          action: 'runtime_start_profile_sent',
          modelProfileId: profileId,
          profileSource,
        },
        '[LocalLlmRuntimeControl] runtime start includes modelProfileId'
      );
    }

    const longStart = switching || (sendProfile && profileId === DS1214_PROFILE);
    let requestMs = this.deps.startRequestTimeoutMs;
    if (longStart) requestMs = Math.max(requestMs, DS1214_REQUEST_MS);
    if (switching && this.deps.readyTimeoutMs > requestMs) {
      const current = await this.fetchBusinessState().catch(() => null);
      const selected = current?.state?.selectedBusinessProfileId;
      if (selected && selected !== DS1214_PROFILE) requestMs = this.deps.readyTimeoutMs;
    }
    const signal = AbortSignal.timeout(requestMs);
    const init = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Runtime-Control-Token': this.deps.controlToken,
      },
      body: JSON.stringify(body),
      signal,
    };
    const res = longStart ? await postBusinessStart(this.deps.fetchImpl, this.deps.startUrl, init, signal)
      : await this.deps.fetchImpl(this.deps.startUrl, init);
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      const waiting = businessWaitingTurn(res.status, t);
      if (waiting) {
        log.info({ useCase, action: 'runtime_start_waiting_turn' }, '[LocalLlmRuntimeControl] start waits for the business turn');
        throw waiting;
      }
      log.warn(
        {
          useCase,
          action: 'runtime_start_http',
          httpStatus: res.status,
          latencyMs: Math.round(performance.now() - batchStarted),
          bodyLen: t.length,
        },
        '[LocalLlmRuntimeControl] start endpoint non-OK'
      );
      throw new Error(`LocalLlmRuntimeControl: start failed HTTP ${res.status}`);
    }
    await res.text().catch(() => '');
    return sendProfile && profileId ? profileId : undefined;
  }

  private async pollProfileReadinessIfNeeded(
    useCase: LocalLlmRuntimeUseCase,
    batchStarted: number,
    expectedProfileId: string | undefined
  ): Promise<void> {
    if (!expectedProfileId || !this.deps.llmToken?.trim()) {
      return;
    }
    const deadline = batchStarted + this.deps.readyTimeoutMs;
    const perReqMs = Math.min(10_000, Math.max(1000, this.deps.readyTimeoutMs));
    while (performance.now() < deadline) {
      try {
        await verifyBusinessRuntimeAfterProfileStart({
          fetchImpl: this.deps.fetchImpl,
          modelProfilesBaseUrl: this.deps.healthCheckBaseUrl,
          llmToken: this.deps.llmToken,
          expectedProfileId,
          useCase,
          timeoutMs: perReqMs,
        });
        return;
      } catch (err) {
        if (err instanceof Error) {
          if (
            err.message.includes('ready probe auth failed') ||
            err.message.includes('model profiles HTTP 401') ||
            err.message.includes('model profiles HTTP 403')
          ) {
            throw err;
          }
          if (err.message.includes('lacks vision runtime capability')) {
            throw err;
          }
        }
      }
      await new Promise((r) => setTimeout(r, this.deps.healthPollIntervalMs));
    }
    log.error(
      {
        useCase,
        action: 'runtime_profile_ready_timeout',
        modelProfileId: expectedProfileId,
        latencyMs: Math.round(performance.now() - batchStarted),
      },
      '[LocalLlmRuntimeControl] profile-scoped runtime readiness timeout'
    );
    throw new Error(
      `LocalLlmRuntimeControl: profile-scoped runtime did not become ready in time (profile=${expectedProfileId})`
    );
  }

  private async pollHealthUntilReady(useCase: LocalLlmRuntimeUseCase, batchStarted: number, is1214: boolean | undefined): Promise<void> {
    const deadline = () => batchStarted + (is1214 === false ? this.deps.readyTimeoutMs : DS1214_READY_MS);
    const waitForNextProbe = async () => {
      await new Promise((r) => setTimeout(r, this.deps.healthPollIntervalMs));
      if (is1214 !== false && performance.now() < deadline()) {
        is1214 = await this.check1214Transition();
      }
    };
    const simpleProbeUrl = this.deps.optionalSimpleHealthProbeUrl?.trim();
    if (simpleProbeUrl) {
      while (performance.now() < deadline()) {
        try {
          const perReqMs = Math.min(10_000, Math.max(1000, this.deps.readyTimeoutMs));
          const signal = AbortSignal.timeout(perReqMs);
          const r = await this.deps.fetchImpl(simpleProbeUrl, { method: 'GET', signal });
          if (r.ok) {
            await r.text().catch(() => '');
            return;
          }
          await r.text().catch(() => '');
        } catch {
          // retry
        }
        await waitForNextProbe();
      }
      log.error(
        {
          useCase,
          action: 'runtime_ready_timeout',
          latencyMs: Math.round(performance.now() - batchStarted),
          probeKind: 'simple_http',
        },
        '[LocalLlmRuntimeControl] health wait timeout'
      );
      throw new Error('LocalLlmRuntimeControl: auxiliary runtime did not become healthy in time');
    }

    const readyProbeModel = this.usesBusinessSelection(useCase) ? 'system-prod-primary'
      : this.deps.readyProbeModels?.[useCase]?.trim() || '';
    const readyProbeUrl =
      this.deps.llmToken && readyProbeModel
        ? new URL('/v1/chat/completions', this.deps.healthCheckBaseUrl)
        : this.deps.llmToken
          ? new URL('/v1/models', this.deps.healthCheckBaseUrl)
          : new URL('/healthz', this.deps.healthCheckBaseUrl);
    const requestInit: RequestInit = this.deps.llmToken
      ? readyProbeModel
        ? {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-LLM-Token': this.deps.llmToken,
            },
            body: JSON.stringify({
              model: readyProbeModel,
              messages: [{ role: 'user', content: 'ready' }],
              max_tokens: is1214 === false ? 1 : 16,
              temperature: 0,
              ...(this.usesBusinessSelection(useCase) ? {} : { chat_template_kwargs: { enable_thinking: false } }),
            }),
          }
        : {
            method: 'GET',
            headers: {
              'X-LLM-Token': this.deps.llmToken,
            },
          }
      : { method: 'GET' };

    while (performance.now() < deadline()) {
      try {
        const perReqMs = Math.min(10_000, Math.max(1000, this.deps.readyTimeoutMs));
        const signal = AbortSignal.timeout(perReqMs);
        const r = await this.deps.fetchImpl(readyProbeUrl, { ...requestInit, signal });
        if (is1214 !== false && requestInit.method === 'POST') {
          const choices = r.status === 200 ? (await r.json())?.choices : undefined;
          const message = Array.isArray(choices) ? choices[0]?.message : undefined;
          if ([message?.content, message?.reasoning_content, message?.reasoning].some(value => typeof value === 'string' && value.trim())) return;
        } else if (r.ok) {
          await r.text().catch(() => '');
          return;
        }
        await r.text().catch(() => '');
        if (this.deps.llmToken && (r.status === 401 || r.status === 403)) {
          log.warn(
            {
              useCase,
              action: 'runtime_ready_auth_failed',
              httpStatus: r.status,
              latencyMs: Math.round(performance.now() - batchStarted),
            },
            '[LocalLlmRuntimeControl] ready probe auth failed'
          );
          throw new Error(`LocalLlmRuntimeControl: ready probe auth failed HTTP ${r.status}`);
        }
      } catch (err) {
        if (
          err instanceof Error &&
          err.message.startsWith('LocalLlmRuntimeControl: ready probe auth failed HTTP ')
        ) {
          throw err;
        }
        // retry
      }
      await waitForNextProbe();
    }
    log.error(
      {
        useCase,
        action: 'runtime_ready_timeout',
        latencyMs: Math.round(performance.now() - batchStarted),
      },
      '[LocalLlmRuntimeControl] health wait timeout'
    );
    throw new Error('LocalLlmRuntimeControl: llama-server did not become healthy in time');
  }

  private async stopQuietly(useCase: LocalLlmRuntimeUseCase): Promise<void> {
    const started = performance.now();
    try {
      const longStop = this.usesBusinessSelection(useCase) && isBusinessProfileSwitchEnabled(DS1214_PROFILE, this.deps.runtimeIntentEnv);
      const signal = AbortSignal.timeout(longStop ? Math.max(DS1214_REQUEST_MS, this.deps.stopRequestTimeoutMs) : this.deps.stopRequestTimeoutMs);
      const res = await this.deps.fetchImpl(this.deps.stopUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Runtime-Control-Token': this.deps.controlToken,
        },
        body: JSON.stringify({ reason: useCase }),
        signal,
      });
      if (!res.ok) {
        const t = await res.text().catch(() => '');
        log.warn(
          {
            useCase,
            action: 'runtime_stop_http',
            httpStatus: res.status,
            latencyMs: Math.round(performance.now() - started),
            bodyLen: t.length,
          },
          '[LocalLlmRuntimeControl] stop endpoint non-OK'
        );
      } else {
        await res.text().catch(() => '');
        log.info(
          {
            useCase,
            action: 'runtime_stopped',
            latencyMs: Math.round(performance.now() - started),
          },
          '[LocalLlmRuntimeControl] runtime stop requested'
        );
      }
    } catch (err) {
      log.warn(
        {
          err,
          useCase,
          action: 'runtime_stop_error',
          latencyMs: Math.round(performance.now() - started),
        },
        '[LocalLlmRuntimeControl] stop request failed'
      );
    }
  }
}
