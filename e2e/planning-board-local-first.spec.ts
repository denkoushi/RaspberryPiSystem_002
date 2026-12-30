import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';

import { PLANNING_BOARD_OPERATION_HEADER } from '../packages/shared-types/src/planning-board-conflict.js';

import { seedPlanningBoardSite, type SeededPart } from './helpers/planningBoardLocalFirstData';
import { board, clientPartition, outboxDb, prepareBoardShell, shellCache, snapshotDb, startShellServer, workerSuffix, type ShellState } from './helpers/planningBoardShell';

const root = resolve('apps/web/dist/e2e-planning-board-local-first');
const files = new Set<string>();
test.describe.configure({ mode: 'serial', timeout: 240_000 });

test.beforeAll(() => {
  for (const file of prepareBoardShell(root, 'dist/e2e-planning-board-local-first', 'client-key-planning-board-local-first-default')) files.add(file);
});

const boardApi = '/api/kiosk/production-schedule/grinding-planning-board';
const isContinuation = (req: IncomingMessage) => {
  const url = new URL(req.url!, 'http://localhost');
  return url.pathname === boardApi && Number(url.searchParams.get('cursor')) > 0;
};

type Reached = { method: string; path: string; operationId?: string; status?: number; dropped?: boolean };
type Control = ShellState & { maintenance: boolean; maintenanceServed: number; dropSuccess: number; betweenPages?: () => Promise<void> };

/** Asks for smaller continuation pages, so that a board of several pages needs hundreds of parts instead of thousands. */
const withSmallPages = (req: IncomingMessage) => {
  if (!isContinuation(req)) return req.url!;
  const url = new URL(req.url!, 'http://localhost');
  url.searchParams.set('pageSize', '640');
  return url.pathname + url.search;
};
/** The same for the local terminal: one chunk per answer. */
const withSmallChanges = (body: Buffer) => Buffer.from(JSON.stringify({ ...JSON.parse(body.toString()), maxItems: 1 }));

/** Relays /api to the real API. `dropSuccess` makes the API commit a write but lose the success response; `betweenPages` runs once, before the next continuation page is read. */
function forward(control: Control, reached: Reached[]) {
  let unfinished = false;
  return (req: IncomingMessage, res: ServerResponse, pathname: string) => {
    if (control.maintenance && pathname === '/api/system/deploy-status') {
      control.maintenanceServed++;
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ isMaintenance: true, runId: 'planning-board-e2e' }));
      return;
    }
    const entry: Reached = { method: req.method!, path: pathname, operationId: req.headers[PLANNING_BOARD_OPERATION_HEADER] as string | undefined };
    reached.push(entry);
    const chunks: Buffer[] = [];
    req.on('error', () => undefined);
    res.on('error', () => undefined);
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', async () => {
      const changes = pathname === boardApi + '/changes';
      const betweenPages = isContinuation(req) || (changes && unfinished) ? control.betweenPages : undefined;
      if (betweenPages) {
        control.betweenPages = undefined;
        await betweenPages().catch(() => req.socket.destroy());
      }
      const body = changes ? withSmallChanges(Buffer.concat(chunks)) : Buffer.concat(chunks);
      const headers = { ...req.headers, host: '127.0.0.1:8080', ...(changes ? { 'accept-encoding': 'identity', 'content-length': String(body.length) } : {}) };
      const upstream = httpRequest({ host: '127.0.0.1', port: 8080, method: req.method, path: withSmallPages(req), headers }, answer => {
        entry.status = answer.statusCode;
        if (changes) {
          let tail = '';
          answer.on('data', data => { tail = (tail + data).slice(-200); });
          answer.on('end', () => { unfinished = tail.includes('"complete":false'); });
        }
        if (entry.operationId && answer.statusCode! < 300 && control.dropSuccess > 0) {
          control.dropSuccess--;
          entry.dropped = true;
          answer.resume();
          answer.on('end', () => req.socket.destroy());
          return;
        }
        res.writeHead(answer.statusCode!, answer.headers);
        answer.pipe(res);
      });
      upstream.on('error', () => req.socket.destroy());

      upstream.end(body);
    });
  };
}

const launch = (dir: string) => chromium.launchPersistentContext(dir, { headless: true, viewport: { width: 1920, height: 1080 } });

/** One terminal: its own web server (so its connectivity can be cut), browser profile folder and request log. */
async function startTerminal(clientKey: string) {
  const control: Control = { disconnected: false, unavailable: false, maintenance: false, maintenanceServed: 0, dropSuccess: 0 };
  const reached: Reached[] = [];
  const errors: string[] = [];
  const server = await startShellServer({ root, state: control, api: forward(control, reached) });
  const dir = mkdtempSync(join(tmpdir(), 'planning-board-local-first-'));
  let context: BrowserContext | undefined;
  const profile = `--user-data-dir=${dir}`;
  return {
    clientKey, control, reached, errors, origin: server.origin,
    get context() { return context!; },
    /** `clock` lets a test skip the wait for this page's periodic refresh. `behindMs` runs the device clock slow. */
    async open(path: string, { clock = false, behindMs = 0 } = {}) {
      context = await launch(dir);
      if (behindMs) await context.addInitScript(behind => {
        const now = Date.now;
        Date.now = () => now() - behind;
      }, behindMs);
      // Storage.overrideQuotaForOrigin does not make IndexedDB writes fail in this headless Chromium
      // (getUsageAndQuota reports the override, writes still succeed), so the quota error is injected instead.
      await context.addInitScript(() => {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
          if (this.name === 'devices' && (window as unknown as { quotaFull?: boolean }).quotaFull) throw new DOMException('Quota exceeded', 'QuotaExceededError');
          return put.apply(this, args);
        };
      });
      const page = context.pages()[0];
      if (clock) await page.clock.install();
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(server.origin + path);
      return page;
    },
    async close() { await context?.close(); context = undefined; },
    async kill() {
      context = undefined;
      spawnSync('pkill', ['-KILL', '-f', '--', profile]);
      await expect.poll(() => spawnSync('pgrep', ['-f', '--', profile]).status).toBe(1);
    },
    async dispose() {
      try { await context?.close(); } finally { await server.close(); rmSync(dir, { recursive: true, force: true }); }
    }
  };
}
type Terminal = Awaited<ReturnType<typeof startTerminal>>;

type OutboxRead = { operations: { id: string; type: string; state: string }[]; decisions: { type: string; action: string }[] };
function readOutbox(page: Page, clientKey: string): Promise<OutboxRead> {
  return page.evaluate(async ({ name, partition }) => {
    if (!(await indexedDB.databases()).some(db => db.name === name)) return { operations: [], decisions: [] };
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open(name);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      return await new Promise<OutboxRead>((resolve, reject) => {
        const read = db.transaction('devices').objectStore('devices').get(partition);
        read.onsuccess = () => resolve({
          operations: (read.result?.operations ?? []).map((op: { operationId: string; operationType: string; state: string }) =>
            ({ id: op.operationId, type: op.operationType, state: op.state })),
          decisions: (read.result?.decisions ?? []).map((decision: { operationType: string; action: string }) =>
            ({ type: decision.operationType, action: decision.action }))
        });
        read.onerror = () => reject(read.error);
      });
    } finally { db.close(); }
  }, { name: outboxDb, partition: clientPartition(clientKey) });
}
const pending = (page: Page, clientKey: string) => readOutbox(page, clientKey).then(data => data.operations.length);

function snapshotSaved(page: Page) {
  return page.evaluate(async name => {
    if (!(await indexedDB.databases()).some(db => db.name === name)) return false;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open(name);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      return await new Promise<boolean>((resolve, reject) => {
        const tx = db.transaction(['snapshots', 'parts']);
        const read = tx.objectStore('snapshots').getAll();
        read.onsuccess = () => {
          const head = read.result.at(-1);
          const chunk = head?.chunks.find((part: { count: number }) => part.count > 0);
          if (!head?.complete || !chunk) return resolve(false);
          const part = tx.objectStore('parts').get(chunk.key);
          part.onsuccess = () => resolve(part.result?.items.length > 0);
          part.onerror = () => reject(part.error);
        };
        read.onerror = () => reject(read.error);
      });
    } finally { db.close(); }
  }, snapshotDb);
}

const band = (page: Page) => page.locator('#planning-board-connectivity-slot [role=status]');
const rowOf = (page: Page, part: SeededPart) => page.locator('[data-planning-board-item-id]').filter({ hasText: part.fhincd });
const rankOf = (page: Page, part: SeededPart) => rowOf(page, part).getByRole('button', { name: part.fhinmei + 'の個別指定' });

async function showTable(page: Page, part: SeededPart) {
  const gantt = page.getByRole('button', { name: 'ガント', exact: true });
  await expect(gantt).toBeVisible({ timeout: 30_000 });
  if (await gantt.getAttribute('aria-pressed') === 'true') await gantt.click();
  await expect(rowOf(page, part)).toBeVisible({ timeout: 30_000 });
}

/** Opens a local-operation terminal online and waits until it can restart without the network. */
async function openPrepared(terminal: Terminal, firstPart: SeededPart, options?: { clock?: boolean }) {
  const key = terminal.clientKey;
  const page = await terminal.open(board + '?clientKey=' + key, options);
  const suffix = workerSuffix(key);
  await page.waitForFunction(({ key, suffix }) => localStorage.getItem('kiosk.local-operation.enabled:' + key) === 'true' &&
    Boolean(navigator.serviceWorker.controller?.scriptURL.endsWith(suffix)), { key, suffix }, { timeout: 60_000 });
  await expect.poll(() => page.evaluate(async name => {
    const cache = await caches.open(name);
    return (await cache.match('/index.html')) ? (await cache.keys()).length : 0;
  }, shellCache), { timeout: 60_000 }).toBeGreaterThanOrEqual(files.size + 1);
  await expect.poll(() => snapshotSaved(page), { timeout: 30_000 }).toBe(true);
  await showTable(page, firstPart);
  return page;
}

/** Items the page holds, with every row drawn as for printing (the table normally draws only the visible ones). */
async function shownItems(page: Page) {
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  const ids = await page.locator('tr[data-planning-board-item-id]').evaluateAll(rows => rows.map(row => row.getAttribute('data-planning-board-item-id')));
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  return ids.sort();
}

async function setRank(page: Page, part: SeededPart, rank: number) {
  await rankOf(page, part).click();
  await page.getByRole('button', { name: String(rank), exact: true }).click();
  await expect(rankOf(page, part)).toHaveText(String(rank));
}

async function complete(page: Page, part: SeededPart) {
  await rowOf(page, part).getByRole('button', { name: '完了にする' }).click();
  await expect(rowOf(page, part)).toHaveCount(0);
}

/** Flips a seiban's check box `times` times, so the edits form a chain on one target. */
async function toggleSeiban(page: Page, fseiban: string, times: number) {
  await page.getByRole('button', { name: '製番登録ペインを開く' }).click();
  const toggle = page.getByRole('dialog').getByRole('button', { name: new RegExp('^' + fseiban + '\\s') });
  for (let n = 0; n < times; n++) {
    const next = (await toggle.getAttribute('aria-pressed')) === 'true' ? 'false' : 'true';
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', next);
  }
  await page.getByRole('button', { name: '製番登録ペインを閉じる' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

/** Moves a seiban one place in the registered order; returns once the drawer shows the new order. */
async function moveSeiban(page: Page, fseiban: string, direction: '上' | '下', order: string[]) {
  await page.getByRole('button', { name: '製番登録ペインを開く' }).click();
  const drawer = page.getByRole('dialog');
  await drawer.getByRole('button', { name: `製番${fseiban}を${direction}へ` }).click();
  await expect.poll(() => drawer.getByRole('button', { name: /^製番.+を上へ$/ }).evaluateAll(buttons =>
    buttons.map(button => button.getAttribute('aria-label')!.slice(2, -3)))).toEqual(order);
  await page.getByRole('button', { name: '製番登録ペインを閉じる' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

/** Every operation the terminal got accepted is in the server ledger exactly once, and there are `count` of them. */
function expectAcceptedOnce(terminal: Terminal, truth: Awaited<ReturnType<typeof site.readTruth>>, count: number) {
  const accepted = [...new Set(terminal.reached.filter(entry => entry.operationId && entry.status! < 300).map(entry => entry.operationId!))];
  expect(accepted).toHaveLength(count);
  expect(truth.ledger.filter(row => accepted.includes(row.operationId)).map(row => row.count)).toEqual(accepted.map(() => 1));
}

let site: Awaited<ReturnType<typeof seedPlanningBoardSite>>;
let sendai: Terminal;
let mishima: Terminal;
const part = (code: string) => site.parts.find(item => item.fhincd.endsWith(code))!;

test.beforeEach(async () => {
  site = await seedPlanningBoardSite();
  sendai = await startTerminal(site.terminals.sendai.clientKey);
  mishima = await startTerminal(site.terminals.mishima.clientKey);
});
test.afterEach(async () => {
  try { await Promise.allSettled([sendai?.dispose(), mishima?.dispose()]); } finally { await site?.cleanup(); }
});

test('A: edits made offline survive a killed browser and resolve by operation time after recovery', async () => {
  const [a1, a3, a4, b1, b2] = ['A-P1', 'A-P3', 'A-P4', 'B-P1', 'B-P2'].map(part);
  const fseibanC = site.seibans[2];
  const key = sendai.clientKey;
  let s = await openPrepared(sendai, a1);
  const m = await mishima.open(board + '?clientKey=' + mishima.clientKey, { clock: true });
  await showTable(m, a1);

  sendai.control.disconnected = true;
  await expect(band(s)).toContainText('圏外', { timeout: 45_000 });
  await setRank(m, b1, 5);                       // (b) Mishima edits before Sendai does
  await expect.poll(async () => (await site.readTruth()).ranks[b1.fhincd]).toBe(5);
  await toggleSeiban(s, fseibanC, 3);
  await setRank(s, a1, 3);
  await setRank(s, b1, 3);
  await complete(s, a3);
  await setRank(m, a1, 5);                       // (a) Mishima edits after Sendai did
  await complete(m, b2);                         // (c) a target Sendai never touched
  await expect.poll(async () => (await site.readTruth()).completed).toContain(b2.fhincd);
  expect((await site.readTruth()).ranks[a1.fhincd]).toBe(5);
  await expect.poll(() => pending(s, key)).toBe(6);

  await sendai.kill();
  s = await sendai.open('/kiosk?clientKey=' + key + '&_appRef=1');
  await expect(band(s)).toContainText('保留 6件', { timeout: 45_000 });
  await showTable(s, a1);
  expect((await readOutbox(s, key)).operations).toHaveLength(6);
  await expect(rankOf(s, a1)).toHaveText('3');
  await expect(rankOf(s, b1)).toHaveText('3');
  await expect(rowOf(s, a3)).toHaveCount(0);
  expect((await site.readTruth()).ranks[a1.fhincd]).toBe(5);

  sendai.control.disconnected = false;
  await expect.poll(() => pending(s, key), { timeout: 120_000 }).toBe(0);
  await expect(band(s)).toHaveCount(0, { timeout: 30_000 });
  const truth = await site.readTruth();
  expect(truth.ranks[a1.fhincd]).toBe(5);
  expect(truth.ranks[b1.fhincd]).toBe(3);
  expect(truth.completed.sort()).toEqual([a3.fhincd, b2.fhincd].sort());
  expect(truth.unchecked).toEqual([fseibanC]);
  expectAcceptedOnce(sendai, truth, 5);
  expect((await readOutbox(s, key)).decisions.map(decision => decision.action)).toEqual(expect.arrayContaining(['cancel', 'reapply']));
  const showsResult = async (page: Page) => {
    await expect(rankOf(page, a1)).toHaveText('5', { timeout: 30_000 });
    await expect(rankOf(page, b1)).toHaveText('3');
    await expect(rowOf(page, a4)).toBeVisible();
    await expect(rowOf(page, a3)).toHaveCount(0);
    await expect(rowOf(page, b2)).toHaveCount(0);
  };
  // Neither screen is reloaded: Sendai has caught up by itself, Mishima does at its next periodic refresh.
  await showsResult(s);
  await m.clock.fastForward('05:01');
  await showsResult(m);
  for (const page of [s, m]) {
    await page.reload();
    await showTable(page, a1);
    await showsResult(page);
  }
  expect(sendai.errors).toEqual([]);
});

test('B-E: capacity shortage, terminal change, maintenance and a lost response keep the pending edits and send each once', async () => {
  const [a1, a2, a3, b1] = ['A-P1', 'A-P2', 'A-P3', 'B-P1'].map(part);
  const key = sendai.clientKey;
  let s = await openPrepared(sendai, a1);
  sendai.control.disconnected = true;
  await expect(band(s)).toContainText('圏外', { timeout: 45_000 });
  await setRank(s, a1, 2);
  await setRank(s, a2, 3);
  await setRank(s, b1, 4);
  await expect.poll(() => pending(s, key)).toBe(3);

  await test.step('E: no room left, so a new edit is refused and the saved ones stay', async () => {
    await s.evaluate(() => { (window as unknown as { quotaFull?: boolean }).quotaFull = true; });
    await rankOf(s, a3).click();
    await s.getByRole('button', { name: '5', exact: true }).click();
    await expect(band(s)).toContainText('端末保存不可');
    await expect(rankOf(s, a3)).toHaveText('-');
    expect(await pending(s, key)).toBe(3);
    await s.evaluate(() => { (window as unknown as { quotaFull?: boolean }).quotaFull = false; });
    await expect(band(s)).not.toContainText('端末保存不可');
  });

  await test.step('D: back online during maintenance the edits are kept unsent, and B: a lost response is resent under the same id', async () => {
    const from = sendai.reached.length;
    sendai.control.maintenance = true;
    sendai.control.disconnected = false;
    await expect.poll(() => sendai.control.maintenanceServed, { timeout: 60_000 }).toBeGreaterThanOrEqual(2);
    expect(await pending(s, key)).toBe(3);
    expect(sendai.reached.slice(from).filter(entry => entry.operationId)).toEqual([]);
    sendai.control.dropSuccess = 1;
    sendai.control.maintenance = false;
    await expect.poll(() => pending(s, key), { timeout: 90_000 }).toBe(0);
    const sent = sendai.reached.filter(entry => entry.operationId);
    const lost = sent.find(entry => entry.dropped)!;
    expect(sent.filter(entry => entry.operationId === lost.operationId).map(entry => entry.status)).toEqual([200, 200]);
    expect(new Set(sent.map(entry => entry.operationId)).size).toBe(3);
    const truth = await site.readTruth();
    expect(truth.ranks).toMatchObject({ [a1.fhincd]: 2, [a2.fhincd]: 3, [b1.fhincd]: 4, [a3.fhincd]: null });
    expect(truth.ledger).toHaveLength(3);
    expectAcceptedOnce(sendai, truth, 3);
    expect([a1, a2, b1].map(part => truth.versions[part.itemId])).toEqual([1, 1, 1]);
  });

  await test.step('C: another terminal key in the same profile neither shows nor sends the edits; the original key sends them', async () => {
    sendai.control.disconnected = true;
    await showTable(s, a3);
    await setRank(s, a3, 5);
    await expect.poll(() => pending(s, key)).toBe(1);
    await sendai.kill();
    sendai.control.disconnected = false;
    const from = sendai.reached.length;
    const other = await sendai.open(board + '?clientKey=' + mishima.clientKey);
    await showTable(other, a1);
    await expect(rankOf(other, a3)).toHaveText('-');
    await expect(band(other)).toHaveCount(0);
    expect((await readOutbox(other, key)).operations).toHaveLength(1);
    expect(sendai.reached.slice(from).filter(entry => entry.operationId)).toEqual([]);
    await sendai.kill();
    s = await sendai.open(board + '?clientKey=' + key);
    await expect.poll(() => pending(s, key), { timeout: 60_000 }).toBe(0);
    expect((await site.readTruth()).ranks[a3.fhincd]).toBe(5);
    await showTable(s, a3);
    await expect(rankOf(s, a3)).toHaveText('5');
  });
  expect(sendai.errors).toEqual([]);
});

test('F: the views switch and a shelf drag moves a piece to another machine while offline', async () => {
  const [a1, c1] = ['A-P1', 'C-P1'].map(part);
  const key = sendai.clientKey;
  const s = await openPrepared(sendai, a1);
  sendai.control.disconnected = true;
  await expect(band(s)).toContainText('圏外', { timeout: 45_000 });
  await s.getByRole('button', { name: 'ガント', exact: true }).click();
  const tile = s.getByTestId('planning-shelf-tile-' + c1.itemId);
  if (!await tile.isVisible()) await s.getByRole('button', { name: '製番の棚を開く' }).click();
  const from = (await tile.boundingBox())!;
  // The lane itself, not a bar: outside working hours the bars start tomorrow, beyond the visible day.
  // The lane spans every day, so only its height is usable; aim at the middle of the screen.
  const to = (await s.locator('[data-gantt-lane][data-resource-code="581"]').first().boundingBox())!;
  await s.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await s.mouse.down();
  await s.mouse.move(s.viewportSize()!.width / 2, to.y + to.height / 2, { steps: 12 });
  await expect(s.getByTestId('planning-gantt-insertion')).toBeVisible();
  await s.mouse.up();
  // 'resource-move' is what a terminal stores while placements are switched off.
  await expect.poll(async () => (await readOutbox(s, key)).operations.some(op => op.type === 'placements' || op.type === 'resource-move')).toBe(true);
  await expect(tile).toHaveAccessibleName(/ 581$/);
  await showTable(s, c1);
  // The original assignment is read-only, so an offline terminal must be able to leave it again.
  const allocation = s.getByRole('group', { name: '割当' });
  await allocation.getByRole('button', { name: '元割当' }).click();
  await expect(rankOf(s, a1)).toBeDisabled();
  await allocation.getByRole('button', { name: '別割当' }).click();
  await setRank(s, a1, 2);

  sendai.control.disconnected = false;
  await expect.poll(() => pending(s, key), { timeout: 90_000 }).toBe(0);
  const truth = await site.readTruth();
  expect(truth.resources[c1.fhincd]).toBe('581');
  expect(truth.ranks[a1.fhincd]).toBe(2);
  expectAcceptedOnce(sendai, truth, 2);
  expect(sendai.errors).toEqual([]);
});

test('G: a reorder moves only its own seiban into the current order, and an impossible edit is dropped without stopping the rest', async () => {
  const [a1, a2, b1] = ['A-P1', 'A-P2', 'B-P1'].map(part);
  const [A, B, C] = site.seibans;
  const key = sendai.clientKey;
  const s = await openPrepared(sendai, a1);
  const m = await mishima.open(board + '?clientKey=' + mishima.clientKey);
  await showTable(m, a1);

  sendai.control.disconnected = true;
  await expect(band(s)).toContainText('圏外', { timeout: 45_000 });
  await moveSeiban(m, C, '上', [A, C, B]);
  await complete(m, a2);
  await expect.poll(async () => { const truth = await site.readTruth(); return [truth.seibanOrder, truth.completed]; })
    .toEqual([[A, C, B], [a2.fhincd]]);
  // Sendai is the later one in every edit, but the completed part can no longer take a rank.
  await setRank(s, a2, 4);
  await moveSeiban(s, A, '下', [B, A, C]);
  await setRank(s, b1, 2);
  await expect.poll(() => pending(s, key)).toBe(3);

  sendai.control.disconnected = false;
  await expect.poll(() => pending(s, key), { timeout: 120_000 }).toBe(0);
  await expect(band(s)).toHaveCount(0, { timeout: 30_000 });
  const truth = await site.readTruth();
  expect(truth.seibanOrder).toEqual([C, B, A]);
  expect(truth.ranks).toMatchObject({ [a2.fhincd]: null, [b1.fhincd]: 2 });
  expect(truth.completed).toEqual([a2.fhincd]);
  expectAcceptedOnce(sendai, truth, 2);
  expect((await readOutbox(s, key)).decisions.filter(decision => decision.action === 'cancel')).toHaveLength(1);
  await expect(rowOf(s, a2)).toHaveCount(0);
  await expect(rankOf(s, b1)).toHaveText('2');
  expect(sendai.errors).toEqual([]);
});

for (const { title, behindMs, kept } of [
  { title: 'H: an edit whose time is unknown leaves the other terminal\'s value and still applies where nobody else edited', behindMs: 3_600_000, kept: 5 },
  { title: 'I: a later edit made on a page opened offline wins even after that page is killed', behindMs: 0, kept: 2 }
]) test(title, async () => {
  const [a1, a4, b1] = ['A-P1', 'A-P4', 'B-P1'].map(part);
  const key = sendai.clientKey;
  let s = await openPrepared(sendai, a1);
  const m = await mishima.open(board + '?clientKey=' + mishima.clientKey);
  await showTable(m, a1);

  sendai.control.disconnected = true;
  await expect(band(s)).toContainText('圏外', { timeout: 45_000 });
  await setRank(m, a4, 5);
  await expect.poll(async () => (await site.readTruth()).ranks[a4.fhincd]).toBe(5);
  // A browser started offline has never heard the server's clock, and a second kill loses its own clock too.
  // Only the device clock is left, and it is no use when it disagrees with the server.
  await sendai.kill();
  s = await sendai.open(board + '?clientKey=' + key, { behindMs });
  await showTable(s, a1);
  await setRank(s, a4, 2);
  await setRank(s, b1, 3);
  await expect.poll(() => pending(s, key)).toBe(2);
  await sendai.kill();

  sendai.control.disconnected = false;
  s = await sendai.open(board + '?clientKey=' + key, { behindMs });
  await expect.poll(() => pending(s, key), { timeout: 120_000 }).toBe(0);
  await expect(band(s)).toHaveCount(0, { timeout: 30_000 });
  const truth = await site.readTruth();
  // Sendai edited a4 last, so a known time keeps its 2.
  expect(truth.ranks).toMatchObject({ [a4.fhincd]: kept, [b1.fhincd]: 3 });
  expectAcceptedOnce(sendai, truth, kept === 2 ? 2 : 1);
  const actions = (await readOutbox(s, key)).decisions.map(decision => decision.action);
  if (kept === 2) expect(actions).not.toContain('cancel');
  else expect(actions).toEqual(['cancel']);
  await showTable(s, a1);
  await expect(rankOf(s, a4)).toHaveText(String(kept));
  await expect(rankOf(s, b1)).toHaveText('3');
  expect(sendai.errors).toEqual([]);
});

test('I: a board of several pages is shown whole on both terminals, also when the other terminal edits between two pages', async () => {
  await site.addParts(site.seibans[2], '305', 900); // The first page holds 160 items and the next ones 640 (withSmallPages).
  const [a1, b1] = ['A-P1', 'B-P1'].map(part);
  const pagesRead = (terminal: Terminal) => terminal.reached.filter(entry => entry.path === boardApi && entry.status === 200).length;
  const whole = async (page: Page) => {
    await expect.poll(async () => (await shownItems(page)).length, { timeout: 60_000 }).toBe(site.parts.length);
    expect(new Set(await shownItems(page)).size).toBe(site.parts.length);
  };

  const m = await mishima.open(board + '?clientKey=' + mishima.clientKey, { clock: true });
  await showTable(m, a1);
  await whole(m);
  expect(pagesRead(mishima)).toBeGreaterThanOrEqual(3);

  let edited = 0;
  sendai.control.betweenPages = async () => {
    await setRank(m, a1, 5);
    await expect.poll(async () => (await site.readTruth()).ranks[a1.fhincd]).toBe(5);
    edited++;
  };
  const s = await openPrepared(sendai, a1, { clock: true });
  await whole(s);
  expect(edited).toBe(1);
  // The server may restart the read or finish the version it began; the edit is there at the next periodic refresh at the latest.
  await s.clock.fastForward('05:01');
  await expect(rankOf(s, a1)).toHaveText('5', { timeout: 60_000 });
  await expect(band(s)).toHaveCount(0, { timeout: 30_000 });

  mishima.control.betweenPages = async () => {
    await setRank(s, b1, 3);
    await expect.poll(async () => (await site.readTruth()).ranks[b1.fhincd]).toBe(3);
    edited++;
  };
  await m.reload();
  await showTable(m, a1);
  await whole(m);
  expect(edited).toBe(2);
  await m.clock.fastForward('05:01');
  await expect(rankOf(m, b1)).toHaveText('3', { timeout: 60_000 });
  await whole(m);
  await whole(s);
  expect(sendai.errors).toEqual([]);
  expect(mishima.errors).toEqual([]);
});
