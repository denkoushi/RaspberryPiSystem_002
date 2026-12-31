// PC 検証場専用。site.sh --site N run --pace=factory finger-gesture [before]
// before は #4292 より前の版を測る時だけ。実機の映像・点列・ボタン配置は使わない。
import assert from 'node:assert/strict';

import { BOARD, closeAll, finish, openDevice, step, waitLocalReady } from './lib.mjs';

// 画像と立体の指先間隔は手首から中指の付け根までの長さを1とした比。
// 仙台01での撮影間隔の50%点68ms・90%点102ms、受信までの50%点115ms・90%点162msに合わせる。
function plan() {
  const trials = [];
  let capture = 0, seq = 0, x = 0, y = 0;
  function trial(kind, n) {
    const frames = [];
    trials.push({ kind, n, frames });
    const interval = () => [68, 34, 68, 68, 102][seq % 5];
    function add(image = 0.55, world = image, dt = interval(), turn = 0) {
      capture += dt;
      const delay = [90, 107, 115, 135, 162, 144, 122, 102, 82, 97][seq % 10];
      // 同じ揺れを新旧で再生。x と y は画面内の絶対位置ではなく手の移動量。
      const jitter = 0.004 * Math.sin(seq * 2.3);
      frames.push({ seq: seq++, capture, at: capture + delay, image, world, turn, x: x + jitter, y: y - jitter / 2 });
    }
    function repeat(count, ratio) { for (let i = 0; i < count; i++) add(ratio); }
    // 最初に左端まで寄せ、以後は左端→右端→左端の往復。速度はコマ数でなく経過時間で決める。
    if (kind === 'pass' && !n) {
      for (let i = 1; i <= 5; i++) { x = 0.055 * (1 - Math.cos(i * Math.PI / 5)) / 2; add(); }
    }
    repeat(7);
    if (kind === 'normal') {
      repeat(5, 0.19);
    } else if (kind === 'brief') {
      // 最初の2コマは近接。5回目だけ、3コマ目も奥行きが安定している。
      add(0.18, 0.24);
      add(0.17, 0.23, [34, 68, 68, 34, 68][n]);
      add(0.23, [0.31, 0.33, 0.35, 0.32, 0.24][n], [68, 34, 68, 68, 68][n], n * 2);
    } else if (kind === 'approach') {
      // 指先が重なって見える場合と1コマだけ近く見える場合も含む。
      add(0.28, 0.37);
      add(0.21, [0.39, 0.32, 0.28][n]);
      add(0.23, 0.34);
    } else if (kind === 'pass') {
      const start = capture;
      while (capture - start < 1360) {
        x = 0.055 * Math.cos((capture + interval() - start) * Math.PI / 680);
        add();
      }
    } else if (kind === 'expired') {
      // 保持期限を超える欠落は操作を中止し、閉じたまま復帰しても押し直さない。
      repeat(4, 0.19);
      for (let i = 0; i < 4; i++) { x += 0.012; add(0.19); }
      repeat(4, 0);
      repeat(4, 0.19);
    } else if (kind === 'drag') {
      if (!n) for (let i = 1; i <= 6; i++) { y = 0.016 * i; add(); }
      repeat(5);
      repeat(4, 0.19);
      for (let i = 0; i < 8; i++) {
        x += (n === 1 ? 1 : -1) * 0.012;
        // 2回目は撮影を1回飛ばし、3回目は手を1コマ見失う。
        if (n === 1 && i === 3) { capture += 34; continue; }
        add(n === 2 && i === 3 ? 0 : 0.19, undefined, n === 2 && (i === 3 || i === 4) ? 34 : 53);
      }
    } else {
      add(0.18, 0.24);
      if (kind === 'lost') add(0, 0, 34);
      add(0.17, 0.23, 34);
      add(0.23, 0.33, kind === 'lost' ? 34 : 68, kind === 'turn' ? 20 : 0);
    }
    repeat(5);
  }
  for (const [kind, count] of Object.entries({ normal: 5, brief: 5, approach: 3, lost: 1, turn: 1, pass: 5, drag: 3, expired: 1 })) {
    for (let i = 0; i < count; i++) trial(kind, i);
  }
  return trials;
}

// 検証場のブラウザ内で実行。受信から先は製品の処理。画面の手前に保存処理のない試験面を置く。
async function exercise(trials) {
  const surface = document.createElement('div');
  surface.style.cssText = 'position:fixed;inset:0;z-index:9997;background:#223';
  for (const offset of [-52, 0, 52]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = offset ? '隣' : '着';
    button.style.cssText = 'position:absolute;top:517px;left:' + (937 + offset) + 'px;width:46px;height:46px';
    surface.append(button);
  }
  document.body.append(surface);
  const cursor = document.querySelector('.will-change-transform');
  if (!cursor || document.elementFromPoint(960, 540) !== surface.children[1]) throw Error('試験面が表示されない');
  const results = [], costs = [], gaps = [], arrivals = [];
  let lastPaint = 0, raf, outside = 0;
  function sample(now) {
    if (lastPaint) gaps.push(now - lastPaint);
    lastPaint = now;
    raf = requestAnimationFrame(sample);
  }
  function record(e) {
    const row = results.at(-1);
    if (!surface.contains(e.target)) { outside++; return; }
    const target = e.target === surface ? '空白' : e.target.textContent;
    if (e.type === 'pointerdown') {
      row.lag = performance.now() - row.start;
      row.x = e.clientX;
    }
    if (e.type === 'pointermove') row.dx = e.clientX - row.x;
    else row.events.push(e.type + target);
  }
  const types = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'click'];
  const agent = window.testAgent;
  // 最初の画面の組み立てと300msの切り替え保護を、定常時のつまみの採点に混ぜない。
  // 画面は手が来ない間にもカメラから応答を受ける。
  for (let i = 0; i < 10; i++) {
    agent.onmessage({ data: JSON.stringify({ type: 'hand', width: 320, height: 240,
      capturedAt: performance.timeOrigin + performance.now() - 115, landmarks: [], worldLandmarks: [] }) });
    await new Promise(ok => setTimeout(ok, 100));
  }
  const origin = performance.now();
  for (const type of types) document.addEventListener(type, record, true);
  raf = requestAnimationFrame(sample);
  try {
    for (const { kind, n, frames } of trials) {
      const row = { kind, n, events: [], dx: 0, sides: '', minX: Infinity, maxX: -Infinity };
      results.push(row);
      for (const f of frames) {
        if (!agent.onmessage) throw Error('手検出の接続が切れた');
        if (row.start === undefined && f.image < 0.3) row.start = origin + f.capture;
        function hand(ratio, angle) {
          if (!ratio) return [];
          const x = 0.5 + f.x, y = 0.8 + f.y;
          const points = [[x, y, 0]];
          for (let i = 1; i <= 4; i++) points.push([x - 0.06 + 0.05 * ratio * i, y - 0.1 * i, 0]);
          for (const dx of [-0.06, 0, 0.05, 0.09]) {
            for (const dy of [0.2, 0.27, 0.34, 0.4]) points.push([x + dx * Math.cos(angle), y - dy, dx * Math.sin(angle)]);
          }
          return points;
        }
        const data = JSON.stringify({ type: 'hand', width: 320, height: 240, seq: f.seq,
          capturedAt: performance.timeOrigin + origin + f.capture,
          landmarks: hand(f.image, 0), worldLandmarks: hand(f.world, f.turn * Math.PI / 180) });
        await new Promise(ok => setTimeout(ok, Math.max(0, origin + f.at - performance.now())));
        const start = performance.now();
        agent.onmessage({ data });
        costs.push(performance.now() - start);
        arrivals.push(start - origin - f.capture);
        if (!cursor.hidden) {
          const box = cursor.getBoundingClientRect();
          const x = box.x + box.width / 2;
          if (!box.width || !cursor.style.transform) continue;
          if (kind === 'pass' && Math.abs(box.y + box.height / 2 - 540) < 23) {
            const side = x < 937 ? 'L' : x > 983 ? 'R' : '';
            if (side && !row.sides.endsWith(side)) row.sides += side;
          }
          if (row.start === undefined && (kind === 'normal' || kind === 'brief')) {
            row.aimError = Math.hypot(x - 960, box.y + box.height / 2 - 540);
          }
          row.minX = Math.min(row.minX, x);
          row.maxX = Math.max(row.maxX, x);
        }
      }
    }
  } finally {
    cancelAnimationFrame(raf);
    for (const type of types) document.removeEventListener(type, record, true);
    surface.remove();
  }
  return { results, costs, gaps, arrivals, outside };
}

const device = await openDevice('sendai01', BOARD);
const page = device.page;
const ready = await step('仙台01役の製番ボードで模擬カメラと手検出を有効化', async () => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: Object.assign(new EventTarget(), {
      enumerateDevices: async () => [{ deviceId: 'test', kind: 'videoinput' }]
    }) });
    const Native = window.WebSocket;
    window.WebSocket = class extends Native {
      constructor(url, ...args) {
        if (String(url) !== 'ws://localhost:7074/stream') return new Native(url, ...args);
        const agent = { close() { agent.onmessage = null; } };
        window.testAgent = agent;
        setTimeout(() => agent.onopen?.(), 0);
        return agent;
      }
    };
  });
  await page.reload();
  await waitLocalReady(device);
  assert.deepEqual(page.viewportSize(), { width: 1920, height: 1080 });
  const toggle = page.locator('#kiosk-dock button').filter({ hasText: '指で入力 OFF' });
  await toggle.waitFor({ state: 'attached', timeout: 30000 });
  await page.locator('[data-planning-board-item-id], [data-gantt-bar-item]').first().waitFor({ state: 'attached', timeout: 60000 });
  await toggle.evaluate(b => b.click());
  await page.waitForFunction(() => window.testAgent?.onmessage && document.querySelector('.will-change-transform'), null, { timeout: 5000 });
});

if (ready) await step('通常5・短く5・寄せる3・開いて5往復・ドラッグ3と見失い・ひねり・長い欠落', async () => {
  const trials = plan();
  const { results, costs, gaps, arrivals, outside } = await page.evaluate(exercise, trials);
  const quantile = (a, q) => a.length ? +[...a].sort((x, y) => x - y)[Math.floor(a.length * q)].toFixed(1) : null;
  const presses = results.filter(r => r.kind === 'normal' || r.kind === 'brief');
  const normal = presses.filter(r => r.kind === 'normal');
  const score = results.map(r => [r.kind, r.n + 1, r.events.join('/') || r.sides, Math.round(r.dx), Math.round(r.minX), Math.round(r.maxX)]);
  console.log(JSON.stringify(score));
  const captures = trials.flatMap(t => t.frames.map(f => f.capture));
  const dt = captures.slice(1).map((t, i) => t - captures[i]);
  console.log(JSON.stringify({ pace: process.env.PACE, frames: costs.length, captureP50: quantile(dt, .5), captureP90: quantile(dt, .9),
    arrivalP50: quantile(arrivals, .5), arrivalP90: quantile(arrivals, .9), handlerP90: quantile(costs, .9),
    normalDownP90: quantile(normal.flatMap(r => r.lag ? [r.lag] : []), .9),
    aimP90: quantile(presses.map(r => r.aimError).filter(Number.isFinite), .9),
    misses: presses.filter(r => !r.events.includes('click着')).length,
    wrongButton: results.filter(r => r.events.includes('pointerdown隣')).length,
    falseDowns: results.filter(r => ['pass', 'approach', 'lost', 'turn'].includes(r.kind) && r.events.length).length,
    draws: gaps.length, above30: gaps.filter(n => n > 30).length, above50: gaps.filter(n => n > 50).length, outside }));
  assert.equal(outside, 0);
  assert.equal(results.length, 24);
  assert.equal(presses.length, 10);
  assert.ok(presses.every(r => Number.isFinite(r.aimError)));
  assert.ok(gaps.length > 0);
  for (const r of results) {
    const label = r.kind + (r.n + 1);
    if (r.kind === 'expired') {
      assert.deepEqual(r.events, ['pointerdown空白', 'pointercancel空白'], label);
    } else if (r.kind === 'drag') {
      assert.deepEqual(r.events, ['pointerdown空白', 'pointerup空白'], label);
      assert.ok((r.n === 1 ? -1 : 1) * r.dx > 46, label);
    } else if (r.kind === 'normal' || (r.kind === 'brief' && (r.n === 4 || process.argv[2] !== 'before'))) {
      assert.deepEqual(r.events, ['pointerdown着', 'pointerup着', 'click着'], label);
    } else {
      assert.deepEqual(r.events, [], label);
      if (r.kind === 'pass') assert.ok(r.sides.includes('LRL'), label);
    }
  }
});
await closeAll();
finish('finger-gesture');
