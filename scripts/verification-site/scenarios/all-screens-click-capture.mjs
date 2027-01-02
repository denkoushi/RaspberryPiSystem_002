// site.sh [--site N] run all-screens-click-capture [オプション] [道の絞り込み…]
// 「3. 画面を操作する点検」の下ごしらえ(1 と 3 の間、AI なし・トークン消費 0):
// 全画面(または絞り込んだ画面)で押せるボタン等を1回ずつ押し、押すたびに画面を開き直して
// 切り替わった画面の PNG と構造化記録(click-capture/manifest.json)を保存する。
// 安全ガード: 検証場(--network none の 127.0.0.1)またはローカル開発環境(localhost / ::1)専用。
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_APP, readRoutes } from '../coverage.mjs';
import { cancelledByScreen, compareScreens, judge, SCREENS, screenUrl, SITE_CANNOT } from '../all-screens.mjs';
import {
  assertSafeTargetOrigin,
  createSanitizer,
  formatUsage,
  parseCliArgs,
  pickClickTargets,
  selectTargetScreens,
  slugifySegment,
  summarizeCapture,
} from '../all-screens-click-capture.mjs';
import { maskPath } from '../screen-log.mjs';
import { closeAll, finish, OUT, sql, step } from './lib.mjs';
import { createScreenSession, idsFor, isVisibleLoading, readScreenSnapshot, visitScreen } from './all-screens-common.mjs';

const CLICKABLE_SELECTOR = 'button, [role="button"], [role="tab"], a[href], summary, input[type="button"], input[type="submit"]';

const options = parseCliArgs(process.argv.slice(2), process.env);
if (options.help) {
  console.log(formatUsage());
  process.exit(0);
}

const outDir = options.outDir || OUT;
const captureDir = path.join(outDir, 'click-capture');
fs.mkdirSync(captureDir, { recursive: true });

const started = new Date().toISOString();
const screens = selectTargetScreens(SCREENS, options);
const entries = [];
const noData = [];
const skippedUnverifiable = [];
let screensOpened = 0;

function saveManifest() {
  const payload = {
    script: 'all-screens-click-capture',
    started,
    finished: new Date().toISOString(),
    options: {
      only: options.only,
      maxClicks: options.maxClicks,
      maxScreens: options.maxScreens,
      openTimeoutMs: options.openTimeoutMs,
      clickTimeoutMs: options.clickTimeoutMs,
      mode: options.baseUrl ? 'local-dev' : 'verification-site',
    },
    summary: summarizeCapture(entries, {
      screensTargeted: screens.length,
      screensOpened,
      screensSkippedNoData: noData.length,
    }),
    noData,
    skippedUnverifiable,
    entries,
  };
  fs.writeFileSync(path.join(captureDir, 'manifest.json'), JSON.stringify(payload, null, 2));
}

async function loadEmployeeNames() {
  if (options.baseUrl) return [];
  try {
    const rows = await sql('select "displayName", "lastName", "firstName", "nameKana" from "Employee"');
    const names = [];
    for (const r of rows) {
      for (const value of [r.displayName, r.lastName, r.firstName, r.nameKana]) {
        if (typeof value === 'string' && value.trim().length >= 2) names.push(value.trim());
      }
    }
    return names;
  } catch {
    return [];
  }
}

async function discoverCandidates(page) {
  return page.evaluate((selector) => {
    const nodes = [...document.querySelectorAll(selector)];
    return nodes.map((el, candidateIndex) => {
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      const visible =
        el.getClientRects().length > 0 &&
        style.visibility !== 'hidden' &&
        style.display !== 'none' &&
        rect.width > 0 &&
        rect.height > 0 &&
        !el.closest('[aria-hidden="true"]');
      const disabled = Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true';
      const label =
        el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        el.innerText ||
        el.value ||
        '';
      return {
        candidateIndex,
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role') || el.tagName.toLowerCase(),
        label: String(label).replace(/\s+/g, ' ').trim(),
        href: el.getAttribute('href') || '',
        visible,
        disabled,
      };
    });
  }, CLICKABLE_SELECTOR);
}

async function clickAndCapture(dev, target, { clickTimeoutMs, settleQuietMs, sanitize }) {
  const page = dev.page;
  const context = page.context();
  const pending = new Set();
  let last = Date.now();
  const screenErrors = [];
  const consoleErrors = [];
  const networkErrors = [];
  const pageErrors = [];
  let dialogTriggered = false;
  const popups = [];

  const localOrigin = dev.terminal.origin;
  const isLocal = (u) => {
    try { return new URL(u).origin === localOrigin; } catch { return false; }
  };
  const safeUrlPath = (u) => {
    try { return maskPath(new URL(u).pathname); } catch { return '<invalid-url>'; }
  };
  const done = (r) => { if (pending.delete(r)) last = Date.now(); };

  const onRequest = (r) => {
    if (!isLocal(r.url()) || ['eventsource', 'websocket'].includes(r.resourceType())) return;
    pending.add(r);
    last = Date.now();
  };
  const onRequestFailed = (r) => {
    const pathname = (() => { try { return new URL(r.url()).pathname; } catch { return ''; } })();
    if (cancelledByScreen(pathname, r.failure()?.errorText)) { done(r); return; }
    done(r);
    if (isLocal(r.url())) {
      networkErrors.push(sanitize(`${r.method()} ${safeUrlPath(r.url())} ${r.failure()?.errorText ?? 'failed'}`, 160));
    }
  };
  const onResponse = (r) => {
    if (r.status() >= 400) {
      networkErrors.push(sanitize(`${r.request().method()} ${safeUrlPath(r.url())} → ${r.status()}`, 160));
    }
  };
  const onPageError = (e) => pageErrors.push(sanitize(String(e), 160));
  const onConsole = (m) => {
    if (m.type() === 'error' && !/ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED/.test(m.text())) {
      consoleErrors.push(sanitize(m.text(), 160));
    }
  };
  const onDialog = (d) => {
    dialogTriggered = true;
    d.dismiss().catch(() => {});
  };
  const onPopup = (p) => { popups.push(p); };

  const beforePath = safeUrlPath(page.url());
  const beforeLen = await page.evaluate(() => document.body.innerText.length).catch(() => 0);

  page.on('request', onRequest);
  page.on('requestfinished', done);
  page.on('requestfailed', onRequestFailed);
  page.on('response', onResponse);
  page.on('pageerror', onPageError);
  page.on('console', onConsole);
  page.on('dialog', onDialog);
  context.on('page', onPopup);

  let clickFailedReason = null;
  try {
    const t0 = Date.now();
    last = t0;
    const locator = page.locator(CLICKABLE_SELECTOR).nth(target.candidateIndex);
    await locator.click({ timeout: clickTimeoutMs });

    while (pending.size || Date.now() - last < settleQuietMs || (await isVisibleLoading(page))) {
      if (Date.now() - t0 > clickTimeoutMs) break;
      await page.waitForTimeout(100);
    }

    const currentUrl = page.url();
    if (/^https?:/i.test(currentUrl)) {
      assertSafeTargetOrigin(currentUrl);
    }

    const snapshot = await readScreenSnapshot(page);
    const actualPath = (() => { try { return new URL(currentUrl).pathname; } catch { return '/'; } })();
    const judged = judge({
      ...snapshot,
      expected: actualPath,
      actual: actualPath,
      problems: [],
    });
    for (const reason of judged) screenErrors.push(sanitize(reason, 160));
  } catch (err) {
    clickFailedReason = sanitize(String(err?.message ?? err).split('\n')[0], 160);
    screenErrors.push(`クリック失敗: ${clickFailedReason}`);
  } finally {
    page.off('request', onRequest);
    page.off('requestfinished', done);
    page.off('requestfailed', onRequestFailed);
    page.off('response', onResponse);
    page.off('pageerror', onPageError);
    page.off('console', onConsole);
    page.off('dialog', onDialog);
    context.off('page', onPopup);
    for (const p of popups) await p.close().catch(() => {});
  }

  const afterPath = safeUrlPath(page.url());
  const afterLen = await page.evaluate(() => document.body.innerText.length).catch(() => 0);
  const errors = {
    screen: [...new Set(screenErrors)],
    console: [...new Set(consoleErrors)],
    network: [...new Set(networkErrors)],
    page: [...new Set(pageErrors)],
  };
  const hasError = Object.values(errors).some((list) => list.length > 0);
  return {
    beforePath,
    afterPath,
    changed: beforePath !== afterPath || dialogTriggered || Math.abs(afterLen - beforeLen) > 10,
    dialogTriggered,
    hasError,
    errors,
  };
}

await step('接続先の安全ガードと対象画面を確認する', async () => {
  if (options.baseUrl) assertSafeTargetOrigin(options.baseUrl);
  if (fs.existsSync(DEFAULT_APP)) {
    const { missing, stale } = compareScreens(readRoutes(DEFAULT_APP));
    if (stale.length) console.log(`     表にあるが画面一覧に無い: ${stale.join(' ')}`);
    if (missing.length) throw new Error(`台本に行き先が無い画面: ${missing.join(' ')}`);
  }
  if (!screens.length) throw new Error(`指定に合う画面が無い: ${options.only.join(' ')}`);
});

const employeeNames = await loadEmployeeNames();
const knownSecrets = [process.env.ADMIN_PASSWORD].filter(Boolean);

let localBrowser;
let localDev;
const session = options.baseUrl
  ? null
  : createScreenSession({
      onOpenDevice: (d) => {
        assertSafeTargetOrigin(d.terminal.origin);
        if (d.key) knownSecrets.push(d.key);
      },
    });

try {
  if (options.baseUrl) {
    const { chromium } = await import('playwright');
    localBrowser = await chromium.launch({ headless: true });
    const context = await localBrowser.newContext({
      viewport: { width: 1920, height: 1080 },
      locale: 'ja-JP',
      timezoneId: 'Asia/Tokyo',
    });
    const page = await context.newPage();
    localDev = {
      name: 'local',
      key: '',
      terminal: { origin: options.baseUrl },
      page,
      async goto(next) {
        const dest = new URL(next, options.baseUrl).href;
        assertSafeTargetOrigin(dest);
        await page.goto(dest);
      },
    };
  }

  let screenSeq = 0;
  for (const screen of screens) {
    if (SITE_CANNOT[screen.path]) {
      skippedUnverifiable.push({ screen: screen.path, reason: SITE_CANNOT[screen.path] });
      saveManifest();
      continue;
    }

    let dev;
    let row;
    let url;
    let broken;

    if (options.baseUrl) {
      dev = localDev;
      if (screen.ids?.sql) {
        noData.push(screen.path);
        saveManifest();
        continue;
      }
      try {
        row = screen.ids ? await idsFor(dev, screen.ids) : undefined;
        url = screen.ids?.use && !row ? null : screenUrl(screen.path, row, screen.ids?.use);
      } catch (e) {
        broken = e;
      }
    } else {
      await session.prepare(screen).then((r) => {
        ({ dev, row, url } = r);
      }).catch((e) => {
        broken = e;
      });
    }

    if (!broken && !url) {
      noData.push(screen.path);
      saveManifest();
      continue;
    }

    screenSeq += 1;
    const screenSlug = `${String(screenSeq).padStart(3, '0')}-${slugifySegment(screen.path, 'screen')}`;
    const screenDir = path.join(captureDir, screenSlug);
    fs.mkdirSync(screenDir, { recursive: true });
    const state = screen.ids?.use === 'state' ? row : undefined;
    const dynamicSanitizer = createSanitizer({ names: employeeNames, secrets: knownSecrets });

    await step(`素材収集 ${screen.path}`, async () => {
      if (broken) throw broken;
      const openResult = await visitScreen(dev, url, state, screen.movesTo, { timeoutMs: options.openTimeoutMs });
      screensOpened += 1;

      const initialRel = path.posix.join('click-capture', screenSlug, '00-initial.png');
      await dev.page.screenshot({ path: path.join(outDir, initialRel) });
      const initialPath = maskPath(new URL(dev.page.url()).pathname);
      const initialScreenErrors = openResult.reasons.map((r) => dynamicSanitizer(r, 160));
      entries.push({
        screen: screen.path,
        terminal: dev.name,
        index: 0,
        kind: 'initial',
        element: null,
        image: initialRel,
        beforePath: initialPath,
        afterPath: initialPath,
        changed: false,
        hasError: initialScreenErrors.length > 0,
        errors: { screen: initialScreenErrors, console: [], network: [], page: [] },
      });
      saveManifest();

      if (options.maxClicks <= 0) return;

      const candidates = await discoverCandidates(dev.page);
      const targets = pickClickTargets(candidates, options.maxClicks);
      console.log(`     ${screen.path}: 押下対象 ${targets.length} 件(候補 ${candidates.length} 件)`);

      for (let idx = 0; idx < targets.length; idx += 1) {
        const target = targets[idx];
        const cleanLabel = dynamicSanitizer(target.label, 80) || `${target.role}#${idx + 1}`;
        const outcome = await clickAndCapture(dev, target, {
          clickTimeoutMs: options.clickTimeoutMs,
          settleQuietMs: options.settleQuietMs,
          sanitize: dynamicSanitizer,
        });
        const imgName = `${String(idx + 1).padStart(2, '0')}-${slugifySegment(target.role, 'el')}-${idx + 1}.png`;
        const imgRel = path.posix.join('click-capture', screenSlug, imgName);
        let screenshotSaved = false;
        await dev.page.screenshot({ path: path.join(outDir, imgRel) }).then(() => { screenshotSaved = true; }).catch(() => {});

        if (screen.path.startsWith('/admin') && outcome.afterPath === '/login') {
          session?.resetAdminLogin();
        }

        entries.push({
          screen: screen.path,
          terminal: dev.name,
          index: idx + 1,
          kind: 'click',
          element: { tag: target.tag, role: target.role, label: cleanLabel },
          image: screenshotSaved ? imgRel : null,
          beforePath: outcome.beforePath,
          afterPath: outcome.afterPath,
          changed: outcome.changed,
          hasError: outcome.hasError,
          errors: outcome.errors,
        });
        saveManifest();

        // 押すたびに元の画面を開き直す(組み合わせを増やさない)
        if (idx < targets.length - 1) {
          if (session) await session.ensureAdminIfNeeded(screen);
          await visitScreen(dev, url, state, screen.movesTo, { timeoutMs: options.openTimeoutMs });
        }
      }
    });
  }
} finally {
  saveManifest();
  if (localBrowser) await localBrowser.close().catch(() => {});
  await closeAll();
}

const summary = summarizeCapture(entries, {
  screensTargeted: screens.length,
  screensOpened,
  screensSkippedNoData: noData.length,
});
console.log(
  `素材収集完了: 対象 ${summary.screensTargeted} 画面(開いた ${summary.screensOpened}、データなし ${summary.screensSkippedNoData}、確かめられない ${skippedUnverifiable.length}) / 押下 ${summary.clicksAttempted} 回(エラーあり ${summary.clicksWithErrors}) / 画像 ${summary.imagesSaved} 枚`,
);
finish('all-screens-click-capture');
