import { describe, expect, it } from 'vitest';

import {
  isKioskInspectionDrawingPath,
  isKioskPartMeasurementHubPath,
  kioskInspectionDrawingCreatePathWithSource,
  kioskInspectionDrawingCreatePathWithVisual,
  kioskInspectionDrawingPaperReportPrintPath,
  kioskInspectionDrawingTemplateEditPath,
  kioskInspectionDrawingTemplatePrintPath,
  KIOSK_INSPECTION_DRAWING_CREATE_PATH,
  KIOSK_INSPECTION_DRAWING_LIBRARY_PATH,
  kioskInspectionDrawingPrintReturnLabel,
  normalizeKioskInspectionDrawingPrintReturnTo,
  parseKioskInspectionDrawingPrintReturnToFromSearch,
  parseInspectionDrawingPrintPlannedQuantityFromSearch,
  parseInspectionDrawingProcessGroupFromSearch,
  parseInspectionDrawingSourceTemplateIdFromSearch
} from './kioskInspectionDrawingRoutes';

describe('kioskInspectionDrawingRoutes', () => {
  it('library path constant', () => {
    expect(KIOSK_INSPECTION_DRAWING_LIBRARY_PATH).toBe('/kiosk/part-measurement/inspection');
  });

  it('create path constant', () => {
    expect(KIOSK_INSPECTION_DRAWING_CREATE_PATH).toBe('/kiosk/part-measurement/inspection/create');
  });

  it.each(['grinding', 'cutting'] as const)('passes %s through the visual create URL', (processGroup) => {
    const path = kioskInspectionDrawingCreatePathWithVisual('visual&1', processGroup);
    expect(path).toBe(`${KIOSK_INSPECTION_DRAWING_CREATE_PATH}?visualTemplateId=visual%261&processGroup=${processGroup}`);
    expect(parseInspectionDrawingProcessGroupFromSearch(new URL(path, 'https://test.invalid').search)).toBe(processGroup);
  });

  it('ignores missing and invalid process groups', () => {
    expect(parseInspectionDrawingProcessGroupFromSearch('?visualTemplateId=visual-1')).toBeNull();
    expect(parseInspectionDrawingProcessGroupFromSearch('?processGroup=')).toBeNull();
    expect(parseInspectionDrawingProcessGroupFromSearch('?processGroup=GRINDING')).toBeNull();
    expect(parseInspectionDrawingProcessGroupFromSearch('?processGroup=other')).toBeNull();
  });

  it('template edit path helper', () => {
    expect(kioskInspectionDrawingTemplateEditPath('abc')).toBe(
      '/kiosk/part-measurement/inspection/templates/abc/edit'
    );
  });

  it('template print path helper', () => {
    expect(kioskInspectionDrawingTemplatePrintPath('abc')).toBe(
      '/kiosk/part-measurement/inspection/templates/abc/print'
    );
  });

  it('template print path helper adds planned quantity when provided', () => {
    expect(kioskInspectionDrawingTemplatePrintPath('abc', { plannedQuantity: 3 })).toBe(
      '/kiosk/part-measurement/inspection/templates/abc/print?plannedQuantity=3'
    );
    expect(parseInspectionDrawingPrintPlannedQuantityFromSearch('?plannedQuantity=3')).toBe(3);
    expect(parseInspectionDrawingPrintPlannedQuantityFromSearch('?plannedQuantity=0')).toBeNull();
    expect(parseInspectionDrawingPrintPlannedQuantityFromSearch('?plannedQuantity=2001')).toBe(2000);
  });

  it('paper report print path helper', () => {
    expect(kioskInspectionDrawingPaperReportPrintPath('report-1')).toBe(
      '/kiosk/part-measurement/inspection/paper-reports/report-1/print'
    );
  });

  it('paper report print path helper adds safe returnTo when provided', () => {
    expect(
      kioskInspectionDrawingPaperReportPrintPath('report-1', {
        returnTo: '/kiosk/production-schedule/leader-order-board?q=abc#slot-1'
      })
    ).toBe(
      '/kiosk/part-measurement/inspection/paper-reports/report-1/print?returnTo=%2Fkiosk%2Fproduction-schedule%2Fleader-order-board%3Fq%3Dabc%23slot-1'
    );
  });

  it('normalizes and parses kiosk print returnTo safely', () => {
    expect(
      normalizeKioskInspectionDrawingPrintReturnTo('/kiosk/production-schedule/leader-order-board/')
    ).toBe('/kiosk/production-schedule/leader-order-board');
    expect(
      parseKioskInspectionDrawingPrintReturnToFromSearch(
        '?returnTo=%2Fkiosk%2Fproduction-schedule%2Fleader-order-board%3Fq%3Dabc%23slot-1'
      )
    ).toBe('/kiosk/production-schedule/leader-order-board?q=abc#slot-1');
  });

  it('accepts the self-inspection list as a print returnTo and labels the button per destination', () => {
    const listWithFilter = '/kiosk/part-measurement/self-inspection?q=abc';
    expect(normalizeKioskInspectionDrawingPrintReturnTo(listWithFilter)).toBe(listWithFilter);
    expect(kioskInspectionDrawingPaperReportPrintPath('report-1', { returnTo: listWithFilter })).toBe(
      '/kiosk/part-measurement/inspection/paper-reports/report-1/print?returnTo=%2Fkiosk%2Fpart-measurement%2Fself-inspection%3Fq%3Dabc'
    );
    expect(
      parseKioskInspectionDrawingPrintReturnToFromSearch('?returnTo=%2Fkiosk%2Fpart-measurement%2Fself-inspection%3Fq%3Dabc')
    ).toBe(listWithFilter);
    expect(kioskInspectionDrawingPrintReturnLabel(listWithFilter)).toBe('自主検査へ');
    expect(kioskInspectionDrawingPrintReturnLabel('/kiosk/production-schedule/leader-order-board')).toBe('順位ボードに戻る');
    expect(kioskInspectionDrawingPrintReturnLabel(null)).toBe('順位ボードに戻る');
    expect(normalizeKioskInspectionDrawingPrintReturnTo('/kiosk/part-measurement/self-inspection/start')).toBeNull();
  });

  it('rejects unsafe kiosk print returnTo values', () => {
    expect(normalizeKioskInspectionDrawingPrintReturnTo('https://evil.example')).toBeNull();
    expect(normalizeKioskInspectionDrawingPrintReturnTo('//evil.example/path')).toBeNull();
    expect(normalizeKioskInspectionDrawingPrintReturnTo('/kiosk/production-schedule')).toBeNull();
    expect(
      normalizeKioskInspectionDrawingPrintReturnTo(
        '/kiosk/production-schedule/leader-order-board/../../admin'
      )
    ).toBeNull();
    expect(parseKioskInspectionDrawingPrintReturnToFromSearch('?returnTo=https%3A%2F%2Fevil.example')).toBe(
      '/kiosk/production-schedule/leader-order-board'
    );
  });

  it('parses sourceTemplateId from query', () => {
    expect(
      parseInspectionDrawingSourceTemplateIdFromSearch(
        '?sourceTemplateId=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
      )
    ).toBe('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
    expect(parseInspectionDrawingSourceTemplateIdFromSearch('')).toBeNull();
  });

  it('create path with sourceTemplateId query', () => {
    expect(kioskInspectionDrawingCreatePathWithSource('src-uuid')).toBe(
      '/kiosk/part-measurement/inspection/create?sourceTemplateId=src-uuid'
    );
  });

  it('inspection paths are not part-measurement hub', () => {
    expect(isKioskInspectionDrawingPath('/kiosk/part-measurement/inspection')).toBe(true);
    expect(isKioskInspectionDrawingPath('/kiosk/part-measurement/inspection/create')).toBe(true);
    expect(isKioskInspectionDrawingPath('/kiosk/part-measurement/inspection/templates/x/edit')).toBe(true);
    expect(isKioskPartMeasurementHubPath('/kiosk/part-measurement/inspection/create')).toBe(false);
  });

  it('part-measurement hub excludes inspection prefix', () => {
    expect(isKioskPartMeasurementHubPath('/kiosk/part-measurement')).toBe(true);
    expect(isKioskPartMeasurementHubPath('/kiosk/part-measurement/')).toBe(true);
    expect(isKioskPartMeasurementHubPath('/kiosk/part-measurement/edit/x')).toBe(true);
    expect(isKioskPartMeasurementHubPath('/kiosk/part-measurement/inspection/edit/x')).toBe(false);
  });
});
