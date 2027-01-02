// 試しの台本の共通部品: 端末を開く、偽の NFC、DB の読み取り、手順の記録。
// 守っていること: DB は読むだけ(書き込みは必ず画面から)。待つときは秒数ではなく、画面か DB の状態を待つ。
// 記録は /out(= PC の ~/kenshoba/log/run-<台本>-<時刻>/)の result.json と、失敗時の PNG・events.jsonl。
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import pg from 'pg';
import { BOARD, deviceOf, keyOf, openTerminal } from '../terminals.mjs';

export const OUT = process.env.OUT_DIR ?? '/out';
export { BOARD };
export const INSPECTIONS = '/kiosk/part-measurement/self-inspection';
export const LOGIN_PATH = '/login';
const PORTS = { sendai01: 4511, stonebase01: 4512, sessaku01: 4513, kensakumain: 4514, aiwa: 4515, mac: 4516 };

// ---- 手順の記録 ----
const steps = [];
const open = new Map();
const started = new Date().toISOString();
const note = (row) => fs.appendFileSync(`${OUT}/events.jsonl`, `${JSON.stringify({ t: new Date().toISOString(), ...row })}\n`);

export async function step(name, fn) {
  const t0 = Date.now();
  let ok = true;
  let error;
  try {
    await fn();
  } catch (e) {
    ok = false;
    error = String(e?.message ?? e).split('\n').slice(0, 6).join(' | ');
    for (const [dev, d] of open) {
      await d.page.screenshot({ path: `${OUT}/fail-${steps.length + 1}-${dev}.png` }).catch(() => {});
    }
  }
  const seconds = Math.round((Date.now() - t0) / 100) / 10;
  steps.push({ name, seconds, ok, ...(error ? { error } : {}) });
  console.log(`${ok ? 'OK  ' : 'NG  '} ${name} ${seconds}s${error ? `\n     ${error}` : ''}`);
  return ok;
}

export function finish(script) {
  const ok = steps.length > 0 && steps.every((s) => s.ok); // 番号の間違いで1つも流れなかったときも不合格
  fs.writeFileSync(`${OUT}/result.json`, JSON.stringify({ script, started, finished: new Date().toISOString(), ok, steps }, null, 2));
  console.log(`${ok ? '合格' : '不合格'}: ${steps.filter((s) => s.ok).length}/${steps.length}`);
  process.exitCode = ok ? 0 : 1;
  setTimeout(() => process.exit(), 10_000).unref(); // 開きかけで落ちた端末役が残っても、箱を終わらせる
}

// ---- 端末 ----
export const IGNORED_CONSOLE_ERROR_RE = /ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED/;

// 4xx/5xx・通信の失敗・pageerror・console の error を events.jsonl に残す
function watch(dev, page) {
  page.on('response', (r) => r.status() >= 400 && note({ dev, kind: 'http', status: r.status(), method: r.request().method(), url: r.url().replace(/clientKey=[^&]*/, '') }));
  const outside = (u) => !/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(u);
  page.on('requestfailed', (r) => !outside(r.url()) && note({ dev, kind: 'requestfailed', url: r.url(), error: r.failure()?.errorText }));
  page.on('pageerror', (e) => note({ dev, kind: 'pageerror', message: String(e) }));
  page.on('console', (m) => m.type() === 'error' && !IGNORED_CONSOLE_ERROR_RE.test(m.text()) && note({ dev, kind: 'console', text: m.text().slice(0, 300) }));
}

/** 偽の NFC エージェント。実機と同じく、タグを読んだときの1件だけを流す(つながった直後に何も流さない) */
async function installFakeNfc(context) {
  const sockets = new Set();
  let eventId = Date.now();
  // 取り付けの途中で画面を開き直すと台本ごと落ちるので、終わるまで待つ
  await context.routeWebSocket('ws://localhost:7071/stream', (ws) => {
    sockets.add(ws);
    ws.onClose(() => sockets.delete(ws));
  });
  return async (uid) => {
    for (let i = 0; i < 100 && sockets.size === 0; i++) await new Promise((r) => setTimeout(r, 100));
    if (sockets.size === 0) throw new Error('画面が NFC の口(ws://localhost:7071/stream)につながっていません');
    eventId += 1;
    const message = JSON.stringify({ uid, eventId, timestamp: new Date(Date.now() + 500).toISOString() });
    for (const ws of sockets) ws.send(message);
  };
}

/** 端末を開く。profile は毎回新しい。戻り値の reopen() は同じ profile で開き直す */
export async function openDevice(name, path = deviceOf(name)?.path ?? BOARD, { clock = false } = {}) {
  const key = keyOf(name);
  const port = PORTS[name];
  if (!port) throw new Error(`端末役 ${name} がありません(道具と台本の版が合っていない)`);
  const profileDir = `/tmp/profile-${name}-${Date.now()}`;
  const terminal = await openTerminal({ name, clientKey: key, port, profileDir, path, clock });
  watch(name, terminal.page);
  terminal.context.on('page', (p) => watch(name, p));
  const tap = await installFakeNfc(terminal.context);
  const device = {
    name, key, terminal, tap,
    get page() { return terminal.page; },
    setLink: (state) => terminal.setLink(state),
    async goto(next) { await terminal.page.goto(new URL(next, terminal.origin).href); },
    // 画面を閉じて、同じ profile(保存された端末の中身つき)で開き直す
    reopen: (next = path) => terminal.reopen(next),
    close: async () => { open.delete(name); await terminal.close(); },
  };
  open.set(name, device);
  return device;
}

// ---- DB(読むだけ) ----
let client;
export async function sql(text, params = []) {
  if (!client) {
    client = new pg.Client({ host: '127.0.0.1', port: 5432, user: 'postgres', password: 'kenshoba', database: 'borrow_return', options: '-c default_transaction_read_only=on' });
    await client.connect();
  }
  return (await client.query(text, params)).rows;
}

/** 条件が満たされるまで待つ(秒数で待たない)。満たされなければ最後の値つきで落とす */
export async function until(label, read, ok = Boolean, timeoutMs = 30_000) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeoutMs) {
    last = await read();
    if (ok(last)) return last;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`${label}: ${timeoutMs / 1000}秒待っても満たされません(最後の値 ${JSON.stringify(last)})`);
}

/** 管理画面を開く。ログインを求められたら admin で入って開き直す */
export async function openAdmin(dev, path, ready) {
  await dev.goto(path);
  const user = dev.page.getByLabel('ユーザー名');
  await until('画面かログイン', async () => (await user.isVisible()) || (await ready.isVisible()), Boolean, 30_000);
  if (await user.isVisible()) {
    await user.fill('admin');
    try {
      await dev.page.getByLabel('パスワード').fill(process.env.ADMIN_PASSWORD);
      await dev.page.getByRole('checkbox').check(); // 「7日間…維持する」。付けないと、開き直すたびにログアウトする
      await dev.page.getByRole('button', { name: 'ログイン' }).click();
      await until('ログイン', () => dev.page.url(), (u) => !u.includes(LOGIN_PATH), 30_000);
    } catch { throw new Error('流せず: admin でログインできない'); } // 元のエラーには入力値が出ることがあるので捨てる
    // ログインすると、元の画面へ自動で戻る
  }
  await ready.waitFor({ timeout: 30_000 });
}

/** 開いたままの端末を全部閉じる(台本が途中で落ちても、次の端末が同じ口を使えるように) */
export async function closeOpen() {
  for (const d of [...open.values()])  await d.close().catch(() => {});
}

export async function closeAll() {
  for (const d of open.values()) await d.close().catch(() => {});
  await client?.end().catch(() => {});
}

/** 1件目の入力件が「入力を保存」で確定された回数(サーバーの記録) */
export const confirmCount = async (sessionId, entryIndex = 0) =>
  (await sql(`select count(*)::int as n from "SelfInspectionMeasurementOperation" where "sessionId" = $1 and "entryIndex" = $2 and "operationKind" = 'ENTRY_CONFIRMED'`, [sessionId, entryIndex]))[0].n;

// ---- 製番ボード ----
const RANK = 'button[aria-label$="の個別指定"]';
export const rankButton = (page, id) => page.locator(`[data-planning-board-item-id="${id}"] ${RANK}`);

/** ガントを閉じて、機械ごとの列の表示にする(開き直した直後は表示が揺れるので、列が出るまで繰り返す) */
export async function showBoardList(page) {
  const gantt = page.getByRole('button', { name: 'ガント', exact: true });
  const rows = page.locator('[data-planning-board-item-id]');
  await until('製番ボードの列表示', async () => {
    if ((await rows.count()) > 0) return true;
    if (await gantt.isVisible() && (await gantt.getAttribute('aria-pressed')) === 'true') await gantt.click();
    await page.waitForTimeout(1500);
    return (await rows.count()) > 0;
  }, Boolean, 90_000);
}

export const siteOf = async (key) => (await sql('select "siteKey" from "ClientDevice" where "apiKey" = $1', [key]))[0].siteKey;
export const overrideOf = async (site, id) =>
  (await sql('select "alternateRank" as rank, version from "ProductionScheduleGrindingPlanningBoardOverride" where "siteKey" = $1 and "itemKey" = $2', [site, id]))[0];

/** 画面の行から、個別指定の番号が付いていて DB にも載っているものを選ぶ(同じ機械の列の2つは番号が押し合うので、avoidLanes で避けられる) */
export async function pickRanked(page, site, avoid = [], avoidLanes = []) {
  const rows = await page.locator('[data-planning-board-item-id]').evaluateAll((rs, sel) =>
    rs.map((r) => ({ id: r.getAttribute('data-planning-board-item-id'), rank: r.querySelector(sel)?.textContent.trim() })), RANK);
  for (const row of rows) {
    const lane = JSON.parse(Buffer.from(row.id.slice(4), 'base64').toString())[2]; // 品目の識別子の3番目が資源CD
    if (!/^\d+$/.test(row.rank) || avoid.includes(row.id) || avoidLanes.includes(lane)) continue;
    const db = await overrideOf(site, row.id);
    if (db?.rank != null) return { ...row, lane, db };
  }
  throw new Error('個別指定の番号が付いた行が画面に見つかりません');
}

export async function setRank(page, id, n, { wait = true } = {}) {
  await rankButton(page, id).click();
  const pop = page.getByText('順位を選択', { exact: true }).locator('xpath=ancestor::*[.//button][1]');
  await pop.getByRole('button', { name: String(n), exact: true }).click();
  if (wait) await until(`番号 ${n}`, () => rankButton(page, id).textContent(), (t) => t.trim() === String(n), 30_000);
}

/** 今の番号と違う番号(3 か 4) */
export const rankText = async (page, id) => (await rankButton(page, id).textContent()).trim();
export const otherRank = (current) => (Number(current) === 3 ? 4 : 3);

/** 操作の番号(x-planning-board-operation-id)を付けて送った要求と、その返事の状態 */
export function trackOps(page) {
  const ops = [];
  page.on('request', (r) => {
    const id = r.headers()['x-planning-board-operation-id'];
    if (id) ops.push({ id, method: r.method(), status: null });
  });
  page.on('response', (r) => {
    const id = r.request().headers()['x-planning-board-operation-id'];
    const op = ops.find((o) => o.id === id && o.status === null);
    if (op) op.status = r.status();
  });
  return ops;
}

/** 端末の送信待ち(IndexedDB の outbox)。ローカル運用の端末だけにある */
export function outboxIds(page, key) {
  return page.evaluate(async ({ name, partition }) => {
    if (!(await indexedDB.databases()).some((db) => db.name === name)) return [];
    const db = await new Promise((ok, ng) => { const o = indexedDB.open(name); o.onsuccess = () => ok(o.result); o.onerror = () => ng(o.error); });
    try {
      return await new Promise((ok, ng) => {
        const r = db.transaction('devices').objectStore('devices').get(partition);
        r.onsuccess = () => ok((r.result?.operations ?? []).map((op) => op.operationId));
        r.onerror = () => ng(r.error);
      });
    } finally { db.close(); }
  }, { name: 'kiosk-planning-board-outbox', partition: createHash('sha256').update(key).digest('hex') });
}

/** 操作台帳に、その操作がそれぞれ何回あるか */
export async function ledgerCounts(ids) {
  const rows = await sql('select "operationId" as id, count(*)::int as n from "ProductionScheduleGrindingPlanningBoardOperationLedger" where "operationId" = any($1) group by 1', [ids]);
  return Object.fromEntries(ids.map((id) => [id, rows.find((r) => r.id === id)?.n ?? 0]));
}

// ---- 自主検査 ----
/** 一覧で製造order を入れて進行中の検査を探し、再開(または検査方法でデジタル入力)して、偽の NFC で測定者を通す。開いた検査の id を返す */
export async function openInspection(dev, { productNo, resourceCd }) {
  const p = dev.page;
  await p.getByLabel('製造order / 製番 / 品番', { exact: true }).fill(productNo);
  const row = p.locator('tr').filter({ hasText: productNo }).filter({ hasText: `/ ${resourceCd} /` }).first();
  await row.waitFor({ timeout: 60_000 });
  const resume = row.getByText('再開', { exact: true });
  if (await resume.count()) await resume.click();
  else {
    await row.getByText('検査方法を選択').click();
    await p.getByRole('dialog').getByRole('button', { name: 'デジタル入力' }).click();
  }
  await p.waitForURL(/self-inspection\/sessions\//);
  const id = p.url().match(/sessions\/([^/?]+)/)[1];
  await p.getByText('測定者NFCタグをスキャン').waitFor({ timeout: 30_000 });
  const [tag] = await sql(`select "nfcTagUid" as uid from "Employee" where status = 'ACTIVE' and "nfcTagUid" is not null order by "employeeCode" limit 1`);
  await dev.tap(tag.uid);
  await p.getByText('測定者NFCタグをスキャン').waitFor({ state: 'detached', timeout: 30_000 });
  return id;
}

/** 試す検査: 進行中のうち測定点が一番少ないもの(DB から。値を入れても毎回同じものを選ぶ)と、1つ目の測定点に入れる4つの値(今の値と違うものを2つ以上選べる) */
export async function pickInspection() {
  const [s] = await sql(`select s.id, s."productNo", s."resourceCd", i."nominalValue"::float8 as nominal, i."lowerLimit"::float8 as lo, i."upperLimit"::float8 as hi
    from "SelfInspectionSession" s join "PartMeasurementTemplateItem" i on i."templateId" = s."templateId" and i."sortOrder" = 0
    where s."completedAt" is null and s."invalidatedAt" is null and s."supersededAt" is null and i."lowerLimit" is not null and i."upperLimit" is not null
    order by (select count(*) from "PartMeasurementTemplateItem" x where x."templateId" = s."templateId"), s.id limit 1`);
  const at = (f) => Number((s.lo + (s.hi - s.lo) * f).toFixed(3));
  return { ...s, values: [0.2, 0.4, 0.6, 0.8].map(at) };
}

/** 1件目の入力件を表示する(保存すると画面は次の入力件へ進むので、値を見るときは戻す) */
export const showFirstEntry = (page) => page.locator('[data-self-inspection-entry-slots] button').first().click();
export const pointButton = (page, no) => page.getByRole('button', { name: new RegExp(`^測定点 No\\.${no} .* を選択$`) });
/** 1件目の入力件(entryIndex 0)の、no 番目の測定点の値。saved なら「入力を保存」で確定した物だけ(自動保存の下書きは数えない) */
export async function dbValue(sessionId, no, { saved = false } = {}) {
  const [r] = await sql('select v.value::float8 as value from "SelfInspectionMeasurementValue" v join "SelfInspectionLotEntry" e on e.id = v."entryId" join "PartMeasurementTemplateItem" i on i.id = v."templateItemId" where e."sessionId" = $1 and e."entryIndex" = 0 and i."sortOrder" = $2 and (not $3 or e."persistenceStatus" = \'CONFIRMED\')', [sessionId, no - 1, saved]);
  return r?.value;
}

/** 1件目の入力件の全部の測定点に値を入れて「入力を保存」する(下書きの自動保存では保存ボタンは押せない)。1つ目の点には firstValue、ほかは許容範囲の真ん中 */
export async function fillEntry(page, sessionId, firstValue) {
  const points = await sql(`select i."sortOrder" + 1 as no, i."lowerLimit"::float8 as lo, i."upperLimit"::float8 as hi
    from "PartMeasurementTemplateItem" i join "SelfInspectionSession" s on s."templateId" = i."templateId" where s.id = $1 order by i."sortOrder"`, [sessionId]);
  await showFirstEntry(page);
  for (const pt of points) {
    await pointButton(page, pt.no).click();
    await page.getByLabel('測定値（直接入力）').fill(String(pt.no === 1 ? firstValue : Number(((pt.lo + pt.hi) / 2).toFixed(3))));
  }
}

export async function saveEntry(page, sessionId, firstValue, { beforeSave } = {}) {
  await fillEntry(page, sessionId, firstValue);
  await beforeSave?.();
  await page.getByRole('button', { name: '入力を保存' }).click();
}

// ---- 値と DB(総点検の台本が共有) ----
/** 検査の測定点ごとの許容範囲(下限 lo・上限 hi) */
export const itemsOf = (sid) => sql(`select i."lowerLimit"::float8 as lo, i."upperLimit"::float8 as hi from "PartMeasurementTemplateItem" i join "SelfInspectionSession" s on s."templateId" = i."templateId" where s.id = $1 order by i."sortOrder"`, [sid]);
export const okValue = (it, f = 0.5) => Number((it.lo + (it.hi - it.lo) * f).toFixed(3));
export const ngValue = (it) => Number((it.hi + Math.max(it.hi - it.lo, 0.01)).toFixed(3));
/** 確定済みの入力件の数 */
export const confirmed = async (sid) => (await sql(`select count(*)::int as n from "SelfInspectionLotEntry" where "sessionId" = $1 and "persistenceStatus" = 'CONFIRMED'`, [sid]))[0].n;

// ---- 検査図面(テンプレート) ----
/** 条件: 有効なテンプレ(3つの鍵・兄弟グループなし・図面あり)で、同じ品番・工程の有効版が1つだけ、点が 6〜40 個の数値だけ、1つ目の点が寸法(径・長・幅・厚・高) */
export async function pickEditable() {
  const [t] = await sql(`select t.id, t.fhincd, t."processGroup" as pg, t."resourceCd" as rc, v.name as vname from "PartMeasurementTemplate" t join "PartMeasurementVisualTemplate" v on v.id = t."visualTemplateId"
    where t."isActive" and t."templateScope" = 'THREE_KEY' and t."siblingGroupId" is null
    and not exists (select 1 from "PartMeasurementTemplate" x where x."isActive" and x.id <> t.id and x.fhincd like '%' || t.fhincd || '%')
    and (select count(*) from "PartMeasurementTemplateItem" i where i."templateId" = t.id) between 6 and 40
    and not exists (select 1 from "PartMeasurementTemplateItem" i where i."templateId" = t.id and i."valueKind" <> 'NUMERIC')
    and exists (select 1 from "PartMeasurementTemplateItem" i where i."templateId" = t.id and i."sortOrder" = 0 and i."measurementLabel" ~ '径|長|幅|厚|高')
    order by t.id limit 1`);
  if (!t) throw new Error('流せず: 条件(有効版が1つだけ・点 6〜40 個の数値だけ・1つ目が寸法の図面)に合うテンプレが DB に無い');
  return t;
}
export const activeOf = async (T) => (await sql(`select id, version from "PartMeasurementTemplate" where fhincd = $1 and "processGroup" = $2 and "isActive" order by version desc limit 1`, [T.fhincd, T.pg]))[0];
export const versionCount = async (T) => (await sql(`select count(*)::int as n from "PartMeasurementTemplate" where fhincd = $1 and "processGroup" = $2`, [T.fhincd, T.pg]))[0].n;

/** 画面に出ている通知・警告の文字(断られたときに何と出たかの記録用) */
export const notices = (page) => page.locator('[role=alert], [role=status]').allInnerTexts().then((t) => t.map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean));

/** ローカル運用の端末が、通信なしでも再起動できる準備(端末の中の写しと service worker)を終えるまで待つ */
export async function waitLocalReady(dev) {
  const p = dev.page;
  await p.waitForFunction((key) => localStorage.getItem('kiosk.local-operation.enabled:' + key) === 'true' && Boolean(navigator.serviceWorker.controller), dev.key, { timeout: 90_000 });
  await until('端末の中の写し', () => p.evaluate(async () => {
    // 今の版は -chunks(見出しと部品に分かれた形)、前の版は1つの塊で持つ。今の版は古い場所を読まないので、-chunks があればそちらだけを見る
    const OLD = 'kiosk-planning-board-offline', NEW = OLD + '-chunks';
    const names = (await indexedDB.databases()).map((db) => db.name), name = names.includes(NEW) ? NEW : OLD;
    if (!names.includes(name)) return false;
    const db = await new Promise((ok, ng) => { const o = indexedDB.open(name); o.onsuccess = () => ok(o.result); o.onerror = () => ng(o.error); });
    try {
      const tx = db.transaction([...db.objectStoreNames]);
      const read = (store, method, key) => new Promise((ok, ng) => { const r = tx.objectStore(store)[method](key); r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error); });
      const heads = (await read('snapshots', 'getAll')).filter((x) => x.complete);
      // 古い場所は、前の版の残りで通らないように、この画面を開いた後に取った物だけ
      if (name === OLD) return heads.some((x) => x.board.items.length > 0 && x.fetchedAt >= performance.timeOrigin);
      for (const h of heads) { // 見出しが指す部品が全部あり、行の数も見出しと同じ
        const rows = await Promise.all(h.chunks.map((c) => read('parts', 'get', c.key)));
        if (!h.chunks.length || h.chunks.length !== h.chunkCount || !h.chunks.some((c) => c.count > 0)) continue;
        if (!rows.every((part, i) => part?.version === h.chunks[i].version && part.items.length === h.chunks[i].count)) continue;
        const rest = [...Object.values(h.fields), ...Object.values(h.auxiliary).map((a) => a.key), ...(h.frozen ? [h.frozen] : [])];
        if ((await Promise.all(rest.map((key) => read('parts', 'get', key)))).every(Boolean)) return true;
      }
      return false;
    } finally { db.close(); }
  }), Boolean, 60_000);
}

export const band = (page) => page.locator('#planning-board-connectivity-slot [role=status]');
