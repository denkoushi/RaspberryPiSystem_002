import { checkAlternateRows } from '@raspi-system/shared-types';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { DScheduleMinutesContext } from '../productionSchedule/DScheduleMinutesContext';
import { normalizeFullMachineName, normalizeMachineName } from '../productionSchedule/machineName';

import { PlanningBoardSeibanDrawer } from './PlanningBoardSeibanDrawer';

import type { PlanningBoardSeibanDrawerProps } from './PlanningBoardSeibanDrawer';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

vi.mock('../productionSchedule/machineName', async (original) => {
  const actual = await original<typeof import('../productionSchedule/machineName')>();
  return { ...actual, normalizeFullMachineName: vi.fn(actual.normalizeFullMachineName), normalizeMachineName: vi.fn(actual.normalizeMachineName) };
});

const props = (): PlanningBoardSeibanDrawerProps => ({
  isOpen: true,
  registeredFseibans: Array.from({ length: 244 }, (_, index) => `26-${1000 + index}`),
  selectedFseibans: new Set(),
  machineNameBySeiban: new Map([['26-1000', '研削盤']]),
  onClose: vi.fn(), onRegister: vi.fn(), onRegisterMany: vi.fn(),
  onToggle: vi.fn(), onOpenDueDetail: vi.fn(), onClear: vi.fn(), onMove: vi.fn(),
  showCompletedCandidates: false, onShowCompletedCandidatesChange: vi.fn()
});

const rows = () => within(screen.getByRole('list', { name: '登録製番' })).getAllByRole('listitem');

describe('PlanningBoardSeibanDrawer registered list', () => {
  it('reuses all registered rows during search and callback changes, and dispatches the latest callbacks', () => {
    const values = props();
    const view = render(<PlanningBoardSeibanDrawer {...values} />);
    const originalRows = rows();
    expect(originalRows).toHaveLength(244);
    vi.mocked(normalizeMachineName).mockClear();
    fireEvent.change(screen.getByRole('searchbox', { name: '製番を検索' }), { target: { value: '2' } });
    const onToggle = vi.fn();
    const onMove = vi.fn();
    view.rerender(<PlanningBoardSeibanDrawer {...values} onToggle={onToggle} onMove={onMove} />);
    rows().forEach((row, index) => expect(row).toBe(originalRows[index]));
    // DOM identity alone also survives ordinary reconciliation; verify that row generation was skipped.
    expect(vi.mocked(normalizeMachineName).mock.calls.every(([value]) => value === '2')).toBe(true);
    fireEvent.click(within(originalRows[0]).getByRole('button', { pressed: false }));
    fireEvent.click(within(originalRows[0]).getByRole('button', { name: '製番26-1000を下へ' }));
    expect(onToggle).toHaveBeenCalledWith('26-1000');
    expect(onMove).toHaveBeenCalledWith('26-1000', 'down');
    expect(values.onToggle).not.toHaveBeenCalled();
    expect(values.onMove).not.toHaveBeenCalled();
  });

  it('keeps every row mounted with visibility containment and updates selection, names, order and disabled state', () => {
    const values = props();
    const view = render(<PlanningBoardSeibanDrawer {...values} />);
    rows().forEach((row) => expect(row).toHaveClass('[content-visibility:auto]', '[contain-intrinsic-size:auto_2.75rem]'));
    expect(within(rows()[0]).getByRole('button', { name: '製番26-1000を上へ' })).toBeDisabled();
    expect(within(rows()[243]).getByRole('button', { name: '製番26-1243を下へ' })).toBeDisabled();
    view.rerender(<PlanningBoardSeibanDrawer {...values}
      registeredFseibans={[...values.registeredFseibans].reverse()}
      selectedFseibans={new Set(['26-1243'])}
      machineNameBySeiban={new Map([['26-1243', '更新機種']])} />);
    expect(rows()).toHaveLength(244);
    expect(within(rows()[0]).getByRole('button', { pressed: true })).toHaveTextContent('26-1243');
    expect(rows()[0]).toHaveTextContent('更新機種');
    view.rerender(<PlanningBoardSeibanDrawer {...values} orderBusy />);
    rows().forEach((row) => within(row).getAllByRole('button').forEach((button) => expect(button).toBeDisabled()));
  });
});

describe('registered seiban search', () => {
  const button = (name: string | RegExp) => screen.getByRole('button', { name });
  const values = () => ({
    ...props(), registeredFseibans: ['A1', 'B2'], selectedFseibans: new Set(['A1']),
    machineNameBySeiban: new Map([['B2', 'ｄｆｄ１２']]),
    searchItems: [
      { fseiban: 'B2', fhincd: 'X1', fhinmei: 'カバー' },
      { fseiban: 'B2', fhincd: 'X2', fhinmei: 'ベース' }
    ]
  });

  it('finds unchecked grinding parts and narrows by name, then closes and highlights the promoted row', () => {
    vi.useFakeTimers();
    try {
      const board = values();
      const view = render(<PlanningBoardSeibanDrawer {...board} />);
      fireEvent.click(button('登録製番を探す'));
      const fields = within(screen.getByRole('group', { name: '探す項目' }));
      expect(fields.getAllByRole('button').map(el => el.textContent)).toEqual(['製番', '機種名', '品番', '品名']);
      expect(button(/2 B2 DFD12/)).not.toHaveTextContent('カバー');
      expect(button('X')).toBeDisabled();
      fireEvent.click(button('品番'));
      fireEvent.click(button('X'));
      expect(button(/B2/)).toHaveTextContent('ほか 1');
      fireEvent.click(button('品名'));
      fireEvent.click(button('へ'));
      const hit = button(/2 B2 DFD12/);
      expect(hit).toHaveTextContent('ベース');
      expect(hit).toHaveTextContent('X2');
      expect(hit).not.toHaveTextContent('ほか');
      fireEvent.click(hit);
      expect(board.onMove).toHaveBeenCalledExactlyOnceWith('B2', 'top');
      expect(board.onToggle).not.toHaveBeenCalled();
      expect(screen.queryByRole('group', { name: '探す項目' })).toBeNull();
      view.rerender(<PlanningBoardSeibanDrawer {...board} registeredFseibans={['B2', 'A1']} />);
      expect(rows()[0]).toHaveClass('bg-violet-950');
      act(() => vi.advanceTimersByTime(3000));
      expect(rows()[0]).not.toHaveClass('bg-violet-950');
    } finally {
      vi.useRealTimers();
    }
  });

  it('groups before the viewer limit so a large first seiban does not hide the next one', () => {
    const items = Array.from({ length: 105 }, (_, i) => ({ fseiban: 'A1', fhincd: String(i), fhinmei: null }));
    render(<PlanningBoardSeibanDrawer {...values()} searchItems={items} />);
    fireEvent.click(button('登録製番を探す'));
    expect(button(/2 B2 DFD12/)).toBeEnabled();
    fireEvent.click(button('B'));
    expect(screen.queryByRole('button', { name: /A1/ })).toBeNull();
  });

  it.each(['orderReadOnly', 'orderBusy'] as const)('disables hits while %s and allows cancel', flag => {
    const board = values();
    const view = render(<PlanningBoardSeibanDrawer {...board} />);
    fireEvent.click(button('登録製番を探す'));
    view.rerender(<PlanningBoardSeibanDrawer {...board} {...{ [flag]: true }} />);
    expect(button(/B2/)).toBeDisabled();
    fireEvent.click(button(/B2/));
    fireEvent.click(button('やめる'));
    expect(board.onMove).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(2);
  });
});

describe('PlanningBoardSeibanDrawer minutes received dates', () => {
  it('shows JST received dates, a dash for none, and nothing without data', () => {
    const view = render(<PlanningBoardSeibanDrawer {...props()} />);
    expect(screen.queryByText('日程メール取得日')).toBeNull();
    view.unmount();
    render(
      <DScheduleMinutesContext.Provider value={{ dueSource: 'excel', rows: new Map(), latestReceivedAt: { D_COMPANY: '2026-11-25T23:42:00.000Z', INTERNAL: null } }}>
        <PlanningBoardSeibanDrawer {...props()} />
      </DScheduleMinutesContext.Provider>
    );
    expect(screen.getByText('日程メール取得日').parentElement?.textContent).toBe('日程メール取得日D社11/26(木) 8:42一般—');
  });
});

describe('PlanningBoardSeibanDrawer registered candidates', () => {
  it('shows and toggles the board check for registered candidates', () => {
    const onToggle = vi.fn();
    const candidate = (fseiban: string) => ({ fseiban, machineName: 'DAD3351', dueDate: '2026-11-26', completedProcessCount: 0, totalProcessCount: 1, isCompleted: false });
    render(<PlanningBoardSeibanDrawer {...props()} registeredFseibans={['BA1SC386', 'BA1SC389']} selectedFseibans={new Set(['BA1SC386'])}
      candidates={[candidate('BA1SC386'), candidate('BA1SC389')]} onToggle={onToggle} />);
    fireEvent.change(screen.getByRole('searchbox', { name: '製番を検索' }), { target: { value: 'BA1SC3' } });
    expect(screen.getByLabelText('BA1SC386をボードに表示')).toBeChecked();
    const unchecked = screen.getByLabelText('BA1SC389をボードに表示');
    expect(unchecked).not.toBeChecked();
    expect(unchecked).toBeEnabled();
    fireEvent.click(unchecked);
    expect(onToggle).toHaveBeenCalledWith('BA1SC389');
  });
});

describe('cutting resource and alternate checks', () => {
  const part = (fseiban: string, fhincd: string, originalResourceCd: string, itemId = fhincd) => ({
    fseiban, fhincd, originalResourceCd, itemId, productNo: fhincd, fhinmei: '部品' + fhincd, kind: 'piece', unitRequiredMinutes: 10
  } as GrindingPlanningBoardItem);
  const cutting = (): NonNullable<PlanningBoardSeibanDrawerProps['cutting']> => ({
    allocation: 'alternate', resources: ['021', '022', '099', '101'], resourceCd: null,
    resourceNameMap: { '099': ['旋盤'] }, resourceLocked: false, onResourceChange: vi.fn(),
    items: [part('A', 'a', '021'), part('C', 'c', '022'), part('C', 'b', '099'),
      part('C', 'b', '099', 'b2'), part('C', 'hidden', '021')],
    alternatePartKeys: [], onAlternateMove: vi.fn(), onAlternateChange: vi.fn()
  });
  const board = () => ({ ...props(), registeredFseibans: ['A', 'B', 'C'], cutting: cutting() });

  it('searches all cutting parts outside the resource filter and moves without a shown subset', () => {
    const values = board();
    render(<PlanningBoardSeibanDrawer {...values} cutting={{ ...values.cutting, resourceCd: '022' }} />);
    expect(rows()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '登録製番を探す' }));
    fireEvent.click(screen.getByRole('button', { name: '品番' }));
    fireEvent.click(screen.getByRole('button', { name: 'B' }));
    const hit = screen.getByRole('button', { name: /3 C .*部品b/ });
    expect(hit).not.toHaveTextContent('ほか');
    fireEvent.click(hit);
    expect(values.onMove).toHaveBeenCalledExactlyOnceWith('C', 'top');
    expect(values.cutting.onResourceChange).not.toHaveBeenCalled();
  });

  it('uses the toolbar selection, replaces the oldest with a third resource and retains original row numbers', () => {
    const values = board();
    const view = render(<PlanningBoardSeibanDrawer {...values} />);
    const update = (resourceCd: string | null) => view.rerender(
      <PlanningBoardSeibanDrawer {...values} cutting={{ ...values.cutting, resourceCd }} />);
    fireEvent.click(screen.getByRole('button', { name: '資源' }));
    const picker = within(screen.getByRole('group', { name: '資源CD' }));
    const select = (name: string, expected: string | null) => {
      fireEvent.click(picker.getByRole('button', { name }));
      expect(values.cutting.onResourceChange).toHaveBeenLastCalledWith(expected);
      update(expected);
    };
    expect(picker.getByRole('button', { name: '101' })).toBeInTheDocument();
    select('021', '021');
    select('022', '021+022');
    expect(picker.getAllByRole('button', { pressed: true })).toHaveLength(2);
    select('099 旋盤', '022+099');
    expect(rows()).toHaveLength(1);
    expect(rows()[0].firstElementChild).toHaveTextContent('3');
    expect(rows()[0]).toHaveTextContent('C');
    select('全部', null);
    expect(rows()).toHaveLength(3);
    update('101');
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    expect(values.onMove).not.toHaveBeenCalled();
  });

  it('moves only visible checked parts of one seiban and disables the ends', () => {
    const values = board();
    const b = JSON.stringify(['C', 'b', 'b', '099']);
    const c = JSON.stringify(['C', 'c', 'c', '022']);
    const d = JSON.stringify(['C', 'd', 'd', '022']);
    const cutting = { ...values.cutting, resourceCd: '022+099',
      items: [...values.cutting.items, part('C', 'a', '022'), part('C', 'd', '022')],
      alternatePartKeys: [d, JSON.stringify(['C', 'hidden', 'hidden', '021']), c, JSON.stringify(['A', 'a', 'a', '021']), b] };
    const view = render(<PlanningBoardSeibanDrawer {...values} cutting={cutting} />);
    expect(screen.getAllByRole('checkbox', { name: /^C / }).map(row => row.getAttribute('aria-label')))
      .toEqual(['C d 022を交互', 'C c 022を交互', 'C b 099を交互', 'C a 022を交互']);
    const button = (name: string) => screen.getByRole('button', { name });
    expect(button('C d 022を上へ')).toBeDisabled();
    expect(screen.queryByRole('button', { name: /C a 022を[上下]へ/ })).toBeNull();
    // Unchecked rows are rows too, and the row hidden by the filter keeps its place behind d.
    const a = JSON.stringify(['C', 'a', 'a', '022']), h = JSON.stringify(['C', 'hidden', 'hidden', '021']);
    fireEvent.click(button('C b 099を下へ'));
    expect(cutting.onAlternateMove).toHaveBeenLastCalledWith({ key: b, host: 'C', keys: [d, h, c, a, b] });
    fireEvent.click(button('C c 022を上へ'));
    expect(cutting.onAlternateMove).toHaveBeenLastCalledWith({ key: c, host: 'C', keys: [c, d, h, b, a] });
    fireEvent.click(button('C c 022を下へ'));
    expect(cutting.onAlternateMove).toHaveBeenLastCalledWith({ key: c, host: 'C', keys: [d, h, b, c, a] });
    view.rerender(<PlanningBoardSeibanDrawer {...values} cutting={cutting} orderBusy />);
    expect(button('C c 022を下へ')).toBeDisabled();
    expect(button('C c 022を上へ')).toBeDisabled();
  });

  it('moves a part across seiban rows, names the foreign row and returns it when unchecked', () => {
    const values = board();
    const a = JSON.stringify(['A', 'a', 'a', '021']);
    const b = JSON.stringify(['B', 'b', 'b', '022']);
    const cutting = { ...values.cutting, alternatePartKeys: [a, b], items: [
      part('A', 'a', '021'), part('A', 'a2', '021'), part('B', 'b', '022'), part('B', 'b2', '022')
    ] };
    const view = render(<PlanningBoardSeibanDrawer {...values} cutting={cutting} />);
    fireEvent.click(screen.getByRole('button', { name: 'B b 022を上へ' }));
    expect(cutting.onAlternateMove).toHaveBeenLastCalledWith({ key: b, host: 'A',
      keys: [a, JSON.stringify(['A', 'a2', 'a2', '021']), b] });
    expect(screen.getByRole('button', { name: 'A a 021を上へ' })).toBeDisabled();
    const moved = { ...cutting, alternateRows: { A: [b, a] } };
    view.rerender(<PlanningBoardSeibanDrawer {...values} cutting={moved} />);
    const row = () => screen.getByRole('checkbox', { name: 'B b 022を交互' }).parentElement!;
    expect(row().closest('li')).toHaveAttribute('data-group', 'A');
    expect(row()).toHaveTextContent(/^⇄B部品b/);
    fireEvent.click(screen.getByRole('checkbox', { name: 'B b 022を交互' }));
    expect(cutting.onAlternateChange).toHaveBeenLastCalledWith([b], false,
      { B: [JSON.stringify(['B', 'b2', 'b2', '022'])] });
    const [keys, value, viewed] = vi.mocked(cutting.onAlternateChange).mock.lastCall!;
    const unchecked = checkAlternateRows(moved.alternateRows, moved.alternatePartKeys, { keys, checked: value, rows: viewed });
    view.rerender(<PlanningBoardSeibanDrawer {...values} cutting={{ ...moved, alternatePartKeys: [a], alternateRows: unchecked }} />);
    expect(row().closest('li')).toHaveAttribute('data-group', 'B');
    // Under a filter the host stays for the foreign row it holds, and only that row is drawn.
    view.rerender(<PlanningBoardSeibanDrawer {...values} cutting={{ ...moved, resourceCd: '022' }} />);
    expect(rows().map(entry => entry.getAttribute('data-group'))).toEqual(['A', 'B']);
    expect(within(rows()[0]!).getAllByRole('checkbox').map(box => box.getAttribute('aria-label'))).toEqual(['B b 022を交互']);
  });

  it('shows only available unit pieces and distinguishes their resources under 全部', () => {
    const values = board();
    const first = JSON.stringify(['A', 'a', 'a', '021']);
    const second = JSON.stringify(['A', 'a', 'a', '099']);
    const cutting = { ...values.cutting, alternatePartKeys: [first], items: [
      part('A', 'a', '021'), part('A', 'a', '099', 'other'),
      { ...part('A', 'done', '021'), isCompleted: true },
      { ...part('A', 'setup', '021'), mountedResourceCd: '021' },
      { ...part('A', 'entered', '021'), entered: true },
      { ...part('B', 'split', '021'), unitRequiredMinutes: undefined },
      { ...part('B', 'row', '021'), kind: 'row' as const },
      { ...part('C', 'fixed', '021'), orderPinned: true }
    ] };
    const view = render(<PlanningBoardSeibanDrawer {...values} cutting={cutting} />);
    expect(screen.getByRole('button', { name: '交互' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByRole('checkbox', { name: /を交互$/ })).toHaveLength(3);
    expect(rows()[0]).toHaveTextContent('部品aa021×1');
    expect(rows()[0]).toHaveTextContent('部品aa099×1');
    const parent = screen.getByRole('checkbox', { name: '製番Aを交互' });
    expect(parent).toHaveAttribute('aria-checked', 'mixed');
    fireEvent.click(parent);
    expect(cutting.onAlternateChange).toHaveBeenCalledWith([first, second], true, expect.any(Object));
    view.rerender(<PlanningBoardSeibanDrawer {...values} cutting={{ ...cutting, allocation: 'original' }} />);
    expect(screen.getByRole('button', { name: '資源' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '交互' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /を交互$/ })).toBeNull();
  });

  it('initializes the column from saved checks on each open', () => {
    const values = board();
    const view = render(<PlanningBoardSeibanDrawer {...values} />);
    const button = () => screen.getByRole('button', { name: '交互' });
    expect(button()).toHaveAttribute('aria-pressed', 'false');
    view.rerender(<PlanningBoardSeibanDrawer {...values} isOpen={false} />);
    const saved = { ...values.cutting, alternatePartKeys: [JSON.stringify(['A', 'a', 'a', '021'])] };
    view.rerender(<PlanningBoardSeibanDrawer {...values} cutting={saved} />);
    expect(button()).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(button());
    view.rerender(<PlanningBoardSeibanDrawer {...values} cutting={saved} isOpen={false} />);
    view.rerender(<PlanningBoardSeibanDrawer {...values} cutting={saved} />);
    expect(button()).toHaveAttribute('aria-pressed', 'true');
  });

  it('marks mixed checks, toggles only visible parts and keeps the green check independent when hidden', () => {
    const values = board();
    const cutting = { ...values.cutting, resourceCd: '022+099' };
    const view = render(<PlanningBoardSeibanDrawer {...values} cutting={cutting} />);
    const mode = screen.getByRole('button', { name: '交互' });
    fireEvent.click(mode);
    const parent = () => screen.getByRole('checkbox', { name: '製番Cを交互' });
    const b = JSON.stringify(['C', 'b', 'b', '099']);
    const c = JSON.stringify(['C', 'c', 'c', '022']);
    expect(rows()[0]).toHaveTextContent('部品bb099×2');
    expect(rows()[0]).toHaveTextContent('部品cc022×1');
    expect(rows()[0]).not.toHaveTextContent('hidden');
    fireEvent.click(screen.getByRole('checkbox', { name: 'C b 099を交互' }));
    expect(cutting.onAlternateChange).toHaveBeenCalledWith([b], true, expect.any(Object));
    const update = (alternatePartKeys: string[]) => view.rerender(
      <PlanningBoardSeibanDrawer {...values} cutting={{ ...cutting, alternatePartKeys }} />);
    update([b]);
    expect(parent()).toHaveAttribute('aria-checked', 'mixed');
    expect(parent()).toHaveTextContent('−');
    fireEvent.click(parent());
    expect(cutting.onAlternateChange).toHaveBeenLastCalledWith([b, c], true, expect.any(Object));
    update([b, c]);
    fireEvent.click(mode);
    expect(screen.queryByRole('checkbox', { name: '製番Cを交互' })).toBeNull();
    fireEvent.click(mode);
    expect(parent()).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(parent());
    expect(cutting.onAlternateChange).toHaveBeenLastCalledWith([b, c], false, expect.any(Object));
    expect(values.onToggle).not.toHaveBeenCalled();
  });
});

it('renders only the registered row whose check changed', () => {
  const values = { ...props(), registeredFseibans: ['A', 'B', 'C'], machineNameBySeiban: new Map([['B', '研削盤']]) };
  const view = render(<PlanningBoardSeibanDrawer {...values} />);
  vi.mocked(normalizeFullMachineName).mockClear();
  view.rerender(<PlanningBoardSeibanDrawer {...values} selectedFseibans={new Set(['B'])} />);
  expect(vi.mocked(normalizeFullMachineName).mock.calls).toEqual([['研削盤']]);
  expect(within(rows()[1]!).getByRole('button', { pressed: true })).toHaveTextContent('B');
});
