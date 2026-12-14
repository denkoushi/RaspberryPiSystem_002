import type { MetricsPayload } from './dgx-resource.probes.js';
import type { DgxBusinessModelProfile, DgxModelProfilesOverview } from './dgx-resource.model-profiles.js';

function roundGiB(value: number): number {
  return Math.round(value * 10) / 10;
}

/** control-server 経由で動く vLLM プロファイルも vLLM として扱う。 */
export function isVllmProfile(profile: DgxBusinessModelProfile): boolean {
  const engine = profile.runtimeProfile?.engine;
  return engine === 'vllm' || (engine !== 'llama.cpp' && profile.runtimeProfile?.vllm != null);
}

function startupAvailableGiB(metrics?: MetricsPayload): number | undefined {
  return metrics?.startupFreeMemoryGiB ?? metrics?.systemMemoryAvailableGiB ?? metrics?.freeMemoryGiB;
}

function estimateRequiredGiB(profile: DgxBusinessModelProfile, metrics?: MetricsPayload): number | undefined {
  const utilization = profile.runtimeProfile?.vllm?.gpuMemoryUtilization;
  const total = metrics?.unifiedMemoryTotalGiB;
  if (utilization != null && utilization > 0 && total != null && total > 0) {
    return total * utilization;
  }
  return undefined;
}

export function buildDgxModelStartupFit(
  profile: DgxBusinessModelProfile,
  metrics?: MetricsPayload,
  activeProfile?: DgxBusinessModelProfile,
  activeProfileId?: string | null
): DgxBusinessModelProfile['startupFit'] {
  const requiredGiB = estimateRequiredGiB(profile, metrics);
  const freeGiB = startupAvailableGiB(metrics);
  const measuredGpuGiB = metrics?.gpuProcessMemoryUsedGiB;
  // 停止で空く量は、実測と稼働中モデルの見積りの大きい方（GB10 では実測が実態より小さく出る）。
  const reclaimCandidates = activeProfileId ? [
    measuredGpuGiB != null ? measuredGpuGiB + (metrics?.gpuProcessHostMemoryGiB ?? 0) : undefined,
    activeProfile ? estimateRequiredGiB(activeProfile, metrics) : undefined,
  ].filter((value): value is number => value != null) : [0];
  // ただし今の使用量(合計−空き)を超えては空かない。プロセスが落ちている時などの過大評価を防ぐ。
  const usedNowGiB = metrics?.unifiedMemoryTotalGiB != null && freeGiB != null ? Math.max(0, metrics.unifiedMemoryTotalGiB - freeGiB) : undefined;
  const reclaimedGiB = reclaimCandidates.length > 0
    ? Math.min(Math.max(...reclaimCandidates), usedNowGiB ?? Number.POSITIVE_INFINITY) : undefined;
  const availableGiB = freeGiB != null && reclaimedGiB != null ? freeGiB + reclaimedGiB : undefined;
  const amounts = {
    ...(requiredGiB != null ? { requiredGiB } : {}),
    ...(availableGiB != null ? { availableGiB } : {}),
  };
  if (profile.id === activeProfileId) return { status: 'fits', ...amounts, detailJa: '稼働中' };
  if (profile.runtimeProfile?.engine && !isVllmProfile(profile)) {
    return {
      status: 'not_applicable', ...amounts,
      detailJa: 'vLLM以外',
    };
  }

  if (requiredGiB == null || availableGiB == null) {
    return {
      status: 'unknown',
      ...amounts,
      detailJa: '起動判定未取得',
    };
  }

  const roundedRequired = roundGiB(requiredGiB);
  const roundedAvailable = roundGiB(availableGiB);
  if (availableGiB >= requiredGiB) {
    return {
      status: 'fits',
      requiredGiB,
      availableGiB,
      detailJa: `起動可 ${roundedAvailable} / ${roundedRequired} GiB`,
    };
  }
  return {
    status: 'insufficient',
    requiredGiB,
    availableGiB,
    detailJa: `メモリ不足 ${roundedAvailable} / ${roundedRequired} GiB`,
  };
}

export function enrichDgxModelProfilesStartupFit(
  modelProfiles: DgxModelProfilesOverview,
  metrics?: MetricsPayload
): DgxModelProfilesOverview {
  const active = modelProfiles.available.find((profile) => profile.id === modelProfiles.activeProfileId);
  const available = modelProfiles.available.map((profile) => ({
    ...profile,
    startupFit: buildDgxModelStartupFit(profile, metrics, active, modelProfiles.activeProfileId),
  }));
  const selectableIds = new Set(modelProfiles.businessReturnSelectable.map((profile) => profile.id));
  return {
    ...modelProfiles,
    available,
    businessReturnSelectable: available.filter((profile) => selectableIds.has(profile.id)),
  };
}
