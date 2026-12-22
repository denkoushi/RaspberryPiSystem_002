import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';

import { seedPlanningBoardSite, type SeededPart } from './helpers/planningBoardLocalFirstData';
import { board, prepareBoardShell, startShellServer, type ShellState } from './helpers/planningBoardShell';

const root = resolve('apps/web/dist/e2e-planning-board-local-first');
const files = new Set<string>();
const operationHeader = 'x-planning-board-operation-id';
test.describe.configure({ mode: 'serial', timeout: 240_000 });

test.beforeAll(() => {
  for (const file of prepareBoardShell(root, 'dist/e2e-planning-board-local-first', 'client-key-planning-board-local-first-default')) files.add(file);
});

type Reached = { method: string; path: string; operationId?: string; status?: number; dropped?: boolean };
type Control = ShellState & { maintenance: boolean; maintenanceServed: number; dropSuccess: number };

/** Relays /api to the real API. `dropSuccess` makes the API commit a write but lose the success response. */
function forward(control: Control, reached: Reached[]) {
  return (req: IncomingMessage, res: ServerResponse, pathname: string) => {
    if (control.maintenance && pathname === '/api/system/deploy-status') {
      control.maintenanceServed++;
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ isMaintenance: true, runId: 'planning-board-e2e' }));
      return;
    }
    const entry: Reached = { method: req.method!, path: pathname, operationId: req.headers[operationHeader] as string | undefined };
    reached.push(entry);
    const chunks: Buffer[] = [];
    req.on('error', () => undefined);
    res.on('error', () => undefined);
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const upstream = httpRequest({ host: '127.0.0.1', port: 8080, method: req.method, path: req.url, headers: { ...req.headers, host: '127.0.0.1:8080' } }, answer => {
        entry.status = answer.statusCode;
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

      upstream.end(Buffer.concat(chunks));
    });
  };
}

const launch = (dir: string) => chromium.launchPersistentContext(dir, { headless: true, viewport: { width: 1920, height: 1080 } });

/** One terminal: its own web server (so its connectivity can be cut), browser profile folder and request log. */
async function startTerminal(apiKey: string) {
  const control: Control = { disconnected: false, unavailable: false, maintenance: false, maintenanceServed: 0, dropSuccess: 0 };
  const reached: Reached[] = [];
  const errors: string[] = [];
  const server = await startShellServer({ root, state: control, api: forward(control, reached) });
  const dir = mkdtempSync(join(tmpdir(), 'planning-board-local-first-'));
  let context: BrowserContext | undefined;
  const profile = `--user-data-dir=${dir}`;
  return {
    apiKey, control, reached, errors, origin: server.origin,
    get context() { return context!; },
    async open(path: string) {
      context = await launch(dir);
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

type OutboxRead = { operations: { id: string; type: string; state: string }[]; decisions: string[] };
function readOutbox(page: Page, apiKey: string): Promise<OutboxRead> {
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
          decisions: (read.result?.decisions ?? []).map((decision: { action: string }) => decision.action)
        });
        read.onerror = () => reject(read.error);
      });
    } finally { db.close(); }
  }, { name: 'kiosk-planning-board-outbox', partition: createHash('sha256').update(apiKey).digest('hex') });
}
const pending = (page: Page, apiKey: string) => readOutbox(page, apiKey).then(data => data.operations.length);

function snapshotSaved(page: Page) {
  return page.evaluate(async () => {
    if (!(await indexedDB.databases()).some(db => db.name === 'kiosk-planning-board-offline')) return false;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('kiosk-planning-board-offline');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      return await new Promise<boolean>((resolve, reject) => {
        const read = db.transaction('snapshots').objectStore('snapshots').getAll();
        read.onsuccess = () => resolve(read.result.some(snapshot => snapshot.complete && snapshot.board.items.length > 0));
        read.onerror = () => reject(read.error);
      });
    } finally { db.close(); }
  });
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
async function openPrepared(terminal: Terminal, firstPart: SeededPart) {
  const key = terminal.apiKey;
  const page = await terminal.open(board + '?clientKey=' + key);
  const suffix = '/kiosk-offline-sw.js?boardShell=1&clientHash=' + createHash('sha256').update(key).digest('hex').slice(0, 32);
  await page.waitForFunction(({ key, suffix }) => localStorage.getItem('kiosk.local-operation.enabled:' + key) === 'true' &&
    Boolean(navigator.serviceWorker.controller?.scriptURL.endsWith(suffix)), { key, suffix }, { timeout: 60_000 });
  await expect.poll(() => page.evaluate(async () => {
    const cache = await caches.open('kiosk-planning-board-shell-v1');
    return (await cache.match('/index.html')) ? (await cache.keys()).length : 0;
  }), { timeout: 60_000 }).toBeGreaterThanOrEqual(files.size + 1);
  await expect.poll(() => snapshotSaved(page), { timeout: 30_000 }).toBe(true);
  await showTable(page, firstPart);
  return page;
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

let site: Awaited<ReturnType<typeof seedPlanningBoardSite>>;
let sendai: Terminal;
let mishima: Terminal;
const part = (code: string) => site.parts.find(item => item.fhincd.endsWith(code))!;

test.beforeEach(async () => {
  site = await seedPlanningBoardSite();
  sendai = await startTerminal(site.terminals.sendai.apiKey);
  mishima = await startTerminal(site.terminals.mishima.apiKey);
});
test.afterEach(async () => {
  try { await Promise.allSettled([sendai?.dispose(), mishima?.dispose()]); } finally { await site?.cleanup(); }
});

test('A: edits made offline survive a killed browser and resolve by operation time after recovery', async () => {
  const [a1, a3, a4, b1, b2] = ['A-P1', 'A-P3', 'A-P4', 'B-P1', 'B-P2'].map(part);
  const fseibanC = site.seibans[2];
  const key = sendai.apiKey;
  let s = await openPrepared(sendai, a1);
  const m = await mishima.open(board + '?clientKey=' + mishima.apiKey);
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
  expect(truth.ledger.every(row => row.count === 1)).toBe(true);
  expect((await readOutbox(s, key)).decisions).toEqual(expect.arrayContaining(['cancel', 'reapply']));
  await s.reload();
  await m.reload();
  for (const page of [s, m]) {
    await showTable(page, a1);
    await expect(rankOf(page, a1)).toHaveText('5');
    await expect(rankOf(page, b1)).toHaveText('3');
    await expect(rowOf(page, a4)).toBeVisible();
    await expect(rowOf(page, a3)).toHaveCount(0);
    await expect(rowOf(page, b2)).toHaveCount(0);
  }
  expect(sendai.errors).toEqual([]);
});

test('B-E: capacity shortage, terminal change, maintenance and a lost response keep the pending edits and send each once', async () => {
  const [a1, a2, a3, b1] = ['A-P1', 'A-P2', 'A-P3', 'B-P1'].map(part);
  const key = sendai.apiKey;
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
    expect(truth.ledger.every(row => row.count === 1)).toBe(true);
    expect(Object.values(truth.versions)).toEqual([1, 1, 1]);
  });

  await test.step('C: another terminal key in the same profile neither shows nor sends the edits; the original key sends them', async () => {
    sendai.control.disconnected = true;
    await showTable(s, a3);
    await setRank(s, a3, 5);
    await expect.poll(() => pending(s, key)).toBe(1);
    await sendai.kill();
    sendai.control.disconnected = false;
    const from = sendai.reached.length;
    const other = await sendai.open(board + '?clientKey=' + mishima.apiKey);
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
  const key = sendai.apiKey;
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
  await expect.poll(async () => (await readOutbox(s, key)).operations.map(op => op.type)).toContain('resource-move');
  await expect(tile).toHaveAccessibleName(/ 581$/);
  await showTable(s, c1);

  sendai.control.disconnected = false;
  await expect.poll(() => pending(s, key), { timeout: 90_000 }).toBe(0);
  const truth = await site.readTruth();
  expect(truth.resources[c1.fhincd]).toBe('581');
  expect(truth.ledger.every(row => row.count === 1)).toBe(true);
  expect(sendai.errors).toEqual([]);
});
