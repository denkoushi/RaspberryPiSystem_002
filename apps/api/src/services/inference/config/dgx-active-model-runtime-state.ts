export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const asString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value : undefined;

export const asStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0) : [];

export const DS1214_PROFILE = 'business_deepseek_v41_flash_1214_tp2';

/** DGX active_model_state の Pi5 向け最小契約（未報告フィールドは null 扱い） */
export type DgxActiveModelRuntimeState = {
  runtimeReadyCapabilities: readonly string[];
  visionReadyReason: string | null;
  selectedBusinessProfileId?: string;
  selectionRevision?: number;
  businessFailureReason?: string;
  businessTransition?: 'idle' | 'loading' | 'ready' | 'failed';
};

export function parseDgxActiveModelRuntimeState(state: unknown): DgxActiveModelRuntimeState | null {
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
    selected === DS1214_PROFILE) && Number.isSafeInteger(revision) && (revision as number) >= 0 &&
    (transition === 'idle' || transition === 'loading' || transition === 'ready' || transition === 'failed')
    ? { selectedBusinessProfileId: selected, selectionRevision: revision as number, businessTransition: transition }
    : {};
  if (selection.businessTransition === 'failed' && selected === DS1214_PROFILE &&
      typeof state.businessFailureReason === 'string' && /^business_[a-z0-9_]{1,80}$/.test(state.businessFailureReason)) {
    selection.businessFailureReason = state.businessFailureReason;
  }
  return { runtimeReadyCapabilities, visionReadyReason, ...selection };
}
