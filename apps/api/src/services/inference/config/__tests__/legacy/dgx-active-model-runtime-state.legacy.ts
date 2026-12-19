// Copied verbatim from origin/main apps/api/src/services/system/dgx-resource/dgx-resource.model-profiles.ts
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value : undefined;

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0) : [];

export type DgxActiveModelRuntimeState = {
  runtimeReadyCapabilities: readonly string[];
  visionReadyReason: string | null;
  selectedBusinessProfileId?: string;
  selectionRevision?: number;
  businessTransition?: 'idle' | 'loading' | 'ready' | 'failed';
};

export function parseLegacyDgxActiveModelRuntimeState(state: unknown): DgxActiveModelRuntimeState | null {
  if (!isRecord(state)) {
    return null;
  }
  const runtimeReadyCapabilities = asStringArray(state.runtimeReadyCapabilities);
  const visionReadyReason = asString(state.visionReadyReason) ?? null;
  if (runtimeReadyCapabilities.length === 0 && visionReadyReason === null && !state.selectedBusinessProfileId) {
    return null;
  }
  const selected = asString(state.selectedBusinessProfileId);
  const revision = state.selectionRevision;
  const transition = state.businessTransition;
  const selection: Partial<DgxActiveModelRuntimeState> = (selected === 'business_glm53_flash_fp4_tp2' || selected === 'business_deepseek_v41_flash_tp2' || selected === 'business_qwen38_flash_next_orcarouter_fp8_tp2' ||
    selected === 'business_deepseek_v41_flash_1214_tp2') && Number.isSafeInteger(revision) && (revision as number) >= 0 &&
    (transition === 'idle' || transition === 'loading' || transition === 'ready' || transition === 'failed')
    ? { selectedBusinessProfileId: selected, selectionRevision: revision as number, businessTransition: transition }
    : {};
  return { runtimeReadyCapabilities, visionReadyReason, ...selection };
}

export function profileDeclaresVision(profile: DgxBusinessModelProfile): boolean {
  return profile.declaredCapabilities?.includes('vision') === true;
}

