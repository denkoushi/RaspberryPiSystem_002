import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';

import { handLandmarks } from '../../part-measurement/__tests__/handLandmarksFixture';

import { FingerPointerProvider, useFingerInput } from './FingerPointer';

type Point = number[];
// stage5 の撮影・受信時計は同じ timeOrigin からの ms。生の点やファイル名は出力しない。
type Row = [received: number, captured: number, inference: number, handler: number, image: Point[], world: Point[]];
type Chunk = { h: Row[]; c: number[][]; e?: [number, string, number, number, string][] };
type Rect = [number, number, number, number];

function percentile(values: number[], fraction = 0.9) {
  if (!values.length) return null;
  return +[...values].sort((a, b) => a - b)[Math.floor(values.length * fraction)].toFixed(2);
}

function inputStats(rows: Row[]) {
  const hands = rows.filter(r => r[4].length);
  const intervals: number[] = [];
  let last = -1, gaps = 0, lost = 0;
  rows.forEach(([at, capture, , , points], i) => {
    if (!points.length) return;
    if (last >= 0) {
      if (last === i - 1) intervals.push(capture - rows[last][1]);
      else if (at - rows[last][0] < 1000) {
        gaps++;
        lost += i - last - 1;
      }
    }
    last = i;
  });
  return {
    frames: rows.length, hands: hands.length, gaps, lost, captureP50: percentile(intervals, 0.5),
    captureP90: percentile(intervals), deliveryP50: percentile(hands.map(r => r[0] - r[1]), 0.5)
  };
}

function Enable() {
  const finger = useFingerInput()!;
  return finger.camera && <button onClick={() => finger.setEnabled(true)}>ON</button>;
}

const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  if (original) Object.defineProperty(document, 'elementFromPoint', original);
  else Reflect.deleteProperty(document, 'elementFromPoint');
});

async function replay(rows: Row[], rects: Rect[], paintTimes?: number[]) {
  vi.useFakeTimers();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.stubGlobal('innerWidth', 1920);
  vi.stubGlobal('innerHeight', 1080);
  vi.stubGlobal('navigator', Object.create(navigator, {
    mediaDevices: { value: Object.assign(new EventTarget(), {
      enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'usb' }]
    }) }
  }));
  const ws = { onopen: () => {}, onmessage: (_e: { data: string }) => {}, close() {} };
  vi.stubGlobal('WebSocket', vi.fn(function () { return ws; }));
  await act(async () => {
    render(<MemoryRouter><FingerPointerProvider><Enable />
      {rects.map((_, i) => <button key={i} data-aim={i} />)}
    </FingerPointerProvider></MemoryRouter>);
  });
  const buttons = Array.from(document.querySelectorAll<HTMLElement>('[data-aim]'));
  const boxes = rects.map(r => new DOMRect(...r));
  buttons.forEach((el, i) => { el.getBoundingClientRect = () => boxes[i]; });
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: (x: number, y: number) =>
    buttons[boxes.findIndex(b => x >= b.left && x < b.right && y >= b.top && y < b.bottom)] ?? document.body });
  fireEvent.click(screen.getByText('ON'));
  expect(WebSocket).toHaveBeenCalledOnce();
  ws.onopen();
  const cursor = document.querySelector<HTMLElement>('.will-change-transform')!;
  const start = rows[0][0];
  const downs: number[] = [], clicks: number[] = [], pressed: number[] = [];
  let drags = 0, cancels = 0, dragging = false;
  const onDown = (e: Event) => {
    downs.push(performance.now());
    if (e.target instanceof HTMLElement && e.target.hasAttribute('data-aim')) pressed.push(Number(e.target.dataset.aim));
  };
  const onClick = () => clicks.push(performance.now());
  const onCancel = () => { cancels++; };
  document.addEventListener('pointerdown', onDown);
  document.addEventListener('click', onClick);
  document.addEventListener('pointercancel', onCancel);
  const draws: { at: number; x: number; y: number }[] = [];
  function sample() {
    if (!cursor.hidden) {
      const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(cursor.style.transform);
      if (m) draws.push({ at: performance.now(), x: Number(m[1]), y: Number(m[2]) });
    }
  }
  // On the device the observer sampled the cursor before the next paint.
  const pending = new Map<number, FrameRequestCallback>();
  let id = 0, nextPaint = 0;
  if (paintTimes) {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      pending.set(++id, callback);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (key: number) => pending.delete(key));
  } else {
    requestAnimationFrame(function tick() {
      sample();
      requestAnimationFrame(tick);
    });
  }
  function advance(at: number) {
    while (paintTimes && nextPaint < paintTimes.length && paintTimes[nextPaint] < at) {
      const time = paintTimes[nextPaint++];
      if (time < start) continue;
      vi.advanceTimersByTime(Math.round(time - start) - performance.now());
      sample();
      const callbacks = [...pending.values()];
      pending.clear();
      for (const callback of callbacks) callback(performance.now());
    }
    vi.advanceTimersByTime(Math.round(at - start) - performance.now());
  }
  try {
    for (const [at, capture, , , landmarks, worldLandmarks] of rows) {
      advance(at);
      ws.onmessage({ data: JSON.stringify({
        type: 'hand', capturedAt: capture - start + performance.timeOrigin, width: 320, height: 240, landmarks, worldLandmarks
      }) });
      const active = cursor.hasAttribute('data-dragging') && !cursor.hidden;
      if (active && !dragging) drags++;
      dragging = active;
    }
    advance(Math.max(rows.at(-1)![0] + 200, (paintTimes?.at(-1) ?? 0) + 1));
  } finally {
    document.removeEventListener('pointerdown', onDown);
    document.removeEventListener('click', onClick);
    document.removeEventListener('pointercancel', onCancel);
  }
  return { downs, clicks, pressed, drags, cancels, draws };
}

// Same moving-window definition as the 194 s field run in KB-470.
function movement(draws: { at: number; x: number; y: number }[]) {
  let moving = 0, stops = 0;
  const paths: number[] = [];
  const distance = (i: number, j: number) => Math.hypot(draws[i].x - draws[j].x, draws[i].y - draws[j].y);
  for (let i = 5; i < draws.length - 5; i++) {
    if (draws[i + 5].at - draws[i - 5].at > 300) continue;
    const net = distance(i - 5, i + 5);
    if (net < 8) continue;
    moving++;
    if (distance(i, i - 1) < 0.3) stops++;
    let path = 0;
    for (let k = i - 4; k <= i + 5; k++) path += distance(k, k - 1);
    paths.push(path / net);
  }
  return { moving, stops, pathRatioP90: percentile(paths) };
}

function readLocal<T>(path: string, parse: (text: string) => T): T {
  try {
    return parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error('Cannot read local hand recording');
  }
}

if (process.env.FINGER_VERIFY === '1' && !process.env.FINGER_RECORD) throw new Error('FINGER_RECORD required');
if (process.env.FINGER_RECORD) {
  it('reports recorded and replayed results separately', async () => {
    const chunks = readLocal(process.env.FINGER_RECORD!, raw => raw.trim().split('\n').map(line => JSON.parse(line) as Chunk));
    const rows = chunks.flatMap(chunk => chunk.h);
    const draws = chunks.flatMap(chunk => chunk.c);
    const events = chunks.flatMap(chunk => chunk.e ?? []).filter(e => e[0] >= rows[0][0]);
    const rects = process.env.FINGER_RECTS ? readLocal<Rect[]>(process.env.FINGER_RECTS, JSON.parse) : [];
    const result = await replay(rows, rects, draws.map(d => d[0]));
    const observed = draws.map(([at, x, y]) => ({ at, x, y }));
    const recorded = events.filter(e => e[1] === 'pointerdown');
    const differences = result.downs.map((at, i) => Math.abs(at + rows[0][0] - recorded[i]?.[0]));
    const positions = new Map(result.draws.map(d => [d.at, d]));
    const errors = observed.flatMap(d => {
      const simulated = positions.get(Math.round(d.at - rows[0][0]));
      return simulated ? [Math.hypot(simulated.x - d.x, simulated.y - d.y)] : [];
    });
    console.log(JSON.stringify({
      input: inputStats(rows),
      observed: { draws: draws.length, ...movement(observed),
        downs: chunks.some(c => c.e) ? recorded.length : null,
        clicks: chunks.some(c => c.e) ? events.filter(e => e[1] === 'click').length : null },
      simulatedMotion: { paired: errors.length, errorP90: percentile(errors), ...movement(result.draws) },
      replay: { downs: result.downs.length, buttons: result.pressed.length, clicks: result.clicks.length, drags: result.drags,
        cancels: result.cancels, downErrorP90: differences.length === recorded.length ? percentile(differences) : null }
    }));
    expect(result.draws.length).toBeGreaterThan(0);
    if (process.env.FINGER_VERIFY === '1') {
      expect(recorded.length).toBeGreaterThan(0);
      expect(result.downs).toHaveLength(recorded.length);
      expect(Math.max(...differences)).toBeLessThanOrEqual(20);
    }
  });
}

const center: Rect = [938, 518, 44, 44];

if (process.env.FINGER_DETECT === '1') {
  const data = execFileSync('python3', ['../../scripts/perf/finger-detection.py'], {
    encoding: 'utf8', env: { ...process.env, PYTHONPATH: resolve('../../clients/hand-agent') }
  });
  const cases: Record<string, Row[]> = JSON.parse(data);
  for (const [condition, rows] of Object.entries(cases)) {
    it(`runs the Lite tracker on a moving open hand (${condition})`, async () => {
      const result = await replay(rows, [center]);
      console.log(JSON.stringify({
        condition, ...inputStats(rows), inferenceP90: percentile(rows.map(r => r[2])), falseDowns: result.downs.length
      }));
      expect(result.draws.length).toBeGreaterThan(0);
      const visible = condition === 'covered' ? rows.slice(19) : rows.slice(8, 28);
      expect(visible.some(r => r[4].length === 21)).toBe(true);
      expect(result.downs).toHaveLength(0);
    });
  }
}

// Camera-space coordinates and world-space distances vary independently.
// No user landmarks, traces or UI content in these cases.
function sampleHand(offset: number, ratio: number) {
  const x = 0.5 + offset;
  return handLandmarks({ x, y: 0.8, z: 0 }, {
    4: { x: x + 0.2 * ratio, y: 0.4 }, 5: { x: x - 0.08, y: 0.6 },
    9: { y: 0.6 }, 13: { x: x + 0.04, y: 0.6 }, 17: { x: x + 0.08, y: 0.6 },
    6: { y: 0.55 }, 10: { y: 0.55 }, 14: { y: 0.55 }, 18: { y: 0.55 },
    8: { y: 0.4 }, 12: { y: 0.4 }, 16: { y: 0.4 }, 20: { y: 0.4 }
  }).map(p => [p.x, p.y, p.z]);
}

const scenarios = ['click', 'brief', 'open', 'pass', 'drag', 'lost', 'hover'] as const;
type Scenario = typeof scenarios[number];

function sequence(action: Scenario, interval: number) {
  const rows: Row[] = [];
  for (let i = 0; i < 32; i++) {
    const capture = i * interval;
    const received = capture + [80, 95, 90, 105][i % 4];
    // Fixed traces: 99, 106 or 134 ms from the first close frame to the last.
    const lastBrief = interval === 33 ? 15 : 14;
    const end = action === 'brief' ? lastBrief + 1 : action === 'pass' ? 13 : 23;
    const closed = i >= 12 && i < end && action !== 'open';
    const obscured = (action === 'drag' && i === 19) || (action === 'lost' && i >= 17 && i <= 23);
    const drift = action === 'drag' ? Math.max(0, Math.min(6, i - 15)) * 0.014 : 0;
    const x = drift + Math.sin(capture * Math.PI * 0.016) * 0.006;
    const depthNoise = (action === 'brief' && i === end - 1) || action === 'hover';
    const image = sampleHand(x, closed ? 0.2 : 0.55);
    const world = closed && depthNoise ? sampleHand(x, 0.33) : image;
    if (action === 'drag' && i === 17) continue;
    rows.push([received, capture, 0, 0, obscured ? [] : image, obscured ? [] : world]);
  }
  return rows;
}

for (const interval of [33, 53, 67]) {
  for (const action of scenarios) {
    it(`scores ${action} at ${interval} ms`, async () => {
      const rows = sequence(action, interval);
      const result = await replay(rows, [center, [988, 518, 44, 44]]);
      const { clicks, downs, drags, draws, cancels, pressed } = result;
      const expected = action === 'brief' || action === 'click';
      const still = draws.filter(d => d.at > 200 && d.at < 12 * interval);
      const error = still.map(d => Math.hypot(d.x - 960, d.y - 540));
      const meanX = still.reduce((sum, d) => sum + d.x, 0) / still.length;
      console.log(JSON.stringify({
        jitterP90: percentile(still.map(d => Math.abs(d.x - meanX))), action, interval, misses: Number(expected && !clicks.length), falseClicks: Math.max(0, clicks.length - Number(expected)),
        wrongTarget: pressed.filter(i => i !== 0).length, drags, cancels, aimErrorP90: percentile(error),
        downLagMs: downs.length ? downs[0] - (rows[12][1] - rows[0][0]) : null
      }));
      expect(still.length).toBeGreaterThan(0);
      expect(pressed.every(i => i === 0)).toBe(true);
      expect(clicks.length).toBeLessThanOrEqual(Number(expected));
      if (action === 'click') expect(clicks).toHaveLength(1);
      if (action === 'open' || action === 'pass' || action === 'hover') expect(downs).toHaveLength(0);
      if (action === 'drag') {
        expect([drags, cancels]).toEqual([1, 0]);
        expect(draws.some(d => d.x < 930)).toBe(true);
      }
      if (action === 'lost') expect(cancels).toBe(1);
    });
  }
}
