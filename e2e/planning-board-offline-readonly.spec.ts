import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { chromium, expect, test, type Page } from '@playwright/test';

import { changesFixture } from '../apps/web/src/features/kiosk/grindingPlanningBoard/offline/planningBoardChangesFixture';

import { board, prepareBoardShell, shellCache as shell, snapshotDb as dbName, startShellServer, workerSuffix } from './helpers/planningBoardShell';

const root = resolve('apps/web/dist/e2e-planning-board-offline');
const clientKey = 'client-key-planning-board-offline-e2e';
const expectedWorkerSuffix = workerSuffix(clientKey);
const date = 'Tue, 10 Nov 2026 03:00:00 GMT';
const files = new Set<string>();
test.describe.configure({ mode: 'serial', timeout: 180_000 });

test.beforeAll(() => {
  for (const file of prepareBoardShell(root, 'dist/e2e-planning-board-offline', clientKey)) files.add(file);
});

const fixture = (revision: number) => ({
  siteKey: 'site-1', category: 'grinding', view: 'resource', sourceRevision: 'revision-' + revision, boardVersion: 1,
  registeredFseibans: ['26-1041'], uncheckedFseibans: [] as string[], seibanOrder: ['26-1041'], resources: ['305'],
  laneRevisions: { '305': 'lane-1' },
  resourceCategories: { '305': 'grinding' }, snapshotId: 'snapshot-1', nextCursor: null, seibanProgress: {},
  items: [{ itemId: 'a', kind: 'row', itemRevision: 'item-1', version: 1, sourceRowId: 'row-a',
    fseiban: '26-1041', fhincd: 'PART-A', fhinmei: '部品' + revision, machineName: '研削機', productNo: 'P-A', processOrder: '10',
    originalResourceCd: '305', effectiveResourceCd: null, originalDueDate: '2026-11-11', effectiveDueDate: null,
    originalRank: null, alternateRank: null, orderPinned: false, specialDue: null, plannedQuantity: 5, requiredMinutes: 20,
    requiredMinutesKnown: true, lslhSurface: false, isCompleted: false, arrived: true,
    progress: { completed: 0, total: 1, quantityKnown: false } }]
});

function apiData(path: string, revision: number) {
  switch (path.split('/').pop()) {
    case 'deploy-status': return { isMaintenance: false };
    case 'client-capabilities':
    case 'capabilities': return { planningBoardOfflineEnabled: true, localOperationEnabled: true };
    case 'targets': return { selfClientId: null, targets: [] };
    case 'resource-capacity': return { dailyHoursByResource: {}, runsThroughBreaksResources: [] };
    case 'resource-minutes': return { values: [], ownSourceResourceCds: [] };
    case 'same-model-resource-groups': return { siteKey: 'site-1', groups: [], resources: [], settingsVersion: 0 };
    case 'd-schedule-minutes': return { rows: [] };
    case 'resource-uptime': return { endDate: null, days: 30, resources: [] };
    case 'resources': return { resources: ['305'], resourceNameMap: {} };
    case 'load': return { load: [], unknownRequiredMinutesCount: 0 };
    case 'arrival-revision': return { revision: '0' };
    case 'process-chips': return { chipsByPartKey: {} };
    case 'changes': return changesFixture(fixture(revision));
    case 'grinding-planning-board': return fixture(revision);
    default: return { items: [], rows: [] };
  }
}

async function startServer() {
  const requests: string[] = [];
  const state = { disconnected: false, unavailable: false, revision: 1 };
  const server = await startShellServer({
    root, state,
    onApiRequest: (req, pathname) => requests.push(req.method + ' ' + pathname),
    api: (_req, res, pathname) => {
      res.writeHead(200, { 'Content-Type': 'application/json', Date: date });
      res.end(JSON.stringify(apiData(pathname, state.revision)));
    },
    indexHead: current => '<meta name="server-revision" content="' + current.revision + '">'
  });
  return { ...server, requests };
}

function savedRevision(page: Page, revision: number) {
  return page.evaluate(async ({ name, revision }) => {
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
          if (!head?.complete || head.display.displayedAt !== Date.parse('2026-11-10T03:00:00Z')) return resolve(false);
          const parts = tx.objectStore('parts'), field = parts.get(head.fields.sourceRevision), chunk = parts.get(head.chunks[0].key);
          tx.oncomplete = () => resolve(field.result?.data === 'revision-' + revision && chunk.result?.items?.[0]?.itemId === 'a');
          tx.onerror = () => reject(tx.error);
        };
        read.onerror = () => reject(read.error);
      });
    } finally { db.close(); }
  }, { name: dbName, revision });
}

const launch = (dir: string) => chromium.launchPersistentContext(dir, { headless: true, viewport: { width: 1920, height: 1080 } });
const band = (page: Page) => page.locator('#planning-board-connectivity-slot [role=status]');
const row = (page: Page) => page.getByTestId('planning-board-item-a');
const gantt = (page: Page) => page.getByRole('button', { name: 'ガント', exact: true });

async function checkRestored(page: Page) {
  await expect(band(page)).toContainText('12:00 の表示', { timeout: 30_000 });
  await expect(band(page)).toHaveCSS('background-color', 'rgb(251, 191, 36)');
  await expect(page.locator('meta[name=kiosk-planning-board-offline]')).toHaveCount(1);
  await expect(page.getByTestId('kiosk-input-lock')).toHaveCount(0);
  if (await gantt(page).getAttribute('aria-pressed') === 'false') await gantt(page).click();
  await expect(page.locator('[data-gantt-viewport]').first()).toBeVisible();
  await gantt(page).click();
  await expect(row(page)).toContainText('部品1');
  await expect(row(page)).toContainText('26-1041');
  // A local-operation terminal accepts edits offline, so the editor opens; closing it sends nothing.
  await row(page).getByRole('button', { name: '資源CD 305を変更' }).press('Enter');
  const editor = page.getByRole('dialog', { name: '一括変更' });
  await editor.getByRole('button', { name: 'キャンセル' }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByText('圏外のため操作できません')).toHaveCount(0);
  await expect(row(page)).toContainText('部品1');
}

test('restores the same board after reload, tab and process restart, then refreshes and fails closed without IndexedDB', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'planning-board-'));
  const server = await startServer();
  const { state, requests, origin } = server;
  let context: Awaited<ReturnType<typeof launch>> | undefined;
  const errors: string[] = [];
  const watch = (page: Page) => page.on('pageerror', error => errors.push(error.message));
  try {
    context = await launch(dir);
    let page = watch(context.pages()[0]);
    await page.goto(origin + board);
    await page.waitForFunction(({ key, suffix }) => localStorage.getItem('kiosk.local-operation.enabled:' + key) === 'true' &&
      Boolean(navigator.serviceWorker.controller?.scriptURL.endsWith(suffix)), { key: clientKey, suffix: expectedWorkerSuffix });
    await expect.poll(() => page.evaluate(async name => {
      const cache = await caches.open(name);
      return (await cache.match('/index.html')) ? (await cache.keys()).length : 0;
    }, shell), { timeout: 45_000 }).toBeGreaterThanOrEqual(files.size + 1);
    await expect.poll(() => savedRevision(page, 1), { timeout: 20_000 }).toBe(true);
    if (await gantt(page).getAttribute('aria-pressed') === 'true') await gantt(page).click();
    await expect(row(page)).toContainText('部品1');
    const mutations = (start: number) => requests.slice(start).filter(r => /^(POST|PUT|DELETE|PATCH) /.test(r));
    // Count both global telemetry endpoints separately; changes only reads the board. All other POSTs (including process-chips) fail the check.
    const writesSince = (start: number) => mutations(start).filter(r =>
      r !== 'POST /api/clients/logs' && r !== 'POST /api/telemetry/ui-events' && !r.endsWith('/grinding-planning-board/changes'));
    const start = requests.length;
    state.disconnected = true;
    await page.reload();
    await checkRestored(page);
    const next = watch(await context.newPage());
    await page.close();
    page = next;
    await page.goto(origin + board);
    await checkRestored(page);
    await context.close();
    context = await launch(dir);
    page = watch(context.pages()[0]);
    expect((await page.goto(origin + '/kiosk?clientKey=client-key-other'))?.status()).toBe(503);
    await expect(page.getByText('つながっていません')).toBeVisible();
    await page.goto(origin + '/kiosk?clientKey=' + clientKey + '&_appRef=1');
    expect(page.url()).toBe(origin + board + '?clientKey=' + clientKey + '&_appRef=1');
    await checkRestored(page);
    console.log('Offline non-GET requests', mutations(start));
    expect(writesSince(start)).toEqual([]);
    state.revision = 2;
    state.disconnected = false;
    await expect(band(page)).toContainText('復帰', { timeout: 25_000 });
    const recovered = Date.now();
    await expect(band(page)).toHaveCSS('background-color', 'rgb(52, 211, 153)');
    await expect(row(page)).toContainText('部品2');
    await expect.poll(() => savedRevision(page, 2)).toBe(true);
    await expect(band(page)).toHaveCount(0);
    const elapsed = Date.now() - recovered;
    expect(elapsed).toBeGreaterThan(1800);
    console.log('reload/tab/process: 26-1041 a revision-1, offline writes 0, recovered revision-2, banner ms', elapsed);
    await page.goto(origin + board + '?__raspi_kiosk_web_release=2');
    await expect(page.locator('meta[name=server-revision]')).toHaveAttribute('content', '2');
    await expect(page.locator('meta[name=kiosk-planning-board-offline]')).toHaveCount(0);
    await page.goto(origin + '/blank');
    await page.evaluate(name => new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    }), dbName);
    state.disconnected = true;
    const emptyStart = requests.length;
    await page.goto(origin + board);
    await expect(band(page)).toContainText('圏外', { timeout: 30_000 });
    await expect(page.getByText('一覧を読み込めませんでした。').first()).toBeVisible();
    await expect(row(page)).toHaveCount(0);
    console.log('No DB non-GET requests', mutations(emptyStart));
    expect(writesSince(emptyStart)).toEqual([]);
    expect(await page.evaluate(name => caches.delete(name), shell)).toBe(true);
    expect((await page.reload())?.status()).toBe(503);
    await expect(page.getByText('つながっていません')).toBeVisible();
    expect(errors).toEqual([]);
  } catch (error) {
    console.log(errors, [...new Set(requests)], await context?.pages()[0]?.locator('body').innerText({ timeout: 1000 }).catch(() => ''));
    throw error;
  } finally {
    try { await context?.close(); } finally { await server.close(); rmSync(dir, { recursive: true }); }
  }
});

test('an unprepared terminal shows the offline page instead of an empty board', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'planning-board-empty-'));
  const server = await startServer();
  let context: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    context = await launch(dir);
    const page = context.pages()[0];
    server.state.unavailable = true;
    await page.goto(server.origin + '/blank');
    await page.evaluate(async () => {
      await navigator.serviceWorker.register('/kiosk-offline-sw.js', { scope: '/kiosk' });
      const registration = await navigator.serviceWorker.getRegistration('/kiosk');
      const worker = registration!.installing ?? registration!.waiting ?? registration!.active!;
      if (worker.state !== 'activated') await new Promise<void>(resolve => worker.addEventListener('statechange', () => {
        if (worker.state === 'activated') resolve();
      }));
    });
    server.state.disconnected = true;
    expect((await page.goto(server.origin + board))?.status()).toBe(503);
    await expect(page.getByText('つながっていません')).toBeVisible();
    await expect(row(page)).toHaveCount(0);
  } finally {
    try { await context?.close(); } finally { await server.close(); rmSync(dir, { recursive: true }); }
  }
});
