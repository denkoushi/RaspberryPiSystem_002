import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { SelfInspectionEntrySlotSelector } from './SelfInspectionEntrySlotSelector';

const slots = Array.from({ length: 20 }, (_, entryIndex) => ({
  entryIndex,
  entrySlotLabel: `${entryIndex + 1}`,
  entrySlotKind: 'FULL'
}));

describe('SelfInspectionEntrySlotSelector', () => {
  it('renders per-slot states, disables unconfirmed entries, and exposes refresh', () => {
    const onRefresh = vi.fn();
    const onSelect = vi.fn();
    const { container } = render(
      <SelfInspectionEntrySlotSelector
        slots={slots}
        selectedEntryIndex={0}
        isInspectorMode
        sessionEmployeeGateReady
        inspectorSlotStates={[
          { entryIndex: 0, operatorState: 'confirmed', inspectorState: 'not_started' },
          { entryIndex: 1, operatorState: 'draft', inspectorState: 'not_started' },
          { entryIndex: 2, operatorState: 'confirmed', inspectorState: 'in_progress' },
          { entryIndex: 3, operatorState: 'confirmed', inspectorState: 'complete' }
        ]}
        selectedSlotNotice="1：検査員測定可能"
        headerRight={<span>1 / 20</span>}
        onSelect={onSelect}
        onRefresh={onRefresh}
      />
    );

    const grid = container.querySelector('[data-self-inspection-entry-slots]');
    expect(grid).toHaveClass('grid-cols-10');
    expect(grid?.children).toHaveLength(20);
    const header = screen.getByText('入力件').parentElement?.parentElement;
    expect(header).toHaveTextContent('1 / 20');
    expect(header).toContainElement(screen.getByRole('button', { name: '状況更新' }));
    const notice = screen.getByTestId('self-inspection-selected-slot-status');
    expect(notice).toHaveTextContent('1：検査員測定可能');
    expect(notice).not.toHaveClass('truncate');
    expect(screen.queryByLabelText('個体状態の凡例')).not.toBeInTheDocument();
    expect(screen.getByTitle(/^未 2｜/)).toHaveTextContent(/^2$/);
    expect(screen.getByTitle(/^可 1｜/)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTitle(/^中 3｜/)).toHaveTextContent(/^3$/);
    expect(screen.getByTitle(/^済 4｜/)).toHaveTextContent(/^4$/);
    expect(screen.getByRole('button', { name: '2：作業者未確定。作業者が「入力を保存」すると検査できます' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '1：作業者確定済み。検査員測定を開始できます' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '状況更新' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '状況更新' }));
    fireEvent.click(screen.getByRole('button', { name: '3：検査員測定中。選択できます' }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(2);
  });
});
