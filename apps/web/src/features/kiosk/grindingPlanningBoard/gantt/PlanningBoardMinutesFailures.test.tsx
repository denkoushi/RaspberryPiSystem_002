import { act, fireEvent, render, screen } from '@testing-library/react';
import { AxiosError, type AxiosResponse } from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { setPlanningBoardMinutesFailure, usePlanningBoardMinutesFailures } from './planningBoardMinutesFailures';
import { PlanningBoardResourceMinutesSheet } from './PlanningBoardResourceMinutesSheet';

import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

const { save } = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock('../../../../api/hooks/production-schedule', () => ({
  useKioskSameModelResourceGroups: () => ({ data: undefined }),
  useReplaceKioskSameModelResourceGroups: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateKioskGrindingPlanningBoardResourcePartMinutes: () => ({ mutateAsync: save })
}));

function Failures({ siteKey }: { siteKey: string }) {
  return <output>{usePlanningBoardMinutesFailures(siteKey).map(({ resourceCd, fhincd }) => `${resourceCd} ${fhincd}`).join(',')}</output>;
}
function Board({ part, open = true }: { part: string; open?: boolean }) {
  const items = [{ itemId: part, fhincd: part, fhinmei: part, quantity: 4, plannedQuantity: 4, originalRequiredMinutes: 60 } as GrindingPlanningBoardItem];
  return <><Failures siteKey={part} />{open && <PlanningBoardResourceMinutesSheet resourceCd="305" siteKey={part} items={items} values={[]} disabled={false} />}</>;
}
const edit = (part: string) => fireEvent.change(screen.getByRole('spinbutton', { name: `${part} 1台` }), { target: { value: '12' } });
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(400); });
const shown = () => screen.getByRole('status').textContent;
const conflict = () => new AxiosError('conflict', undefined, undefined, undefined, { status: 409, data: { errorCode: 'RESOURCE_MINUTES_CHANGED' } } as AxiosResponse);

beforeEach(() => { vi.useFakeTimers(); save.mockReset(); });
afterEach(() => { vi.useRealTimers(); });

it('reports a save that fails after the sheet closes, until reopening saves it', async () => {
  save.mockRejectedValueOnce(new Error('network')).mockResolvedValue({ ownSourceResourceCds: [], values: [] });
  const view = render(<Board part="CLOSED" />);
  edit('CLOSED');
  view.rerender(<Board part="CLOSED" open={false} />);
  await settle();
  expect(shown()).toBe('305 CLOSED');
  view.rerender(<Board part="CLOSED" />);
  await settle();
  view.rerender(<Board part="CLOSED" open={false} />);
  expect(save.mock.calls.length).toBeGreaterThan(1);
  expect(shown()).toBe('');
});

it('keeps reporting while the retry on reopening also fails', async () => {
  save.mockRejectedValue(new Error('network'));
  const view = render(<Board part="AGAIN" />);
  edit('AGAIN');
  await settle();
  expect(shown()).toBe('');
  expect(screen.getByText('保存できませんでした。')).toBeInTheDocument();
  view.rerender(<Board part="AGAIN" open={false} />);
  expect(shown()).toBe('305 AGAIN');
});

it('stops reporting a conflict once the reopened row has shown it', async () => {
  save.mockRejectedValue(conflict());
  const view = render(<Board part="CONFLICT" />);
  edit('CONFLICT');
  view.rerender(<Board part="CONFLICT" open={false} />);
  await settle();
  expect(shown()).toBe('305 CONFLICT');
  view.rerender(<Board part="CONFLICT" />);
  expect(shown()).toBe('');
  expect(screen.getByText('保存できませんでした。')).toBeInTheDocument();
  view.rerender(<Board part="CONFLICT" open={false} />);
  expect(shown()).toBe('');
});

it('does not report an unfinished edit made after the conflict was shown', async () => {
  save.mockRejectedValue(conflict());
  const view = render(<Board part="LATER" />);
  edit('LATER');
  view.rerender(<Board part="LATER" open={false} />);
  await settle();
  view.rerender(<Board part="LATER" />);
  fireEvent.change(screen.getByRole('spinbutton', { name: /^LATER 段取/ }), { target: { value: '5' } });
  view.rerender(<Board part="LATER" open={false} />);
  expect(shown()).toBe('');
});

it('lets a regrouped row take over', () => {
  const { resourceCd, ...row } = { siteKey: 'REGROUP', resourceCd: '306', fhincd: 'P' };
  setPlanningBoardMinutesFailure('305', { ...row, resourceCd }, true);
  render(<Failures siteKey="REGROUP" />);
  expect(shown()).toBe('306 P');
  act(() => setPlanningBoardMinutesFailure('306', { ...row, resourceCd }, false));
  expect(shown()).toBe('');
});

it('reports a shared row under its own machine, not the group representative', async () => {
  save.mockRejectedValue(new Error('network'));
  const items = [{ itemId: 'G', fhincd: 'G', fhinmei: 'G', quantity: 4, originalResourceCd: '306', originalRequiredMinutes: 60 } as GrindingPlanningBoardItem];
  const view = (open: boolean) => <><Failures siteKey="GROUP" />{open && <PlanningBoardResourceMinutesSheet resourceCd="305" siteKey="GROUP" items={items} values={[]} disabled={false} />}</>;
  const { rerender } = render(view(true));
  edit('G');
  rerender(view(false));
  await settle();
  expect(shown()).toBe('306 G');
});
