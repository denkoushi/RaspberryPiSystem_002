import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { AssemblyProcedureDocumentEditorInspector, percentToRatio, ratioToPercent } from './AssemblyProcedureDocumentEditorInspector';

import type { AssemblyProcedureOverlayElement } from '@raspi-system/shared-types';

const base = {
  id: 'overlay-1',
  pageIndex: 0,
  bbox: { xRatio: 0.1, yRatio: 0.2, widthRatio: 0.3, heightRatio: 0.2 },
  zIndex: 0,
  opacity: 1
} as const;

function commonProps(onUpdate: (element: AssemblyProcedureOverlayElement) => void) {
  return {
    onUpdate,
    onDelete: vi.fn(),
    onBringForward: vi.fn(),
    onSendBackward: vi.fn(),
    onBringToFront: vi.fn(),
    onSendToBack: vi.fn(),
    onReplaceImage: vi.fn(),
    onRefetchTextCandidates: vi.fn(),
    busy: false
  };
}

describe('percentage conversion', () => {
  it.each([0, 0.001, 0.005, 0.025, 0.413, 1])('round-trips ratio %s at display precision', (ratio) => {
    expect(percentToRatio(ratioToPercent(ratio))).toBeCloseTo(ratio, 10);
  });

  it.each([0, 0.1, 0.5, 2.5, 41.3, 100])('round-trips percent %s', (percent) => {
    expect(ratioToPercent(percentToRatio(percent))).toBe(percent);
  });

  it('rounds dragged ratios to one decimal place in percent', () => {
    expect(ratioToPercent(0.4123728)).toBe(41.2);
    expect(ratioToPercent(0.4128728)).toBe(41.3);
  });
});

describe('AssemblyProcedureDocumentEditorInspector', () => {
  it('displays all ratio fields as percentages rounded to one decimal place', () => {
    const fractionalBase = {
      ...base,
      bbox: { xRatio: 0.4123728, yRatio: 0.2138728, widthRatio: 0.3143728, heightRatio: 0.2158728 },
      opacity: 0.8163728
    };
    const { rerender } = render(
      <AssemblyProcedureDocumentEditorInspector
        {...commonProps(vi.fn())}
        element={{ ...fractionalBase, kind: 'TEXT', text: '手順', style: { fontSizeRatio: 0.0253728 } }}
      />
    );

    for (const [label, value, min, max] of [
      ['左 (%)', 41.2, 0, 100],
      ['上 (%)', 21.4, 0, 100],
      ['幅 (%)', 31.4, 0, 100],
      ['高さ (%)', 21.6, 0, 100],
      ['文字サイズ比率 (%)', 2.5, 0.5, 20],
      ['不透明度 (%)', 81.6, 0, 100]
    ] as const) {
      const input = screen.getByLabelText(label);
      expect(input).toHaveValue(value);
      expect(input).toHaveAttribute('min', String(min));
      expect(input).toHaveAttribute('max', String(max));
      expect(input).toHaveAttribute('step', '0.5');
    }

    rerender(
      <AssemblyProcedureDocumentEditorInspector
        {...commonProps(vi.fn())}
        element={{
          ...fractionalBase,
          kind: 'SHAPE',
          shape: 'ARROW',
          strokeWidthRatio: 0.0088728,
          start: { xRatio: 0.1123728, yRatio: 0.2138728 },
          end: { xRatio: 0.7143728, yRatio: 0.8158728 }
        }}
      />
    );

    for (const [label, value, min, max, step] of [
      ['線幅比率 (%)', 0.9, 0.1, 20, '0.5'],
      ['始点 X (%)', 11.2, 0, 100, '0.5'],
      ['始点 Y (%)', 21.4, 0, 100, '0.5'],
      ['終点 X (%)', 71.4, 0, 100, '0.5'],
      ['終点 Y (%)', 81.6, 0, 100, '0.5']
    ] as const) {
      const input = screen.getByLabelText(label);
      expect(input).toHaveValue(value);
      expect(input).toHaveAttribute('min', String(min));
      expect(input).toHaveAttribute('max', String(max));
      expect(input).toHaveAttribute('step', step);
    }
  });

  it('keeps the stored value while a field is cleared and clamps out-of-range percentages', () => {
    const onUpdate = vi.fn();
    render(
      <AssemblyProcedureDocumentEditorInspector
        {...commonProps(onUpdate)}
        element={{ ...base, kind: 'TEXT', text: '手順', style: { fontSizeRatio: 0.03 }, opacity: 0.8 }}
      />
    );
    fireEvent.change(screen.getByLabelText('不透明度 (%)'), { target: { value: '' } });
    expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ opacity: 0.8 }));
    fireEvent.change(screen.getByLabelText('不透明度 (%)'), { target: { value: '150' } });
    expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ opacity: 1 }));
    fireEvent.change(screen.getByLabelText('文字サイズ比率 (%)'), { target: { value: '0' } });
    expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ style: { fontSizeRatio: 0.005 } }));
  });

  it('converts percentage edits to stored ratios and preserves endpoint clamping', () => {
    const onUpdate = vi.fn();
    render(
      <AssemblyProcedureDocumentEditorInspector
        {...commonProps(onUpdate)}
        element={{
          ...base,
          kind: 'SHAPE',
          shape: 'LINE',
          start: { xRatio: 0.1, yRatio: 0.2 },
          end: { xRatio: 0.4, yRatio: 0.4 }
        }}
      />
    );

    for (const [label, key] of [
      ['左 (%)', 'xRatio'],
      ['上 (%)', 'yRatio'],
      ['幅 (%)', 'widthRatio'],
      ['高さ (%)', 'heightRatio']
    ] as const) {
      fireEvent.change(screen.getByLabelText(label), { target: { value: '25.5' } });
      expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({
        bbox: { ...base.bbox, [key]: 0.255 }
      }));
    }
    fireEvent.change(screen.getByLabelText('不透明度 (%)'), { target: { value: '75.5' } });
    expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ opacity: 0.755 }));
    fireEvent.change(screen.getByLabelText('始点 Y (%)'), { target: { value: '-10' } });
    expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ start: { xRatio: 0.1, yRatio: 0 } }));
    fireEvent.change(screen.getByLabelText('終点 X (%)'), { target: { value: '120' } });
    expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ end: { xRatio: 1, yRatio: 0.4 } }));
    fireEvent.change(screen.getByLabelText('終点 Y (%)'), { target: { value: '65.5' } });
    expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ end: { xRatio: 0.4, yRatio: 0.655 } }));
  });

  it('updates text style and mask controls through the element callback', () => {
    const onUpdate = vi.fn();
    render(
      <AssemblyProcedureDocumentEditorInspector
        {...commonProps(onUpdate)}
        element={{
          ...base,
          kind: 'TEXT',
          text: '手順',
          style: { fontSizeRatio: 0.025, color: '#0f172a', fontWeight: 'normal', align: 'start' },
          mask: { enabled: true, color: '#ffffff' }
        }}
      />
    );

    fireEvent.change(screen.getByLabelText('文字サイズ比率 (%)'), { target: { value: '4' } });
    expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ style: expect.objectContaining({ fontSizeRatio: 0.04 }) }));
    fireEvent.change(screen.getByLabelText('文字色'), { target: { value: '#ff0000' } });
    expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ style: expect.objectContaining({ color: '#ff0000' }) }));
    fireEvent.change(screen.getByLabelText('太さ'), { target: { value: 'bold' } });
    expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ style: expect.objectContaining({ fontWeight: 'bold' }) }));
    fireEvent.change(screen.getByLabelText('揃え'), { target: { value: 'center' } });
    expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ style: expect.objectContaining({ align: 'center' }) }));
    fireEvent.change(screen.getByLabelText('マスク色'), { target: { value: '#eeeeee' } });
    expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ mask: { enabled: true, color: '#eeeeee' } }));
  });

  describe.each(['LINE', 'ARROW'] as const)('%s direction presets', (shape) => {
    it.each([
      ['左上へ', '↖', 0.625, 0.5, 0.125, 0.25],
      ['上へ', '↑', 0.375, 0.5, 0.375, 0.25],
      ['右上へ', '↗', 0.125, 0.5, 0.625, 0.25],
      ['左へ', '←', 0.625, 0.375, 0.125, 0.375],
      ['右へ', '→', 0.125, 0.375, 0.625, 0.375],
      ['左下へ', '↙', 0.625, 0.25, 0.125, 0.5],
      ['下へ', '↓', 0.375, 0.25, 0.375, 0.5],
      ['右下へ', '↘', 0.125, 0.25, 0.625, 0.5]
    ] as const)('updates endpoints via onUpdate for %s while preserving the bbox', (label, symbol, startX, startY, endX, endY) => {
      const onUpdate = vi.fn();
      const element: AssemblyProcedureOverlayElement = {
        ...base,
        bbox: { xRatio: 0.125, yRatio: 0.25, widthRatio: 0.5, heightRatio: 0.25 },
        kind: 'SHAPE',
        shape,
        start: { xRatio: 0.2, yRatio: 0.3 },
        end: { xRatio: 0.3, yRatio: 0.4 }
      };
      render(<AssemblyProcedureDocumentEditorInspector {...commonProps(onUpdate)} element={element} />);
      const button = screen.getByRole('button', { name: label });
      expect(button).toHaveTextContent(symbol);
      expect(button).toHaveClass('min-h-11', 'min-w-11');
      const grid = button.parentElement!;
      expect(grid).toHaveClass('grid-cols-3');
      expect(grid.children).toHaveLength(9);
      expect(grid.children[4]).toBeEmptyDOMElement();
      fireEvent.click(button);
      expect(onUpdate).toHaveBeenCalledExactlyOnceWith({
        ...element,
        start: { xRatio: startX, yRatio: startY },
        end: { xRatio: endX, yRatio: endY }
      });
      expect(onUpdate.mock.calls[0][0].bbox).toBe(element.bbox);
    });

    it('disables all direction presets when read-only', () => {
      const onUpdate = vi.fn();
      render(<AssemblyProcedureDocumentEditorInspector {...commonProps(onUpdate)} readOnly
        element={{ ...base, kind: 'SHAPE', shape }} />);
      const group = screen.getByRole('group', { name: '向き' });
      const buttons = group.querySelectorAll('button');
      expect(buttons).toHaveLength(8);
      for (const button of buttons) {
        expect(button).toBeDisabled();
        fireEvent.click(button);
      }
      expect(onUpdate).not.toHaveBeenCalled();
    });
  });

  it.each([
    { ...base, kind: 'TEXT', text: '手順' },
    { ...base, kind: 'IMAGE', assetId: 'asset-1' },
    { ...base, kind: 'SHAPE', shape: 'RECTANGLE' },
    { ...base, kind: 'SHAPE', shape: 'ELLIPSE' }
  ] as const)('hides direction presets for $kind $shape', (element) => {
    render(<AssemblyProcedureDocumentEditorInspector {...commonProps(vi.fn())} element={element} />);
    expect(screen.queryByRole('group', { name: '向き' })).not.toBeInTheDocument();
  });

  describe.each(['LINE', 'ARROW'] as const)('%s direction reversal', (shape) => {
    it.each([
      { start: { xRatio: 0.7, yRatio: 0.6 }, end: { xRatio: 0.3, yRatio: 0.2 } },
      { start: undefined, end: undefined },
      { start: { xRatio: 0.7, yRatio: 0.6 }, end: undefined },
      { start: undefined, end: { xRatio: 0.3, yRatio: 0.2 } }
    ])('swaps stored endpoints or bbox defaults for %o', (points) => {
      const onUpdate = vi.fn();
      const element: AssemblyProcedureOverlayElement = { ...base, kind: 'SHAPE', shape, ...points };
      render(<AssemblyProcedureDocumentEditorInspector {...commonProps(onUpdate)} element={element} />);
      const button = screen.getByRole('button', { name: '向きを反転' });
      expect(button).toHaveClass('min-h-11');
      fireEvent.click(button);
      expect(onUpdate).toHaveBeenCalledExactlyOnceWith({
        ...element,
        start: points.end ?? { xRatio: 0.4, yRatio: 0.4 },
        end: points.start ?? { xRatio: 0.1, yRatio: 0.2 }
      });
    });
  });

  it('calls all four z-order controls in a two-column grid', () => {
    const props = commonProps(vi.fn());
    render(<AssemblyProcedureDocumentEditorInspector {...props} element={{ ...base, kind: 'TEXT', text: '手順' }} />);
    for (const [label, callback] of [
      ['最前面へ', props.onBringToFront], ['前面へ', props.onBringForward],
      ['背面へ', props.onSendBackward], ['最背面へ', props.onSendToBack]
    ] as const) {
      const button = screen.getByRole('button', { name: label });
      expect(button).toHaveClass('min-h-11');
      expect(button.parentElement).toHaveClass('grid-cols-2');
      fireEvent.click(button);
      expect(callback).toHaveBeenCalledExactlyOnceWith(base.id);
    }
    expect(screen.queryByRole('button', { name: '向きを反転' })).not.toBeInTheDocument();
  });

  it('offers explicit OCR candidate re-fetch for selected text and disables it while busy', () => {
    const onRefetchTextCandidates = vi.fn();
    const { rerender } = render(
      <AssemblyProcedureDocumentEditorInspector
        {...commonProps(vi.fn())}
        onRefetchTextCandidates={onRefetchTextCandidates}
        element={{ ...base, kind: 'TEXT', text: '既存文章' }}
      />
    );

    const refetchButton = screen.getByRole('button', { name: 'この範囲で候補を再取得' });
    expect(refetchButton).toBeEnabled();
    fireEvent.click(refetchButton);
    expect(onRefetchTextCandidates).toHaveBeenCalledTimes(1);

    rerender(
      <AssemblyProcedureDocumentEditorInspector
        {...commonProps(vi.fn())}
        onRefetchTextCandidates={onRefetchTextCandidates}
        busy
        element={{ ...base, kind: 'TEXT', text: '既存文章' }}
      />
    );
    expect(screen.getByRole('button', { name: 'この範囲で候補を再取得' })).toBeDisabled();
  });

  it('updates image fit and offers material replacement without asset or file inputs', () => {
    const onUpdate = vi.fn();
    const onReplaceImage = vi.fn();
    const { container } = render(
      <AssemblyProcedureDocumentEditorInspector
        {...commonProps(onUpdate)}
        onReplaceImage={onReplaceImage}
        element={{ ...base, kind: 'IMAGE', assetId: 'asset-1', objectFit: 'contain' }}
      />
    );

    fireEvent.change(screen.getByLabelText('画像の収まり'), { target: { value: 'cover' } });
    expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ objectFit: 'cover' }));
    const button = screen.getByRole('button', { name: '素材から差し替え' });
    expect(button).toHaveAttribute('data-kiosk-sop-target', 'assembly-document-editor-image-asset');
    expect(button).toHaveClass('min-h-11');
    expect(screen.queryByDisplayValue('asset-1')).not.toBeInTheDocument();
    expect(container.querySelector('input[type="file"]')).toBeNull();
    fireEvent.click(button);
    expect(onReplaceImage).toHaveBeenCalledOnce();
  });

  it('shows both rotation controls for photos and hides them for a patch or text', () => {
    const onRotateImage = vi.fn();
    const props = { ...commonProps(vi.fn()), onRotateImage };
    const { rerender } = render(<AssemblyProcedureDocumentEditorInspector {...props} element={{ ...base, kind: 'IMAGE', assetId: 'photo' }} />);
    const left = screen.getByRole('button', { name: '左に回す' });
    const right = screen.getByRole('button', { name: '右に回す' });
    expect(left.parentElement).toBe(right.parentElement);
    expect(left).toHaveClass('min-h-11');
    expect(right).toHaveClass('min-h-11');
    expect(left).toHaveAttribute('title', '左に回す');
    expect(right).toHaveAttribute('title', '右に回す');
    expect(left.textContent).toBe('');
    expect(right.textContent).toBe('');
    fireEvent.click(left);
    fireEvent.click(right);
    expect(onRotateImage.mock.calls).toEqual([['left'], ['right']]);
    rerender(<AssemblyProcedureDocumentEditorInspector {...props} element={{ ...base, id: 'text-erase-patch', kind: 'IMAGE', assetId: 'patch' }} />);
    expect(screen.queryByRole('button', { name: /に回す/ })).not.toBeInTheDocument();
    rerender(<AssemblyProcedureDocumentEditorInspector {...props} element={{ ...base, kind: 'TEXT', text: '手順' }} />);
    expect(screen.queryByRole('button', { name: /に回す/ })).not.toBeInTheDocument();
  });

  it.each([{ busy: true }, { readOnly: true }])('disables both rotation controls with %o', state => {
    render(<AssemblyProcedureDocumentEditorInspector {...commonProps(vi.fn())} {...state} element={{ ...base, kind: 'IMAGE', assetId: 'photo' }} />);
    expect(screen.getByRole('button', { name: '左に回す' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '右に回す' })).toBeDisabled();
  });

  it('keeps only rotation available among the image actions while a rotation is running', () => {
    const onRotateImage = vi.fn();
    render(<AssemblyProcedureDocumentEditorInspector {...commonProps(vi.fn())} busy canQueueRotation onRotateImage={onRotateImage}
      element={{ ...base, kind: 'IMAGE', assetId: 'photo' }} />);
    expect(screen.getByRole('button', { name: '素材から差し替え' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '左に回す' }));
    fireEvent.click(screen.getByRole('button', { name: '右に回す' }));
    expect(onRotateImage.mock.calls).toEqual([['left'], ['right']]);
  });

  it.each([{ busy: true }, { readOnly: true }])('disables image replacement with %o', (state) => {
    const onReplaceImage = vi.fn();
    render(<AssemblyProcedureDocumentEditorInspector {...commonProps(vi.fn())} {...state}
      onReplaceImage={onReplaceImage} element={{ ...base, kind: 'IMAGE', assetId: 'asset-1' }} />);
    const button = screen.getByRole('button', { name: '素材から差し替え' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onReplaceImage).not.toHaveBeenCalled();
  });

  it('creates line endpoints on shape conversion and edits stroke fields', () => {
    const onUpdate = vi.fn();
    const { rerender } = render(
      <AssemblyProcedureDocumentEditorInspector
        {...commonProps(onUpdate)}
        element={{
          ...base,
          kind: 'SHAPE',
          shape: 'RECTANGLE',
          strokeColor: '#dc2626',
          fillColor: 'transparent',
          strokeWidthRatio: 0.008
        }}
      />
    );

    fireEvent.change(screen.getAllByRole('combobox')[0]!, { target: { value: 'ARROW' } });
    expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({
      shape: 'ARROW',
      start: { xRatio: 0.1, yRatio: 0.2 },
      end: { xRatio: 0.4, yRatio: 0.4 }
    }));
    fireEvent.change(screen.getByLabelText('線色'), { target: { value: '#00ff00' } });
    expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ strokeColor: '#00ff00' }));
    fireEvent.change(screen.getByLabelText('線幅比率 (%)'), { target: { value: '2' } });
    expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ strokeWidthRatio: 0.02 }));
    rerender(
      <AssemblyProcedureDocumentEditorInspector
        {...commonProps(onUpdate)}
        element={{
          ...base,
          kind: 'SHAPE',
          shape: 'ARROW',
          strokeColor: '#00ff00',
          fillColor: 'transparent',
          strokeWidthRatio: 0.02,
          start: { xRatio: 0.1, yRatio: 0.2 },
          end: { xRatio: 0.4, yRatio: 0.4 }
        }}
      />
    );
    const startX = screen.getByLabelText('始点 X (%)');
    expect(startX).not.toBeNull();
    fireEvent.change(startX!, { target: { value: '25' } });
    expect(onUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ start: { xRatio: 0.25, yRatio: 0.2 } }));
  });

  it('disables inspector mutations when the editable document is read-only', () => {
    render(
      <AssemblyProcedureDocumentEditorInspector
        {...commonProps(vi.fn())}
        readOnly
        element={{ ...base, kind: 'TEXT', text: '閲覧のみ' }}
      />
    );

    expect(screen.getByRole('textbox')).toBeDisabled();
    expect(screen.getByRole('button', { name: '削除' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '前面へ' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '最前面へ' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '背面へ' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '最背面へ' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'この範囲で候補を再取得' })).toBeDisabled();
  });

  it('disables direction reversal when read-only', () => {
    const onUpdate = vi.fn();
    render(<AssemblyProcedureDocumentEditorInspector {...commonProps(onUpdate)} readOnly
      element={{ ...base, kind: 'SHAPE', shape: 'ARROW' }} />);
    const button = screen.getByRole('button', { name: '向きを反転' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onUpdate).not.toHaveBeenCalled();
  });
});

describe('photo transcript inspector', () => {
  const photo = { ...base, kind: 'IMAGE' as const, assetId: 'photo' };
  const saved = { assetId: 'photo', kind: 'list' as const, rows: [['確定した文字']], sel: [0], choices: [] };

  it('keeps OCR in the grid until the edited table is confirmed through the existing update', async () => {
    const onUpdate = vi.fn();
    const readPhotoText = vi.fn().mockResolvedValue([
      { text: '品番  シリアル番号', confidence: 1, bounds: null, pageIndex: 0, source: 'coordinate-ocr' },
      { text: '誤読', confidence: 1, bounds: { ...base.bbox, heightRatio: 0.02 }, pageIndex: 0, source: 'coordinate-ocr' },
      { text: '12345', confidence: 1, bounds: { ...base.bbox, xRatio: 0.55, heightRatio: 0.02 }, pageIndex: 0, source: 'coordinate-ocr' }
    ]);
    render(<AssemblyProcedureDocumentEditorInspector {...commonProps(onUpdate)} element={photo} readPhotoText={readPhotoText} />);
    fireEvent.click(screen.getByRole('button', { name: '読み取る' }));
    expect(readPhotoText).toHaveBeenCalledExactlyOnceWith(photo);
    expect(await screen.findByDisplayValue('誤読')).toBeVisible();
    expect(screen.getByRole('textbox', { name: '2行2列' })).toHaveValue('12345');
    expect(onUpdate).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('textbox', { name: '2行1列' }), { target: { value: 'A7000' } });
    fireEvent.click(screen.getByRole('button', { name: '2行目を選択中にする' }));
    fireEvent.click(screen.getByRole('button', { name: '確定' }));
    expect(onUpdate).toHaveBeenCalledExactlyOnceWith({ ...photo, transcript: {
      assetId: 'photo', kind: 'table', rows: [['品番', 'シリアル番号'], ['A7000', '12345']], sel: [1], choices: []
    } });
  });

  it('disables confirmation for a saved transcript and clears it through the same update', () => {
    const onUpdate = vi.fn();
    render(<AssemblyProcedureDocumentEditorInspector {...commonProps(onUpdate)} element={{ ...photo, transcript: saved }} />);
    expect(screen.getByRole('button', { name: '一覧' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '確定済み' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '消す', exact: true }));
    expect(onUpdate).toHaveBeenCalledWith({ ...photo, transcript: null });
  });

  it('shows a stale grid after replacing the asset and confirms it for the new photo', () => {
    const onUpdate = vi.fn();
    const props = commonProps(onUpdate);
    const { rerender } = render(<AssemblyProcedureDocumentEditorInspector {...props} element={{ ...photo, transcript: saved }} />);
    const replacement = { ...photo, assetId: 'rotated', transcript: saved };
    rerender(<AssemblyProcedureDocumentEditorInspector {...props} element={replacement} />);
    expect(screen.getByDisplayValue('確定した文字').closest('[data-stale]')).toHaveAttribute('data-stale', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'この写真で確定' }));
    expect(onUpdate).toHaveBeenCalledWith({ ...replacement, transcript: { ...saved, assetId: 'rotated' } });
  });

  it('edits list choices and shifts their target after a row is removed', () => {
    const onUpdate = vi.fn();
    render(<AssemblyProcedureDocumentEditorInspector {...commonProps(onUpdate)} element={{ ...photo, transcript: saved }} />);
    fireEvent.click(screen.getByRole('button', { name: '＋ 行' }));
    fireEvent.change(screen.getByLabelText('2行1列'), { target: { value: '7000' } });
    fireEvent.click(screen.getByRole('button', { name: '＋ 選択肢' }));
    fireEvent.click(screen.getByRole('button', { name: '選択肢1の色を変える' }));
    fireEvent.change(screen.getByLabelText('選択肢1の名前'), { target: { value: '7000シリーズ' } });
    fireEvent.change(screen.getByLabelText('選択肢1の行'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: '1行目を消す' }));
    fireEvent.click(screen.getByRole('button', { name: '確定' }));
    expect(onUpdate).toHaveBeenCalledWith({ ...photo, transcript: {
      assetId: 'photo', kind: 'list', rows: [['7000']], sel: [], choices: [{ label: '7000シリーズ', color: '#ffd400', row: 0 }]
    } });
  });
});

it('can correct a draft target, then edits or clears the photo badge in place', () => {
  const onUpdate = vi.fn();
  const chooseTarget = vi.fn();
  const image = { ...base, kind: 'IMAGE' as const, assetId: 'asset' };
  const badges = [
    { id: 'grind', name: '研削', color: '#fb8500' as const, enabled: true,
      fields: [{ id: 'depth', name: '切込み', unit: 'mm', retired: false, definitionVersion: 1 }] },
    { id: 'disabled', name: '無効', color: '#8ecae6' as const, enabled: false, fields: [] },
  ];
  const props = { ...commonProps(onUpdate), onPhotoShootingTarget: chooseTarget };
  const view = render(<AssemblyProcedureDocumentEditorInspector {...props} element={image} />);
  expect(screen.queryByRole('group', { name: '工程バッジ' })).not.toBeInTheDocument();

  const options = { badges, inherited: {} };
  view.rerender(<AssemblyProcedureDocumentEditorInspector {...props} element={image} photoBadges={options} />);
  fireEvent.click(screen.getByRole('button', { name: '工程バッジ' }));
  expect(screen.queryByRole('button', { name: '無効' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '切削' }));
  expect(chooseTarget).toHaveBeenCalledExactlyOnceWith('切削');

  view.rerender(<AssemblyProcedureDocumentEditorInspector {...props} element={image} photoBadges={{ ...options, shootingTarget: '切削' }} />);
  expect(screen.getByRole('button', { name: '切削' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getAllByRole('button', { name: '研削' })[0]);
  expect(chooseTarget).toHaveBeenLastCalledWith('研削');

  const eligible = { ...options, shootingTarget: '切削' as const, savedShootingTarget: '切削' as const };
  view.rerender(<AssemblyProcedureDocumentEditorInspector {...props} element={image} photoBadges={eligible} />);
  expect(screen.queryByRole('button', { name: '切削' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '研削' }));
  expect(onUpdate).toHaveBeenLastCalledWith({ ...image, photoProcessBadge: { badgeId: 'grind', values: [] } });
  const stale = { fieldId: 'depth', definitionVersion: 0, value: 'old', source: null };
  const selection = { badgeId: 'grind', values: [stale, { ...stale, fieldId: 'missing', definitionVersion: 1 }] };
  view.rerender(<AssemblyProcedureDocumentEditorInspector {...props} element={image} photoBadges={{
    ...eligible, inherited: { asset: { 切削: { id: 1, ...selection } } },
  }} />);
  expect(screen.getByText('mm')).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: '切込み' })).toHaveValue('');
  fireEvent.change(screen.getByRole('textbox', { name: '切込み' }), { target: { value: '0.01' } });
  expect(onUpdate).toHaveBeenLastCalledWith({ ...image, photoProcessBadge: {
    badgeId: 'grind', values: [{ fieldId: 'depth', value: '0.01', source: null, definitionVersion: 1 }],
  } });
  fireEvent.click(screen.getByRole('button', { name: '研削' }));
  fireEvent.click(screen.getByRole('button', { name: '外す' }));
  expect(onUpdate).toHaveBeenLastCalledWith({ ...image, photoProcessBadge: null });
  expect(within(screen.getByRole('group', { name: '工程バッジ' })).queryByRole('button', { name: '確定' })).not.toBeInTheDocument();
});


it('allows replacing an inherited disabled badge', () => {
  const onUpdate = vi.fn();
  const image = { ...base, kind: 'IMAGE' as const, assetId: 'asset' };
  render(<AssemblyProcedureDocumentEditorInspector {...commonProps(onUpdate)} element={image} onPhotoShootingTarget={vi.fn()}
    photoBadges={{
      shootingTarget: '研削', savedShootingTarget: '研削',
      inherited: { asset: { 研削: { id: 1, badgeId: 'retired', values: [] } } },
      badges: [{ id: 'setup', name: '段取', color: '#8ecae6', enabled: true, fields: [] }],
    }} />);
  fireEvent.click(screen.getByRole('button', { name: '工程バッジ' }));
  fireEvent.click(screen.getByRole('button', { name: '段取' }));
  expect(onUpdate).toHaveBeenCalledWith({ ...image, photoProcessBadge: { badgeId: 'setup', values: [] } });
});
