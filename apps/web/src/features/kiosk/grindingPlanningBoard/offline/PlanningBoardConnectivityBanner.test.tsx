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

it('shows only the held count during conflict resolution', () => {
  slot();
  render(<PlanningBoardConnectivityBanner phase="online" displayedAt={null} recoveredUntil={null}
    outbox={{ operations: [], bases: undefined, pendingCount: 2, blocked: false, failed: false, issues: [{ state: 'conflict', targetIds: ['A123'] } as import('@raspi-system/shared-types').PlanningBoardOperation] }} />);
  expect(screen.getByRole('status')).toHaveTextContent(/^保留 2件$/);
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

it('tells the side panes how much the band covers only while it is shown', () => {
  slot();
  const band = () => document.documentElement.style.getPropertyValue('--planning-board-top-band');
  const props = { displayedAt: null, recoveredUntil: null };
  const view = render(<PlanningBoardConnectivityBanner {...props} phase="offline" />);
  expect(band()).toBe('52px');
  view.rerender(<PlanningBoardConnectivityBanner {...props} phase="online" />);
  expect(band()).toBe('');
  view.rerender(<PlanningBoardConnectivityBanner {...props} phase="offline" />);
  view.unmount();
  expect(band()).toBe('');
});

it('removes the band when automatic recovery finishes', () => {
  slot();
  const issue = { state: 'failed', targetIds: ['id'] } as import('@raspi-system/shared-types').PlanningBoardOperation;
  const props = { phase: 'online' as const, displayedAt: null, recoveredUntil: null };
  const outbox = { operations: [issue], bases: {}, issues: [issue], pendingCount: 1, blocked: false, failed: false };
  const view = render(<PlanningBoardConnectivityBanner {...props} outbox={outbox} />);
  expect(screen.getByRole('status')).toHaveTextContent(/^保留 1件$/);
  view.rerender(<PlanningBoardConnectivityBanner {...props} outbox={{ ...outbox, operations: [], issues: [], pendingCount: 0 }} />);
  expect(screen.queryByRole('status')).toBeNull();
});
