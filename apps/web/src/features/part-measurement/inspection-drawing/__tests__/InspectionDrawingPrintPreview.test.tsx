import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as zxingReader from '../../../barcode-scan/zxingVideoReader';
import {
  INSPECTION_DRAWING_PREVIEW_IMAGE_URL,
  INSPECTION_DRAWING_PREVIEW_PRINT_TEMPLATE
} from '../inspectionDrawingPreviewFixtures';
import {
  INSPECTION_DRAWING_PRINT_DRAWING_AREA_HEIGHT_MM,
  INSPECTION_DRAWING_PRINT_PREVIEW_DISCLAIMER,
  INSPECTION_DRAWING_PRINT_RECORD_TABLE_COLUMN_WIDTHS_MM,
  INSPECTION_DRAWING_PRINT_RECORD_ENTRIES_PER_PAGE,
  getInspectionDrawingPrintRecordTableWidthMm
} from '../inspectionDrawingPrintConstants';
import { InspectionDrawingPrintPreview } from '../InspectionDrawingPrintPreview';
import { buildInspectionDrawingPrintViewModel } from '../inspectionDrawingPrintViewModel';

function loadPreviewDrawingProbe() {
  const probe = document.querySelector('img[src^="data:image"]') as HTMLImageElement;
  Object.defineProperty(probe, 'naturalWidth', { configurable: true, value: 800 });
  Object.defineProperty(probe, 'naturalHeight', { configurable: true, value: 600 });
  fireEvent.load(probe);
  return probe;
}

afterEach(() => { vi.restoreAllMocks(); });

describe('InspectionDrawingPrintPreview', () => {
  const issuedAt = new Date('2026-06-14T08:51:00.000Z');
  const viewModel = buildInspectionDrawingPrintViewModel({
    template: INSPECTION_DRAWING_PREVIEW_PRINT_TEMPLATE,
    resourceName: 'R001（FJV50/80）',
    issuedAt
  });

  it('prints judgement choices and specifications alongside unchanged numeric boxes', async () => {
    const printTemplate = INSPECTION_DRAWING_PREVIEW_PRINT_TEMPLATE;
    const numeric = printTemplate.items[0];
    const template = {
      ...printTemplate,
      items: [
        { ...numeric, measurementLabel: '外径', measurementPoint: '外径' },
        {
          ...numeric, id: 'gauge', sortOrder: 1, displayMarker: '2',
          measurementLabel: '穴径', measurementPoint: '穴径', valueKind: 'judgement' as const,
          nominalValue: '20', lowerLimit: '19.95', upperLimit: '20.05'
        },
        {
          ...numeric, id: 'pipe', sortOrder: 2, displayMarker: '3',
          measurementLabel: 'ネジ穴深さ', measurementPoint: 'ネジ穴深さ 管用', valueKind: 'judgement' as const,
          nominalValue: null, lowerLimit: null, upperLimit: null
        }
      ]
    };
    const mixed = buildInspectionDrawingPrintViewModel({ template, resourceName: 'R001', issuedAt, plannedQuantity: 2 });
    render(<InspectionDrawingPrintPreview viewModel={mixed} imageUrl={INSPECTION_DRAWING_PREVIEW_IMAGE_URL} />);
    loadPreviewDrawingProbe();

    const table = within(await screen.findByTestId('inspection-print-record-table'));
    const gaugeRow = within(table.getByRole('row', { name: /穴径/ }));
    const pipeRow = within(table.getByRole('row', { name: /ネジ穴深さ/ }));
    expect(gaugeRow.getByText('基準 20')).toBeInTheDocument();
    expect(gaugeRow.getByText('-0.05〜+0.05')).toBeInTheDocument();
    expect(pipeRow.getAllByRole('cell')[2]).toHaveTextContent('管用');
    for (const row of [gaugeRow, pipeRow]) {
      const cells = row.getAllByRole('cell', { name: 'OK NG' });
      expect(cells).toHaveLength(2);
      for (const cell of cells) {
        expect(within(cell).getByText('OK')).toBeInTheDocument();
        expect(within(cell).getByText('NG')).toBeInTheDocument();
      }
      expect(row.queryByTestId('inspection-print-measurement-value-boxes')).not.toBeInTheDocument();
    }
    expect(table.getAllByTestId('inspection-print-measurement-value-boxes')).toHaveLength(2);
  });

  it('audit: reports a drawing decode error instead of staying in the loading state', () => {
    render(<InspectionDrawingPrintPreview viewModel={viewModel} imageUrl="blob:broken-drawing" />);
    const probe = document.querySelector('img[src="blob:broken-drawing"]');
    expect(probe).toBeInTheDocument();
    fireEvent.error(probe!);
    expect(screen.queryByRole('button', { name: '図面読込中…' })).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('shows a loading error instead of waiting forever when ZXing fails', async () => {
    vi.spyOn(zxingReader, 'loadZxingLibrary').mockRejectedValueOnce(new Error('offline'));
    render(<InspectionDrawingPrintPreview viewModel={viewModel} imageUrl={INSPECTION_DRAWING_PREVIEW_IMAGE_URL} />);
    loadPreviewDrawingProbe();
    expect(await screen.findByRole('alert')).toHaveTextContent('QRコード生成機能を読み込めません');
    expect(screen.getByRole('button', { name: '読み込みエラー' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '図面読込中…' })).not.toBeInTheDocument();
  });

  it('disables print until the drawing natural size is known', async () => {
    render(
      <InspectionDrawingPrintPreview
        viewModel={viewModel}
        imageUrl={INSPECTION_DRAWING_PREVIEW_IMAGE_URL}
        showToolbar
      />
    );

    const button = screen.getByRole('button', { name: '図面読込中…' });
    expect(button).toBeDisabled();

    loadPreviewDrawingProbe();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '印刷プレビュー' })).toBeEnabled();
    });
  });

  it('does not call window.print before the drawing is ready', async () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => undefined);

    render(
      <InspectionDrawingPrintPreview
        viewModel={viewModel}
        imageUrl={INSPECTION_DRAWING_PREVIEW_IMAGE_URL}
        showToolbar
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '図面読込中…' }));
    expect(printSpy).not.toHaveBeenCalled();

    loadPreviewDrawingProbe();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '印刷プレビュー' })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole('button', { name: '印刷プレビュー' }));
    expect(printSpy).toHaveBeenCalledTimes(1);
    printSpy.mockRestore();
  });

  it('omits sheet preview disclaimer and draft placeholder labels', async () => {
    render(
      <InspectionDrawingPrintPreview
        viewModel={viewModel}
        imageUrl={INSPECTION_DRAWING_PREVIEW_IMAGE_URL}
        showToolbar={false}
      />
    );

    loadPreviewDrawingProbe();

    await screen.findAllByTestId('inspection-print-sheet-header');

    expect(screen.queryByText(INSPECTION_DRAWING_PRINT_PREVIEW_DISCLAIMER)).toBeNull();
    expect(screen.queryByText(/QR予定/)).toBeNull();
    expect(screen.queryByText(/将来読取用/)).toBeNull();
    expect(screen.queryByText(/数値欄は仮配置/)).toBeNull();
    expect(screen.getAllByText('基準 10').length).toBeGreaterThan(0);
    expect(screen.getAllByText('-0.05〜+0.05').length).toBeGreaterThan(0);
  });

  it('keeps the preview disclaimer in the toolbar only', () => {
    render(
      <InspectionDrawingPrintPreview
        viewModel={viewModel}
        imageUrl={INSPECTION_DRAWING_PREVIEW_IMAGE_URL}
        showToolbar
      />
    );

    expect(screen.getByText(INSPECTION_DRAWING_PRINT_PREVIEW_DISCLAIMER)).toBeInTheDocument();
  });

  it('keeps the print toolbar without the disclaimer for an issued report', () => {
    const issuedViewModel = buildInspectionDrawingPrintViewModel({
      template: INSPECTION_DRAWING_PREVIEW_PRINT_TEMPLATE,
      resourceName: 'R001',
      issuedAt,
      paperReport: { reportId: 'issued-report-id', pages: [] }
    });
    render(
      <InspectionDrawingPrintPreview viewModel={issuedViewModel} imageUrl={INSPECTION_DRAWING_PREVIEW_IMAGE_URL} />
    );

    expect(screen.getByRole('button', { name: '図面読込中…' })).toBeInTheDocument();
    expect(screen.queryByText(INSPECTION_DRAWING_PRINT_PREVIEW_DISCLAIMER)).toBeNull();
  });

  it('renders optional return action in the toolbar', () => {
    const onReturn = vi.fn();

    render(
      <InspectionDrawingPrintPreview
        viewModel={viewModel}
        imageUrl={INSPECTION_DRAWING_PREVIEW_IMAGE_URL}
        showToolbar
        returnAction={{ label: '順位ボードに戻る', onClick: onReturn }}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '順位ボードに戻る' }));
    expect(onReturn).toHaveBeenCalledTimes(1);
  });

  it('omits optional return action when not provided', () => {
    render(
      <InspectionDrawingPrintPreview
        viewModel={viewModel}
        imageUrl={INSPECTION_DRAWING_PREVIEW_IMAGE_URL}
        showToolbar
      />
    );

    expect(screen.queryByRole('button', { name: '順位ボードに戻る' })).toBeNull();
  });

  it('uses a compact single header row on drawing and record pages', async () => {
    render(
      <InspectionDrawingPrintPreview
        viewModel={viewModel}
        imageUrl={INSPECTION_DRAWING_PREVIEW_IMAGE_URL}
        showToolbar={false}
      />
    );

    loadPreviewDrawingProbe();

    const headers = await screen.findAllByTestId('inspection-print-sheet-header');
    expect(headers).toHaveLength(2);
    expect(headers[0]).toHaveTextContent('検査図面 位置確認');
    expect(headers[1]).toHaveTextContent('検査値 記録欄');
    expect(headers[0]).toHaveTextContent('部品: DEMO-12345');
    expect(headers[0]).toHaveTextContent('資源: R001（FJV50/80）');
    expect(headers[0]).toHaveTextContent('帳票ID:');
    expect(screen.queryByText('帳票単位:')).toBeNull();
  });

  it('keeps P1 free of OCR fiducials and prints page-specific QR on record pages', async () => {
    render(
      <InspectionDrawingPrintPreview
        viewModel={viewModel}
        imageUrl={INSPECTION_DRAWING_PREVIEW_IMAGE_URL}
        showToolbar={false}
      />
    );

    loadPreviewDrawingProbe();

    await screen.findAllByTestId('inspection-print-sheet-header');

    const drawingArea = screen.getByTestId('inspection-print-drawing-area');
    expect(drawingArea.className).not.toContain('border-slate-900');
    expect(drawingArea).toHaveStyle({
      height: `${INSPECTION_DRAWING_PRINT_DRAWING_AREA_HEIGHT_MM}mm`
    });
    expect(screen.getAllByTestId('inspection-print-sheet-fiducial')).toHaveLength(
      viewModel.recordPages.length * 4
    );

    expect(screen.getByTestId('inspection-print-record-qr')).toHaveClass(
      'absolute',
      'right-[8mm]',
      'top-[2.4mm]'
    );
    const qrCodes = screen.getAllByTestId('inspection-print-record-qr-code');
    expect(qrCodes).toHaveLength(viewModel.recordPages.length);
    expect(qrCodes[0]).toHaveClass('h-[22mm]', 'w-[22mm]');

    const payload = JSON.parse(qrCodes[0]?.getAttribute('data-qr-payload') ?? '{}') as Record<
      string,
      unknown
    >;
    expect(payload).toMatchObject({
      type: 'inspection-drawing-record-page',
      schemaVersion: 1,
      reportId: viewModel.metadata.previewIdentifier,
      templateId: viewModel.metadata.templateId,
      fhincd: 'DEMO-12345',
      resourceCd: 'R001',
      templateVersion: 3,
      pageNumber: 2,
      totalPages: 2,
      entryIndexFrom: 1,
      entryIndexTo: 5,
      markerNoFrom: 1,
      markerNoTo: 3
    });
    expect(screen.getByTestId('inspection-print-record-controls').className).toContain('w-[72mm]');
  });

  it('renders OCR-friendly split measurement boxes at form scale', async () => {
    render(
      <InspectionDrawingPrintPreview
        viewModel={viewModel}
        imageUrl={INSPECTION_DRAWING_PREVIEW_IMAGE_URL}
        showToolbar={false}
      />
    );

    loadPreviewDrawingProbe();

    const table = await screen.findByTestId('inspection-print-record-table');
    expect(table).toHaveStyle({
      width: `${getInspectionDrawingPrintRecordTableWidthMm(INSPECTION_DRAWING_PRINT_RECORD_ENTRIES_PER_PAGE)}mm`
    });
    expect(table.querySelectorAll('col')).toHaveLength(3 + INSPECTION_DRAWING_PRINT_RECORD_ENTRIES_PER_PAGE);
    expect(table.querySelectorAll('col')[1]).toHaveStyle({
      width: `${INSPECTION_DRAWING_PRINT_RECORD_TABLE_COLUMN_WIDTHS_MM.measurementPoint}mm`
    });
    expect(table.querySelectorAll('col')[2]).toHaveStyle({
      width: `${INSPECTION_DRAWING_PRINT_RECORD_TABLE_COLUMN_WIDTHS_MM.specification}mm`
    });
    table.querySelectorAll('col').forEach((col, index) => {
      if (index >= 3) {
        expect(col).toHaveStyle({
          width: `${INSPECTION_DRAWING_PRINT_RECORD_TABLE_COLUMN_WIDTHS_MM.measurementValue}mm`
        });
      }
    });
    expect(screen.getAllByTestId('inspection-print-measurement-value-boxes')).toHaveLength(
      viewModel.points.length * INSPECTION_DRAWING_PRINT_RECORD_ENTRIES_PER_PAGE
    );
    expect(screen.getAllByTestId('inspection-print-measurement-value-boxes')[0]).toHaveClass(
      'h-[8.9mm]'
    );
    expect(screen.getByText('測定値（符号 / 整数4桁 / 小数3桁）')).toBeInTheDocument();
    expect(screen.getByText('1件目')).toBeInTheDocument();
    expect(screen.getByText('5件目')).toBeInTheDocument();
    expect(screen.queryByText('判定')).toBeNull();
    expect(screen.queryByText('確認')).toBeNull();
    expect(screen.queryByText('備考')).toBeNull();
  });

  it('renders print-only drawing markers at the reduced report size', async () => {
    render(
      <InspectionDrawingPrintPreview
        viewModel={viewModel}
        imageUrl={INSPECTION_DRAWING_PREVIEW_IMAGE_URL}
        showToolbar={false}
      />
    );

    loadPreviewDrawingProbe();

    const marker = (await screen.findAllByText('1')).find((element) =>
      element.classList.contains('absolute')
    );
    expect(marker).toBeDefined();
    expect(marker).toHaveClass('h-[4.5mm]', 'min-w-[4.5mm]', 'text-[6pt]');
  });

  it.each([
    { limit: '-12345.1234', decimalPlaces: 3, integer: 5, fraction: 4 },
    { limit: '999999999999.123456', decimalPlaces: 3, integer: 12, fraction: 6 },
    { limit: '0.00001', decimalPlaces: 6, integer: 4, fraction: 5 },
    { limit: '10.1', decimalPlaces: 6, integer: 4, fraction: 3 }
  ])('fits $limit into the existing columns with a box for each digit', async ({ limit, decimalPlaces, integer, fraction }) => {
    const template = INSPECTION_DRAWING_PREVIEW_PRINT_TEMPLATE;
    const preciseViewModel = buildInspectionDrawingPrintViewModel({
      template: {
        ...template,
        items: template.items.map((item, index) =>
          index === 0 ? { ...item, nominalValue: null, lowerLimit: limit, upperLimit: limit, decimalPlaces } : item
        )
      },
      resourceName: 'R001',
      issuedAt
    });
    render(
      <InspectionDrawingPrintPreview viewModel={preciseViewModel} imageUrl={INSPECTION_DRAWING_PREVIEW_IMAGE_URL} />
    );
    loadPreviewDrawingProbe();

    expect(await screen.findByText(`測定値（符号 / 整数${integer}桁 / 小数${fraction}桁）`)).toBeInTheDocument();
    expect(screen.getByText(`${limit}〜${limit}`)).toBeInTheDocument();
    expect(screen.getByTestId('inspection-print-record-table')).toHaveStyle({ width: '287mm' });
    const [boxes] = screen.getAllByTestId('inspection-print-measurement-value-boxes');
    expect(boxes.children).toHaveLength(integer + fraction + 2);
    expect(boxes.children[integer + 1]).toHaveTextContent('.');
  });

  it('wraps a long supplement within the existing measurement-point row', async () => {
    const supplement = 'M6 / 背面 / 左側の基準面から三番目の穴を測定する';
    const template = INSPECTION_DRAWING_PREVIEW_PRINT_TEMPLATE;
    const supplementedViewModel = buildInspectionDrawingPrintViewModel({
      template: {
        ...template,
        items: [{ ...template.items[0], measurementLabel: '穴径', measurementPoint: '穴径 M6 背面 左側の基準面から三番目の穴を測定する' }]
      },
      resourceName: 'R001',
      issuedAt
    });
    render(
      <InspectionDrawingPrintPreview viewModel={supplementedViewModel} imageUrl={INSPECTION_DRAWING_PREVIEW_IMAGE_URL} />
    );
    loadPreviewDrawingProbe();

    const line = await screen.findByText(`/ ${supplement}`);
    expect(line).toHaveClass('break-all');
    expect(line).not.toHaveClass('overflow-hidden');
    expect(line).not.toHaveClass('whitespace-nowrap');
    expect(parseFloat(line.style.fontSize)).toBeLessThan(9.8);
    expect(line.closest('tr')).toHaveClass('h-[11.5mm]');
  });
});
