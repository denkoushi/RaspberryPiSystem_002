import { api } from '../http';

import type { PartMeasurementProcessGroup, PartMeasurementSheetDto, PartMeasurementSheetWithSession, PartMeasurementTemplateDto, PlacementOrigin, InspectionDrawingCalloutDim } from '../../features/part-measurement/types';

export async function createInspectionDrawingEvaluationTemplate(
  body: {
    referenceFhincd: string;
    referenceResourceCd: string;
    referenceProcessGroup: PartMeasurementProcessGroup;
    name: string;
    file: File;
    items: Array<{
      placementOrigin?: PlacementOrigin;
      sortOrder: number;
      datumSurface: string;
      measurementPoint: string;
      measurementLabel: string;
      displayMarker?: string | null;
      unit?: string | null;
      allowNegative?: boolean;
      decimalPlaces?: number;
      markerXRatio?: number | null;
      markerYRatio?: number | null;
      calloutTipXRatio?: number | null;
      calloutTipYRatio?: number | null;
      depthMode?: 'measured' | 'through';
      valueKind?: 'numeric' | 'judgement';
      nominalValue?: number | null;
      lowerLimit?: number | null;
      upperLimit?: number | null;
      calloutDims?: InspectionDrawingCalloutDim[] | null;
    }>;
  }
): Promise<{ template: PartMeasurementTemplateDto; sheet: PartMeasurementSheetDto }> {
  const form = new FormData();
  form.append('referenceFhincd', body.referenceFhincd.trim());
  form.append('referenceResourceCd', body.referenceResourceCd.trim());
  form.append('referenceProcessGroup', body.referenceProcessGroup);
  form.append('name', body.name.trim());
  form.append('items', JSON.stringify(body.items));
  form.append('file', body.file);
  const { data } = await api.post<{
    template: PartMeasurementTemplateDto;
    sheet: PartMeasurementSheetDto;
  }>('/part-measurement/inspection-drawing/evaluation-templates', form);
  return { template: data.template, sheet: data.sheet };
}

/** 評価用テンプレのみ既にある場合の記録表作成（通常は evaluation-templates が sheet も返す） */
export async function createInspectionDrawingEvaluationSheet(
  templateId: string
): Promise<PartMeasurementSheetWithSession> {
  const { data } = await api.post<PartMeasurementSheetWithSession>(
    '/part-measurement/inspection-drawing/evaluation-sheets',
    { templateId });
  return data;
}
