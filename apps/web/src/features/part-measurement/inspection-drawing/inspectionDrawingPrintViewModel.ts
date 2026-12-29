import { isInspectionDrawingGaugeJudgement } from '@raspi-system/shared-types';

import {
  INSPECTION_DRAWING_PRINT_FILL_EMPTY_RECORD_SLOTS,
  INSPECTION_DRAWING_PRINT_MAX_ENTRY_COUNT,
  INSPECTION_DRAWING_PRINT_RECORD_ENTRIES_PER_PAGE,
  INSPECTION_DRAWING_PRINT_RECORD_POINTS_PER_PAGE,
  INSPECTION_DRAWING_PRINT_RECORD_TABLE_COLUMN_WIDTHS_MM,
  INSPECTION_DRAWING_PRINT_TIME_ZONE
} from './inspectionDrawingPrintConstants';
import { formatInspectionDrawingToleranceDisplay } from './inspectionDrawingToleranceDisplay';
import { formatInspectionDrawingPointDisplayName } from './measurementPointSupplement';
import { templateItemToDrawingPoint, templateSupportsInspectionDrawing } from './templateItemMappers';

import type { PartMeasurementProcessGroup, PartMeasurementTemplateDto, PartMeasurementTemplateItemDto } from '../types';
import type { InspectionDrawingPoint } from './types';

const MM_PER_POINT = 25.4 / 72;

export type InspectionDrawingPrintRecordSlot =
  | { kind: 'point'; point: InspectionDrawingPoint; absoluteRange?: string }
  | { kind: 'empty' };

export type InspectionDrawingPrintRecordEntrySlot = {
  entryIndex: number;
  entryLabel: string;
};

export type InspectionDrawingPrintRecordPage = {
  pageNumber: number;
  pageLabel: string;
  qrPayload?: string;
  slots: InspectionDrawingPrintRecordSlot[];
  entrySlots: InspectionDrawingPrintRecordEntrySlot[];
  valueDigits: { integer: number; fraction: number };
};

export type InspectionDrawingPrintMetadata = {
  previewIdentifier: string;
  paperReportId: string | null;
  issuedAtDisplay: string;
  fhincd: string;
  resourceCd: string;
  resourceName: string;
  templateName: string;
  processLabel: string;
  templateId: string;
  templateVersion: number;
  reportUnitKey: string;
};

export type InspectionDrawingPrintViewModel = {
  metadata: InspectionDrawingPrintMetadata;
  points: InspectionDrawingPoint[];
  recordPages: InspectionDrawingPrintRecordPage[];
  totalPages: number;
  qrPayloadSummary: string;
};

export type BuildInspectionDrawingPrintViewModelInput = {
  template: PartMeasurementTemplateDto;
  resourceName: string;
  issuedAt: Date;
  /** 順位ボード行の予定数。全数検査の記録欄数に使う。 */
  plannedQuantity?: number | null;
  paperReport?: {
    /** 検査記録の資源。無ければ図面の資源 */
    resourceCd?: string;
    reportId: string;
    pages: Array<{
      pageNumber: number;
      qrPayload: string;
    }>;
  } | null;
};

export class InspectionDrawingPrintBuildError extends Error {
  readonly code: 'unsupported_template' | 'no_measurement_points';

  constructor(code: 'unsupported_template' | 'no_measurement_points', message: string) {
    super(message);
    this.name = 'InspectionDrawingPrintBuildError';
    this.code = code;
  }
}

export function formatInspectionDrawingPrintIssuedAtDisplay(issuedAt: Date): string {
  return formatInTimeZone(issuedAt, INSPECTION_DRAWING_PRINT_TIME_ZONE, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).replace(/\//g, '-');
}

export function formatInspectionDrawingPrintIdentifierTimestamp(issuedAt: Date): string {
  const parts = new Intl.DateTimeFormat('ja-JP', {
    timeZone: INSPECTION_DRAWING_PRINT_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).formatToParts(issuedAt);

  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';

  return `${get('year')}${get('month')}${get('day')}-${get('hour')}${get('minute')}${get('second')}`;
}

export function buildInspectionDrawingPrintPreviewIdentifier(
  templateId: string,
  version: number,
  issuedAt: Date
): string {
  const shortId = templateId.replace(/-/g, '').slice(0, 8).toUpperCase();
  return `PRINT-${shortId}-v${version}-${formatInspectionDrawingPrintIdentifierTimestamp(issuedAt)}`;
}

export function buildInspectionDrawingPrintQrPayloadSummary(input: {
  previewIdentifier: string;
  templateId: string;
  fhincd: string;
  resourceCd: string;
}): string {
  return `${input.previewIdentifier}\n${input.templateId}\n${input.fhincd}\n${input.resourceCd}`;
}

export function buildInspectionDrawingPrintRecordPageQrPayload(input: {
  metadata: InspectionDrawingPrintMetadata;
  page: InspectionDrawingPrintRecordPage;
  totalPages: number;
}): string {
  const entryNumbers = input.page.entrySlots.map((slot) => slot.entryIndex + 1);
  const entryIndexFrom = entryNumbers.length > 0 ? Math.min(...entryNumbers) : null;
  const entryIndexTo = entryNumbers.length > 0 ? Math.max(...entryNumbers) : null;
  const markerNumbers = input.page.slots
    .filter(
      (slot): slot is Extract<InspectionDrawingPrintRecordSlot, { kind: 'point' }> =>
        slot.kind === 'point'
    )
    .map((slot) => slot.point.markerNo);
  const markerNoFrom = markerNumbers.length > 0 ? Math.min(...markerNumbers) : null;
  const markerNoTo = markerNumbers.length > 0 ? Math.max(...markerNumbers) : null;

  return JSON.stringify({
    type: 'inspection-drawing-record-page',
    schemaVersion: 1,
    reportId: input.metadata.previewIdentifier,
    templateId: input.metadata.templateId,
    fhincd: input.metadata.fhincd,
    resourceCd: input.metadata.resourceCd,
    templateVersion: input.metadata.templateVersion,
    pageNumber: input.page.pageNumber,
    totalPages: input.totalPages,
    entryIndexFrom,
    entryIndexTo,
    markerNoFrom,
    markerNoTo
  });
}

export function formatInspectionDrawingPrintTolerance(point: InspectionDrawingPoint): string {
  return formatInspectionDrawingToleranceDisplay(point);
}

export function formatInspectionDrawingPrintRecordSpecification(
  slot: Extract<InspectionDrawingPrintRecordSlot, { kind: 'point' }>
) {
  if (slot.point.valueKind === 'judgement' && !isInspectionDrawingGaugeJudgement({ valueKind: slot.point.valueKind, label: slot.point.name })) {
    return [{ text: '管用', fontSize: '11.2pt' }];
  }
  const formatted = slot.absoluteRange ? `合格範囲 ${slot.absoluteRange}` : formatInspectionDrawingPrintTolerance(slot.point);
  const lines = formatted.startsWith('合格範囲 ')
    ? ['合格範囲', formatted.replace(/^合格範囲\s+/, '')]
    : formatted.split(' / ');

  const widthMm = INSPECTION_DRAWING_PRINT_RECORD_TABLE_COLUMN_WIDTHS_MM.specification - 1.5;
  return lines.map((text, index) => {
    const emWidth = Array.from(text).reduce((width, char) => width + (char.charCodeAt(0) < 128 ? 0.67 : 1), 0);
    const size = Math.min(index === 0 ? 11.2 : 10.3, widthMm / (emWidth * MM_PER_POINT));
    return { text, fontSize: `${size}pt` };
  });
}

function splitRecordPointLabel(label: string): string[] {
  const [first, ...rest] = label.split(/\s+/);
  if (rest.length > 0) return [first, rest.join(' ')];

  const characters = Array.from(label);
  if (characters.length <= 6) return [label];
  const splitAt = Math.ceil(characters.length / 2);
  return [characters.slice(0, splitAt).join(''), characters.slice(splitAt).join('')];
}

export function formatInspectionDrawingPrintRecordPointLabel(point: InspectionDrawingPoint) {
  const label = formatInspectionDrawingPointDisplayName(point, `測定点 ${point.markerNo}`);
  const lines = splitRecordPointLabel(label);
  const lengths = lines.map((line) => Array.from(line).length);
  // Leave room for cell borders, padding and the gap between label and supplement.
  const widthMm = INSPECTION_DRAWING_PRINT_RECORD_TABLE_COLUMN_WIDTHS_MM.measurementPoint - 2;
  for (let size = 9.8; size > 5; size -= 0.5) {
    const emMm = size * MM_PER_POINT;
    const columns = Math.floor(widthMm / emMm);
    const rows = lengths.reduce((sum, length) => sum + Math.ceil(length / columns), 0);
    if (rows * emMm * 1.12 <= 9.8) return { lines, fontSize: `${Number(size.toFixed(1))}pt`, clipped: false };
  }
  return { lines, fontSize: '5pt', clipped: true };
}

export function buildInspectionDrawingPrintViewModel(
  input: BuildInspectionDrawingPrintViewModelInput
): InspectionDrawingPrintViewModel {
  const { template, resourceName, issuedAt, plannedQuantity } = input;
  const drawingPath = template.visualTemplate?.drawingImageRelativePath ?? null;

  if (!templateSupportsInspectionDrawing(template.items, drawingPath)) {
    throw new InspectionDrawingPrintBuildError(
      'unsupported_template',
      '印刷には図面、全測定点の座標、数値測定点の上下限が必要です。'
    );
  }

  const points = template.items
    .map((item) => templateItemToDrawingPoint(item))
    .sort((a, b) => a.markerNo - b.markerNo || a.id.localeCompare(b.id));

  if (points.length === 0) {
    throw new InspectionDrawingPrintBuildError(
      'no_measurement_points',
      '測定点がないため帳票を生成できません。'
    );
  }

  const previewIdentifier =
    input.paperReport?.reportId ??
    buildInspectionDrawingPrintPreviewIdentifier(template.id, template.version, issuedAt);

  const metadata: InspectionDrawingPrintMetadata = {
    previewIdentifier,
    paperReportId: input.paperReport?.reportId ?? null,
    issuedAtDisplay: formatInspectionDrawingPrintIssuedAtDisplay(issuedAt),
    fhincd: template.fhincd,
    resourceCd: input.paperReport?.resourceCd || template.resourceCd,
    resourceName,
    templateName: template.name,
    processLabel: processGroupLabel(template.processGroup),
    templateId: template.id,
    templateVersion: template.version,
    reportUnitKey: buildInspectionDrawingPrintReportUnitKey(template)
  };

  const pageQrPayloadByNumber = new Map(
    (input.paperReport?.pages ?? []).map((page) => [page.pageNumber, page.qrPayload])
  );
  const recordPages = buildRecordPages(
    points,
    buildInspectionDrawingPrintRecordEntrySlots(template, plannedQuantity),
    new Map(template.items.map((item) => [item.id, item]))
  );
  const totalPages = 1 + recordPages.length;

  return {
    metadata,
    points,
    recordPages: recordPages.map((page, index) => ({
      ...page,
      pageLabel: `${index + 2}/${totalPages}`,
      qrPayload: pageQrPayloadByNumber.get(page.pageNumber)
    })),
    totalPages,
    qrPayloadSummary: buildInspectionDrawingPrintQrPayloadSummary({
      previewIdentifier,
      templateId: template.id,
      fhincd: template.fhincd,
      resourceCd: template.resourceCd
    })
  };
}

export function buildInspectionDrawingPrintReportUnitKey(
  template: Pick<PartMeasurementTemplateDto, 'fhincd' | 'resourceCd'>
): string {
  return `${template.fhincd.trim()} / ${template.resourceCd.trim()}`;
}

export function buildInspectionDrawingPrintRecordEntrySlots(
  template: Pick<
    PartMeasurementTemplateDto,
    'selfInspectionMode' | 'selfInspectionFixedCount' | 'selfInspectionSampleSize'
  >,
  plannedQuantity?: number | null
): InspectionDrawingPrintRecordEntrySlot[] {
  const mode = normalizeInspectionDrawingPrintSelfInspectionMode(template.selfInspectionMode);

  if (mode === 'single') {
    return [{ entryIndex: 0, entryLabel: '1件目' }];
  }

  if (mode === 'first_last') {
    return [
      { entryIndex: 0, entryLabel: '最初' },
      { entryIndex: 1, entryLabel: '最終' }
    ];
  }

  const rawCount =
    mode === 'fixed_count'
      ? template.selfInspectionFixedCount ?? template.selfInspectionSampleSize
      : normalizeInspectionDrawingPrintEntryCount(plannedQuantity) ??
        INSPECTION_DRAWING_PRINT_RECORD_ENTRIES_PER_PAGE;
  const count = Math.max(1, Math.floor(rawCount ?? 1));

  return Array.from({ length: count }, (_, index) => ({
    entryIndex: index,
    entryLabel: `${index + 1}件目`
  }));
}

function normalizeInspectionDrawingPrintSelfInspectionMode(
  mode: PartMeasurementTemplateDto['selfInspectionMode'] | string | null | undefined
): PartMeasurementTemplateDto['selfInspectionMode'] {
  const normalized = String(mode ?? 'full').trim().toLowerCase();
  if (normalized === 'single') return 'single';
  if (normalized === 'first_last') return 'first_last';
  if (normalized === 'fixed_count' || normalized === 'sample') return 'fixed_count';
  return 'full';
}

function normalizeInspectionDrawingPrintEntryCount(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const count = Math.floor(value);
  if (count <= 0) return null;
  return Math.min(count, INSPECTION_DRAWING_PRINT_MAX_ENTRY_COUNT);
}

export function buildRecordPages(
  points: InspectionDrawingPoint[],
  entrySlots: InspectionDrawingPrintRecordEntrySlot[] = [{ entryIndex: 0, entryLabel: '1件目' }],
  itemsById?: ReadonlyMap<string, PartMeasurementTemplateItemDto>
): InspectionDrawingPrintRecordPage[] {
  const perPage = INSPECTION_DRAWING_PRINT_RECORD_POINTS_PER_PAGE;
  const entriesPerPage = INSPECTION_DRAWING_PRINT_RECORD_ENTRIES_PER_PAGE;
  const normalizedEntrySlots =
    entrySlots.length > 0 ? entrySlots : [{ entryIndex: 0, entryLabel: '1件目' }];
  const pointPageCount = Math.ceil(points.length / perPage);
  const entryPageCount = Math.ceil(normalizedEntrySlots.length / entriesPerPage);
  const pages: InspectionDrawingPrintRecordPage[] = [];

  for (let entryPageIndex = 0; entryPageIndex < entryPageCount; entryPageIndex += 1) {
    const entrySlice = normalizedEntrySlots.slice(
      entryPageIndex * entriesPerPage,
      entryPageIndex * entriesPerPage + entriesPerPage
    );

    for (let pointPageIndex = 0; pointPageIndex < pointPageCount; pointPageIndex += 1) {
      const pointSlice = points.slice(pointPageIndex * perPage, pointPageIndex * perPage + perPage);
      const valueDigits = { integer: 4, fraction: 3 };
      const slots: InspectionDrawingPrintRecordSlot[] = pointSlice.map((point) => {
        const item = itemsById?.get(point.id);
        if (!item || point.depthMode === 'through') return { kind: 'point', point };

        let needsExactRange = false;
        for (const raw of [item.lowerLimit, item.upperLimit, item.nominalValue]) {
          if (raw == null) continue;
          const [integer, fraction = ''] = raw.trim().replace(/^[+-]?0*/, '').split('.');
          const fractionLength = fraction.replace(/0+$/, '').length;
          if (point.valueKind !== 'judgement') {
            valueDigits.integer = Math.max(valueDigits.integer, integer.length);
            valueDigits.fraction = Math.max(valueDigits.fraction, fractionLength);
          }
          // Keep the database's exact range when converting it to Number can lose digits.
          needsExactRange ||= integer.length + fractionLength > 15;
        }

        return needsExactRange
          ? { kind: 'point', point, absoluteRange: `${item.lowerLimit ?? ''}〜${item.upperLimit ?? ''}` }
          : { kind: 'point', point };
      });

      if (INSPECTION_DRAWING_PRINT_FILL_EMPTY_RECORD_SLOTS) {
        while (slots.length < perPage) {
          slots.push({ kind: 'empty' });
        }
      }

      pages.push({
        pageNumber: pages.length + 2,
        pageLabel: '',
        slots,
        entrySlots: entrySlice,
        valueDigits
      });
    }
  }

  return pages;
}

function processGroupLabel(processGroup: PartMeasurementProcessGroup | null): string {
  if (processGroup === 'cutting') return '切削';
  if (processGroup === 'grinding') return '研削';
  return '—';
}

function formatInTimeZone(
  date: Date,
  timeZone: string,
  options: Intl.DateTimeFormatOptions
): string {
  return new Intl.DateTimeFormat('ja-JP', { ...options, timeZone }).format(date);
}
