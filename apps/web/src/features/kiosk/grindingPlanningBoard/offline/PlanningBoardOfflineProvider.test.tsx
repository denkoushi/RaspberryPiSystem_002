import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG } from './planningBoardOfflineConfig';
import { usePlanningBoardOffline, useFrozenValue } from './planningBoardOfflineContext';
import { PlanningBoardOfflineProvider } from './PlanningBoardOfflineProvider';
import { setPlanningBoardRefreshPhaseForTest } from './planningBoardRefreshPhase';

const mocks = vi.hoisted(() => ({ get: vi.fn(), board: vi.fn(), aux: vi.fn(), commit: vi.fn() }));
vi.mock('../../../../api/client', () => ({ api: { get: mocks.get }, getResolvedClientKey: () => 'test-device' }));
const config = { ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: true };
const capacity = { status: 200, data: { dailyHoursByResource: { '305': 8 }, runsThroughBreaksResources: [] } };
let current: ReturnType<typeof usePlanningBoardOffline>;
function Harness() {
  const offline = usePlanningBoardOffline();
  current = offline;
  const { registerRead } = offline;
  const [board, setBoard] = useState('old');
  const [aux, setAux] = useState('old');
  useEffect(() => registerRead('board', {
    read: mocks.board, commit: (value) => { mocks.commit('board', value); setBoard(String(value)); }
  }), [registerRead]);
  useEffect(() => registerRead('aux', {
    read: mocks.aux, commit: (value) => { mocks.commit('aux', value); setAux(String(value)); }
  }), [registerRead]);
  return <><span data-testid="phase">{offline.snapshot.phase}</span><span data-testid="data">{useFrozenValue(board)}:{useFrozenValue(aux)}</span>
    <button onClick={() => offline.gate.attempt()}>書き込み</button><p>{offline.notification}</p></>;
}
const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const flush = async () => { await act(async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); }); };
const eventProbe = async () => { fireEvent(window, new Event('online')); await flush(); };
async function online() {
  render(<PlanningBoardOfflineProvider config={config}><Harness /></PlanningBoardOfflineProvider>);
  await flush(); await advance(5000);
  expect(screen.getByTestId('phase')).toHaveTextContent('online');
  mocks.get.mockRejectedValue(new Error('offline'));
}
async function offline() { await online(); await advance(15000); expect(screen.getByTestId('phase')).toHaveTextContent('offline'); }
beforeEach(() => {
  setPlanningBoardRefreshPhaseForTest(0);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  mocks.get.mockReset().mockResolvedValue(capacity);
  mocks.board.mockReset().mockResolvedValue('initial'); mocks.aux.mockReset().mockResolvedValue('initial'); mocks.commit.mockReset();
  const slot = document.createElement('div'); slot.id = 'planning-board-connectivity-slot'; document.body.appendChild(slot);
});
afterEach(() => { setPlanningBoardRefreshPhaseForTest(); document.getElementById('planning-board-connectivity-slot')?.remove(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('PlanningBoardOfflineProvider', () => {
  it('preserves child state when offline support is enabled and disabled', async () => {
    const initial = { ...config, enabled: false };
    function StatefulChild() {
      const [open, setOpen] = useState(false);
      return <><button onClick={() => setOpen(true)}>Open</button>{open && <div role="dialog">Draft</div>}<Harness /></>;
    }
    const view = render(<PlanningBoardOfflineProvider config={initial}><StatefulChild /></PlanningBoardOfflineProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    const dialog = screen.getByRole('dialog');
    expect(mocks.get).not.toHaveBeenCalled();
    view.rerender(<PlanningBoardOfflineProvider config={config}><StatefulChild /></PlanningBoardOfflineProvider>);
    await flush(); await advance(5_000);
    expect(current.enabled).toBe(true);
    expect(current.persistence).toBeNull();
    expect(screen.getByRole('dialog')).toBe(dialog);
    view.rerender(<PlanningBoardOfflineProvider config={initial}><StatefulChild /></PlanningBoardOfflineProvider>);
    await flush();
    expect(current.enabled).toBe(false);
    expect(screen.getByRole('dialog')).toBe(dialog);
    const calls = mocks.get.mock.calls.length;
    await eventProbe(); await advance(config.probeIntervalMs);
    expect(mocks.get).toHaveBeenCalledTimes(calls);
  });

  it('returns true only after a registered read commits', async () => {
    await online();
    mocks.commit.mockClear();
    mocks.aux.mockResolvedValueOnce('updated');
    await act(async () => { expect(await current.refreshRead('aux')).toBe(true); });
    expect(mocks.commit).toHaveBeenCalledExactlyOnceWith('aux', 'updated');
    expect(screen.getByTestId('data')).toHaveTextContent('initial:updated');
    expect(await current.refreshRead('missing')).toBe(false);
  });
  it('returns false when disabled or the gate is closed', async () => {
    const view = render(<PlanningBoardOfflineProvider><Harness /></PlanningBoardOfflineProvider>);
    expect(await current.refreshRead('board')).toBe(false);
    view.unmount();
    await offline();
    mocks.board.mockClear();
    expect(await current.refreshRead('board')).toBe(false);
    expect(mocks.board).not.toHaveBeenCalled();
  });
  it.each(['removed', 'replaced', 'generation', 'aborted', 'abort-rejection'] as const)('returns false without committing a %s read', async (mode) => {
    await online();
    let finish!: (value: string) => void;
    const read = vi.fn((signal: AbortSignal) => new Promise<string>((resolve, reject) => {
      finish = resolve;
      if (mode === 'abort-rejection') signal.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    const commit = vi.fn();
    const unregister = current.registerRead('test', { read, commit });
    const result = current.refreshRead('test');
    if (mode === 'removed') unregister();
    if (mode === 'replaced') current.registerRead('test', { read, commit });
    if (mode === 'generation') vi.spyOn(current.gate, 'generation').mockReturnValue(current.gate.generation() + 1);
    if (mode === 'aborted' || mode === 'abort-rejection') await advance(config.lossAfterMs);
    finish('late');
    expect(await result).toBe(false);
    expect(commit).not.toHaveBeenCalled();
  });
  it.each(['resolve', 'reject'])('ignores an older same-key refresh that finishes last (%s)', async (mode) => {
    await online();
    let finish!: () => void;
    const first = new Promise<string>((resolve, reject) => {
      finish = () => mode === 'resolve' ? resolve('old') : reject(new Error('late failure'));
    });
    const read = vi.fn().mockReturnValueOnce(first).mockResolvedValueOnce('new');
    const commit = vi.fn();
    current.registerRead('test', { read, commit });
    const older = current.refreshRead('test');
    expect(await current.refreshRead('test')).toBe(true);
    finish();
    expect(await older).toBe(false);
    expect(commit).toHaveBeenCalledExactlyOnceWith('new');
  });

  it('preserves read failures as rejections without committing', async () => {
    await online();
    const error = new Error('read failed');
    mocks.aux.mockRejectedValueOnce(error);
    mocks.commit.mockClear();
    await expect(current.refreshRead('aux')).rejects.toBe(error);
    expect(mocks.commit).not.toHaveBeenCalled();
  });
  it('displays loaded data during bootstrapping before a successful probe', async () => {
    mocks.get.mockReturnValue(new Promise(() => undefined));
    render(<PlanningBoardOfflineProvider config={config}><Harness /></PlanningBoardOfflineProvider>);
    await flush();
    expect(current.snapshot.phase).toBe('bootstrapping');
    expect(screen.getByTestId('data')).toHaveTextContent('initial:initial');
    expect(current.gate.canWrite()).toBe(false);
  });
  it('allows writes after one probe and the full startup load without waiting five seconds', async () => {
    render(<PlanningBoardOfflineProvider config={config}><Harness /></PlanningBoardOfflineProvider>);
    await flush();
    expect(current.snapshot.phase).toBe('online');
    fireEvent.click(screen.getByRole('button', { name: '書き込み' }));
    expect(current.gate.canWrite()).toBe(true);
    expect(screen.queryByText('圏外のため操作できません')).toBeNull();
    expect(mocks.get).toHaveBeenCalledTimes(1);
  });
  it('starts independent startup reads while the board is pending', async () => {
    let finish!: (value: string) => void;
    mocks.board.mockReturnValueOnce(new Promise<string>((resolve) => { finish = resolve; }));
    render(<PlanningBoardOfflineProvider config={config}><Harness /></PlanningBoardOfflineProvider>);
    await flush();
    expect(mocks.board).toHaveBeenCalledTimes(1);
    expect(mocks.aux).toHaveBeenCalledTimes(1);
    expect(mocks.commit).not.toHaveBeenCalled();

    await act(async () => finish('fresh board'));
    expect(mocks.commit.mock.calls).toEqual([['board', 'fresh board'], ['aux', 'initial']]);
  });
  it('retries failed startup reads on a later successful probe without overlapping pending reads', async () => {
    mocks.board.mockRejectedValueOnce(new Error('startup failure'));
    render(<PlanningBoardOfflineProvider config={config}><Harness /></PlanningBoardOfflineProvider>);
    await flush();
    expect(current.snapshot.phase).toBe('bootstrapping');
    await advance(4999); expect(mocks.board).toHaveBeenCalledTimes(1);
    let finish!: (value: string) => void;
    mocks.board.mockReturnValueOnce(new Promise<string>((resolve) => { finish = resolve; }));
    await advance(1); expect(mocks.board).toHaveBeenCalledTimes(2);
    await advance(5000); expect(mocks.board).toHaveBeenCalledTimes(2);
    await act(async () => finish('retried')); await flush();
    expect(current.snapshot.phase).toBe('online');
    expect(screen.getByTestId('data')).toHaveTextContent('retried:initial');
  });

  it('waits for a successful probe before retrying and stops startup at forty-five seconds', async () => {
    mocks.board.mockRejectedValue(new Error('startup failure'));
    mocks.get.mockRejectedValue(new Error('probe failure'));
    render(<PlanningBoardOfflineProvider config={config}><Harness /></PlanningBoardOfflineProvider>);
    await flush(); await advance(5000);
    expect(mocks.board).toHaveBeenCalledTimes(1);
    mocks.get.mockResolvedValue(capacity);
    await advance(5000); expect(mocks.board).toHaveBeenCalledTimes(2);
    expect(current.snapshot.phase).toBe('bootstrapping');
    await advance(34999);
    expect(current.snapshot.phase).toBe('bootstrapping');
    await advance(1);
    expect(current.snapshot.phase).toBe('offline');
  });
  it('cancels a pending startup retry on unmount and ignores its late result', async () => {
    mocks.board.mockRejectedValueOnce(new Error('startup failure'));
    const view = render(<PlanningBoardOfflineProvider config={config}><Harness /></PlanningBoardOfflineProvider>);
    await flush();
    let finish!: (value: string) => void; let signal!: AbortSignal;
    mocks.board.mockImplementation((abort: AbortSignal) => { signal = abort; return new Promise<string>((resolve) => { finish = resolve; }); });
    await advance(5000); expect(mocks.board).toHaveBeenCalledTimes(2);
    view.unmount(); expect(signal.aborted).toBe(true);
    await act(async () => finish('late')); await flush(); await advance(10000);
    expect(mocks.commit).not.toHaveBeenCalled(); expect(mocks.board).toHaveBeenCalledTimes(2);
  });
  it('keeps its controller active across StrictMode effect replay', async () => {
    render(<StrictMode><PlanningBoardOfflineProvider config={config}><Harness /></PlanningBoardOfflineProvider></StrictMode>);
    await flush(); await advance(5000);
    expect(current.snapshot.phase).toBe('online'); expect(current.gate.canWrite()).toBe(true);
    mocks.get.mockRejectedValue(new Error('offline'));
    await advance(15000); expect(current.snapshot.phase).toBe('offline'); expect(current.gate.canWrite()).toBe(false);
  });
  it('does nothing when disabled, including probes, registration and the write gate', async () => {
    render(<PlanningBoardOfflineProvider><Harness /></PlanningBoardOfflineProvider>);
    await advance(60000);
    expect(mocks.get).not.toHaveBeenCalled(); expect(mocks.board).not.toHaveBeenCalled();
    expect(current.gate.attempt()).toBe(true); expect(screen.queryByRole('status')).toBeNull();
  });
  it('leaves display and writes unchanged at 14.9 seconds, then closes the gate and shows the banner at 15 seconds', async () => {
    await online();
    const before = screen.getByTestId('data').textContent;
    await advance(14900);
    expect(current.gate.canWrite()).toBe(true); expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByTestId('data')).toHaveTextContent(before!);
    await advance(100);
    expect(current.gate.canWrite()).toBe(false);
    expect(screen.getByRole('status')).toHaveTextContent('圏外つながっていません--:-- の表示');
    expect(screen.getByTestId('data')).toHaveTextContent(before!);
  });
  it('shows a rejected-write notification for two seconds', async () => {
    await offline(); fireEvent.click(screen.getByRole('button', { name: '書き込み' }));
    expect(screen.getByText('圏外のため操作できません')).toBeInTheDocument();
    await advance(1999); expect(screen.getByText('圏外のため操作できません')).toBeInTheDocument();
    await advance(1); expect(screen.queryByText('圏外のため操作できません')).toBeNull();
  });
  it('requires two probes and stages every participant before publishing, then clears the green banner after three seconds', async () => {
    await offline(); mocks.get.mockResolvedValue(capacity);
    let finish!: (value: string) => void;
    mocks.board.mockResolvedValue('fresh'); mocks.aux.mockReturnValue(new Promise<string>((resolve) => { finish = resolve; }));
    mocks.commit.mockClear();
    await eventProbe(); expect(current.snapshot.phase).toBe('offline');
    await eventProbe(); expect(current.snapshot.phase).toBe('refreshing');
    expect(current.gate.canWrite()).toBe(false); expect(mocks.commit).not.toHaveBeenCalled();
    expect(screen.getByTestId('data')).toHaveTextContent('initial:initial');
    await act(async () => finish('fresh')); await flush();
    expect(screen.getByTestId('data')).toHaveTextContent('fresh:fresh');
    expect(current.gate.canWrite()).toBe(true); expect(screen.getByRole('status')).toHaveTextContent('復帰つながりました');
    await advance(2999); expect(screen.getByRole('status')).toBeInTheDocument();
    await advance(1); expect(screen.queryByRole('status')).toBeNull();
    expect(mocks.get).toHaveBeenCalledWith(expect.stringContaining('/resource-capacity'), expect.objectContaining({ timeout: 3000, headers: { 'Cache-Control': 'no-cache, no-store', Pragma: 'no-cache' } }));
  });
  it('excludes chips from the required recovery reads', async () => {
    await offline();
    let finish!: (value: string) => void;
    mocks.board.mockReturnValueOnce(new Promise<string>((resolve) => { finish = resolve; }));
    const read = vi.fn(async () => 'chips');
    current.registerRead('chips', { read, commit: (value) => mocks.commit('chips', value) });
    mocks.commit.mockClear();
    mocks.get.mockResolvedValue(capacity);
    await eventProbe(); await eventProbe();
    expect(current.snapshot.phase).toBe('refreshing');
    expect(read).not.toHaveBeenCalled();

    await act(async () => finish('fresh board'));
    expect(read).not.toHaveBeenCalled();
    expect(current.gate.canWrite()).toBe(true);
    expect(mocks.commit.mock.calls).toEqual([['board', 'fresh board'], ['aux', 'initial']]);
  });
  it('aborts pending refresh reads and commits nothing when an independent read fails', async () => {
    await offline();
    let signal!: AbortSignal;
    mocks.board.mockImplementationOnce((abort: AbortSignal) => new Promise<string>((_resolve, reject) => {
      signal = abort;
      signal.addEventListener('abort', () => reject(new Error('board aborted')), { once: true });
    }));
    mocks.aux.mockRejectedValueOnce(new Error('aux failure'));
    mocks.commit.mockClear();
    mocks.get.mockResolvedValue(capacity);
    await eventProbe(); await eventProbe();

    expect(signal.aborted).toBe(true);
    expect(current.snapshot.phase).toBe('offline');
    expect(mocks.commit).not.toHaveBeenCalled();
    expect(screen.getByTestId('data')).toHaveTextContent('initial:initial');
  });
  it.each(['bootstrapping', 'refreshing'] as const)('reads again instead of going offline when the server reports changed data during %s', async (phase) => {
    if (phase === 'refreshing') await offline();
    mocks.get.mockResolvedValue(capacity);
    const changed = { isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_SNAPSHOT' } } };
    mocks.board.mockReset().mockRejectedValueOnce(changed).mockRejectedValueOnce(changed).mockResolvedValue('fresh');
    mocks.aux.mockResolvedValue('fresh');
    mocks.commit.mockClear();
    if (phase === 'refreshing') { await eventProbe(); await eventProbe(); }
    else { render(<PlanningBoardOfflineProvider config={config}><Harness /></PlanningBoardOfflineProvider>); await flush(); }
    expect(current.snapshot.phase).toBe(phase);
    await advance(1000); expect(current.snapshot.phase).toBe(phase);
    await advance(1000); await flush();
    expect(mocks.board).toHaveBeenCalledTimes(3);
    expect(current.snapshot.phase).toBe('online');
    expect(screen.getByTestId('data')).toHaveTextContent('fresh:fresh');
  });
  it('still goes offline when a refresh read fails for another reason', async () => {
    await offline(); mocks.get.mockResolvedValue(capacity);
    mocks.board.mockReset().mockRejectedValue({ isAxiosError: true, response: { status: 500, data: {} } });
    await eventProbe(); await eventProbe();
    expect(current.snapshot.phase).toBe('offline');
  });
  it('allows a 20s replacement read after 35s of successful probes', async () => {
    mocks.board.mockReturnValue(new Promise(() => {}));
    render(<PlanningBoardOfflineProvider config={config}><Harness /></PlanningBoardOfflineProvider>);
    await flush();
    await advance(35_000);
    const commit = vi.fn();
    current.registerRead('board', { read: () => new Promise(resolve => setTimeout(() => resolve('chosen'), 20_000)), commit });
    await flush();
    await advance(20_000);
    expect(current.snapshot.phase).toBe('online');
    expect(commit).toHaveBeenCalledWith('chosen');
  });

  it('goes offline after 15s without success despite a replacement read', async () => {
    mocks.get.mockRejectedValue(new Error('offline'));
    mocks.board.mockReturnValue(new Promise(() => {}));
    mocks.aux.mockReturnValue(new Promise(() => {}));
    render(<PlanningBoardOfflineProvider config={config}><Harness /></PlanningBoardOfflineProvider>);
    await flush();
    await advance(10_000);
    current.registerRead('board', { read: mocks.board, commit: mocks.commit });
    await flush();
    expect(mocks.board).toHaveBeenCalledTimes(2);
    await advance(5_000);
    expect(current.snapshot.phase).toBe('offline');
  });

  it('aborts a hanging refresh at forty-five seconds despite successful probes and ignores its later result', async () => {
    await offline(); mocks.get.mockResolvedValue(capacity);
    let finish!: (value: string) => void; let signal!: AbortSignal;
    mocks.board.mockImplementation((abort: AbortSignal) => { signal = abort; return new Promise<string>((resolve) => { finish = resolve; }); });
    mocks.commit.mockClear(); await eventProbe(); await eventProbe();
    expect(current.snapshot.phase).toBe('refreshing');
    await advance(44999);
    expect(current.snapshot.phase).toBe('refreshing'); expect(signal.aborted).toBe(false);
    await advance(1);
    expect(current.snapshot.phase).toBe('offline'); expect(signal.aborted).toBe(true);
    await act(async () => finish('late')); await flush();
    expect(mocks.commit).not.toHaveBeenCalled(); expect(current.gate.canWrite()).toBe(false);
  });
  it.each(['bootstrapping', 'refreshing'] as const)('publishes a slow full read during %s with successful probes', async (phase) => {
    if (phase === 'refreshing') await offline();
    mocks.get.mockResolvedValue(capacity);
    let finish!: (value: string) => void;
    mocks.board.mockResolvedValue('fresh');
    mocks.aux.mockReturnValue(new Promise<string>((resolve) => { finish = resolve; }));
    mocks.commit.mockClear();
    if (phase === 'refreshing') { await eventProbe(); await eventProbe(); }
    else { render(<PlanningBoardOfflineProvider config={config}><Harness /></PlanningBoardOfflineProvider>); await flush(); }
    await advance(44000);
    expect(current.snapshot.phase).toBe(phase);
    expect(mocks.commit).not.toHaveBeenCalled();
    await act(async () => finish('fresh')); await flush();
    expect(current.snapshot.phase).toBe('online');
    expect(screen.getByTestId('data')).toHaveTextContent('fresh:fresh');
  });

  it.each(['bootstrapping', 'refreshing'] as const)('aborts %s after fifteen seconds without a successful connection', async (phase) => {
    if (phase === 'refreshing') await offline();
    mocks.get.mockResolvedValue(capacity);
    let signal!: AbortSignal;
    mocks.board.mockImplementation((abort: AbortSignal) => { signal = abort; return new Promise(() => undefined); });
    if (phase === 'refreshing') { await eventProbe(); await eventProbe(); }
    else { render(<PlanningBoardOfflineProvider config={config}><Harness /></PlanningBoardOfflineProvider>); await flush(); }
    mocks.get.mockRejectedValue(new Error('offline'));
    await advance(14999);
    expect(current.snapshot.phase).toBe(phase); expect(signal.aborted).toBe(false);
    await advance(1);
    expect(current.snapshot.phase).toBe('offline'); expect(signal.aborted).toBe(true);
  });

  it('aborts a refresh and stops probes on unmount', async () => {
    const view = render(<PlanningBoardOfflineProvider config={config}><Harness /></PlanningBoardOfflineProvider>);
    await flush(); await advance(5000); mocks.get.mockRejectedValue(new Error('offline')); await advance(15000);
    let signal!: AbortSignal;
    mocks.board.mockImplementation((abort: AbortSignal) => { signal = abort; return new Promise(() => undefined); });
    mocks.get.mockResolvedValue(capacity); await eventProbe(); await eventProbe();
    const probes = mocks.get.mock.calls.length;
    view.unmount(); expect(signal.aborted).toBe(true);
    await advance(30000); expect(mocks.get).toHaveBeenCalledTimes(probes);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
