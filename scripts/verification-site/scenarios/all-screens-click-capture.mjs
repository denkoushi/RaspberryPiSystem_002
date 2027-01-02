// site.sh [--site N] run all-screens-click-capture [オプション] [道の絞り込み…]
// 「3. 画面を操作する点検」の下ごしらえ(1 と 3 の間、AI なし・トークン消費 0):
// 全画面(または絞り込んだ画面)で押せるボタン等を1回ずつ押し、押すたびに画面を開き直して
// 切り替わった画面の PNG と構造化記録(click-capture/manifest.json)を保存する。
// 安全ガード: 検証場(--network none の 127.0.0.1)またはローカル開発環境(localhost / ::1)専用。
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_APP, readRoutes } from '../coverage.mjs';
import { compareScreens, judge, SCREENS, SITE_CANNOT } from '../all-screens.mjs';
import {
  assertSafeTargetOrigin,
  assertSameSafeOrigin,
  buildRedactionLists,
  createSanitizer,
  formatUsage,
  matchClickTarget,
  parseCliArgs,
  pickClickTargets,
  REDACTION_RULES,
  selectTargetScreens,
  slugifySegment,
  summarizeCapture,
} from '../all-screens-click-capture.mjs';
import { maskPath } from '../screen-log.mjs';
import { closeAll, finish, OUT, sql, step } from './lib.mjs';
import {
  attachPageTracker,
  createScreenSession,
  ensureAdminLogin,
  readScreenSnapshot,
  resolveScreenUrl,
  visitScreen,
  waitUntilSettled,
} from './all-screens-common.mjs';

const CLICKABLE_SELECTOR = 'button, [role="button"], [role="tab"], a[href], summary, input[type="button"], input[type="submit"]';

const options = parseCliArgs(process.argv.slice(2), process.env);
if (options.help) {
  console.log(formatUsage());
  process.exit(0);
}

const outDir = OUT;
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
      startScreen: options.startScreen,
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

/**
 * PNG 撮影時だけ画面上の個人名・伏字ルール該当箇所・入力欄を一時的に伏字にし、撮影直後に元へ戻す。
 * - 生の秘密値(ADMIN_PASSWORD 等)はブラウザ文脈へ渡さず、共通の REDACTION_RULES と社員名一覧のみを使う。
 * - 元の値は window へ置かず Playwright の JSHandle で保持する。
 * - 伏字処理に失敗した場合は未伏字の画像を保存せず false を返す(fail-closed)。
 */
async function captureRedactedScreenshot(page, filePath, { names = [] }) {
  const { nameList } = buildRedactionLists({ names });
  let savedHandle;
  try {
    savedHandle = await page.evaluateHandle(({ nameList: nl, rules }) => {
      const compiled = rules.map(([source, flags, replacement]) => [new RegExp(source, flags), replacement]);
      const saved = [];
      const maskText = (val) => {
        let next = val;
        for (const [regex, replacement] of compiled) {
          next = next.replace(regex, replacement);
        }
        for (const n of nl) {
          if (next.includes(n)) next = next.split(n).join('<person>');
        }
        return next;
      };
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const orig = node.nodeValue;
        if (!orig || !orig.trim()) continue;
        const masked = maskText(orig);
        if (masked !== orig) {
          saved.push({ type: 'text', node, orig });
          node.nodeValue = masked;
        }
      }
      const skipInputTypes = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'hidden', 'file', 'range', 'color']);
      for (const input of document.querySelectorAll('input, textarea')) {
        if (input.tagName === 'INPUT' && skipInputTypes.has((input.type || '').toLowerCase())) continue;
        if (!input.value) continue;
        const masked = input.type === 'password' ? '********' : maskText(input.value);
        if (masked !== input.value) {
          saved.push({ type: 'value', node: input, orig: input.value });
          input.value = masked;
        }
      }
      return saved;
    }, { nameList, rules: REDACTION_RULES });
  } catch {
    return false;
  }

  let saved = false;
  try {
    await page.screenshot({ path: filePath });
    saved = true;
  } catch {
    saved = false;
  } finally {
    await page.evaluate((items) => {
      for (const item of items ?? []) {
        if (item.type === 'text') item.node.nodeValue = item.orig;
        else if (item.type === 'value') item.node.value = item.orig;
      }
    }, savedHandle).catch(() => {});
    await savedHandle.dispose().catch(() => {});
  }
  return saved;
}

const hasNavigationDeviation = (reasons) =>
  reasons.some((r) => r.startsWith('別の画面へ移った') || r.startsWith('移るはずの画面へ移らない'));

async function clickAndCapture(dev, target, { clickTimeoutMs, settleQuietMs, sanitize }) {
  const page = dev.page;
  const context = page.context();
  const screenErrors = [];
  let dialogTriggered = false;
  const popups = [];

  const safeUrlPath = (u) => {
    try { return maskPath(new URL(u).pathname); } catch { return '<invalid-url>'; }
  };

  // 押下直前に現在画面の候補と照合し、ずれ・非表示化・無効化・外部リンク化があれば誤押下を防ぐ
  const currentCandidates = await discoverCandidates(page);
  const matchedIndex = matchClickTarget(currentCandidates, target, dev.terminal.origin);
  if (matchedIndex == null) {
    const currentPath = safeUrlPath(page.url());
    return {
      skipped: true,
      skipReason: '開き直し後に一致する押下対象が見つからないか状態が変わったためスキップ',
      beforePath: currentPath,
      afterPath: currentPath,
      changed: false,
      dialogTriggered: false,
      hasError: false,
      errors: { screen: [], console: [], network: [], page: [] },
    };
  }

  const beforePath = safeUrlPath(page.url());
  const beforeLen = await page.evaluate(() => document.body.innerText.length).catch(() => 0);

  const tracker = attachPageTracker(page, dev.terminal.origin, {
    formatPath: (p) => maskPath(p),
    trackConsole: true,
  });
  const onDialog = (d) => {
    dialogTriggered = true;
    d.dismiss().catch(() => {});
  };
  const onPopup = (p) => { popups.push(p); };

  page.on('dialog', onDialog);
  context.on('page', onPopup);

  try {
    const t0 = Date.now();
    tracker.resetClock(t0);
    const locator = page.locator(CLICKABLE_SELECTOR).nth(matchedIndex);
    await locator.click({ timeout: clickTimeoutMs });

    const timedOut = await waitUntilSettled(page, tracker, {
      timeoutMs: clickTimeoutMs,
      quietMs: settleQuietMs,
      t0,
    });

    const currentUrl = page.url();
    if (currentUrl !== 'about:blank') {
      assertSameSafeOrigin(currentUrl, dev.terminal.origin);
    }

    const snapshot = await readScreenSnapshot(page);
    const actualPath = (() => { try { return new URL(currentUrl).pathname; } catch { return '/'; } })();
    const judged = judge({
      ...snapshot,
      expected: actualPath,
      actual: actualPath,
      problems: [],
      timedOut,
    });
    for (const reason of judged) screenErrors.push(sanitize(reason, 160));
  } catch (err) {
    const clickFailedReason = sanitize(String(err?.message ?? err).split('\n')[0], 160);
    screenErrors.push(`クリック失敗: ${clickFailedReason}`);
  } finally {
    tracker.detach();
    page.off('dialog', onDialog);
    context.off('page', onPopup);
    for (const p of popups) await p.close().catch(() => {});
  }

  const afterPath = safeUrlPath(page.url());
  const afterLen = await page.evaluate(() => document.body.innerText.length).catch(() => 0);
  const errors = {
    screen: [...new Set(screenErrors)],
    console: [...new Set(tracker.consoleErrors.map((e) => sanitize(e, 160)))],
    network: [...new Set(tracker.networkErrors.map((e) => sanitize(e, 160)))],
    page: [...new Set(tracker.pageErrors.map((e) => sanitize(e, 160)))],
  };
  const hasError = Object.values(errors).some((list) => list.length > 0);
  return {
    skipped: false,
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
let localAdminLoggedIn = false;
const session = options.baseUrl
  ? null
  : createScreenSession({
      reloginOnRedirect: true,
      onOpenDevice: (d) => {
        assertSafeTargetOrigin(d.terminal.origin);
        if (d.key) knownSecrets.push(d.key);
      },
    });

async function ensureLocalAdminIfNeeded(screen) {
  if (!screen.path.startsWith('/admin')) return true;
  if (!process.env.ADMIN_PASSWORD) return false;
  localAdminLoggedIn = await ensureAdminLogin(localDev, screen, {
    loggedIn: localAdminLoggedIn,
    reloginOnRedirect: true,
  });
  return true;
}

try {
  if (options.baseUrl) {
    const safeBaseOrigin = assertSafeTargetOrigin(options.baseUrl);
    const { chromium } = await import('playwright');
    localBrowser = await chromium.launch({ headless: true });
    const context = await localBrowser.newContext({
      viewport: { width: 1920, height: 1080 },
      locale: 'ja-JP',
      timezoneId: 'Asia/Tokyo',
    });
    // ローカル開発モードでも許可された接続先 origin 以外の通信をすべて遮断する
    await context.route('**/*', (route) => {
      const reqUrl = route.request().url();
      if (/^(about:|data:|blob:)/i.test(reqUrl)) return route.continue();
      try {
        assertSameSafeOrigin(reqUrl, safeBaseOrigin);
        return route.continue();
      } catch {
        return route.abort('blockedbyclient');
      }
    });
    const page = await context.newPage();
    localDev = {
      name: 'local',
      key: '',
      terminal: { origin: safeBaseOrigin },
      page,
      async goto(next) {
        const dest = new URL(next, safeBaseOrigin).href;
        assertSameSafeOrigin(dest, safeBaseOrigin);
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
        const authed = await ensureLocalAdminIfNeeded(screen);
        if (!authed) {
          skippedUnverifiable.push({ screen: screen.path, reason: 'ADMIN_PASSWORD 未設定のためローカルでは未認証' });
          saveManifest();
          continue;
        }
        ({ row, url } = await resolveScreenUrl(dev, screen));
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
      if (broken) throw new Error(dynamicSanitizer(String(broken?.message ?? broken).split('\n')[0], 160));
      const openResult = await visitScreen(dev, url, state, screen.movesTo, {
        timeoutMs: options.openTimeoutMs,
        formatPath: maskPath,
      });
      screensOpened += 1;

      const initialRel = path.posix.join('click-capture', screenSlug, '00-initial.png');
      const initialSaved = await captureRedactedScreenshot(dev.page, path.join(outDir, initialRel), {
        names: employeeNames,
      });
      const initialPath = maskPath(new URL(dev.page.url()).pathname);
      const initialScreenErrors = openResult.reasons.map((r) => dynamicSanitizer(r, 160));
      entries.push({
        screen: screen.path,
        terminal: dev.name,
        index: 0,
        kind: 'initial',
        element: null,
        image: initialSaved ? initialRel : null,
        beforePath: initialPath,
        afterPath: initialPath,
        changed: false,
        hasError: initialScreenErrors.length > 0,
        errors: { screen: initialScreenErrors, console: [], network: [], page: [] },
      });
      saveManifest();

      // 初期表示で別画面へ遷移していた場合は誤った画面を押さない
      if (options.maxClicks <= 0 || hasNavigationDeviation(openResult.reasons)) return;

      const candidates = await discoverCandidates(dev.page);
      const targets = pickClickTargets(candidates, options.maxClicks, dev.terminal.origin);
      console.log(`     ${screen.path}: 押下対象 ${targets.length} 件(候補 ${candidates.length} 件)`);

      for (let idx = 0; idx < targets.length; idx += 1) {
        const target = targets[idx];
        const cleanLabel = dynamicSanitizer(target.label, 80) || `${target.role}#${idx + 1}`;
        const outcome = await clickAndCapture(dev, target, {
          clickTimeoutMs: options.clickTimeoutMs,
          settleQuietMs: options.settleQuietMs,
          sanitize: dynamicSanitizer,
        });

        let imgRel = null;
        if (!outcome.skipped) {
          const imgName = `${String(idx + 1).padStart(2, '0')}-${slugifySegment(target.role, 'el')}-${idx + 1}.png`;
          const candidateRel = path.posix.join('click-capture', screenSlug, imgName);
          const screenshotSaved = await captureRedactedScreenshot(dev.page, path.join(outDir, candidateRel), {
            names: employeeNames,
          });
          if (screenshotSaved) imgRel = candidateRel;
        }

        if (screen.path.startsWith('/admin') && outcome.afterPath === '/login') {
          if (session) session.resetAdminLogin();
          else localAdminLoggedIn = false;
        }

        entries.push({
          screen: screen.path,
          terminal: dev.name,
          index: idx + 1,
          kind: 'click',
          element: { tag: target.tag, role: target.role, label: cleanLabel },
          image: imgRel,
          beforePath: outcome.beforePath,
          afterPath: outcome.afterPath,
          changed: outcome.changed,
          ...(outcome.skipped ? { skipped: true, skipReason: outcome.skipReason } : {}),
          hasError: outcome.hasError,
          errors: outcome.errors,
        });
        saveManifest();

        // 押すたびに元の画面を開き直す(組み合わせを増やさない)
        if (idx < targets.length - 1) {
          if (session) await session.ensureAdminIfNeeded(screen);
          else await ensureLocalAdminIfNeeded(screen);
          const reopenResult = await visitScreen(dev, url, state, screen.movesTo, {
            timeoutMs: options.openTimeoutMs,
            formatPath: maskPath,
          });
          if (hasNavigationDeviation(reopenResult.reasons)) {
            console.log(`     ${screen.path}: 開き直しで別画面へ遷移したため残りの押下を中断`);
            break;
          }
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
