import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { InspectionDrawingPointSettingsPanel } from '../InspectionDrawingPointSettingsPanel';
import { drawingPointToTemplateItemInput, mergeInspectionDrawingPointPatch, toleranceBoundsFromPoint } from '../markerNumbering';

import type { InspectionDrawingPoint } from '../types';

const point: InspectionDrawingPoint = {
  id: 'pt-1',
  name: '穴径',
  markerNo: 1,
  xRatio: 0.4,
  yRatio: 0.6,
  nominalRaw: '10',
  upperToleranceRaw: '0.05',
  lowerToleranceRaw: '-0.05',
  testValue: '',
  decimalPlaces: 3
};

function focusToleranceInput(label: '上限値' | '上限公差' | '下限公差') {
  fireEvent.focus(screen.getByLabelText(label));
}

function visibleToleranceCandidateButtons(): string[] {
  const listbox = screen.getByRole('listbox', { name: '公差候補' });
  return Array.from(listbox.querySelectorAll('[role="option"]'))
    .map((button) => button.textContent ?? '')
    .filter(Boolean);
}

describe('InspectionDrawingPointSettingsPanel', () => {
  it('omits nudge controls and tolerance helper text', () => {
    render(<InspectionDrawingPointSettingsPanel point={point} onChange={vi.fn()} />);

    expect(screen.queryByRole('group', { name: '測定点の位置調整' })).not.toBeInTheDocument();
    expect(screen.getByText('測定点')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '番号 1 を入れ替える' })).not.toBeInTheDocument();
    expect(
      screen.queryByText(/合格範囲は「基準値＋下限公差」/)
    ).not.toBeInTheDocument();
  });

  it('swaps the marker number from the number picker', () => {
    const onSwapMarkerNo = vi.fn();
    render(
      <InspectionDrawingPointSettingsPanel
        point={point}
        onChange={vi.fn()}
        markerNos={[1, 2, 5]}
        onSwapMarkerNo={onSwapMarkerNo}
      />
    );

    expect(screen.queryByRole('group', { name: '入れ替える番号' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '番号 1 を入れ替える' }));
    fireEvent.click(screen.getByRole('button', { name: '番号 1' }));
    expect(onSwapMarkerNo).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '番号 1 を入れ替える' }));
    fireEvent.click(screen.getByRole('button', { name: '番号 5' }));
    expect(onSwapMarkerNo).toHaveBeenCalledWith(5);
    expect(screen.queryByRole('group', { name: '入れ替える番号' })).not.toBeInTheDocument();
  });

  it('hides the number picker when disabled', () => {
    render(
      <InspectionDrawingPointSettingsPanel
        point={point}
        disabled
        onChange={vi.fn()}
        markerNos={[1, 2]}
        onSwapMarkerNo={vi.fn()}
      />
    );

    expect(screen.queryByRole('button', { name: '番号 1 を入れ替える' })).not.toBeInTheDocument();
  });

  it('renders selected-point delete and all delete actions', () => {
    const onRemove = vi.fn();
    const onRemoveAll = vi.fn();

    render(
      <InspectionDrawingPointSettingsPanel
        point={point}
        onChange={vi.fn()}
        onRemove={onRemove}
        onRemoveAll={onRemoveAll}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '一点削除' }));
    fireEvent.click(screen.getByRole('button', { name: '全削除' }));

    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onRemoveAll).toHaveBeenCalledTimes(1);
  });

  it('omits the supplement section title while keeping face and thread controls', () => {
    render(<InspectionDrawingPointSettingsPanel point={point} onChange={vi.fn()} />);

    expect(screen.queryByText('補足')).not.toBeInTheDocument();
    expect(screen.getByLabelText('面')).toBeInTheDocument();
    expect(screen.getByLabelText('呼び径')).toBeInTheDocument();
  });

  it.each(['穴径', '内径'])('switches %s to gauge without clearing or locking the specification', (name) => {
    const onChange = vi.fn();
    const gaugePoint = { ...point, name };
    const { rerender } = render(<InspectionDrawingPointSettingsPanel point={gaugePoint} onChange={onChange} />);
    expect(screen.getByRole('group', { name: 'ゲージ切替' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '測定' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'ゲージ' }));
    expect(onChange).toHaveBeenLastCalledWith({ valueKind: 'judgement' });

    rerender(<InspectionDrawingPointSettingsPanel point={{ ...gaugePoint, valueKind: 'judgement' }} onChange={onChange} />);
    expect(screen.getByRole('button', { name: 'ゲージ' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('基準値')).toHaveValue('10');
    expect(screen.getByLabelText('上限公差')).toHaveValue('0.05');
    expect(screen.getByLabelText('下限公差')).toHaveValue('-0.05');
    fireEvent.change(screen.getByLabelText('基準値'), { target: { value: '12' } });
    expect(onChange).toHaveBeenLastCalledWith({ nominalRaw: '12' });

    fireEvent.click(screen.getByRole('button', { name: '測定' }));
    expect(onChange).toHaveBeenLastCalledWith({ valueKind: 'numeric' });
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '幅' } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ name: '幅', valueKind: 'numeric' }));
    rerender(<InspectionDrawingPointSettingsPanel point={{ ...gaugePoint, name: '幅' }} onChange={onChange} />);
    expect(screen.queryByRole('group', { name: 'ゲージ切替' })).not.toBeInTheDocument();
  });

  it('keeps gauge judgement when changing the thread nominal', () => {
    const gaugePoint = { ...point, valueKind: 'judgement' as const };
    const onChange = vi.fn();
    render(<InspectionDrawingPointSettingsPanel point={gaugePoint} onChange={onChange} />);

    fireEvent.change(screen.getByLabelText('呼び径'), { target: { value: 'M6' } });

    expect(onChange).toHaveBeenCalledWith({ threadNominal: 'M6' });
  });

  it('shows depth mode toggle for ネジ穴深さ and locks tolerances when through', () => {
    const onChange = vi.fn();
    render(
      <InspectionDrawingPointSettingsPanel
        point={{ ...point, name: 'ネジ穴深さ', depthMode: 'through' }}
        onChange={onChange}
      />
    );

    expect(screen.getByRole('group', { name: '通し切替' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '通し' })).toBeInTheDocument();
    expect(screen.getByLabelText('基準値')).toBeDisabled();
    expect(screen.queryByLabelText('上限公差')).not.toBeInTheDocument();
  });

  it('shows the same measurement/through controls for キリ穴深さ', () => {
    render(
      <InspectionDrawingPointSettingsPanel
        point={{ ...point, name: 'キリ穴深さ', depthMode: 'measured' }}
        onChange={vi.fn()}
      />
    );

    expect(screen.getByRole('group', { name: '通し切替' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '測定' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '通し' })).toBeInTheDocument();
  });

  it('turns 管用 into a fixed ネジ穴深さ OK/NG judgement without numeric or through settings', () => {
    const onChange = vi.fn();
    const pipePoint = {
      ...point,
      name: 'ネジ穴深さ',
      threadNominal: '管用',
      valueKind: 'judgement' as const,
      nominalRaw: '',
      upperToleranceRaw: '',
      lowerToleranceRaw: ''
    };
    render(<InspectionDrawingPointSettingsPanel point={pipePoint} onChange={onChange} />);

    expect(screen.getByLabelText('名称')).toBeDisabled();
    expect(screen.queryByRole('group', { name: '通し切替' })).toBeNull();
    expect(screen.queryByLabelText('基準値')).toBeNull();
    expect(screen.queryByLabelText('上限公差')).toBeNull();
    expect(screen.getByText(/管用ネジ形状をOK\/NGで判定/)).toBeInTheDocument();
  });

  it('selecting 管用 fixes the judgement configuration in one patch', () => {
    const onChange = vi.fn();
    render(<InspectionDrawingPointSettingsPanel point={point} onChange={onChange} />);

    fireEvent.change(screen.getByLabelText('呼び径'), { target: { value: '管用' } });

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        threadNominal: '管用',
        name: 'ネジ穴深さ',
        valueKind: 'judgement',
        depthMode: 'measured',
        nominalRaw: '',
        upperToleranceRaw: '',
        lowerToleranceRaw: ''
      })
    );
  });

  it('renders OCR candidate chips and applies selected value', () => {
    const onApplyOcrCandidate = vi.fn();

    render(
      <InspectionDrawingPointSettingsPanel
        point={point}
        onChange={vi.fn()}
        ocrCandidates={[
          {
            valueText: '25',
            rawText: '25',
            confidence: 84,
            score: 0.01,
            distanceRatio: 0.01,
            xRatio: 0.62,
            yRatio: 0.54,
            widthRatio: 0.03,
            heightRatio: 0.02,
            passKind: 'tile',
            preprocessKind: 'raw',
            rotation: 0
          }
        ]}
        ocrCandidateStatus="completed"
        onApplyOcrCandidate={onApplyOcrCandidate}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '25' }));

    expect(onApplyOcrCandidate).toHaveBeenCalledWith('25', expect.objectContaining({ valueText: '25' }));
    expect(screen.queryByRole('button', { name: '2つの和' })).not.toBeInTheDocument();
  });

  it('adds two candidates when the sum chip is active', () => {
    const onApplyOcrCandidate = vi.fn();
    const base = {
      rawText: '',
      confidence: null,
      score: 0.01,
      distanceRatio: 0.01,
      xRatio: 0.6,
      yRatio: 0.5,
      widthRatio: 0,
      heightRatio: 0,
      passKind: 'full' as const,
      preprocessKind: 'raw' as const,
      rotation: 0,
      source: 'dimensionMap' as const
    };

    render(
      <InspectionDrawingPointSettingsPanel
        point={point}
        onChange={vi.fn()}
        ocrCandidates={[
          { ...base, valueText: '12.5', rawText: '12.5' },
          { ...base, valueText: '30', rawText: '30', xRatio: 0.7 }
        ]}
        ocrCandidateStatus="completed"
        onApplyOcrCandidate={onApplyOcrCandidate}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '2つの和' }));
    fireEvent.click(screen.getByRole('button', { name: '12.5' }));
    expect(onApplyOcrCandidate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '30' }));

    expect(onApplyOcrCandidate).toHaveBeenCalledTimes(1);
    expect(onApplyOcrCandidate).toHaveBeenCalledWith('42.5');
    // 和を入れたら通常の 1 回押しに戻る
    fireEvent.click(screen.getByRole('button', { name: '30' }));
    expect(onApplyOcrCandidate).toHaveBeenLastCalledWith('30', expect.objectContaining({ valueText: '30' }));
  });

  it('does not render OCR waiting states in the nominal value candidate row', () => {
    render(
      <InspectionDrawingPointSettingsPanel
        point={point}
        onChange={vi.fn()}
        ocrCandidateStatus="pending"
      />
    );

    expect(screen.queryByText('OCR待ち')).not.toBeInTheDocument();
    expect(screen.queryByText('OCR処理中')).not.toBeInTheDocument();
  });

  it('shows geometric tolerance candidates for 直角度 when focused', () => {
    render(
      <InspectionDrawingPointSettingsPanel
        point={{ ...point, name: '直角度' }}
        onChange={vi.fn()}
      />
    );

    focusToleranceInput('上限値');

    expect(visibleToleranceCandidateButtons()).toEqual([
      '0',
      '0.001',
      '0.002',
      '0.003',
      '0.004',
      '0.005',
      '0.006',
      '0.007',
      '0.008',
      '0.009',
      '0.01',
      '0.015',
      '0.020',
      '0.030',
      '0.050'
    ]);
    expect(screen.getByText('合格範囲 0〜10')).toBeInTheDocument();
  });

  it('shows dimension tolerance candidates for 幅 when focused', () => {
    render(
      <InspectionDrawingPointSettingsPanel
        point={{ ...point, name: '幅' }}
        onChange={vi.fn()}
      />
    );

    focusToleranceInput('上限公差');

    expect(visibleToleranceCandidateButtons()).toContain('-0.9');
    expect(visibleToleranceCandidateButtons()).toContain('+0.9');
    expect(visibleToleranceCandidateButtons()).not.toContain('0.001');
  });

  it('switches 幅 to geometric candidates when configured', () => {
    render(
      <InspectionDrawingPointSettingsPanel
        point={{ ...point, name: '幅' }}
        onChange={vi.fn()}
        measurementLabelSettings={[{ label: '幅', toleranceKind: 'geometric' }]}
      />
    );

    focusToleranceInput('上限値');

    expect(visibleToleranceCandidateButtons()).toContain('0.050');
    expect(visibleToleranceCandidateButtons()).not.toContain('+0.9');
  });

  it('keeps manual tolerance values outside candidates editable', () => {
    const onChange = vi.fn();

    render(
      <InspectionDrawingPointSettingsPanel
        point={{ ...point, name: '幅', upperToleranceRaw: '0.025' }}
        onChange={onChange}
      />
    );

    const upperToleranceInput = screen.getByLabelText('上限公差') as HTMLInputElement;
    expect(upperToleranceInput.value).toBe('0.025');

    fireEvent.change(upperToleranceInput, { target: { value: '0.026' } });

    expect(onChange).toHaveBeenCalledWith({ upperToleranceRaw: '0.026' });
  });

  it('shows tolerance candidate chips when tolerance input is focused', () => {
    render(
      <InspectionDrawingPointSettingsPanel
        point={{ ...point, name: '直角度' }}
        onChange={vi.fn()}
      />
    );

    focusToleranceInput('上限値');

    expect(screen.getByRole('listbox', { name: '公差候補' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '0.003' })).toBeInTheDocument();
  });

  it('applies tolerance candidate when chip is clicked', () => {
    const onChange = vi.fn();

    render(
      <InspectionDrawingPointSettingsPanel
        point={{ ...point, name: '直角度', nominalRaw: '', upperToleranceRaw: '' }}
        onChange={onChange}
      />
    );

    focusToleranceInput('上限値');
    fireEvent.click(screen.getByRole('option', { name: '0.003' }));

    expect(onChange).toHaveBeenCalledWith({
      nominalRaw: '0.003',
      lowerToleranceRaw: '-0.003',
      upperToleranceRaw: '0',
      legacyAbsoluteBounds: undefined
    });
  });

  it('shows tolerance candidate chips even when current value is outside candidates', () => {
    render(
      <InspectionDrawingPointSettingsPanel
        point={{ ...point, name: '幅', upperToleranceRaw: '0.025' }}
        onChange={vi.fn()}
      />
    );

    focusToleranceInput('上限公差');

    expect(screen.getByRole('option', { name: '+0.9' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '-0.9' })).toBeInTheDocument();
  });

  it('does not show tolerance candidate chips when disabled', () => {
    render(
      <InspectionDrawingPointSettingsPanel
        point={{ ...point, name: '直角度' }}
        onChange={vi.fn()}
        disabled
      />
    );

    focusToleranceInput('上限値');

    expect(screen.queryByRole('listbox', { name: '公差候補' })).not.toBeInTheDocument();
  });

  it('uses black text for nominal and tolerance inputs', () => {
    render(<InspectionDrawingPointSettingsPanel point={point} onChange={vi.fn()} />);

    expect(screen.getByLabelText('基準値')).toHaveClass('!text-black');
    expect(screen.getByLabelText('上限公差')).toHaveClass('!text-black');
    expect(screen.getByLabelText('下限公差')).toHaveClass('!text-black');
  });

  it('auto-fills general tolerances on nominal blur when tolerances are empty', () => {
    const onChange = vi.fn();

    render(
      <InspectionDrawingPointSettingsPanel
        point={{
          ...point,
          name: '幅',
          nominalRaw: '50',
          upperToleranceRaw: '',
          lowerToleranceRaw: ''
        }}
        onChange={onChange}
      />
    );

    fireEvent.blur(screen.getByLabelText('基準値'));

    expect(onChange).toHaveBeenCalledWith({
      upperToleranceRaw: '+0.3',
      lowerToleranceRaw: '-0.3'
    });
  });

  it('does not overwrite existing tolerances on nominal blur', () => {
    const onChange = vi.fn();

    render(
      <InspectionDrawingPointSettingsPanel
        point={{
          ...point,
          name: '幅',
          nominalRaw: '50',
          upperToleranceRaw: '+0.1',
          lowerToleranceRaw: '-0.1'
        }}
        onChange={onChange}
      />
    );

    fireEvent.blur(screen.getByLabelText('基準値'));

    expect(onChange).not.toHaveBeenCalled();
  });

  it('keeps legacy absolute limits through nominal blur until a tolerance is edited', () => {
    let edited: InspectionDrawingPoint = {
      ...point, nominalRaw: '10', lowerToleranceRaw: '', upperToleranceRaw: '',
      legacyAbsoluteBounds: { lowerLimit: 9.99, upperLimit: 10.02 }
    };
    render(<InspectionDrawingPointSettingsPanel point={edited} onChange={(patch) => {
      edited = mergeInspectionDrawingPointPatch(edited, patch);
    }} />);

    fireEvent.blur(screen.getByLabelText('基準値'));
    expect(drawingPointToTemplateItemInput(edited, 0)).toMatchObject({ lowerLimit: 9.99, upperLimit: 10.02 });
    fireEvent.change(screen.getByLabelText('下限公差'), { target: { value: '-0.05' } });
    expect(drawingPointToTemplateItemInput(edited, 0)).toMatchObject({ lowerLimit: 9.95, upperLimit: 10.02 });
  });

  it('defaults a manually entered depth to its nominal lower limit and no upper limit', () => {
    const depth = { ...point, name: 'キリ穴深さ', lowerToleranceRaw: '', upperToleranceRaw: '' };
    const onChange = vi.fn();
    render(<InspectionDrawingPointSettingsPanel point={depth} onChange={onChange} />);

    fireEvent.blur(screen.getByLabelText('基準値'));
    const edited = { ...depth, ...onChange.mock.lastCall?.[0] };
    expect(toleranceBoundsFromPoint(edited)).toMatchObject({ lowerLimit: 10, upperLimit: null });
  });

  it('does not auto-fill general tolerances for geometric labels on nominal blur', () => {
    const onChange = vi.fn();

    render(
      <InspectionDrawingPointSettingsPanel
        point={{
          ...point,
          name: '直角度',
          nominalRaw: '50',
          upperToleranceRaw: '',
          lowerToleranceRaw: ''
        }}
        onChange={onChange}
      />
    );

    fireEvent.blur(screen.getByLabelText('上限値'));

    expect(onChange).not.toHaveBeenCalled();
  });

  it('renders supplement selectors and direct input together', () => {
    const onChange = vi.fn();

    render(
      <InspectionDrawingPointSettingsPanel
        point={{
          ...point,
          name: 'ネジ穴ピッチ',
          threadNominal: 'M10',
          surfaceSide: '正面',
          supplementText: '2箇所'
        }}
        onChange={onChange}
      />
    );

    expect(screen.getByLabelText('面')).toHaveValue('正面');
    expect(screen.getByLabelText('呼び径')).toHaveValue('M10');
    expect(screen.getByRole('option', { name: '背面' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '両面' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'M30' })).toBeInTheDocument();
    expect(screen.getByLabelText('直接入力')).toHaveValue('2箇所');

    fireEvent.change(screen.getByLabelText('面'), { target: { value: '両面' } });
    fireEvent.change(screen.getByLabelText('呼び径'), { target: { value: 'M12' } });
    fireEvent.change(screen.getByLabelText('直接入力'), { target: { value: '長穴側' } });

    expect(onChange).toHaveBeenCalledWith({ surfaceSide: '両面' });
    expect(onChange).toHaveBeenCalledWith({ threadNominal: 'M12' });
    expect(onChange).toHaveBeenCalledWith({ supplementText: '長穴側' });
  });

  it('keeps supplement fields out of name-change patch', () => {
    const onChange = vi.fn();

    render(
      <InspectionDrawingPointSettingsPanel
        point={{ ...point, threadNominal: 'M10', surfaceSide: '正面', supplementText: '2箇所' }}
        onChange={onChange}
      />
    );

    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '穴ピッチ' } });

    expect(onChange).toHaveBeenCalledWith({ name: '穴ピッチ', depthMode: 'measured' });
  });

  it('replaces legacy bounds when the name changes to a geometric label', () => {
    let edited: InspectionDrawingPoint = {
      ...point, nominalRaw: '0.03', lowerToleranceRaw: '', upperToleranceRaw: '',
      legacyAbsoluteBounds: { lowerLimit: 0, upperLimit: 0.05 }
    };
    const onChange = (patch: Partial<InspectionDrawingPoint>) => { edited = mergeInspectionDrawingPointPatch(edited, patch); };
    const { rerender } = render(<InspectionDrawingPointSettingsPanel point={edited} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '平面度' } });
    rerender(<InspectionDrawingPointSettingsPanel point={edited} onChange={onChange} />);

    expect(screen.getByText('合格範囲 0〜0.03')).toBeInTheDocument();
    expect(edited.legacyAbsoluteBounds).toBeUndefined();
    expect(drawingPointToTemplateItemInput(edited, 0)).toMatchObject({ lowerLimit: 0, upperLimit: 0.03 });
  });

  it('disables supplement controls when disabled', () => {
    render(<InspectionDrawingPointSettingsPanel point={point} onChange={vi.fn()} disabled />);

    expect(screen.getByLabelText('面')).toBeDisabled();
    expect(screen.getByLabelText('呼び径')).toBeDisabled();
    expect(screen.getByLabelText('直接入力')).toBeDisabled();
  });

  it.each([
    { label: '通常寸法', override: { name: '幅' } },
    { label: '深さ・通し', override: { name: 'ネジ穴深さ', depthMode: 'through' as const } },
    { label: 'ゲージ', override: { name: '穴径', valueKind: 'judgement' as const } },
    { label: '幾何公差', override: { name: '直角度' } },
    {
      label: '管用ネジ',
      override: {
        name: 'ネジ穴深さ',
        threadNominal: '管用',
        valueKind: 'judgement' as const,
        nominalRaw: '',
        upperToleranceRaw: '',
        lowerToleranceRaw: ''
      }
    }
  ])('uses the compact 2-row supplement layout without breaking in $label mode', ({ override }) => {
    const { container } = render(
      <InspectionDrawingPointSettingsPanel point={{ ...point, ...override }} onChange={vi.fn()} />
    );

    const faceThreadGroup = container.querySelector('[data-kiosk-sop-target="face-thread"]');
    expect(faceThreadGroup).toHaveClass('grid-cols-2');

    const surfaceSelect = screen.getByLabelText('面');
    const threadSelect = screen.getByLabelText('呼び径');
    const directInput = screen.getByLabelText('直接入力');

    expect(surfaceSelect).toHaveClass('!min-h-9', '!px-2');
    expect(threadSelect).toHaveClass('!min-h-9', '!px-2');
    expect(directInput).toHaveAttribute('data-kiosk-sop-target', 'direct-label');
    expect(directInput).toHaveClass('!min-h-9', '!px-2', 'flex-1');
    expect(directInput.closest('label')).toHaveClass('flex', 'items-center');
  });

  it('shows depth tolerance candidates for 深さ when focused', () => {
    render(
      <InspectionDrawingPointSettingsPanel
        point={{ ...point, name: '深さ', upperToleranceRaw: '' }}
        onChange={vi.fn()}
      />
    );

    focusToleranceInput('上限公差');

    expect(visibleToleranceCandidateButtons()).toEqual([
      '0',
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
      '10',
      '11',
      '12',
      '13',
      '14',
      '15',
      '16',
      '17',
      '18',
      '19',
      '20'
    ]);
  });
});
