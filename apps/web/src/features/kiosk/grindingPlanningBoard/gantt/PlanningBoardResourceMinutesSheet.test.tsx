import { act, fireEvent, render, renderHook, screen, within, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { productionFixture } from '../__perf__/fixture';
import * as offlineContext from '../offline/planningBoardOfflineContext';
import { LocalPieceBase } from '../usePlanningBoardPieceActions';

import { PlanningBoardResourceMinutesSheet } from './PlanningBoardResourceMinutesSheet';

const { save, replaceGroups, groupQuery, groupMutation } = vi.hoisted(() => ({ save: vi.fn(), replaceGroups: vi.fn(), groupQuery: { data: undefined as import("@raspi-system/shared-types").ProductionScheduleSameModelResourceGroupsResponse | undefined }, groupMutation: { isPending: false } }));
vi.mock('../../../../api/hooks/production-schedule', () => ({
  useKioskSameModelResourceGroups: () => groupQuery,
  useReplaceKioskSameModelResourceGroups: () => ({ mutateAsync: replaceGroups, ...groupMutation }),
  useUpdateKioskGrindingPlanningBoardResourcePartMinutes: () => ({ mutateAsync: save })
}));
afterEach(() => { vi.useRealTimers(); save.mockReset(); replaceGroups.mockReset(); groupQuery.data = undefined; groupMutation.isPending = false; });

it('saves the same part independently for each resource', async () => {
  vi.useFakeTimers();
  save.mockResolvedValue({ values: [] });
  const base = productionFixture(1, 1).items[0]!;
  const items = ['021', '022'].map(resourceCd => ({ ...base, itemId: resourceCd, fhincd: 'SHARED-PART', originalResourceCd: resourceCd, effectiveResourceCd: resourceCd }));
  render(<PlanningBoardResourceMinutesSheet resourceCd="021" resourceCds={['021', '022']} items={items} values={[]} disabled={false} />);
  for (const [resourceCd, value] of [['021', '5'], ['022', '8']]) {
    const group = screen.getByText(resourceCd!).parentElement!.parentElement!;
    fireEvent.change(within(group).getByLabelText('SHARED-PART 1台'), { target: { value } });
  }
  await act(async () => vi.advanceTimersByTime(400));
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls.map(([payload]) => ({ resourceCd: payload.resourceCd, fhincd: payload.fhincd, perUnitMinutes: payload.perUnitMinutes }))).toEqual([
    { resourceCd: '021', fhincd: 'SHARED-PART', perUnitMinutes: 5 },
    { resourceCd: '022', fhincd: 'SHARED-PART', perUnitMinutes: 8 }
  ]);
});

it('combines grouped machines into one heading, union of parts and one input per shared part', async () => {
  vi.useFakeTimers(); save.mockResolvedValue({ values: [] });
  const base = productionFixture(1, 1).items[0]!;
  const items = [
    { ...base, itemId: 'a', fhincd: 'GROUPED-PART', quantity: 6, effectiveResourceCd: '021' },
    { ...base, itemId: 'b', fhincd: 'GROUPED-PART', quantity: 2, effectiveResourceCd: '022' },
    { ...base, itemId: 'c', fhincd: 'ONLY-022', quantity: 4, effectiveResourceCd: '022' },
    { ...base, itemId: 'd', fhincd: 'STANDALONE', quantity: 1, effectiveResourceCd: '023' }
  ];
  render(<PlanningBoardResourceMinutesSheet resourceCd="021" resourceCds={['021', '022', '023']} siteKey="site"
    sameModelResourceGroups={[{ resourceCds: ['021', '022'] }]} resourceNameMap={{ '021': ['HCN1号機'], '022': ['HCN2号機'] }}
    items={items} values={[{ resourceCd: '021', fhincd: 'GROUPED-PART', perUnitMinutes: 5, setupMinutes: 10 }]} disabled={false} />);
  expect(screen.getByText('021 HCN1号機')).toBeInTheDocument();
  expect(screen.getByText('022 HCN2号機')).toBeInTheDocument();
  const row = screen.getByText('GROUPED-PART').closest('tr')!;
  expect(within(row).getByText('8個', { exact: false })).toHaveTextContent('8個2件');
  expect(within(row).getByText('60分')).toBeInTheDocument();
  expect(screen.getAllByLabelText('GROUPED-PART 1台')).toHaveLength(1);
  expect(screen.getByLabelText('ONLY-022 1台')).toBeInTheDocument();
  expect(screen.getByText('023')).toBeInTheDocument(); expect(screen.getByLabelText('STANDALONE 1台')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('GROUPED-PART 1台'), { target: { value: '7' } });
  await act(async () => vi.advanceTimersByTime(400));
  expect(save).toHaveBeenCalledTimes(1); expect(save.mock.calls[0][0]).toMatchObject({ resourceCd: '021', fhincd: 'GROUPED-PART', perUnitMinutes: 7 });
});

it('adds quantities and per-machine lot counts when split bars occupy both grouped machines', () => {
  const base = productionFixture(1, 1).items[0]!;
  const items = ['021', '022'].map((effectiveResourceCd, index) => ({ ...base, itemId: `split-${index}`, pieceId: 'unit', parentItemId: 'lot',
    fhincd: 'SPLIT-COUNT', effectiveResourceCd, quantity: 1, opRange: { fromOpNo: index + 1, toOpNo: index + 1 } }));
  render(<PlanningBoardResourceMinutesSheet resourceCd="021" resourceCds={['021', '022']} sameModelResourceGroups={[{ resourceCds: ['021', '022'] }]}
    items={items} values={[]} disabled={false} />);
  expect(screen.getByText('SPLIT-COUNT').closest('tr')).toHaveTextContent('2個2件');
  expect(screen.getAllByLabelText('SPLIT-COUNT 1台')).toHaveLength(1);
});

function renderGroups(groups: Array<{ resourceCds: string[] }> = []) {
  groupQuery.data = { siteKey: 'site', groups, resources: ['021', '022', '023', '031', '032'].map((resourceCd) => ({ resourceCd, resourceName: `機械${resourceCd}` })) };
  replaceGroups.mockResolvedValue(groupQuery.data);
  const item = { ...productionFixture(1, 1).items[0]!, fhincd: 'CONFLICT', fhinmei: '部品名', effectiveResourceCd: '021' };
  return render(<PlanningBoardResourceMinutesSheet resourceCd="021" resourceCds={['021', '022']} items={[item]} values={[]} disabled={false} />);
}
it('adds a machine with the full groups and excludes self and grouped candidates', async () => {
  renderGroups([{ resourceCds: ['031', '032'] }]);
  const select = screen.getAllByLabelText('機械を足す')[0];
  expect(within(select).queryByRole('option', { name: '021 機械021' })).not.toBeInTheDocument();
  expect(within(select).queryByRole('option', { name: '031 機械031' })).not.toBeInTheDocument();
  fireEvent.change(select, { target: { value: '022' } });
  await waitFor(() => expect(replaceGroups).toHaveBeenCalledWith({ groups: [{ resourceCds: ['031', '032'] }, { resourceCds: ['021', '022'] }] }));
});
it.each([{ members: ['021', '022'], remaining: [] }, { members: ['021', '022', '023'], remaining: [{ resourceCds: ['022', '023'] }] }])('removes a member and retains only groups of two or more: $members', async ({ members, remaining }) => {
  renderGroups([{ resourceCds: members }, { resourceCds: ['031', '032'] }]);
  fireEvent.click(screen.getByLabelText('021を組から外す'));
  await waitFor(() => expect(replaceGroups).toHaveBeenCalledWith({ groups: [{ resourceCds: ['031', '032'] }, ...remaining] }));
});
it('dissolves a group and shows absent member chips in muted color', async () => {
  renderGroups([{ resourceCds: ['021', '022', '023'] }]);
  expect(screen.getByLabelText('023を組から外す').parentElement!.parentElement).toHaveClass('text-slate-400');
  fireEvent.click(screen.getByRole('button', { name: '組を解く' }));
  await waitFor(() => expect(replaceGroups).toHaveBeenCalledWith({ groups: [] }));
});
it.each(['022を組から外す', '組を解く', '機械を足す'])('marks only the pressed control when saving a group takes over a second: %s', async (label) => {
  vi.useFakeTimers();
  const { container } = renderGroups([{ resourceCds: ['021', '022'] }]);
  let finish = () => {};
  replaceGroups.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
  const control = screen.queryByLabelText(label) ?? screen.getByRole('button', { name: label });
  const marks = () => container.querySelectorAll('.animate-spin');
  if (label === '機械を足す') fireEvent.change(control, { target: { value: '023' } });
  else fireEvent.click(control);
  await act(async () => vi.advanceTimersByTime(999));
  expect(marks()).toHaveLength(0);
  await act(async () => vi.advanceTimersByTime(1));
  expect(marks()).toHaveLength(1);
  expect(marks()[0].parentElement).toBe(control.parentElement);
  await act(async () => finish());
  expect(marks()).toHaveLength(0);
});
it.each([
  { label: '022を組から外す', after: [] }, { label: '組を解く', after: [] }, { label: '機械を足す', after: [{ resourceCds: ['011', '021', '022'] }] }
])('keeps a mark when the list changes before the save finishes: $label', async ({ label, after }) => {
  vi.useFakeTimers();
  const { container, rerender } = renderGroups([{ resourceCds: ['021', '022'] }]);
  let finish = () => {};
  replaceGroups.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
  const control = screen.queryByLabelText(label) ?? screen.getByRole('button', { name: label });
  if (label === '機械を足す') fireEvent.change(control, { target: { value: '023' } });
  else fireEvent.click(control);
  await act(async () => vi.advanceTimersByTime(1000));
  groupQuery.data = { ...groupQuery.data!, groups: after };
  rerender(<PlanningBoardResourceMinutesSheet resourceCd="021" resourceCds={['021', '022']} items={[]} values={[]} disabled={false} />);
  const marks = container.querySelectorAll('.animate-spin');
  expect(marks).toHaveLength(1);
  expect(marks[0].parentElement).toBe(screen.getAllByLabelText('機械を足す')[0].parentElement);
  await act(async () => finish());
  expect(container.querySelectorAll('.animate-spin')).toHaveLength(0);
});
it('keeps the mark on the pressed table when its hidden representative leaves the list', async () => {
  vi.useFakeTimers();
  renderGroups([{ resourceCds: ['022', '031'] }]).unmount();
  replaceGroups.mockReturnValue(new Promise<void>(() => {}));
  const sheet = () => <PlanningBoardResourceMinutesSheet resourceCd="021" resourceCds={['021', '031']} items={[]} values={[]} disabled={false} />;
  const { container, rerender } = render(sheet());
  fireEvent.click(screen.getByRole('button', { name: '組を解く' }));
  await act(async () => vi.advanceTimersByTime(1000));
  groupQuery.data = { ...groupQuery.data!, groups: [] };
  rerender(sheet());
  const marks = container.querySelectorAll('.animate-spin');
  expect(marks).toHaveLength(1);
  expect(marks[0].parentElement).toBe(screen.getAllByLabelText('機械を足す')[1].parentElement);
});
const groupConflict = { isAxiosError: true, response: { status: 409, data: { errorCode: 'SAME_MODEL_MINUTES_CONFLICT', details: {
  fhincds: ['CONFLICT', 'SECOND'], values: Object.fromEntries(['CONFLICT', 'SECOND'].map((fhincd) => [fhincd, {
    '021': { perUnitMinutes: 5, setupMinutes: 10, ops: [{ opNo: 1, setupMinutes: 10, minutes: 5 }] },
    '022': { perUnitMinutes: 8, setupMinutes: 20, ops: [{ opNo: 1, setupMinutes: 20, minutes: 8 }] }
  }]))
} } } };
it('resolves every conflicting part before resubmitting with resolutions', async () => {
  renderGroups(); replaceGroups.mockRejectedValueOnce(groupConflict);
  fireEvent.change(screen.getAllByLabelText('機械を足す')[0], { target: { value: '022' } });
  await screen.findByText('品番の値が食い違っています');
  expect(within(screen.getByRole('alert')).getByText('部品名')).toBeInTheDocument();
  const submit = screen.getByRole('button', { name: '組にする' });
  expect(submit).toBeDisabled();
  fireEvent.click(screen.getAllByRole('button', { name: '022 機械022 1工程 20+8' })[0]);
  expect(submit).toBeDisabled();
  fireEvent.click(screen.getAllByRole('button', { name: '021 機械021 1工程 10+5' })[1]);
  expect(submit).toBeEnabled();
  fireEvent.click(submit);
  await waitFor(() => expect(replaceGroups).toHaveBeenLastCalledWith({ groups: [{ resourceCds: ['021', '022'] }], resolutions: { CONFLICT: '022', SECOND: '021' } }));
  await waitFor(() => expect(screen.queryByText('品番の値が食い違っています')).not.toBeInTheDocument());
});
it('marks the resolve button while saving the chosen values takes over a second', async () => {
  vi.useFakeTimers();
  const { container } = renderGroups(); replaceGroups.mockRejectedValueOnce(groupConflict).mockReturnValueOnce(new Promise<void>(() => {}));
  await act(async () => { fireEvent.change(screen.getAllByLabelText('機械を足す')[0], { target: { value: '022' } }); });
  screen.getAllByRole('button', { name: '022 機械022 1工程 20+8' }).forEach((choice) => fireEvent.click(choice));
  const submit = screen.getByRole('button', { name: '組にする' });
  fireEvent.click(submit);
  await act(async () => vi.advanceTimersByTime(1000));
  const marks = container.querySelectorAll('.animate-spin');
  expect(marks).toHaveLength(1);
  expect(marks[0].parentElement).toBe(submit.parentElement);
});
it('cancels conflicts without another PUT or changing groups', async () => {
  renderGroups(); replaceGroups.mockRejectedValueOnce(groupConflict);
  fireEvent.change(screen.getAllByLabelText('機械を足す')[0], { target: { value: '022' } });
  await screen.findByText('品番の値が食い違っています');
  fireEvent.click(screen.getByRole('button', { name: 'やめる' }));
  expect(screen.queryByText('品番の値が食い違っています')).not.toBeInTheDocument();
  expect(replaceGroups).toHaveBeenCalledTimes(1);
  expect(screen.getAllByLabelText('機械を足す')).toHaveLength(2);
});
it('shows the existing save error style for non-conflict failures', async () => {
  renderGroups(); replaceGroups.mockRejectedValueOnce(new Error('failed'));
  fireEvent.change(screen.getAllByLabelText('機械を足す')[0], { target: { value: '022' } });
  expect(await screen.findByText('保存できませんでした。')).toBeInTheDocument();
});
it('disables group actions while saving', () => {
  groupMutation.isPending = true;
  renderGroups([{ resourceCds: ['021', '022'] }]);
  expect(screen.getByLabelText('機械を足す')).toBeDisabled();
  expect(screen.getByLabelText('021を組から外す')).toBeDisabled();
  expect(screen.getByRole('button', { name: '組を解く' })).toBeDisabled();
});

it('keeps space for the selected part and remove buttons before selection and lists every machine name once', () => {
  const base = productionFixture(1, 1).items[0]!;
  const items = ['ＤＦＬ７１６１', 'DFL7161', 'L300KP', null].map((machineName, index) => ({ ...base, itemId: `m-${index}`, fhincd: 'PART', fhinmei: '部品名', machineName, effectiveResourceCd: '021' }));
  items.push({ ...base, itemId: 'other', fhincd: 'NO-MODEL', fhinmei: '別の部品', machineName: null, effectiveResourceCd: '021' });
  const { container } = render(<PlanningBoardResourceMinutesSheet resourceCd="021" items={items} disabled={false}
    values={[{ resourceCd: '021', fhincd: 'PART', perUnitMinutes: null, setupMinutes: null, ops: [1, 2].map((opNo) => ({ opNo, minutes: 5, setupMinutes: 1 })) }]} />);
  const band = container.querySelector('[data-planning-board-value-selected]')!;
  expect(band).toBeEmptyDOMElement();
  const spaces = () => container.querySelectorAll('[data-remove-space]');
  expect(spaces()).toHaveLength(2);
  fireEvent.click(screen.getByText('PART').closest('tr')!);
  expect(container.querySelector('[data-planning-board-value-selected]')).toBe(band);
  expect(band).toHaveTextContent('PART部品名');
  expect([...band.querySelectorAll('span')].map((name) => name.textContent)).toEqual(['DFL7161', 'L300KP']);
  expect(spaces()).toHaveLength(0);
  expect(screen.getAllByLabelText(/^PART \d工程を外す$/)).toHaveLength(2);
  fireEvent.click(screen.getByText('NO-MODEL').closest('tr')!);
  expect(band).toHaveTextContent('NO-MODEL別の部品');
  expect(band.querySelectorAll('span')).toHaveLength(0);
});

it('disables minutes edits during regrouping at the same site', () => {
  const item = { ...productionFixture(1, 1).items[0]!, fhincd: 'F', originalResourceCd: '021', effectiveResourceCd: '021' };
  const { result } = renderHook(() => offlineContext.usePlanningBoardOffline());
  const operations = [{ siteKey: 's', operationType: 'same-model-resource-groups' }];
  const spy = vi.spyOn(offlineContext, 'usePlanningBoardOffline').mockReturnValue({ ...result.current,
    localOperationEnabled: true, outbox: { operations } as never });
  try {
    const sheet = (siteKey: string) => <PlanningBoardResourceMinutesSheet siteKey={siteKey} resourceCd="021" items={[item]} values={[]} disabled={false} />;
    const view = render(sheet('s'));
    expect(screen.getByLabelText('F 1台')).toBeDisabled();
    view.rerender(sheet('other'));
    expect(screen.getByLabelText('F 1台')).toBeEnabled();
  } finally { spy.mockRestore(); }
});

it('enqueues the settings version from the start of a minutes edit', async () => {
  vi.useFakeTimers();
  const item = { ...productionFixture(1, 1).items[0]!, fhincd: 'VERSION', originalResourceCd: '021', effectiveResourceCd: '021' };
  const { result } = renderHook(() => offlineContext.usePlanningBoardOffline());
  const enqueue = vi.fn();
  const outbox = { operations: [], enqueue, resourceMinutes: { s: { settingsVersion: 2 } } };
  const spy = vi.spyOn(offlineContext, 'usePlanningBoardOffline').mockReturnValue({ ...result.current,
    localOperationEnabled: true, outbox: outbox as never });
  try {
    const sheet = () => <LocalPieceBase.Provider value={{ siteKey: 's' } as never}>
      <PlanningBoardResourceMinutesSheet siteKey="s" resourceCd="021" items={[item]} values={[]} disabled={false} />
    </LocalPieceBase.Provider>;
    const view = render(sheet());
    const input = screen.getByLabelText('VERSION 1台');
    fireEvent.change(input, { target: { value: '5' } });
    outbox.resourceMinutes.s.settingsVersion = 3;
    view.rerender(sheet());
    fireEvent.change(input, { target: { value: '6' } });
    await act(async () => vi.advanceTimersByTime(400));
    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ operationType: 'resource-minutes/value',
      payload: expect.objectContaining({ expectedSettingsVersion: 2, perUnitMinutes: 6 }) }));
  } finally { spy.mockRestore(); }
});

it.each([false, true])('uses the minutes snapshot and blocks mismatched group edits (minutes grouped: %s)', grouped => {
  const item = { ...productionFixture(1, 1).items[0]!, fhincd: 'MISMATCH', originalResourceCd: '022', effectiveResourceCd: '022' };
  const { result } = renderHook(() => offlineContext.usePlanningBoardOffline());
  const pair = [{ resourceCds: ['021', '022'] }];
  const outbox = { operations: [], resourceMinutes: { s: { sameModelResourceGroups: grouped ? pair : [] } },
    sameModelResourceGroups: { s: { siteKey: 's', resources: [], groups: grouped ? [] : pair } } };
  const spy = vi.spyOn(offlineContext, 'usePlanningBoardOffline').mockReturnValue({ ...result.current,
    localOperationEnabled: true, outbox: outbox as never });
  try {
    render(<LocalPieceBase.Provider value={{ siteKey: 's' } as never}>
      <PlanningBoardResourceMinutesSheet siteKey="s" resourceCd="022" items={[item]} disabled={false}
        values={['021', '022'].map((resourceCd, index) => ({ resourceCd, fhincd: 'MISMATCH', perUnitMinutes: index + 1, setupMinutes: 0 }))} />
    </LocalPieceBase.Provider>);
    const input = screen.getByLabelText('MISMATCH 1台');
    expect(input).toHaveValue(grouped ? 1 : 2);
    expect(input).toBeDisabled();
  } finally { spy.mockRestore(); }
});

it('marks only the rows whose value save is unanswered for over a second, also after reopening', async () => {
  vi.useFakeTimers();
  const replies: Array<{ resolve: (value: unknown) => void; reject: (error: unknown) => void }> = [];
  save.mockImplementation(() => new Promise((resolve, reject) => { replies.push({ resolve, reject }); }));
  const { result } = renderHook(() => offlineContext.usePlanningBoardOffline());
  const reads: Array<() => void> = [];
  const refreshRead = vi.fn(() => new Promise<boolean>(resolve => { reads.push(() => resolve(false)); }));
  const spy = vi.spyOn(offlineContext, 'usePlanningBoardOffline').mockReturnValue({ ...result.current, enabled: true, refreshRead });
  try {
    const items = ['SLOW-A', 'SLOW-B'].map(fhincd => ({ ...productionFixture(1, 1).items[0]!, itemId: fhincd, fhincd,
      originalResourceCd: '021', effectiveResourceCd: '021' }));
    const sheet = () => <PlanningBoardResourceMinutesSheet resourceCd="021" items={items} values={[]} disabled={false} />;
    const marks = () => document.querySelectorAll('.animate-spin').length;
    const first = render(sheet());
    for (const { fhincd } of items) fireEvent.change(screen.getByLabelText(`${fhincd} 1台`), { target: { value: '5' } });
    await act(async () => vi.advanceTimersByTime(400));
    expect(save).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTime(999));
    expect(marks()).toBe(0);
    await act(async () => vi.advanceTimersByTime(1));
    expect(marks()).toBe(2);
    expect(screen.getByLabelText('SLOW-A 1台')).toBeEnabled();
    first.unmount();
    render(sheet());
    await act(async () => vi.advanceTimersByTime(1000));
    expect(marks()).toBe(2);
    await act(async () => replies[0]!.resolve({ values: [] }));
    expect(refreshRead).toHaveBeenCalled();
    expect(marks()).toBe(1);
    await act(async () => replies[1]!.reject({ response: { status: 400 } }));
    expect(marks()).toBe(0);
    // A value entered during the re-read is not sent yet, so it waits too.
    fireEvent.change(screen.getByLabelText('SLOW-A 1台'), { target: { value: '6' } });
    await act(async () => vi.advanceTimersByTime(400));
    expect(save).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTime(1000));
    expect(marks()).toBe(1);
    await act(async () => reads.forEach(resolve => resolve()));
    expect(save).toHaveBeenCalledTimes(3);
    expect(marks()).toBe(1);
    await act(async () => replies[2]!.resolve({ values: [] }));
    expect(marks()).toBe(0);
  } finally { spy.mockRestore(); }
});
