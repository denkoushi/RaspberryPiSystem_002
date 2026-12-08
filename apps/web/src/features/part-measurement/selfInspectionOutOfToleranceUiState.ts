import { resolveSelfInspectionTemplateItemInputStatus } from './selfInspectionTemplateItemInputStatus';

import type { PartMeasurementTemplateItemDto } from './types';

export type SelfInspectionOutOfToleranceUiState = {
  pointId: string;
  acknowledged: boolean;
  label: 'NG・未確認' | 'NG・確認済み';
};

export type SelfInspectionMeasurementStatusOverride = {
  label: string;
  tone: 'danger' | 'warning';
};

export function buildSelfInspectionOutOfToleranceAcknowledgements(
  values: Array<{
    templateItemId: string;
    outOfToleranceAcknowledgedAt?: string | null;
  }>
): Record<string, boolean> {
  return Object.fromEntries(
    values
      .filter((value) => value.outOfToleranceAcknowledgedAt != null)
      .map((value) => [value.templateItemId, true])
  );
}

export function resolveSelfInspectionOutOfToleranceUiState(
  item: PartMeasurementTemplateItemDto | null,
  raw: string,
  acknowledgedByPointId: Record<string, boolean>
): SelfInspectionOutOfToleranceUiState | null {
  if (
    !item ||
    item.valueKind === 'judgement' ||
    resolveSelfInspectionTemplateItemInputStatus(item, raw) !== 'ng'
  ) {
    return null;
  }
  const acknowledged = acknowledgedByPointId[item.id] === true;
  return {
    pointId: item.id,
    acknowledged,
    label: acknowledged ? 'NG・確認済み' : 'NG・未確認'
  };
}

export function buildSelfInspectionMeasurementStatusOverrides(
  items: PartMeasurementTemplateItemDto[],
  values: Record<string, string>,
  acknowledgedByPointId: Record<string, boolean>
): Record<string, SelfInspectionMeasurementStatusOverride> {
  return Object.fromEntries(
    items.flatMap((item) => {
      const state = resolveSelfInspectionOutOfToleranceUiState(item, values[item.id] ?? '', acknowledgedByPointId);
      if (!state) return [];
      return [
        [
          item.id,
          {
            label: state.label,
            tone: state.acknowledged ? 'warning' : 'danger'
          }
        ]
      ];
    })
  );
}
