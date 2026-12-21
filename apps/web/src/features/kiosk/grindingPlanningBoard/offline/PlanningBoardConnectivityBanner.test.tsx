import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { PlanningBoardConnectivityBanner } from './PlanningBoardConnectivityBanner';

afterEach(() => document.getElementById('planning-board-connectivity-slot')?.remove());
function slot() { const element = document.createElement('div'); element.id = 'planning-board-connectivity-slot'; document.body.appendChild(element); return element; }
describe('PlanningBoardConnectivityBanner', () => {
  it('portals the amber banner above the scaled page and formats its fixed server timestamp', () => {
    const target = slot();
    const view = render(<PlanningBoardConnectivityBanner phase="offline" displayedAt={Date.parse('2026-11-10T03:45:00Z')} recoveredUntil={null} />);
    expect(view.container).toBeEmptyDOMElement(); expect(target).toContainElement(screen.getByRole('status'));
    expect(screen.getByRole('status')).toHaveTextContent('圏外つながっていません12:45 の表示');
    expect(screen.getByRole('status')).toHaveAttribute('aria-atomic', 'true');
    expect(screen.getByRole('status')).toHaveStyle({ background: '#fbbf24', color: '#1c1300' });
    view.rerender(<PlanningBoardConnectivityBanner phase="refreshing" displayedAt={null} recoveredUntil={null} />);
    expect(screen.getByRole('status')).toHaveTextContent('--:-- の表示');
  });
  it('shows the recovery text only while its monotonic deadline is present and removes the portal on unmount', () => {
    slot(); const view = render(<PlanningBoardConnectivityBanner phase="online" displayedAt={null} recoveredUntil={123} />);
    expect(screen.getByRole('status')).toHaveTextContent('復帰つながりました');
    expect(screen.getByRole('status')).toHaveStyle({ background: '#34d399', color: '#03251a' });
    view.rerender(<PlanningBoardConnectivityBanner phase="online" displayedAt={null} recoveredUntil={null} />);
    expect(screen.queryByRole('status')).toBeNull();
    view.rerender(<PlanningBoardConnectivityBanner phase="offline" displayedAt={null} recoveredUntil={null} />);
    view.unmount(); expect(screen.queryByRole('status')).toBeNull();
  });
});

it('shows the held count and conflict target even online', () => {
  slot();
  render(<PlanningBoardConnectivityBanner phase="online" displayedAt={null} recoveredUntil={null}
    outbox={{ operations: [], bases: undefined, pendingCount: 2, blocked: false, failed: false, issues: [{ state: 'conflict', targetIds: ['A123'] } as import('@raspi-system/shared-types').PlanningBoardOperation] }} />);
  expect(screen.getByRole('status')).toHaveTextContent('保留 2件競合 A123');
});

it('hides transient sends, shows offline and retry counts and omits zero on storage failure', () => {
  slot();
  const op = { state: 'pending' } as import('@raspi-system/shared-types').PlanningBoardOperation;
  const outbox = { operations: [op], issues: [], bases: undefined, pendingCount: 1, blocked: false, failed: false };
  const props = { phase: 'online' as const, displayedAt: null, recoveredUntil: null, outbox };
  const view = render(<PlanningBoardConnectivityBanner {...props} />);
  expect(screen.queryByRole('status')).toBeNull();
  view.rerender(<PlanningBoardConnectivityBanner {...props} outbox={{ ...outbox, blocked: true }} />);
  expect(screen.getByRole('status')).toHaveTextContent(/^保留 1件$/);
  view.rerender(<PlanningBoardConnectivityBanner {...props} phase="offline" />);
  expect(screen.getByRole('status')).toHaveTextContent('圏外保留 1件');
  view.rerender(<PlanningBoardConnectivityBanner {...props} outbox={{ ...outbox, operations: [{ ...op, retryAt: 0 }] }} />);
  expect(screen.getByRole('status')).toHaveTextContent('保留 1件');
  view.rerender(<PlanningBoardConnectivityBanner {...props} outbox={{ ...outbox, operations: [], failed: true, pendingCount: 0 }} />);
  expect(screen.getByRole('status')).toHaveTextContent(/^端末保存不可$/);
});

it.each([['S123', 'S123'], ['', 'P123']])('prefers the order or part number over an internal id (%s)', (fseiban, expected) => {
  slot();
  const issue = { state: 'failed', targetIds: ['id'] } as import('@raspi-system/shared-types').PlanningBoardOperation;
  const board = { items: [{ itemId: 'id', fseiban, fhincd: 'P123' }] } as unknown as import('@raspi-system/shared-types').GrindingPlanningBoardResponse;
  render(<PlanningBoardConnectivityBanner phase="online" displayedAt={null} recoveredUntil={null}
    outbox={{ operations: [issue], bases: { key: board }, issues: [issue], pendingCount: 1, blocked: false, failed: false }} />);
  expect(screen.getByRole('status')).toHaveTextContent('要修正 ' + expected);
});
