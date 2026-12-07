import { parseOptionalNumber } from '../inspection-drawing/markerNumbering';
import { mapTemplateFixedCountToFormString } from '../selfInspectionTemplateForm';

import type { revisePartMeasurementTemplate } from '../../../api/domains/part-measurement';
import type {
  PartMeasurementProcessGroup,
  PartMeasurementTemplateDto,
  PartMeasurementTemplateScope,
  SelfInspectionMode
} from '../types';

type EditableItemRow = {
  sortOrder: number;
  datumSurface: string;
  measurementPoint: string;
  measurementLabel: string;
  displayMarker: string;
  unit: string;
  allowNegative: boolean;
  decimalPlaces: number;
};

type ReviseApiItem = Parameters<typeof revisePartMeasurementTemplate>[1]['items'][number];
type PreservedItemFields = Omit<ReviseApiItem, keyof EditableItemRow>;

export type AdminTemplateFormItemRow = EditableItemRow & {
  preservedFields?: PreservedItemFields;
};

export type AdminTemplateFormFields = {
  templateScope: PartMeasurementTemplateScope;
  fhincd: string;
  resourceCd: string;
  processGroup: PartMeasurementProcessGroup;
  candidateFhinmei: string;
  name: string;
  selfInspectionMode: SelfInspectionMode;
  selfInspectionFixedCount: string;
  items: AdminTemplateFormItemRow[];
  visualChoice: 'none' | 'pick' | 'upload';
  pickedVisualId: string;
};

export function mapTemplateDtoToAdminFormFields(t: PartMeasurementTemplateDto): AdminTemplateFormFields {
  const processGroup: PartMeasurementProcessGroup = t.processGroup ?? 'cutting';
  let visualChoice: 'none' | 'pick' | 'upload' = 'none';
  let pickedVisualId = '';
  if (t.visualTemplateId) {
    visualChoice = 'pick';
    pickedVisualId = t.visualTemplateId;
  }
  return {
    templateScope: t.templateScope,
    fhincd: t.fhincd,
    resourceCd: t.resourceCd,
    processGroup,
    candidateFhinmei: t.candidateFhinmei ?? '',
    name: t.name,
    selfInspectionMode: t.selfInspectionMode,
    selfInspectionFixedCount: mapTemplateFixedCountToFormString(
      t.selfInspectionMode,
      t.selfInspectionFixedCount,
      t.selfInspectionSampleSize
    ),
    items: t.items.map(({
      id: _id, sortOrder: _sortOrder, datumSurface, measurementPoint, measurementLabel,
      displayMarker, unit, allowNegative, decimalPlaces, ...preservedFields
    }, idx) => ({
      sortOrder: idx,
      datumSurface,
      measurementPoint,
      measurementLabel,
      displayMarker: displayMarker ?? '',
      unit: unit ?? '',
      allowNegative,
      decimalPlaces,
      preservedFields: {
        ...preservedFields,
        markerXRatio: parseOptionalNumber(preservedFields.markerXRatio),
        markerYRatio: parseOptionalNumber(preservedFields.markerYRatio),
        calloutTipXRatio: parseOptionalNumber(preservedFields.calloutTipXRatio),
        calloutTipYRatio: parseOptionalNumber(preservedFields.calloutTipYRatio),
        nominalValue: parseOptionalNumber(preservedFields.nominalValue),
        lowerLimit: parseOptionalNumber(preservedFields.lowerLimit),
        upperLimit: parseOptionalNumber(preservedFields.upperLimit)
      }
    })),
    visualChoice,
    pickedVisualId
  };
}

const clearedDrawingCoordinates = {
  markerXRatio: null,
  markerYRatio: null,
  calloutTipXRatio: null,
  calloutTipYRatio: null,
  calloutDims: null
};

/** 登録・改版API共通の items 組み立て（空行除去・sortOrder 振り直し） */
export function buildTemplateItemsPayload(
  items: AdminTemplateFormItemRow[],
  clearDrawingCoordinates = false
): ReviseApiItem[] | { error: string } {
  const payload: ReviseApiItem[] = [];
  for (const [index, it] of items.entries()) {
    const datumSurface = it.datumSurface.trim();
    const measurementPoint = it.measurementPoint.trim();
    const measurementLabel = it.measurementLabel.trim();
    const preservedFields = it.preservedFields;
    if (!datumSurface && !measurementPoint && !measurementLabel) {
      const hasPreservedValues = preservedFields && Object.values(preservedFields).some(
        (value) => value != null && (!Array.isArray(value) || value.length > 0)
      );
      if (!hasPreservedValues) continue;
    }
    if (!datumSurface || !measurementPoint || !measurementLabel) {
      return { error: `${index + 1}行目の基準面・測定部位・測定項目名を入力してください。` };
    }
    payload.push({
      ...preservedFields,
      ...(preservedFields && clearDrawingCoordinates ? clearedDrawingCoordinates : {}),
      sortOrder: payload.length,
      datumSurface,
      measurementPoint,
      measurementLabel,
      displayMarker: it.displayMarker.trim() || null,
      unit: it.unit.trim() || null,
      allowNegative: it.allowNegative,
      decimalPlaces: Math.min(6, Math.max(0, Math.floor(it.decimalPlaces)))
    });
  }
  if (payload.length === 0) {
    return { error: '測定項目を1行以上入力してください。' };
  }
  return payload;
}
