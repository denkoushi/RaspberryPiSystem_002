import type { GrindingPlanningBoardItem, GrindingPlanningBoardResourceMinutesResponse } from '@raspi-system/shared-types';

function calculateOwnRequiredMinutes(
  value: GrindingPlanningBoardResourceMinutesResponse['values'][number],
  quantity: number | null,
  includeSetup = true
): number | null {
  return quantity != null && Number.isFinite(quantity) && quantity > 0
    ? value.perUnitMinutes * quantity + (includeSetup ? value.setupMinutes : 0) : null;
}

export function resolveRequiredMinutes(input: {
  originalMinutes: number | null;
  originalKnown: boolean;
  quantity: number | null;
  includeSetup?: boolean;
  effectiveResourceCd: string | null;
  fhincd: string;
}, settings?: GrindingPlanningBoardResourceMinutesResponse): Pick<GrindingPlanningBoardItem,
  'requiredMinutes' | 'requiredMinutesKnown' | 'originalRequiredMinutes' | 'ownRequiredMinutes' | 'requiredMinutesSource'> {
  const resourceCd = input.effectiveResourceCd?.trim();
  const value = settings?.values.find((value) => value.resourceCd === resourceCd && value.fhincd === input.fhincd.trim());
  const ownRequiredMinutes = value ? calculateOwnRequiredMinutes(value, input.quantity, input.includeSetup) : null;
  const originalRequiredMinutes = input.originalKnown ? input.originalMinutes : null;
  const useOwn = ownRequiredMinutes != null && settings?.ownSourceResourceCds.includes(resourceCd ?? '');
  const requiredMinutes = useOwn ? ownRequiredMinutes : originalRequiredMinutes;
  return {
    requiredMinutes, requiredMinutesKnown: requiredMinutes != null,
    originalRequiredMinutes, ownRequiredMinutes, requiredMinutesSource: useOwn ? 'own' : 'original'
  };
}

/** Only own-source settings can change a movable item's load from its CSV minutes. */
export function indexRequiredMinutesByResource(settings: GrindingPlanningBoardResourceMinutesResponse) {
  const ownResources = new Set(settings.ownSourceResourceCds);
  const byPart = new Map<string, GrindingPlanningBoardResourceMinutesResponse['values']>();
  for (const value of settings.values) {
    if (!ownResources.has(value.resourceCd)) continue;
    const values = byPart.get(value.fhincd);
    if (values) values.push(value);
    else byPart.set(value.fhincd, [value]);
  }
  return (fhincd: string, quantity: number | null, includeSetup?: boolean): Record<string, number> | undefined => {
    const values = byPart.get(fhincd.trim());
    if (!values) return undefined;
    const entries = values.flatMap(value => {
      const minutes = calculateOwnRequiredMinutes(value, quantity, includeSetup);
      return minutes == null ? [] : [[value.resourceCd, minutes] as const];
    });
    return entries.length ? Object.fromEntries(entries) : undefined;
  };
}
