import { act, screen } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ProcedureManualPrintPayload } from '@raspi-system/shared-types';

const payload: ProcedureManualPrintPayload = {
  title: '控えの要領書', revisionLabel: '第2版', pageLabel: '1 / 1',
  informationLabel: '控えの注意書き', outputLabel: '社員番号 001',
  pageUrl: '/page.png', crop: null, overlays: [], assets: {},
};
const printWindow = window as Window & { renderProcedureManualPrint: (print: ProcedureManualPrintPayload) => void };

describe('procedure manual print entry point', () => {
  const root = document.createElement('div');
  beforeAll(async () => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    });
    root.id = 'root';
    document.body.append(root);
    await import('./assembly-procedure-print-main');
  });

  afterAll(() => {
    root.remove();
    vi.unstubAllGlobals();
  });

  it('keeps the existing bands when frame is omitted', () => {
    act(() => printWindow.renderProcedureManualPrint(payload));
    expect(screen.getByText('控えの要領書')).toBeInTheDocument();
    expect(screen.getByText('控えの注意書き')).toBeInTheDocument();
    expect(screen.getByText('社員番号 001')).toBeInTheDocument();
    expect(screen.queryByText('作業要領書')).toBeNull();
    expect(screen.getByTestId('assembly-procedure-full-page-view')).toBeInTheDocument();
  });

  it('renders the frame attributes, page and footer when supplied', () => {
    const asOfNotice = '2026年12月7日 時点。最新版はキオスクで確認してください。';
    act(() => printWindow.renderProcedureManualPrint({
      ...payload, frame: { attributes: [{ label: '品番', value: 'P-123' }], asOfNotice },
    }));
    expect(screen.getByText('作業要領書')).toBeInTheDocument();
    expect(screen.getByText('品番').tagName).toBe('DT');
    expect(screen.getByText('P-123').closest('dd')).toBeInTheDocument();
    expect(screen.getByText('THKインテックス株式会社')).toBeInTheDocument();
    expect(screen.getByText('審査：加工担当部署 係長')).toBeInTheDocument();
    expect(screen.getByText('承認：加工担当部署 部署長')).toBeInTheDocument();
    expect(screen.getByText(asOfNotice)).toBeInTheDocument();
    expect(screen.getByText('第2版')).toBeInTheDocument();
    expect(screen.getByText('1 / 1')).toBeInTheDocument();
    expect(screen.queryByText('控えの注意書き')).toBeNull();
    expect(screen.getByTestId('assembly-procedure-full-page-view')).toBeInTheDocument();
  });
});
