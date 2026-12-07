import { describe, expect, it } from 'vitest';

import {
  buildTemplateItemsPayload,
  mapTemplateDtoToAdminFormFields
} from './partMeasurementTemplateAdminFormModel';

import type { PartMeasurementTemplateDto } from '../types';

const blankRow = {
  sortOrder: 0,
  datumSurface: '',
  measurementPoint: '',
  measurementLabel: '',
  displayMarker: '',
  unit: '',
  allowNegative: true,
  decimalPlaces: 3
};

const filledRow = {
  ...blankRow,
  datumSurface: 'A',
  measurementPoint: '中央',
  measurementLabel: '深さ',
  displayMarker: '1',
  unit: 'mm',
  allowNegative: false,
  decimalPlaces: 2
};

const drawingCoordinates = {
  markerXRatio: 0,
  markerYRatio: 0.25,
  calloutTipXRatio: 0.5,
  calloutTipYRatio: 0.75,
  calloutDims: [{ dir: 'x' as const, baseXRatio: 0.5, baseYRatio: 0.75, offsetRatio: 0.1 }]
};

const expectedItem = {
  ...filledRow,
  ...drawingCoordinates,
  nominalValue: 10,
  lowerLimit: 9,
  upperLimit: 11,
  depthMode: 'through',
  valueKind: 'judgement'
};

const template: PartMeasurementTemplateDto = {
  id: 'template-1',
  fhincd: 'PART-1',
  resourceCd: 'RESOURCE-1',
  processGroup: 'cutting',
  templateScope: 'three_key',
  candidateFhinmei: null,
  name: '測定テンプレート',
  version: 1,
  isActive: true,
  selfInspectionMode: 'full',
  selfInspectionFixedCount: null,
  selfInspectionSampleSize: null,
  visualTemplateId: 'drawing-1',
  visualTemplate: null,
  siblingGroupId: null,
  siblingGroup: null,
  items: [{
    ...filledRow,
    id: 'item-1',
    sortOrder: 4,
    markerXRatio: '0',
    markerYRatio: '0.25',
    calloutTipXRatio: '0.5',
    calloutTipYRatio: '0.75',
    calloutDims: drawingCoordinates.calloutDims,
    nominalValue: '10',
    lowerLimit: '9',
    upperLimit: '11',
    depthMode: 'through',
    valueKind: 'judgement'
  }]
};

describe('buildTemplateItemsPayload', () => {
  it('同じ図面で改版するとすべての測定項目の値を引き継ぐ', () => {
    const { items } = mapTemplateDtoToAdminFormFields(template);

    expect(buildTemplateItemsPayload(items)).toStrictEqual([expectedItem]);
  });

  it('同じ項目名の行を削除・並べ替え・追加しても編集対象外の値が元の行についていく', () => {
    const first = template.items[0];
    const { items } = mapTemplateDtoToAdminFormFields({
      ...template,
      items: [
        first,
        { ...first, id: 'item-2', markerXRatio: '0.2', nominalValue: '20' },
        { ...first, id: 'item-3', markerXRatio: '0.3', nominalValue: '30' }
      ]
    });

    expect(buildTemplateItemsPayload([items[2], { ...items[0], unit: 'cm' }, filledRow])).toStrictEqual([
      { ...expectedItem, markerXRatio: 0.3, nominalValue: 30 },
      { ...expectedItem, sortOrder: 1, unit: 'cm' },
      { ...filledRow, sortOrder: 2 }
    ]);
  });

  it('図面が変わる場合は座標だけをクリアする', () => {
    const { items } = mapTemplateDtoToAdminFormFields(template);

    expect(buildTemplateItemsPayload(items, true)).toStrictEqual([{
      ...expectedItem,
      markerXRatio: null,
      markerYRatio: null,
      calloutTipXRatio: null,
      calloutTipYRatio: null,
      calloutDims: null
    }]);
  });

  it.each(['datumSurface', 'measurementPoint', 'measurementLabel'] as const)(
    '%s が空なら空行を含む画面上の行番号でエラーを返す',
    (field) => {
      expect(buildTemplateItemsPayload([blankRow, filledRow, { ...filledRow, [field]: ' ' }]))
        .toEqual({ error: '3行目の基準面・測定部位・測定項目名を入力してください。' });
    }
  );

  it('必須3項目が空でも編集対象外の値がある行はエラーを返す', () => {
    const { items } = mapTemplateDtoToAdminFormFields(template);
    const clearedRow = { ...items[0], datumSurface: '', measurementPoint: '', measurementLabel: '' };

    expect(buildTemplateItemsPayload([filledRow, clearedRow]))
      .toEqual({ error: '2行目の基準面・測定部位・測定項目名を入力してください。' });
  });

  it('必須3項目が空で編集対象外の値もない行を読み飛ばす', () => {
    expect(buildTemplateItemsPayload([blankRow, filledRow, { ...blankRow, datumSurface: ' ' }]))
      .toStrictEqual([filledRow]);
    expect(buildTemplateItemsPayload([blankRow]))
      .toEqual({ error: '測定項目を1行以上入力してください。' });
  });
});
