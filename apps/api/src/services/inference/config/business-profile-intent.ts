import { DS1214_PROFILE } from './dgx-active-model-runtime-state.js';
import type { InferenceProviderDefinition } from './inference-provider.types.js';
import type { BusinessProfileIntentSource } from './business-profile-intent-store.js';
import { getBusinessProfileIntentStore } from './business-profile-intent-store.js';
import type { LocalLlmRuntimeUseCase } from '../runtime/local-llm-runtime-control.port.js';

export type BusinessProfileIntentEnv = {
  businessDeepseekSwitchEnabled?: boolean;
  businessQwen38SwitchEnabled?: boolean;
  businessDs41f1214SwitchEnabled?: boolean;
  businessRuntimeStartProfileId?: string;
  photoLabelRuntimeStartProfileId?: string;
  documentSummaryRuntimeStartProfileId?: string;
  adminRuntimeStartProfileId?: string;
};

export type BusinessSwitchFlagEnv = {
  BUSINESS_DEEPSEEK_SWITCH_ENABLED?: boolean;
  BUSINESS_QWEN38_SWITCH_ENABLED?: boolean;
  BUSINESS_DS41F_1214_SWITCH_ENABLED?: boolean;
};

/** 業務モデル切り替えの環境変数を判定用の形に変える(一覧・選択・復帰で共通)。 */
export function businessSwitchFlagsFromEnv(source: BusinessSwitchFlagEnv) {
  return {
    businessDeepseekSwitchEnabled: source.BUSINESS_DEEPSEEK_SWITCH_ENABLED,
    businessQwen38SwitchEnabled: source.BUSINESS_QWEN38_SWITCH_ENABLED,
    businessDs41f1214SwitchEnabled: source.BUSINESS_DS41F_1214_SWITCH_ENABLED,
  };
}

export function isBusinessProfileSwitchEnabled(id: string, env: BusinessProfileIntentEnv): boolean {
  if (id === 'business_qwen38_flash_next_orcarouter_fp8_tp2') {
    return !!(env.businessDeepseekSwitchEnabled && env.businessQwen38SwitchEnabled);
  }
  if (id === DS1214_PROFILE) {
    return !!(env.businessDeepseekSwitchEnabled && env.businessDs41f1214SwitchEnabled);
  }
  return true;
}

export type ResolvedBusinessProfileIntent = {
  modelProfileId: string;
  source: 'provider' | 'env' | BusinessProfileIntentSource | 'legacy_use_case_env';
};

const BUSINESS_RUNTIME_USE_CASES: ReadonlySet<LocalLlmRuntimeUseCase> = new Set([
  'photo_label',
  'business_hermes',
  'security_review',
  'document_summary',
  'admin_console_chat',
]);

export function isBusinessRuntimeUseCase(useCase: LocalLlmRuntimeUseCase): boolean {
  return BUSINESS_RUNTIME_USE_CASES.has(useCase);
}

function legacyProfileForUseCase(
  useCase: LocalLlmRuntimeUseCase,
  env: BusinessProfileIntentEnv
): string | undefined {
  if (useCase === 'photo_label') {
    return env.photoLabelRuntimeStartProfileId?.trim() || undefined;
  }
  if (useCase === 'document_summary') {
    return env.documentSummaryRuntimeStartProfileId?.trim() || undefined;
  }
  if (useCase === 'admin_console_chat') {
    return env.adminRuntimeStartProfileId?.trim() || undefined;
  }
  return undefined;
}

/**
 * 業務機能全体で共有する modelProfileId を解決する。
 * 優先順: provider.runtimeStartProfileId → INFERENCE_BUSINESS_*（運用固定）→ store（orchestration のみ）→ 用途別 env
 *
 * DGX active は store に載せない（overview 閲覧だけで /start 意図が変わらないようにする）。
 */
export function resolveBusinessRuntimeStartProfile(
  env: BusinessProfileIntentEnv,
  provider?: InferenceProviderDefinition
): ResolvedBusinessProfileIntent | undefined {
  if (env.businessDeepseekSwitchEnabled) return undefined;
  const fromProvider = provider?.runtimeStartProfileId?.trim();
  if (fromProvider) {
    return { modelProfileId: fromProvider, source: 'provider' };
  }

  const businessEnv = env.businessRuntimeStartProfileId?.trim();
  if (businessEnv) {
    return { modelProfileId: businessEnv, source: 'env' };
  }

  const storeRecord = getBusinessProfileIntentStore().get();
  if (storeRecord?.source === 'orchestration') {
    const storeId = storeRecord.modelProfileId.trim();
    if (storeId) {
      return { modelProfileId: storeId, source: 'orchestration' };
    }
  }

  return undefined;
}

/**
 * 用途別 on-demand /start 用。業務 use case は共通 business profile を優先する。
 */
export function resolveRuntimeStartProfileIdForBusinessUseCase(
  useCase: LocalLlmRuntimeUseCase,
  env: BusinessProfileIntentEnv,
  provider?: InferenceProviderDefinition
): string | undefined {
  if (env.businessDeepseekSwitchEnabled && isBusinessRuntimeUseCase(useCase)) return undefined;
  if (!isBusinessRuntimeUseCase(useCase)) {
    return legacyProfileForUseCase(useCase, env);
  }

  const business = resolveBusinessRuntimeStartProfile(env, provider);
  if (business) {
    return business.modelProfileId;
  }

  return legacyProfileForUseCase(useCase, env);
}

/**
 * 共通 business profile と用途別 env が食い違う場合は起動前に失敗させる。
 */
export function assertBusinessProfileIntentEnvConsistency(env: BusinessProfileIntentEnv): void {
  if (env.businessDeepseekSwitchEnabled) return;
  const business = env.businessRuntimeStartProfileId?.trim();
  if (!business) {
    return;
  }

  const legacyIds = [
    env.photoLabelRuntimeStartProfileId?.trim(),
    env.documentSummaryRuntimeStartProfileId?.trim(),
    env.adminRuntimeStartProfileId?.trim(),
  ].filter((id): id is string => Boolean(id));

  const conflicting = legacyIds.filter((id) => id !== business);
  if (conflicting.length > 0) {
    throw new Error(
      `INFERENCE_BUSINESS_RUNTIME_START_PROFILE_ID (${business}) conflicts with per-use-case runtime profile env (${conflicting.join(', ')}). Align or clear per-use-case IDs.`
    );
  }
}
