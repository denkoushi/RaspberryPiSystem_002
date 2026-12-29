// site.sh run scale-growth.mjs KIND=active X=1,3,10 N=5。種類を替える前に組を立て直す。
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { OUT, closeAll, pickEditable, sql } from './lib.mjs';
import { expect } from './review-lib.mjs';
import { keyOf } from '../terminals.mjs';

const { KIND = 'active', X = '1,3,10', N = '5' } = Object.fromEntries(process.argv.slice(2).map(a => a.split('=')));
const targets = X.split(',').map(Number), n = Number(N), history = KIND === 'history';
const db = new pg.Client({ host: '127.0.0.1', port: 5432, user: 'postgres', password: 'kenshoba', database: 'borrow_return' });
const q = async (text, args) => (await db.query(text, args)).rows;
const schedule = '/kiosk/production-schedule', board = schedule + '/grinding-planning-board';
const inspection = '/part-measurement/self-inspection', drawings = '/part-measurement/inspection-drawing/templates';
const plant = 'mishima', categories = ['grinding', 'cutting'], dueSource = 'excel';
const scope = category => ({ plant, category, view: 'resource', scheduleSource: 'both', completionFilter: 'incomplete', dueSource, includeLoad: false, includePieces: true });
let bytes = 0, x = 1, stage = '準備';
const log = data => fs.appendFileSync(OUT + '/scale.jsonl', JSON.stringify({ kind: KIND, x, ...data }) + '\n');
const stop = setTimeout(() => { log({ timeout: stage }); process.exit(1); }, 1190_000);

async function api(path, params = {}, body, method = body ? 'POST' : 'GET') {
  const headers = { 'x-client-key': keyOf(path.startsWith(schedule + '/') ? 'mac' : 'sessaku01') };
  if (path === board || path.endsWith('/changes')) Object.assign(headers, { 'cache-control':'no-cache, no-store', pragma:'no-cache' });
  if (body) headers['content-type'] = 'application/json';
  if (method === 'PUT') headers['x-planning-board-operation-id'] = randomUUID();
  const res = await fetch('http://127.0.0.1/api' + path + '?' + new URLSearchParams(params),
    { method, headers, body: JSON.stringify(body), redirect: 'error' });
  const buf = Buffer.from(await res.arrayBuffer());
  bytes += buf.length;
  if (!res.ok) {
    let errorCode = null;
    try {
      const code = JSON.parse(buf.toString())?.errorCode;
      if (typeof code === 'string') errorCode = code;
    } catch {} // JSON 以外の応答も本文は残さない
    const name = path === board ? (params.category === 'grinding' ? '研削一覧' : '切削一覧')
      : path.endsWith('/measurement-actor-authentications') ? '測定者認証' : path.endsWith('/draft') ? '下書き' : stage;
    log({ name, status: res.status, errorCode });
    throw Object.assign(new Error(), { status: res.status, errorCode });
  }
  return buf.length ? JSON.parse(buf.toString()) : {};
}

class PageMismatch extends Error {}
async function pages(category, retry = true) {
  try { return await readPages(category); }
  catch (e) {
    if (retry && (e instanceof PageMismatch || (e.status === 409 && e.errorCode === 'STALE_PLANNING_BOARD_SNAPSHOT')))
      return pages(category, false);
    throw e;
  }
}

async function readPages(category) {
  const items = [], seen = new Set();
  let cursor = 0, first;
  do {
    const page = await api(board, { ...scope(category), boardVersions: 1, cursor, pageSize: cursor ? 3840 : 160,
      ...(cursor ? { snapshotId: first.snapshotId, boardFields: 'first' } : {}) });
    first ??= page;
    // boardFields=first の続きには sourceRevision がない。
    if (!first.snapshotId || typeof first.sourceRevision !== 'string' || first.snapshotId !== page.snapshotId ||
        ('sourceRevision' in page && page.sourceRevision !== first.sourceRevision)) throw new PageMismatch();
    for (const item of page.items) {
      if (seen.has(item.itemId)) throw new PageMismatch();
      seen.add(item.itemId);
      items.push(item);
    }
    const next = page.nextCursor == null ? null : Number(page.nextCursor);
    if (next != null && (!Number.isInteger(next) || next <= cursor)) throw new PageMismatch();
    cursor = next;
    const v = page.boardVersions;
    const versions = first.chunkVersions ??= Array(v.chunkCount).fill('');
    expect(v.chunkCount === versions.length && first.boardVersions.fieldVersions, '一覧の分割');
    for (const { index, sum } of v.parts) {
      expect(index in versions && Number.isSafeInteger(sum) && sum >= 0 && sum < 2 ** 48, '一覧の部分版');
      versions[index] = String((Number(versions[index]) + sum) % 2 ** 48);
    }
  } while (cursor != null);
  return { ...first, items, nextCursor: null };
}

async function changes(category, body) {
  let requests = 0;
  for (;;) {
    requests++;
    const r = await api(board + '/changes', scope(category), body);
    if (body.chunkVersions.length !== r.chunkCount) body.chunkVersions = Array(r.chunkCount).fill('');
    for (const c of r.chunks) body.chunkVersions[c.index] = c.version;
    body.fieldVersions = r.fieldVersions;
    if (r.complete) return { requests };
  }
}

// 初回の対象を固定。測定で完了した行や増えた版を次の複製元に混ぜない。
const dash = '3f2f6b0e-6a1e-4c0b-9d0b-1a4f3f0d2a01';
const baseline = {};
const sizes = items => ({ visible: items.length, sourceRows: new Set(items.map(i=>i.sourceRowId)).size });
function checkSize(name, items) {
  const actual = sizes(items);
  const valid = history || Object.entries(actual).every(([field,value]) => {
    const expected = baseline[name][field] * x;
    return expected > 0 && Math.abs(value - expected) <= expected * .1;
  });
  log({ name, ...actual, valid, ...(!valid && { failed: '増えていない', baseline: baseline[name] }) });
  return valid;
}
const listName = category => category === 'grinding' ? '研削一覧' : '切削一覧';
async function prepare() {
  await q('create extension if not exists pg_stat_statements');
  await q('create table if not exists scale_growth (kind text primary key, factor int, results jsonb, baseline jsonb, pending text[] default array[]::text[])');
  const [saved] = await q('select * from scale_growth');
  if (saved) return saved;
  await q('begin');
  await q('create table scale_seed (src text, id text, primary key(src,id))');
  if (history) {
    await q(`insert into scale_seed select 'row',r.id from "CsvDashboardRow" r
      left join "ProductionScheduleProgress" p on p."csvDashboardRowId"=r.id
      left join "ProductionScheduleExternalCompletion" e on e."csvDashboardRowId"=r.id
      where r."csvDashboardId"=$1 and (p."isCompleted" or e."isExternallyCompleted")`, [dash]);
    await q(`insert into scale_seed select 'session',id from "SelfInspectionSession" where "completedAt" is not null
      union all select 'template',id from "PartMeasurementTemplate" where not "isActive"
      union all select 'ledger',id from "ProductionScheduleGrindingPlanningBoardOperationLedger"`);
  } else {
    for (const category of categories) {
      const { items } = await pages(category);
      baseline[listName(category)] = sizes(items);
      const ids = items.filter(i => !i.isCompleted && !i.standardHoursMissing).map(i => i.sourceRowId);
      await q('insert into scale_seed select $1,unnest($2::text[]) on conflict do nothing', [category, ids]);
    }
    await q(`insert into scale_seed select distinct 'row',r.id from "CsvDashboardRow" r join scale_seed s on s.id=r.id where r."csvDashboardId"=$1`, [dash]);
  }
  await q('analyze scale_seed');
  const result = await q("insert into scale_growth(kind,factor,results,baseline) values($1,1,'[]',$2) returning *", [KIND,baseline]);
  await q('commit');
  return result[0];
}

const touched = new Set();
async function grow(k) {
  await q('begin');
  const id = col => `md5('scale-${k}:'||t."${col}")::uuid::text`;
  const key = col => `(btrim(${col})||'-${k}')`;
  const seed = (src, col = 'id') => `t."${col}" in (select id from scale_seed where src='${src}')`;
  // 列順は写しの定義から取り、キーと参照だけ差し替える。
  async function copy(table, where, fields = {}, join = '') {
    touched.add(table);
    const cols = await q('select attname from pg_attribute where attrelid=$1::regclass and attnum>0 and not attisdropped order by attnum', ['"'+table+'"']);
    const select = cols.map(({ attname: c }) => fields[c] ?? (c === 'id' ? id(c) : `t."${c}"`));
    const r = await db.query(`insert into "${table}" select ${select.join(',')} from "${table}" t ${join} where ${where}`);
    log({ copy: table, k, rows: r.rowCount });
  }
  const f = key(`t."rowData"->>'FSEIBAN'`), product = key(`t."rowData"->>'ProductNo'`);
  // 一覧と候補検索の元。製番と製造オーダを全工程でそろえる。
  await copy('CsvDashboardRow', seed('row'), { dataHash: 'md5(' + id('id') + ')', sourceIngestRunId: 'null', sourceRowOrdinal: 'null',
    rowData: `t."rowData" || jsonb_build_object('FSEIBAN',${f},'ProductNo',${product})` });
  const row = { csvDashboardRowId: id('csvDashboardRowId') }, linked = seed('row', 'csvDashboardRowId');
  await copy('ProductionScheduleProgress', linked, history ? row : { ...row, isCompleted:'false' }); // 測定中の手動完了を未完の写しへ持ち込まない
  await copy('ProductionScheduleExternalCompletion', linked, row); // 外部完了の除外
  await copy('ProductionScheduleOrderSupplement', linked, { ...row, productNo: key('t."productNo"') }); // 負荷の数量・日付
  if (!history) {
    // 最新の日程に載っているかは行IDではなく dataHash で判定される。
    await copy('ProductionScheduleRowSeen', "r.id in (select id from scale_seed where src='row')",
      { dataHash: `md5(md5('scale-${k}:'||r.id)::uuid::text)` }, 'join "CsvDashboardRow" r on r."dataHash"=t."dataHash"');
    await copy('ProductionScheduleRowNote', linked, row);
    await copy('ProductionScheduleFkojunstStatus', linked, { ...row, productNo: key('t."productNo"') });
    for (const table of ['ProductionScheduleFkojunstMailStatus','ProductionScheduleMissingStandardHoursProcess'])
      await copy(table, linked, { ...row, fsezono: key('t.fsezono') });
    const selected = `t."csvDashboardId"='${dash}' and t.fseiban in (select r."rowData"->>'FSEIBAN'
      from "CsvDashboardRow" r join scale_seed s on s.id=r.id where s.src='row')`;
    const seiban = { fseiban: key('t.fseiban') };
    for (const table of ['ProductionScheduleDScheduleMinutes','ProductionScheduleSeibanDueDate','ProductionScheduleSeibanProcessingDueDate'])
      await copy(table, selected, seiban);
    // 後工程から参照する分割元も同じ製番内でまとめて写す。
    const piece = 'ProductionScheduleSessakuPiece';
    await copy(piece+'Set', selected, { ...seiban, productNo: key('t."productNo"'), sourcePieceSetId: id('sourcePieceSetId') });
    const pieces = `t."pieceSetId" in (select t.id from "${piece}Set" t where ${selected})`;
    await copy(piece, pieces, { pieceSetId: id('pieceSetId'), sourcePieceId: id('sourcePieceId') });
    for (const suffix of ['OpCompletion','OpSplit'])
      await copy(piece+suffix, `t."pieceId" in (select t.id from "${piece}" t where ${pieces})`, { pieceId: id('pieceId') });
    // 一覧の対象を決める工程ごとの登録製番にも加える。
    await q(`update "ProductionScheduleGrindingPlanningBoardProcessState" p set "seibanOrder"=p."seibanOrder"||a.more,"updatedAt"=now()
      from (select s.src,jsonb_agg(distinct ${f}) as more from scale_seed s join "CsvDashboardRow" t on t.id=s.id
        where s.src in ('cutting','grinding') group by s.src) a
      where p.process=a.src and p."csvDashboardId"=$1 and p."siteKey"=(select "siteKey" from "ClientDevice" where "apiKey"=$2)`, [dash,keyOf('mac')]);
    touched.add('ProductionScheduleGrindingPlanningBoardProcessState');
    await q(`update "ProductionScheduleGrindingPlanningBoardState" set version=version+1,"updatedAt"=now()
      where "csvDashboardId"=$1 and "siteKey"=(select "siteKey" from "ClientDevice" where "apiKey"=$2)`, [dash,keyOf('mac')]);
  } else {
    await copy('ProductionScheduleGrindingPlanningBoardOperationLedger', seed('ledger'), { operationId: id('operationId') }); // 保存時の二重受付判定
    await copy('PartMeasurementTemplate', seed('template'), { version: '(select max(version) from "PartMeasurementTemplate")+t.version' }); // 図面の旧版一覧
    await copy('PartMeasurementTemplateItem', seed('template','templateId'), { templateId: id('templateId') }); // 旧版を開くときの点
    const ref = (src,c) => `case when ${seed(src,c)} then ${id(c)} else t."${c}" end`;
    const sid = ref('row','scheduleRowId'), pn = key('t."productNo"');
    await copy('SelfInspectionSession', seed('session'), { productNo: pn, fseiban: key('t.fseiban'), scheduleRowId: sid,
      templateId: ref('template','templateId'), sessionBusinessKey: `concat_ws('::',${pn},t."processGroup",t."scheduleResourceCd",coalesce(${sid},t.id))` }); // 履歴の親
    const sessions = seed('session','sessionId'), session = { sessionId: id('sessionId') };
    await copy('SelfInspectionRecordApproval', sessions, session); // 承認済み判定
    await copy('SelfInspectionMeasurementActorAuthentication', sessions, session); // 保存者の照合
    await copy('SelfInspectionMeasurementOperation', sessions, { ...session, authenticationId: id('authenticationId') }); // 保存履歴
    const point = { templateItemId: `case when i."templateId" in (select id from scale_seed where src='template') then ${id('templateItemId')} else i.id end` };
    const join = 'join "PartMeasurementTemplateItem" i on i.id=t."templateItemId"';
    await copy('SelfInspectionMeasurementValueRevision', sessions, { ...session, ...point, authenticationId: id('authenticationId'),
      sequence: `nextval(pg_get_serial_sequence('"SelfInspectionMeasurementValueRevision"','sequence'))` }, join); // 値の変更履歴
    for (const inspector of [false,true]) {
      const entry = inspector ? 'SelfInspectionInspectorEntry' : 'SelfInspectionLotEntry';
      await copy(entry, sessions, session); // 作業者・検査者の入力件数
      const entries = c => `t."${c}" in (select t.id from "${entry}" t where ${sessions})`;
      await copy(entry+'InstrumentUsage', entries('entryId'), { entryId: id('entryId') }); // 使用前点検の表示
      if (inspector) await copy('SelfInspectionInspectorMeasurementValue', entries('inspectorEntryId'), { ...point,
        inspectorEntryId: id('inspectorEntryId'), operatorMeasurementValueId: id('operatorMeasurementValueId') }, join); // 再測定の照合
      else await copy('SelfInspectionMeasurementValue', entries('entryId'), { ...point, entryId: id('entryId') }, join); // 測定結果と判定
    }
  }
  await q('update scale_growth set factor=$1,pending=$2',[k,[...touched]]);
  await q('commit');
  x = k;
  log({ committed: k });
}

// 検証場のアプリ用ロールだけ。rows は返却・変更行数で、走査行数ではない。
const stats = async () => new Map((await q(`select queryid::text||':'||toplevel::text as key,
  total_exec_time/1000 as sec,rows::float8 as rows,calls,query from pg_stat_statements
  where dbid=(select oid from pg_database where datname=current_database()) and userid='raspi_app'::regrole::oid`)).map(r => [r.key,r]));
const clean = s => s.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|\$([\w]*)\$[\s\S]*?\$\1\$|'(?:''|[^'])*'|\$?\b\d+\b/g,'?').replace(/\s+/g,' ').slice(0,120);
const results = [];
const median = a => (a[Math.floor((a.length-1)/2)] + a[Math.floor(a.length/2)])/2;
async function measure(name, run, setup = () => {}) {
  stage = name;
  try {
    const samples = [], totals = new Map();
    const first = await setup(), warmFrom = performance.now();
    const warm = await run(first); // 暖機。増やした直後の1回目(控えが無い)の秒として残す
    log({ name, first: (performance.now()-warmFrom)/1000 });
    const isBoard = categories.some(category => name === listName(category));
    let valid = !isBoard || checkSize(name, warm.items);
    for (let i=0; i<n; i++) {
      const input = await setup(), before = await stats();
      bytes = 0;
      const start = performance.now();
      const result = await run(input);
      const sec = (performance.now()-start)/1000;
      if (isBoard && !checkSize(name, result.items)) valid = false;
      samples.push({ sec, bytes });
      log({ name, i, sec, bytes, valid, requests: result?.requests });
      for (const [key,r] of await stats()) {
        const b = before.get(key);
        if (+r.calls <= +(b?.calls ?? 0)) continue;
        const sum = totals.get(key) ?? { sql: clean(r.query), sec: 0, rows: 0 };
        sum.sec += r.sec-(b?.sec ?? 0);
        sum.rows += r.rows-(b?.rows ?? 0);
        totals.set(key,sum);
      }
    }
    const times = samples.map(r => r.sec).sort((a,b)=>a-b), queries = [...totals.values()];
    const top = field => [...queries].sort((a,b)=>b[field]-a[field]).slice(0,3);
    const row = { name, x, n, median: median(times), max: times.at(-1), bytes: median(samples.map(r=>r.bytes).sort((a,b)=>a-b)),
      dbSec: queries.reduce((s,r)=>s+r.sec,0), byTime: top('sec'), byRows: top('rows') };
    if (!valid) {
      Object.assign(row, { valid: false, failed: '増えていない', median: null, max: null });
      process.exitCode = 1;
    }
    log(row);
    await q("update scale_growth set results=results||$1::jsonb",[JSON.stringify([row])]);
    results.push(row);
  } catch (e) {
    if (!e.status) log({ name, failed: '準備または計測' });
    process.exitCode = 1;
  }
}

async function inspect() {
  for (const category of categories) {
    const label = category === 'grinding' ? '研削' : '切削';
    let known;
    await measure(label+'一覧', async () => {
      const page = await pages(category);
      known = { maxItems: 3840, chunkVersions: page.chunkVersions, fieldVersions: page.boardVersions.fieldVersions };
      return page;
    });
    await measure(label+'変更一式', () => changes(category, known));
    await measure(label+'負荷', () => api(board+'/load',{ plant, category, scheduleSource:'both' }));
    await measure(label+'登録候補', () => api(board+'/seiban-candidates',{ plant, category, completionFilter:'incomplete' }));
  }
  const target = async () => {
    const { sourceRevision, items } = await pages('grinding');
    return { sourceRevision, item: items.find(i => i.kind==='row' && !i.isCompleted && !i.standardHoursMissing && !i.mountedResourceCd) };
  };
  await measure('納期詳細', ({item}) => api(board+'/seiban/'+encodeURIComponent(item.fseiban)+'/due-detail',{ dueSource }), target);
  await measure('個別指定', ({sourceRevision,item}) => api(board+'/rank',{}, { sourceRevision, laneCategory:'grinding', dueSource,
    itemId:item.itemId, itemRevision:item.itemRevision, overrideVersion:item.version, alternateRank:item.alternateRank===3 ? 4 : 3 },'PUT'), target);
  await measure('完了', ({item}) => api(schedule+'/'+encodeURIComponent(item.sourceRowId)+'/completion',{},
    { intent:'complete', laneCategory:'grinding', omitLaneRevisions:true, dueSource, itemId:item.itemId,
      itemRevision:item.itemRevision, overrideVersion:item.version, expectedCompleted:item.isCompleted },'PUT'), target);

  const sessions = inspection+'/sessions', approvals = inspection+'/record-approvals';
  await measure('自主検査一覧', () => Promise.all(['in_progress','review_pending'].map(status=>api(sessions,{plant,status}))));
  await measure('承認待ち', () => api(approvals,{plant,state:'active'}));
  await measure('検査履歴', () => api(approvals,{plant,scope:'completed_records'}));
  const [s] = await sql(`select s.id,s."productNo",s."templateId" from "SelfInspectionSession" s
    left join "SelfInspectionLotEntry" e on e."sessionId"=s.id and e."entryIndex"=0
    where s."completedAt" is null and s."invalidatedAt" is null and s."supersededAt" is null
    and not exists(select from "PartMeasurementTemplateItem" i where i."templateId"=s."templateId"
      and (i."valueKind"<>'NUMERIC' or i."lowerLimit" is null or i."upperLimit" is null))
    order by exists(select from "SelfInspectionLotEntryInstrumentUsage" u where u."entryId"=e.id) desc,s.id limit 1`);
  await measure('検査検索', () => api(schedule,{ plant, q:s.productNo, page:1, pageSize:50, allowResourceOnly:true, selfInspectionEligibleOnly:true }));
  await measure('検査を開く', () => api(sessions+'/'+s.id,{entryIndex:0}));
  const slots = await sql(`select s.id,s."templateId",slot as "entryIndex" from "SelfInspectionSession" s
    join "PartMeasurementTemplate" t on t.id=s."templateId"
    cross join lateral generate_series(0,s."expectedEntryCount"-1) as g(idx)
    cross join lateral (select case when t."selfInspectionMode"='FIRST_LAST' and idx=1 then s."plannedQuantity"-1 else idx end as slot) k
    where s."completedAt" is null and s."invalidatedAt" is null and s."supersededAt" is null
    and not exists(select from "SelfInspectionLotEntry" e where e."sessionId"=s.id and e."entryIndex"=slot)
    and not exists(select from "SelfInspectionInspectorEntry" e where e."sessionId"=s.id and e."entryIndex"=slot)
    and not exists(select from "PartMeasurementTemplateItem" i where i."templateId"=s."templateId"
      and (i."valueKind"<>'NUMERIC' or i."lowerLimit" is null or i."upperLimit" is null))
    order by s.id,slot limit $1`, [n+1]);
  // POST は下書きと同じ値を確定する。暖機を含め毎回別の空き枠を使う。
  await measure('測定値保存', ({path,body}) => api(path,{},body), async () => {
    const slot = slots.shift();
    expect(slot, '保存の空き枠不足');
    const [employee] = await sql(`select "nfcTagUid" as uid from "Employee" where status='ACTIVE' and "nfcTagUid" is not null order by "employeeCode" limit 1`);
    const points = await sql('select id,"lowerLimit"::float8 lo,"upperLimit"::float8 hi,"decimalPlaces" dp from "PartMeasurementTemplateItem" where "templateId"=$1 order by "sortOrder"',[slot.templateId]);
    const auth = (await api(sessions+'/'+slot.id+'/measurement-actor-authentications',{}, { employeeTagUid:employee.uid, measurementMode:'operator' })).authentication;
    const path = sessions+'/'+slot.id+'/entries';
    const body = { entryIndex:slot.entryIndex, measurementActorAuthenticationId:auth.id,
      values:points.map(p=>({ templateItemId:p.id, value:(p.lo+(p.hi-p.lo)*.4).toFixed(p.dp) })) };
    await api(path+'/draft',{},body);
    return { path, body };
  });

  await measure('図面一覧', () => api(drawings,{includeInactive:false}));
  let t;
  await measure('図面を開く', async () => { t = (await api(drawings+'/'+t.id)).template; }, async () => { t ??= await pickEditable(); });
  await measure('版一覧', () => api(drawings,{fhincd:t.fhincd, ...(t.fkojun ? {fkojun:t.fkojun} : {}), includeInactive:true}));
  await measure('点保存', async () => {
    const { name,visualTemplateId,selfInspectionMode,selfInspectionFixedCount } = t;
    const items = t.items.map(({id,...p}) => {
      for (const c of ['markerXRatio','markerYRatio','calloutTipXRatio','calloutTipYRatio','nominalValue','lowerLimit','upperLimit'])
        if (p[c]!=null) p[c] = Number(p[c]);
      return p;
    });
    items[0].markerXRatio = items[0].markerXRatio===.5 ? .51 : .5;
    t = (await api(drawings+'/'+t.id+'/revise',{}, { saveId:randomUUID(), name,visualTemplateId,selfInspectionMode,selfInspectionFixedCount,items })).template;
  });
}

try {
  expect(['active','history'].includes(KIND) && Number.isSafeInteger(n) && n>0 &&
    targets.every((v,i)=>Number.isSafeInteger(v) && v>(targets[i-1] ?? 0) && v<=10),'引数');
  await db.connect();
  const saved = await prepare();
  expect(saved.kind===KIND,'種類を替える前に立て直す');
  expect(history || saved.baseline, '旧版の組を立て直す');
  Object.assign(baseline, saved.baseline);
  results.push(...saved.results);
  for (const table of saved.pending) touched.add(table);
  x = saved.factor;
  const counts = await q('select src,count(*)::int as rows from scale_seed group by src');
  log({ counts });
  expect(counts.some(r=>r.src==='row'),'対象行なし');
  for (const goal of targets) {
    if (goal<x) continue;
    stage = '増量';
    while (x<goal) {
      await grow(x+1);
      if (!history && x<goal) for (const category of categories)
        checkSize(listName(category), (await pages(category)).items);
    }
    for (const table of touched) await q(`analyze "${table.replaceAll('"','""')}"`);
    await q('update scale_growth set pending=array[]::text[]');
    await inspect();
  }
} catch (e) {
  if (!e.status) console.log(stage,'中断',e.code ?? e.name);
  process.exitCode = 1;
} finally {
  const table = [...new Set(results.map(r=>r.name))].map(name=>{
    const seconds = k => results.findLast(r=>r.name===name && r.x===k)?.median;
    return { 入口:name, ...Object.fromEntries([...new Set([1,3,10,...targets])].map(k=>[k+'倍',seconds(k) ?? null])),
      '10倍/1倍':seconds(1) && seconds(10) ? seconds(10)/seconds(1) : null };
  });
  console.table(table);
  console.log('JSON '+JSON.stringify({ kind:KIND, table, results }));
  await closeAll();
  await db.end();
  clearTimeout(stop);
}
