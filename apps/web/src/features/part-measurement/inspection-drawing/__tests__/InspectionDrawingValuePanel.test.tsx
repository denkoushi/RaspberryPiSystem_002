import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { InspectionDrawingValuePanel } from '../InspectionDrawingValuePanel';

import type { InspectionDrawingPoint } from '../types';

function makePoint(overrides: Partial<InspectionDrawingPoint> = {}): InspectionDrawingPoint {
  return {
    id: 'p1',
    markerNo: 1,
    name: '幾何公差',
    xRatio: 0.5,
    yRatio: 0.5,
    nominalRaw: '10',
    lowerToleranceRaw: '-0.1',
    upperToleranceRaw: '0.1',
    testValue: '',
    ...overrides
  };
}

describe('InspectionDrawingValuePanel', () => {
  it('puts the tolerance beside the point name and keeps horizontal inputs for self_inspection_options with dropdown', () => {
    const { container } = render(
      <InspectionDrawingValuePanel
        point={makePoint()}
        valueInputMode="self_inspection_options"
        onValueChange={() => undefined}
      />
    );

    const tolerance = screen.getByText('基準 10 / -0.1〜+0.1');
    const header = tolerance.parentElement;
    expect(header).toHaveClass('flex', 'flex-wrap');
    expect(header).toHaveTextContent('No.1');
    expect(screen.getByLabelText('測定値選択')).toHaveClass('!min-h-8');
    expect(screen.getByLabelText('測定値（直接入力）')).toHaveClass('!min-h-8');

    expect(screen.getByText('測定値選択')).toBeInTheDocument();
    expect(screen.queryByText('候補から選択')).toBeNull();
    expect(screen.queryByText(/候補（刻み/)).toBeNull();
    expect(screen.getByText('測定値（直接入力）')).toBeInTheDocument();
    expect(container.querySelector('.grid.grid-cols-2')).toBeTruthy();
  });

  it('uses the same measurement selector title for dimension hundredths dropdown', () => {
    render(
      <InspectionDrawingValuePanel
        point={makePoint({ name: '外径', nominalRaw: '100', lowerToleranceRaw: '-0.05', upperToleranceRaw: '0.05' })}
        valueInputMode="self_inspection_options"
        onValueChange={() => undefined}
      />
    );

    expect(screen.getByText('測定値選択')).toBeInTheDocument();
    expect(screen.queryByText(/0\.1候補/)).toBeNull();
    expect(screen.queryByText(/候補（刻み/)).toBeNull();
  });

  it('keeps the default keypad and status, but compacts only the requested self-inspection variant', () => {
    const point = makePoint({ name: '外径', nominalRaw: '100', lowerToleranceRaw: '-0.05', upperToleranceRaw: '0.05' });
    const { rerender } = render(
      <InspectionDrawingValuePanel
        point={point}
        valueInputMode="self_inspection_options"
        onValueChange={() => undefined}
      />
    );

    expect(screen.getByTestId('inspection-drawing-hundredths-keypad')).toHaveClass('grid-cols-5');
    expect(screen.getByText('未入力')).toBeInTheDocument();
    expect(screen.getByLabelText('測定値（直接入力）')).toHaveClass(
      'box-border',
      'w-full',
      'min-w-0',
      'max-w-full'
    );

    rerender(
      <InspectionDrawingValuePanel
        point={point}
        valueInputMode="self_inspection_options"
        hundredthsKeypadLayout="singleRowCompact"
        showInputStatus={false}
        onValueChange={() => undefined}
      />
    );

    expect(screen.getByTestId('inspection-drawing-hundredths-keypad')).toHaveClass('grid-cols-10');
    for (const digit of Array.from({ length: 10 }, (_, index) => String(index))) {
      expect(screen.getByRole('button', { name: digit })).toHaveClass(
        'h-[22px]',
        'min-h-[22px]',
        'text-base'
      );
    }
    expect(screen.queryByText('未入力')).not.toBeInTheDocument();
  });

  it('commits a hundredths-tolerance dimension on the first digit as before', () => {
    const onValueChange = vi.fn();
    const onCommitValue = vi.fn();
    render(
      <InspectionDrawingValuePanel
        point={makePoint({ name: '外径', nominalRaw: '100', lowerToleranceRaw: '-0.05', upperToleranceRaw: '0.05' })}
        valueInputMode="self_inspection_options"
        onValueChange={onValueChange}
        onCommitValue={onCommitValue}
      />
    );

    expect(screen.getByText('百分台')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('測定値選択'), { target: { value: '100.0' } });
    fireEvent.click(screen.getByRole('button', { name: '3' }));

    expect(onValueChange).toHaveBeenCalledWith('100.03');
    expect(onCommitValue).toHaveBeenCalledWith(
      expect.objectContaining({ value: '100.03', source: 'hundredths_button' })
    );
  });

  it('takes hundredths then thousandths on the same keypad for a thousandths tolerance', () => {
    const onValueChange = vi.fn();
    const onCommitValue = vi.fn();
    render(
      <InspectionDrawingValuePanel
        point={makePoint({ name: '外径', nominalRaw: '100', lowerToleranceRaw: '-0.005', upperToleranceRaw: '0.005' })}
        valueInputMode="self_inspection_options"
        onValueChange={onValueChange}
        onCommitValue={onCommitValue}
      />
    );

    expect(screen.getByText('百分台・千分台')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('測定値選択'), { target: { value: '100.0' } });
    fireEvent.click(screen.getByRole('button', { name: '9' }));

    expect(onCommitValue).not.toHaveBeenCalled();
    expect(screen.getByTestId('inspection-drawing-dimension-digit-slots')).toHaveTextContent('100.09');

    fireEvent.click(screen.getByRole('button', { name: '百分台を入れ直す' }));
    fireEvent.click(screen.getByRole('button', { name: '0' }));
    fireEvent.click(screen.getByRole('button', { name: '4' }));

    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenCalledWith('100.004');
    expect(onCommitValue).toHaveBeenCalledWith(
      expect.objectContaining({ value: '100.004', source: 'hundredths_button' })
    );
  });

  it('shows invalid status via shared measurement point input status helper', () => {
    render(
      <InspectionDrawingValuePanel
        point={makePoint({ testValue: 'abc' })}
        valueInputMode="self_inspection_options"
        onValueChange={() => undefined}
      />
    );

    expect(screen.getByText('不正')).toBeInTheDocument();
  });

  it('keeps vertical layout for free_only mode', () => {
    const { container } = render(
      <InspectionDrawingValuePanel
        point={makePoint()}
        valueInputMode="free_only"
        onValueChange={() => undefined}
      />
    );

    expect(container.querySelector('.text-2xl')).toBeNull();
    expect(container.querySelector('.grid.grid-cols-2')).toBeNull();
    expect(screen.getByText('測定値')).toBeInTheDocument();
  });

  it('shows the plug gauge specification and commits OK as PASS', () => {
    const onValueChange = vi.fn();
    const onCommitValue = vi.fn();
    render(
      <InspectionDrawingValuePanel
        point={makePoint({ name: '内径', valueKind: 'judgement' })}
        valueInputMode="self_inspection_options"
        onValueChange={onValueChange}
        onCommitValue={onCommitValue}
      />
    );

    expect(screen.getByRole('group', { name: '栓ゲージの判定' })).toBeInTheDocument();
    expect(screen.getByText('栓ゲージの判定')).toBeInTheDocument();
    expect(screen.getByText('基準 10 / -0.1〜+0.1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(onValueChange).toHaveBeenCalledWith('PASS');
    expect(onCommitValue).toHaveBeenCalledWith(expect.objectContaining({ value: 'PASS', source: 'dropdown' }));
  });

  it('uses OK/NG buttons only for a pipe-thread judgement and commits NG directly', () => {
    const onValueChange = vi.fn();
    const onCommitValue = vi.fn();
    render(
      <InspectionDrawingValuePanel
        point={makePoint({
          name: 'ネジ穴深さ',
          threadNominal: '管用',
          valueKind: 'judgement',
          nominalRaw: '',
          lowerToleranceRaw: '',
          upperToleranceRaw: ''
        })}
        valueInputMode="self_inspection_options"
        onValueChange={onValueChange}
        onCommitValue={onCommitValue}
      />
    );

    expect(screen.getByRole('button', { name: 'OK' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'NG' })).toBeInTheDocument();
    expect(screen.queryByText('測定値選択')).toBeNull();
    expect(screen.queryByText('測定値（直接入力）')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'NG' }));
    expect(onValueChange).toHaveBeenCalledWith('FAIL');
    expect(onCommitValue).toHaveBeenCalledWith(
      expect.objectContaining({ value: 'FAIL', source: 'dropdown' })
    );
  });

  it('can hide the duplicated judgement status without removing OK/NG inputs', () => {
    const { container } = render(
      <InspectionDrawingValuePanel
        point={makePoint({
          name: 'ネジ穴深さ',
          valueKind: 'judgement',
          testValue: 'FAIL'
        })}
        valueInputMode="self_inspection_options"
        showInputStatus={false}
        onValueChange={() => undefined}
      />
    );

    expect(screen.getByRole('button', { name: 'OK' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'NG' })).toBeInTheDocument();
    expect(container.querySelector('p.text-base.font-bold')).toBeNull();
  });
});
