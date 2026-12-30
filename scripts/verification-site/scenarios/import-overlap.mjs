// CSV の取り込みの最中に、製番ボードの機械の移動・並べ替え・完了を重ね、ロックの上限(53200)・デッドロック・5xx が出ないかを見張る。
// X1 は納期エクセルの反映(import-overlap.api.mjs が先に流した結果を見る)。M1 は通常の端末(mac)とローカル運用の端末(sendai01)が API で操作する。
// 使い方: site.sh --site 2 run import-overlap [X1] [M1] [LANES=587,584] [KINDS=status,supplement,schedule]
// DB が変わるので、流した後は up で戻す。1番の検証場では流さない。ロックは 0.25 秒ごとに数えるので、それより短い山は見逃す。製番・品番は出さない。
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { OUT, closeAll, finish, siteOf, sql } from './lib.mjs';
import { S, expect, note, obs, softExpect } from './review-lib.mjs';
import { keyOf } from '../terminals.mjs';

const { LANES = '587,584', KINDS = 'status,supplement,schedule' } = Object.fromEntries(process.argv.slice(2).map((a) => a.split('=')));
const [FROM, TO] = LANES.split(',');
const B = '/kiosk/production-schedule/grinding-planning-board';
const DEVICES = ['mac', 'sendai01'];
const OPS = ['移動(placements)', '移動(resource-move)', '並べ替え', '完了', '完了の取り消し'];
const [PLACE, MOVE, REORDER, DONE, UNDONE] = OPS;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 送る ----
const bad = []; // 不合格の応答と、移動先にいないなどの食い違い
const stats = new Map(); // 操作ごとの件数・409・秒・成功した操作の区間
let importing = false;
const statOf = (name) => stats.get(name) ?? stats.set(name, { count: 0, conflicts: 0, gaveUp: 0, seconds: [], passed: [], errorCodes: new Set() }).get(name);

async function send(dev, method, path, params, body) {
  const headers = { 'x-client-key': keyOf(dev) };
  if (method === 'GET') Object.assign(headers, { 'cache-control': 'no-cache, no-store', pragma: 'no-cache' });
  else {
    headers['content-type'] = 'application/json';
    if (dev === 'sendai01') Object.assign(headers, { 'x-planning-board-operation-id': randomUUID(), 'x-planning-board-operated-at': String(Date.now()) });
  }
  try {
    const res = await fetch(`http://127.0.0.1/api${path}${params ? `?${new URLSearchParams(params)}` : ''}`,
      { method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
    const data = await res.json().catch(() => undefined);
    if (res.ok) return { ok: true, status: res.status, data };
    return { ok: false, status: res.status, errorCode: typeof data?.errorCode === 'string' ? data.errorCode : null };
  } catch (e) {
    return { ok: false, status: 0, errorCode: e?.name === 'TimeoutError' ? '時間切れ' : '通信の失敗' };
  }
}
const refused = (dev, name, r) => bad.push(`${dev} ${name}: ${r.status} ${r.errorCode ?? ''}`);

async function readBoard(dev) {
  const params = { category: 'grinding', view: 'resource', includeLoad: false, includePieces: true, dueSource: 'excel', scheduleSource: 'both', pageSize: 3840 };
  for (let attempt = 0; attempt < 4; attempt++) {
    let first, items = [], cursor, r;
    do {
      r = await send(dev, 'GET', B, { ...params, ...(first ? { snapshotId: first.snapshotId, cursor } : {}) });
      if (!r.ok) break;
      first ??= r.data;
      items.push(...r.data.items);
      cursor = r.data.nextCursor;
    } while (cursor != null);
    if (r.ok) return { ...first, items };
    if (r.status !== 409) { refused(dev, '一覧の読み直し', r); return null; }
    statOf('一覧の読み直し').conflicts++;
  }
  statOf('一覧の読み直し').gaveUp++;
  return null;
}

/** 盤面を読んで本文を作り、送る。409 は読み直して3回までやり直す。build が null なら対象なし */
async function write(dev, name, build) {
  const stat = statOf(name);
  for (let attempt = 0; attempt < 4; attempt++) {
    const board = await readBoard(dev);
    if (!board) return false;
    const request = build(board);
    if (!request) return false;
    const t0 = Date.now();
    const r = await send(dev, 'PUT', request.path, undefined, request.body);
    stat.count++;
    stat.seconds.push((Date.now() - t0) / 1000);
    if (r.ok) { stat.passed.push({ dev, from: t0, to: Date.now() }); return true; }
    stat.errorCodes.add(r.errorCode);
    if (r.status !== 409) { refused(dev, name, r); return false; }
    stat.conflicts++;
  }
  stat.gaveUp++;
  return false;
}

// ---- 盤面の棒 ----
const laneOf = (i) => i.effectiveResourceCd ?? i.originalResourceCd;
const band = (i) => i.specialDue?.expiresAt ?? null;
const lane = (b, cd) => b.items.filter((i) => laneOf(i) === cd && !i.isCompleted && !String(i.itemId).startsWith('missing-standard-hours:'));
const movable = (i) => !i.pieceId && !i.parentItemId && !i.specialDue && !i.orderPinned && !i.mountedResourceCd;
const find = (b, id) => b.items.find((i) => i.itemId === id);
const ref = (i) => ({ itemId: i.itemId, itemRevision: i.itemRevision, overrideVersion: i.version });
const missing = (dev, name, why) => { const text = `${dev} ${name}: 対象なし(${why})`; if (!bad.includes(text)) bad.push(text); return null; };

// 列の先頭(特別な納期の帯の後ろ)へ1本
function placement(b, item, cd) {
  const others = lane(b, cd).filter((i) => i.itemId !== item.itemId);
  return { path: `${B}/placements`, body: { dueSource: 'excel', laneCategory: 'grinding', placements: [{ resourceCd: cd,
    after: others.filter((i) => band(i) != null).at(-1)?.itemId ?? null, before: others.find((i) => band(i) == null)?.itemId ?? null,
    items: [{ ...ref(item), expectedMountedResourceCd: item.mountedResourceCd ?? null }] }] } };
}
// 移動先の列の全部の並びを送る形。2000件を超えると画面と同じ圧縮形(planning-board-resource-order.ts)
const tag = (itemRevision) => itemRevision.slice(-12);
function resourceMove(b, item, cd) {
  const target = [...lane(b, cd), ...(b.testBars ?? []).filter((t) => t.resourceCd === cd && !t.isCompleted)];
  const next = [item, ...target.filter((i) => band(i) != null), ...target.filter((i) => band(i) == null)];
  const base = { dueSource: 'excel', scheduleSource: 'both', sourceRevision: b.sourceRevision, laneCategory: 'grinding', laneRevisions: b.laneRevisions,
    move: { ...ref(item), resourceCd: cd, expectedMountedResourceCd: item.mountedResourceCd ?? null } };
  const body = next.length <= 2000 ? { ...base, items: next.map(ref) }
    : { ...base, itemIds: next.map((i) => i.itemId), itemRevisionTags: next.map((i) => tag(i.itemRevision)), itemChecks: [ref(item)] };
  return { path: `${B}/resource-move`, body };
}
const completion = (item, intent) => ({ path: `/kiosk/production-schedule/${encodeURIComponent(item.sourceRowId)}/completion`,
  body: { intent, ...ref(item), expectedCompleted: item.isCompleted, laneCategory: 'grinding', dueSource: 'excel' } });

// ---- 操作。moved は拠点ごとの「動かした棒」(戻ったと分かるまで持つ) ----
const pick = (b, moved, dev, name) => lane(b, FROM).find((i) => movable(i) && !Object.values(moved).includes(i.itemId))
  ?? missing(dev, name, `列 ${FROM} に動かせる棒がない`);

/** 動かした棒が移したままなら戻し、そうでなければ新しい棒を移す。通ったら、次に読んだ盤面で移動先にいることを確かめる */
async function moveBar(dev, moved, name, key, form, backOnly = false) {
  let to, id;
  const ok = await write(dev, name, (b) => {
    let item = find(b, moved[key]);
    if (item && laneOf(item) === TO) to = FROM;
    else {
      if (backOnly) return null;
      item = pick(b, moved, dev, name);
      to = TO;
    }
    if (!item) return null;
    id = moved[key] = item.itemId;
    return form(b, item, to);
  });
  if (!ok) return;
  const board = await readBoard(dev);
  const item = board && find(board, id);
  if (board && !item) note('M1', `${dev} ${name}: 取り込みで棒が一覧から消えた`);
  else if (item && laneOf(item) !== to) bad.push(`${dev} ${name}: 保存が通ったのに移動先の列にいない`);
  else if (item && to === FROM) delete moved[key];
}
const reorder = (dev, moved) => write(dev, REORDER, (b) => {
  const last = lane(b, FROM).filter((i) => movable(i) && !Object.values(moved).includes(i.itemId)).at(-1);
  return last && lane(b, FROM).filter((i) => band(i) == null).length > 1 ? placement(b, last, FROM) : missing(dev, REORDER, `列 ${FROM} に並べ替える棒がない`);
});
const uncomplete = (dev, moved) => write(dev, UNDONE, (b) => {
  const item = find(b, moved.done);
  return item?.isCompleted ? completion(item, 'incomplete') : null;
});

const roundOf = [
  (dev, moved) => moveBar(dev, moved, PLACE, 'place', placement),
  (dev, moved) => moveBar(dev, moved, MOVE, 'move', resourceMove),
  reorder,
  (dev, moved) => write(dev, DONE, (b) => {
    const item = pick(b, moved, dev, DONE);
    if (item) moved.done = item.itemId;
    return item && completion(item, 'complete');
  }),
  uncomplete,
];

// ---- ロックとデッドロックの見張り ----
async function watchLocks() {
  const q = async (text) => (await sql(text))[0];
  const deadlocks = async () => (await q('select deadlocks::int as n from pg_stat_database where datname = current_database()')).n;
  const limit = (await q("select current_setting('max_locks_per_transaction')::int * current_setting('max_connections')::int as n")).n;
  const seen = { total: 0, one: 0, at: null, samples: 0, missed: 0 };
  const before = await deadlocks();
  let sampling;
  // 高速経路(fastpath)の行は共有の鍵表を使わないので数えない
  const sample = () => q('select coalesce(sum(n),0)::int as total, coalesce(max(n),0)::int as one from (select count(*) as n from pg_locks where not fastpath and pid is distinct from pg_backend_pid() group by pid) t')
    .then((r) => {
      seen.samples++;
      if (r.total > seen.total) { seen.total = r.total; seen.at = new Date().toISOString(); }
      seen.one = Math.max(seen.one, r.one);
    })
    .catch(() => { seen.missed++; })
    .finally(() => { sampling = undefined; });
  const timer = setInterval(() => { sampling ??= sample(); }, 250);
  return async () => {
    clearInterval(timer);
    await sampling;
    await sleep(1500); // 統計の反映を待つ
    return { ...seen, limit, deadlocks: (await deadlocks()) - before };
  };
}

/** import.jsonl から、CSV を送っていた区間(t は送信の終わり、sec は送信の秒) */
function sendingSpans() {
  const file = `${OUT}/import.jsonl`;
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
    .filter((r) => r.event === 'file' && r.ok).map((r) => ({ from: Date.parse(r.t) - r.sec * 1000, to: Date.parse(r.t) }));
}

await S('X1', '納期エクセルの反映', async (id) => {
  const file = `${OUT}/prepare/excel.json`;
  expect(fs.existsSync(file), '準備の記録 excel.json がない');
  const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const kind of ['D_COMPANY', 'INTERNAL']) softExpect(rows.some((r) => r.kind === kind), `${kind} の記録がない`);
  for (const r of rows) {
    note(id, `${r.kind}: ${r.status ?? '失敗'} ${r.seconds ?? '-'}秒、製番 ${r.seibans}件(日付を変えた ${r.changed}件)、ロックの山 ${r.peakLocks}、数えた ${r.samples}回(損ない ${r.missed})${r.error ? `、${r.error.code} ${r.error.message}` : ''}`);
    obs(id, { kind: 'excel', ...r });
    softExpect(r.samples > 0 && r.missed === 0, `${r.kind} のロックを数えられていない(${r.samples}回、損ない ${r.missed}回)`);
    if (r.peakLocks > r.limit / 2) note(id, `注意: ロックの山が目安の半分を超えた(${r.peakLocks}/${r.limit})`);
    softExpect(r.status === 'SUCCESS' && !r.error, `${r.kind} の反映が通らない`);
  }
});

await S('M1', '取り込みの最中の機械の移動・並べ替え・完了', async (id) => {
  if (!process.env.ADMIN_PASSWORD) throw new Error('流せず: 環境変数 ADMIN_PASSWORD がありません(site.sh run で流してください)');
  const sites = {};
  for (const dev of DEVICES) sites[dev] = await siteOf(keyOf(dev));
  const moved = Object.fromEntries(Object.values(sites).map((site) => [site, {}]));
  const stopWatch = await watchLocks();
  let child, timer, exit, locks, timedOut = false;
  const kill = () => child?.kill('SIGKILL');
  process.on('exit', kill);
  try {
    fs.mkdirSync('/state', { recursive: true });
    child = spawn(process.execPath, [fileURLToPath(new URL('../importer.mjs', import.meta.url)), 'once', '--kinds', KINDS],
      { cwd: fileURLToPath(new URL('..', import.meta.url)), env: { ...process.env, OUT_DIR: OUT, SITE_ID: `overlap-${Date.now()}` }, stdio: 'inherit' });
    importing = true;
    const exited = new Promise((resolve) => {
      const done = (code) => { importing = false; resolve(code); };
      child.on('exit', (code, signal) => done(code ?? signal));
      child.on('error', (e) => done(e.message));
    });
    timer = setTimeout(() => { timedOut = true; kill(); }, 17 * 60_000);
    for (let turn = 0; importing; turn++) {
      const dev = DEVICES[turn % DEVICES.length];
      for (const op of roundOf) {
        if (!importing) break;
        try { await op(dev, moved[sites[dev]]); } catch (e) { bad.push(`${dev} の操作が例外で止まった(${e?.name})`); }
        await sleep(2000);
      }
    }
    exit = await exited;
  } finally {
    clearTimeout(timer);
    kill();
    importing = false;
    // 移したままの棒と、完了のままの棒を戻す
    try {
      for (const dev of DEVICES) {
        const m = moved[sites[dev]];
        if (m.done) await uncomplete(dev, m);
        delete m.done;
        for (const [key, name, form] of [['place', PLACE, placement], ['move', MOVE, resourceMove]]) {
          if (m[key]) await moveBar(dev, m, name, key, form, true);
          delete m[key];
        }
      }
    } finally { locks = await stopWatch(); }
  }
  note(id, `ロックの山: 全体 ${locks.total}、1接続 ${locks.one}(${locks.at})、数えた ${locks.samples}回(損ない ${locks.missed})、目安の上限 ${locks.limit}、デッドロック +${locks.deadlocks}`);
  obs(id, { kind: 'locks', ...locks });
  if (locks.total > locks.limit / 2) note(id, `注意: ロックの山が目安の半分を超えた(${locks.total}/${locks.limit})`);
  const spans = sendingSpans();
  for (const [name, s] of stats) {
    const during = {};
    for (const p of s.passed) if (spans.some((w) => p.from <= w.to && p.to >= w.from)) during[p.dev] = (during[p.dev] ?? 0) + 1;
    s.during = during;
    const sec = [...s.seconds].sort((a, b) => a - b);
    const median = sec.length ? (sec[Math.floor((sec.length - 1) / 2)] + sec[Math.floor(sec.length / 2)]) / 2 : null;
    const row = { name, count: s.count, conflicts: s.conflicts, gaveUp: s.gaveUp, median, max: sec.at(-1) ?? null, during, errorCodes: [...s.errorCodes] };
    note(id, `${name}: ${row.count}件、409 ${row.conflicts}回(やり直しても通らず ${row.gaveUp}回)、中央 ${median?.toFixed(2) ?? '-'}秒、最大 ${row.max?.toFixed(2) ?? '-'}秒`);
    obs(id, { kind: 'op', ...row });
  }
  softExpect(exit === 0, `取り込みの終了コード ${timedOut ? '(17分で打ち切り)' : exit}`);
  for (const dev of DEVICES) for (const name of OPS) softExpect(statOf(name).during?.[dev], `${dev} の${name}が取り込みの最中に1回も通らない`);
  softExpect(!bad.length, `不合格の応答 ${bad.length}件: ${[...new Set(bad)].slice(0, 10).join('、')}`);
  softExpect(locks.deadlocks === 0, `デッドロックが ${locks.deadlocks}件増えた`);
  softExpect(locks.samples > 0 && locks.missed === 0, `ロックを数えられていない(${locks.samples}回、損ない ${locks.missed}回)`);
});

finish('import-overlap');
await closeAll();
