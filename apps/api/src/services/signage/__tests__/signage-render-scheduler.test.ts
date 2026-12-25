import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SignageRenderer } from '../signage.renderer.js';
import { SignageRenderScheduler } from '../signage-render-scheduler.js';

const renderResult = {
  renderedAt: new Date('2026-01-01T00:00:00.000Z'),
  filename: 'current.jpg',
  clientKeysRendered: 0,
};

describe('SignageRenderScheduler deploy lifecycle', () => {
  const schedulers: SignageRenderScheduler[] = [];

  afterEach(async () => {
    while (schedulers.length > 0) {
      await schedulers.pop()?.pauseForDeploy(1_000);
    }
  });

  it('acknowledges in-process resume only after the scheduler is active', async () => {
    const renderer = {
      renderCurrentContent: vi.fn(async () => renderResult),
    } as unknown as SignageRenderer;
    const scheduler = new SignageRenderScheduler(renderer, 3_600);
    schedulers.push(scheduler);

    await scheduler.resumeAfterDeploy();

    expect(scheduler.isRunning()).toBe(true);
    expect(renderer.renderCurrentContent).toHaveBeenCalledOnce();
    await scheduler.pauseForDeploy();
    expect(scheduler.isRunning()).toBe(false);
  });

  it('waits for an in-flight render before acknowledging pause', async () => {
    let completeRender: ((value: typeof renderResult) => void) | undefined;
    const renderer = {
      renderCurrentContent: vi.fn(() => new Promise<typeof renderResult>((resolve) => {
        completeRender = resolve;
      })),
    } as unknown as SignageRenderer;
    const scheduler = new SignageRenderScheduler(renderer, 3_600);
    schedulers.push(scheduler);
    await scheduler.resumeAfterDeploy();

    let pauseCompleted = false;
    const pause = scheduler.pauseForDeploy(1_000).then(() => {
      pauseCompleted = true;
    });
    await Promise.resolve();
    expect(pauseCompleted).toBe(false);

    completeRender?.(renderResult);
    await pause;
    expect(pauseCompleted).toBe(true);
    expect(scheduler.isRunning()).toBe(false);
  });

  it('rejects resume when no scheduler implementation becomes active', async () => {
    const renderer = {
      renderCurrentContent: vi.fn(async () => renderResult),
    } as unknown as SignageRenderer;
    const scheduler = new SignageRenderScheduler(renderer, 3_600);
    schedulers.push(scheduler);
    vi.spyOn(scheduler, 'start').mockImplementation(() => undefined);

    await expect(scheduler.resumeAfterDeploy()).rejects.toThrow(
      'Signage render scheduler did not become active'
    );
  });

  it('runs the pre-render task before rendering and still renders when it fails', async () => {
    const order: string[] = [];
    const renderer = {
      renderCurrentContent: vi.fn(async () => {
        order.push('render');
        return renderResult;
      }),
    } as unknown as SignageRenderer;
    const preRenderTask = vi.fn(async () => {
      order.push('pre');
      throw new Error('capture failed');
    });
    const scheduler = new SignageRenderScheduler(renderer, 3_600, preRenderTask);
    schedulers.push(scheduler);

    await scheduler.resumeAfterDeploy();
    await vi.waitFor(() => expect(renderer.renderCurrentContent).toHaveBeenCalledOnce());

    expect(order).toEqual(['pre', 'render']);
  });
});

describe('SignageRenderScheduler clock-aligned timer', () => {
  const origin = Date.parse('2026-01-01T00:00:00.000Z');
  let scheduler: SignageRenderScheduler;

  /** 00:10 に始める。drawnAt は描いた時刻(00:00 からの秒)。 */
  function startAt10s() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(origin + 10_000);
    const drawnAt: number[] = [];
    const render = vi.fn(async () => {
      drawnAt.push((Date.now() - origin) / 1_000);
      return renderResult;
    });
    scheduler = new SignageRenderScheduler({ renderCurrentContent: render } as unknown as SignageRenderer, 30);
    return { drawnAt, render };
  }

  /** 次の描画を、release を呼ぶまで終わらせない。 */
  function holdNextRender(render: ReturnType<typeof startAt10s>['render']) {
    let release = () => {};
    render.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve(renderResult);
    }));
    return () => release();
  }

  const advanceTo = (second: number) => vi.advanceTimersByTimeAsync(origin + second * 1_000 - Date.now());

  afterEach(async () => {
    scheduler.stop();
    await vi.advanceTimersByTimeAsync(0);
    vi.useRealTimers();
  });

  // setSystemTime は時計だけを進め、予約済みタイマーの残り時間は変えないので、起きる時刻がずれる。
  it.each([
    ['on time', 0, [10, 30, 60, 90]],
    ['a few seconds late', 5_000, [10, 35, 60, 90]],
    ['several intervals late', 95_000, [10, 125, 150, 180]],
    ['a few milliseconds early', -5, [10, 29.995, 60, 90]],
  ])('draws once per slot when the timer wakes %s', async (_label, jumpMs, expected) => {
    const { drawnAt } = startAt10s();
    scheduler.start();
    vi.setSystemTime(Date.now() + jumpMs);

    await vi.advanceTimersToNextTimerAsync();
    await advanceTo(expected[expected.length - 1]);

    expect(drawnAt).toEqual(expected);
  });

  it('neither overlaps nor catches up slots that arrive while a render is running', async () => {
    const { drawnAt, render } = startAt10s();
    const release = holdNextRender(render);
    scheduler.start();

    await advanceTo(100);
    expect(render).toHaveBeenCalledOnce();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(render).toHaveBeenCalledOnce();

    await advanceTo(120);
    expect(render).toHaveBeenCalledTimes(2);
    expect(drawnAt).toEqual([120]);
  });

  it('leaves no timer and draws nothing after pauseForDeploy', async () => {
    const { render } = startAt10s();
    scheduler.start();
    await vi.advanceTimersByTimeAsync(0);

    await scheduler.pauseForDeploy();

    expect(scheduler.isRunning()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    await advanceTo(120);
    expect(render).toHaveBeenCalledOnce();
  });

  it('keeps a single timer across repeated start and none after stop during a render', async () => {
    const { render } = startAt10s();
    const release = holdNextRender(render);
    scheduler.start();
    scheduler.start();
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(0);

    scheduler.stop();
    expect(vi.getTimerCount()).toBe(0);
    release();
    await advanceTo(120);
    expect(render).toHaveBeenCalledOnce();
  });
});
