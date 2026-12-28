// 検証場の取り込み役。写しの今の行から、本番と同じ本数・行数の CSV を作り、管理画面と同じ取り込み口(POST /api/csv-dashboards/:id/upload)へ順に送る。
// 使い方(箱 kenshoba-importer の中。入口は site.sh import): node importer.mjs once|loop [--every 分] [--changed 行] [--kinds a,b]
// 守っていること: DB は読むだけ(変更は取り込み口からだけ)。送り先は 127.0.0.1:8080(囲いの中)。CSV は箱のメモリにだけ置き、PC に残るのは件数と秒(import.jsonl)と、元の行の控え(/state)。
//
// 本番の値(写しの CsvDashboardIngestRun を数えた。2026-11-21〜12-25):
//   どの種類も1日1回の取り込みが中央値(間隔 24 時間)。生産日程は 8 本で約 9.6 万行、工程の進みは 1 本で約 2.7 万行、補助は 1 本で約 2.5 万行、購買は 3 本で約 5.4 万行。
//   1回で足された行(rowsAdded)は、生産日程は直近の1回で 3,580(1本あたり 0〜2,162)、補助は中央値 85、購買は中央値 3,352。工程の進みは全行が書き直されるので、新しく作られる行(1回約 3,400)で数える。
//   足された行のうち新しく作られた行の割合: 生産日程 0.99、補助 0.99、購買 0.28、工程の進み 1。
// 行の数を保つ作り方: 元の行の控え(/state、立ち上げごとに取り直す)を基にして、毎回の CSV は「控え + その回の変更」で作る。
//   変える=数量などの列を +1。2つの組(A・B)を交互に変え、前の回に変えた組は元に戻る。
//   無くなる=その回だけ CSV から外す行(これも A・B 交互)。
//   足す=その回の新しい行(番号は 99 から始める)。3つの枠を順に使い、枠が一周したあとは同じ行の中身を変えて送る。
import fs from 'node:fs';
import pg from 'pg';

const OUT = process.env.OUT_DIR ?? '/out';
const STATE = '/state';
const API = 'http://127.0.0.1:8080/api';
const KINDS = {
  schedule: { id: '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01', key: 'ProductNo', bump: 'FSIGENSHOYORYO', changed: 3580, create: 0.99 },
  status: { id: 'b7c8d9e0-f1a2-4b3c-9d4e-5f6a7b8c9d0e', key: 'FSEZONO', bump: 'FKOJUNST', changed: 3400, create: 1 },
  supplement: { id: '8f0b8d6e-4b77-4e7e-8d9a-6c8b2f5d1a31', key: 'ProductNo', bump: 'plannedQuantity', changed: 85, create: 0.99 },
  purchase: { id: 'c3d4e5f6-a7b8-49c0-d1e2-f3a4b5c6d7e8', key: 'FKOBAINO', bump: 'FKENSAOKSU', changed: 3352, create: 0.28 },
};
const RING = 3;
const SCHEDULE_ID = KINDS.schedule.id;

const [mode = 'once', ...rest] = process.argv.slice(2);
const opt = (name, fallback) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : fallback);
const every = Number(opt('--every', 1440)); // 分。本番は1日1回
const changedOverride = opt('--changed') === undefined ? null : Number(opt('--changed'));
const kinds = opt('--kinds', 'schedule,status,supplement').split(',').filter(Boolean);
for (const k of kinds) if (!KINDS[k]) throw new Error(`知らない種類: ${k}`);

const note = (row) => fs.appendFileSync(`${OUT}/import.jsonl`, `${JSON.stringify({ t: new Date().toISOString(), ...row })}\n`);
const db = new pg.Client({ host: '127.0.0.1', port: 5432, user: 'postgres', password: 'kenshoba', database: 'borrow_return', options: '-c default_transaction_read_only=on' });
const q = async (sql, params = []) => (await db.query(sql, params)).rows;

// ---- 元の行の控え ----
async function profile(kind) { // 直近の本番の取り込み(メール由来)の本数と行数。間が40分以上空いたら別の回
  const runs = await q(`select "rowsProcessed" p, "messageSubject" s, "startedAt" t from "CsvDashboardIngestRun" where "csvDashboardId"=$1 and status='COMPLETED' and "messageId" is not null order by "startedAt" desc limit 40`, [KINDS[kind].id]);
  if (!runs.length) throw new Error(`${kind}: 本番の取り込みの記録がありません`);
  const sizes = [];
  for (let i = 0; i < runs.length && (i === 0 || runs[i - 1].t - runs[i].t < 40 * 60 * 1000); i++) sizes.unshift(runs[i].p);
  return { sizes, subject: runs[0].s };
}
async function readBase(kind) {
  const { id, key } = KINDS[kind];
  const prof = await profile(kind);
  const total = prof.sizes.reduce((a, b) => a + b, 0);
  const seen = `join "ProductionScheduleRowSeen" s on s."dataHash"=r."dataHash" where s."lastSeenAt" >= (select max("lastSeenAt") from "ProductionScheduleRowSeen") - interval '90 minutes'`;
  const where = `r."csvDashboardId"=$1 and r."rowData"->>'${key}' !~ '^99'`;
  const sql = {
    schedule: `select r."rowData" d from "CsvDashboardRow" r ${seen} and ${where}`,
    status: `select r."rowData" d from "CsvDashboardRow" r where ${where} and r."sourceIngestRunId" = (select id from "CsvDashboardIngestRun" where "csvDashboardId"=$1 and status='COMPLETED' and "messageId" is not null order by "startedAt" desc limit 1)`,
    // 補助は、控えた生産日程の行と同じ(製造order・資源・工順)の行を先に、足りない分は触られた日の新しい順で
    supplement: `select r."rowData" d from "CsvDashboardRow" r where ${where} order by (exists (select 1 from "CsvDashboardRow" b join "ProductionScheduleRowSeen" s on s."dataHash"=b."dataHash"
      where b."csvDashboardId"='${SCHEDULE_ID}' and s."lastSeenAt" >= (select max("lastSeenAt") from "ProductionScheduleRowSeen") - interval '90 minutes'
      and b."rowData"->>'ProductNo'=r."rowData"->>'ProductNo' and b."rowData"->>'FSIGENCD'=r."rowData"->>'FSIGENCD' and b."rowData"->>'FKOJUN'=r."rowData"->>'FKOJUN')) desc, r."sourceIngestRunStartedAt" desc nulls last limit ${total}`,
    purchase: `select r."rowData" d from "CsvDashboardRow" r where ${where} order by r."sourceIngestRunStartedAt" desc nulls last limit ${total}`,
  }[kind];
  const rows = (await q(sql, [id])).map((r) => [r.d[key] + JSON.stringify(r.d), r.d]).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map((x) => x[1]); // 本ごとに続きの並びで切る
  return { ...prof, rows };
}
async function loadBase(kind, site) {
  const file = `${STATE}/base-${kind}.jsonl`;
  const meta = fs.existsSync(`${STATE}/meta.json`) ? JSON.parse(fs.readFileSync(`${STATE}/meta.json`, 'utf8')) : null;
  if (meta?.site !== site) { // 立ち上げし直し(DB が元の写しに戻った)。控えも回数も取り直す
    for (const f of fs.readdirSync(STATE)) fs.rmSync(`${STATE}/${f}`);
    fs.writeFileSync(`${STATE}/meta.json`, JSON.stringify({ site, n: 0 }));
  }
  if (!fs.existsSync(file)) {
    const { rows, ...prof } = await readBase(kind);
    fs.writeFileSync(file, [JSON.stringify(prof), ...rows.map((r) => JSON.stringify(r))].join('\n'));
  }
  const [head, ...lines] = fs.readFileSync(file, 'utf8').split('\n');
  return { ...JSON.parse(head), rows: lines.map((l) => JSON.parse(l)) };
}

// ---- その回の CSV ----
const shuffle = (n, seed) => { // 決まった乱数で並べ替える(回をまたいで同じ組になる)
  let s = seed >>> 0;
  const rnd = () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};
const pad = (v, n) => String(v).padStart(n, '0');
function bump(kind, row) {
  const { bump: col } = KINDS[kind];
  row[col] = kind === 'status' ? (row[col] === 'C' ? 'R' : 'C') : (Number(row[col]) || 0) + 1;
}
function plan(kind, base, n) { // 本数ごとの行の並び(ghost は足す行)
  const { key, changed, create } = KINDS[kind];
  const total = changedOverride ?? changed;
  const add = Math.round(total * create);
  const upd = total - add;
  const half = Math.ceil(upd / 2);
  const N = base.rows.length;
  const perm = shuffle(N, [...kind].reduce((h, c) => h * 31 + c.charCodeAt(0), 7));
  const slice = (from, len) => new Set(perm.slice(from, from + len));
  const even = n % 2 === 0;
  const bumped = slice(even ? 0 : half, half);
  const gone = slice(2 * half + (even ? 0 : add), add);
  let sum = 0;
  const ends = base.sizes.map((s) => Math.round(((sum += s) * N) / sizes0(base))); // 本ごとの終わりの位置(行の数が控えと違えば割合で合わせる)
  const files = ends.map(() => []);
  base.rows.forEach((row, i) => {
    if (gone.has(i)) return;
    if (bumped.has(i)) bump(kind, (row = { ...row }));
    files[ends.findIndex((e) => i < e)].push(row);
  });
  const slot = n % RING;
  for (let i = 0; i < add; i++) { // 足す行: 控えの行を写して、番号を 99 から始まる物に替える
    const row = { ...base.rows[perm[(2 * half + 2 * add + i) % N]] };
    row[key] = `99${pad(slot * 1e6 + i, 8)}`;
    if (kind === 'schedule') row.FSEIBAN = `KS${slot}${pad(Math.floor(i / 10), 5)}`;
    if (Math.floor(n / RING) % 2 === 1) bump(kind, row); // 枠が一周したあとは中身を変えて、書き直しにする
    files[ends.findIndex((e) => Math.floor((i / add) * N) < e)].push(row);
  }
  return files;
}
const sizes0 = (base) => base.sizes.reduce((a, b) => a + b, 0);

async function toCsv(kind, rows) {
  const cols = (await q('select "columnDefinitions" c from "CsvDashboard" where id=$1', [KINDS[kind].id]))[0].c;
  const present = cols.filter((c) => rows.some((r) => r[c.internalName] !== undefined));
  const cell = (v) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; };
  return [present.map((c) => cell(c.csvHeaderCandidates[0])).join(','), ...rows.map((r) => present.map((c) => cell(r[c.internalName])).join(','))].join('\r\n');
}

// ---- 送る ----
async function login() {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: process.env.ADMIN_PASSWORD }) });
  if (!r.ok) throw new Error(`ログインできません(${r.status})`);
  return (await r.json()).accessToken;
}
async function upload(token, kind, subject, csv) {
  const form = new FormData();
  form.append('file', new Blob([csv], { type: 'text/csv' }), subject);
  const t0 = Date.now();
  const r = await fetch(`${API}/csv-dashboards/${KINDS[kind].id}/upload`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form, signal: AbortSignal.timeout(20 * 60 * 1000) });
  const text = await r.text();
  const body = (() => { try { return JSON.parse(text); } catch { return {}; } })();
  return { ok: r.ok && body.success === true, status: r.status, sec: Math.round((Date.now() - t0) / 100) / 10, rowsProcessed: body.rowsProcessed, rowsAdded: body.rowsAdded, rowsSkipped: body.rowsSkipped, ...(r.ok ? {} : { error: text.slice(0, 200) }) };
}

async function once(site) {
  const meta = () => JSON.parse(fs.readFileSync(`${STATE}/meta.json`, 'utf8'));
  let token = await login();
  const t0 = Date.now();
  let failed = 0;
  let added = 0;
  let n = 0;
  for (const kind of kinds) {
    const base = await loadBase(kind, site);
    n = meta().n;
    const files = plan(kind, base, n);
    for (const [i, rows] of files.entries()) {
      const csv = await toCsv(kind, rows);
      let res = await upload(token, kind, base.subject, csv).catch((e) => ({ ok: false, error: String(e) }));
      if (res.status === 401) { token = await login(); res = await upload(token, kind, base.subject, csv).catch((e) => ({ ok: false, error: String(e) })); }
      if (!res.ok) failed++;
      added += res.rowsAdded ?? 0;
      note({ event: 'file', n, kind, file: i + 1, of: files.length, rows: rows.length, ...res });
    }
  }
  fs.writeFileSync(`${STATE}/meta.json`, JSON.stringify({ site, n: meta().n + 1 }));
  note({ event: 'cycle', n, kinds, files: undefined, failed, rowsAdded: added, sec: Math.round((Date.now() - t0) / 100) / 10 });
  console.log(`取り込み ${n + 1} 回目: 失敗 ${failed} 本、足された行 ${added}、${Math.round((Date.now() - t0) / 1000)} 秒`);
  return failed;
}

await db.connect();
const site = process.env.SITE_ID ?? 'none';
if (mode === 'once') {
  process.exitCode = (await once(site)) ? 1 : 0;
} else {
  let stop = false;
  process.on('SIGTERM', () => { stop = true; process.exit(0); });
  while (!stop) {
    const t0 = Date.now();
    await once(site).catch((e) => note({ event: 'cycle-failed', error: String(e).slice(0, 300) }));
    await new Promise((r) => setTimeout(r, Math.max(0, every * 60 * 1000 - (Date.now() - t0))));
  }
}
await db.end();
