import { logger } from '../../../lib/logger.js';
import { env } from '../../../config/env.js';
import { getInferenceRuntime } from '../inference-runtime.js';

import type { LocalLlmRuntimeControllerPort, LocalLlmRuntimeUseCase } from './local-llm-runtime-control.port.js';
import {
  type LocalLlmWarmWindowConfig,
  shouldSuppressLocalLlmRuntimeStop,
} from './local-llm-runtime-schedule.policy.js';
import { NoopLocalLlmRuntimeController } from './noop-local-llm-runtime.controller.js';
import { resetMainLocalLlmRuntimeControlQueueForTests } from './local-llm-runtime-command-queue.js';
import { assertConsistentRuntimeProfileIntentOnSharedProviders } from '../config/inference-use-case-runtime-intent.js';
import { ProviderLocalLlmRuntimeController } from './provider-local-llm-runtime.controller.js';

const log = logger.child({ component: 'localLlmRuntimeControl' });

let singleton: LocalLlmRuntimeControllerPort | null = null;

function deriveAgentContainerHealthProbeUrl(startUrl: string): string {
  try {
    const u = new URL(startUrl);
    if (u.pathname.endsWith('/start')) {
      u.pathname = `${u.pathname.slice(0, -'/start'.length)}/health`;
      return u.toString();
    }
    const normalizedPath = u.pathname.endsWith('/') ? u.pathname.slice(0, -1) : u.pathname;
    return new URL(`${normalizedPath}/health`, u.origin).toString();
  } catch {
    return '';
  }
}

function resolveAgentContainerRuntimeControlFromEnv():
  | {
      startUrl: string;
      stopUrl: string;
      controlToken: string;
      optionalSimpleHealthProbeUrl: string;
    }
  | undefined {
  const startUrl = env.DGX_RESOURCE_AGENT_CONTAINER_RUNTIME_START_URL?.trim();
  const stopUrl = env.DGX_RESOURCE_AGENT_CONTAINER_RUNTIME_STOP_URL?.trim();
  if (!startUrl || !stopUrl) return undefined;
  const controlToken =
    env.DGX_RESOURCE_AGENT_CONTAINER_RUNTIME_CONTROL_TOKEN?.trim() ||
    env.LOCAL_LLM_RUNTIME_CONTROL_TOKEN?.trim() ||
    env.LOCAL_LLM_SHARED_TOKEN?.trim() ||
    '';
  const explicitHealth = env.DGX_RESOURCE_AGENT_CONTAINER_HEALTH_URL?.trim();
  const derived = deriveAgentContainerHealthProbeUrl(startUrl);
  const optionalSimpleHealthProbeUrl = (explicitHealth || derived).trim();
  if (!controlToken || !optionalSimpleHealthProbeUrl) return undefined;
  return { startUrl, stopUrl, controlToken, optionalSimpleHealthProbeUrl };
}

function resolveAdminConsoleChatModel(): string {
  const runtimeConfig = getInferenceRuntime().getAdminLocalLlmRuntimeConfig();
  return runtimeConfig.model?.trim() || env.LOCAL_LLM_MODEL?.trim() || '';
}

function buildWarmWindowConfig(): LocalLlmWarmWindowConfig {
  return {
    enabled: env.LOCAL_LLM_RUNTIME_WARM_WINDOW_ENABLED,
    timeZone: env.LOCAL_LLM_RUNTIME_WARM_WINDOW_TIMEZONE,
    startHourInclusive: env.LOCAL_LLM_RUNTIME_WARM_WINDOW_START_HOUR,
    endHourExclusive: env.LOCAL_LLM_RUNTIME_WARM_WINDOW_END_HOUR,
  };
}

function buildUseCaseStopSuppress(): (useCase: LocalLlmRuntimeUseCase) => boolean {
  const warmConfig = buildWarmWindowConfig();
  return (useCase: LocalLlmRuntimeUseCase) => {
    try {
      return shouldSuppressLocalLlmRuntimeStop({
        useCase,
        now: new Date(),
        warmWindow: warmConfig,
      });
    } catch (err) {
      log.warn(
        { err, useCase, action: 'stop_suppress_eval_failed' },
        '[LocalLlmRuntimeControl] stop suppress evaluation failed; allowing stop'
      );
      return false;
    }
  };
}

function resolveLegacyAdminRuntimeControlFromEnv():
  | {
      mode: 'on_demand';
      startUrl?: string;
      stopUrl?: string;
      controlToken?: string;
      healthBaseUrl?: string;
    }
  | undefined {
  return env.LOCAL_LLM_RUNTIME_CONTROL_START_URL?.trim() || env.LOCAL_LLM_RUNTIME_CONTROL_STOP_URL?.trim()
    ? {
        mode: 'on_demand',
        startUrl: env.LOCAL_LLM_RUNTIME_CONTROL_START_URL?.trim(),
        stopUrl: env.LOCAL_LLM_RUNTIME_CONTROL_STOP_URL?.trim(),
        controlToken:
          env.LOCAL_LLM_RUNTIME_CONTROL_TOKEN?.trim() || env.LOCAL_LLM_SHARED_TOKEN?.trim() || undefined,
        healthBaseUrl: env.LOCAL_LLM_RUNTIME_HEALTH_BASE_URL?.trim() || env.LOCAL_LLM_BASE_URL?.trim(),
      }
    : undefined;
}

function buildController(fetchImpl: typeof fetch = fetch): LocalLlmRuntimeControllerPort {
  if (env.LOCAL_LLM_RUNTIME_MODE !== 'on_demand') {
    return new NoopLocalLlmRuntimeController();
  }

  const inferenceRuntime = getInferenceRuntime();
  const runtimeIntentEnv = {
    businessDeepseekSwitchEnabled: env.BUSINESS_DEEPSEEK_SWITCH_ENABLED,
    businessQwen38SwitchEnabled: env.BUSINESS_QWEN38_SWITCH_ENABLED,
    businessDs41f1214SwitchEnabled: env.BUSINESS_DS41F_1214_SWITCH_ENABLED,
    runtimeStartProfileEnabled: env.INFERENCE_RUNTIME_START_PROFILE_ENABLED,
    businessRuntimeStartProfileId: env.INFERENCE_BUSINESS_RUNTIME_START_PROFILE_ID,
    photoLabelRuntimeStartProfileId: env.INFERENCE_PHOTO_LABEL_RUNTIME_START_PROFILE_ID,
    documentSummaryRuntimeStartProfileId: env.INFERENCE_DOCUMENT_SUMMARY_RUNTIME_START_PROFILE_ID,
    adminRuntimeStartProfileId: env.INFERENCE_ADMIN_RUNTIME_START_PROFILE_ID,
  };
  const legacyAdminRuntimeControl = resolveLegacyAdminRuntimeControlFromEnv();
  assertConsistentRuntimeProfileIntentOnSharedProviders(
    inferenceRuntime.router,
    inferenceRuntime.getAdminProvider,
    runtimeIntentEnv,
    (provider) => {
      if (provider.runtimeControl) {
        return provider.runtimeControl;
      }
      const adminProvider = inferenceRuntime.getAdminProvider();
      if (adminProvider && adminProvider.id === provider.id) {
        return legacyAdminRuntimeControl;
      }
      return undefined;
    }
  );
  return new ProviderLocalLlmRuntimeController({
    fetchImpl,
    globalMode: env.LOCAL_LLM_RUNTIME_MODE,
    router: inferenceRuntime.router,
    providers: inferenceRuntime.providers,
    resolveAdminProvider: inferenceRuntime.getAdminProvider,
    resolveAdminModel: resolveAdminConsoleChatModel,
    legacyAdminRuntimeControl,
    readyTimeoutMs: env.LOCAL_LLM_RUNTIME_READY_TIMEOUT_MS,
    startRequestTimeoutMs: env.LOCAL_LLM_RUNTIME_START_REQUEST_TIMEOUT_MS,
    stopRequestTimeoutMs: env.LOCAL_LLM_RUNTIME_STOP_REQUEST_TIMEOUT_MS,
    healthPollIntervalMs: env.LOCAL_LLM_RUNTIME_HEALTH_POLL_INTERVAL_MS,
    shouldSuppressStop: buildUseCaseStopSuppress(),
    agentContainerRuntimeControl: resolveAgentContainerRuntimeControlFromEnv(),
    runtimeIntentEnv,
  });
}

export function getLocalLlmRuntimeController(fetchImpl?: typeof fetch): LocalLlmRuntimeControllerPort {
  if (!singleton) {
    singleton = buildController(fetchImpl ?? fetch);
  }
  return singleton;
}

/** テスト用 */
export function resetLocalLlmRuntimeControllerForTests(): void {
  singleton = null;
  resetMainLocalLlmRuntimeControlQueueForTests();
}
