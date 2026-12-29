// 工程の切り替えが止まらないかを、間合いを変えて繰り返す。1回ごとに新しいブラウザで開き、最初の工程が出た後に切り替え、さらに2回行き来する。
// 使い方: site.sh run category-switch-repeat.mjs [DEV=sendai01|stonebase01|mac] [N=40](開く回数) [P=4](同時に開く数) [GAPS=0,1,2](間合いの秒) [MIN=18](分で区切る)
// 60秒たっても選んだ工程の列にならなければ「止まった」とし、送った要求、返事待ちの要求、画面の中の読み込みの状態(react-query)、画面のエラー、写真を残す。
//   そのあと順に、打ち切られた一覧の要求 → 放っておいて直るか(6分まで) → 工程を選び直して直るか → 開き直して直るか、を見る。DB には書かない。
import { BOARD, OUT, closeAll, finish, step, until } from './lib.mjs';
import { keyOf, openTerminal } from '../terminals.mjs';
const arg = (k, d) => (process.argv.find((a) => a.startsWith(k + '=')) ?? `${k}=${d}`).slice(k.length + 1);
const DEV = arg('DEV', 'sendai01'), N = Number(arg('N', 40)), P = Number(arg('P', 4)), GAPS = arg('GAPS', '0,0.5,1,2,3,4,6,8,10,12').split(',').map(Number), END = Date.now() + Number(arg('MIN', 18)) * 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const view = (p) => p.evaluate(() => ({ l: [...document.querySelectorAll('[data-gantt-lane]')].map((x) => x.getAttribute('data-resource-code')).sort().join(','), n: document.querySelectorAll('[data-gantt-bar-item]').length }));
/** 画面の中の問い合わせ(react-query)のうち、製番ボードの物の状態 */
const queries = (p) => p.evaluate(() => {
  const root = document.getElementById('root') ?? document.body.firstElementChild, k = Object.keys(root).find((x) => x.startsWith('__reactContainer$')); let f = root[k]?.stateNode?.current ?? root[k], client;
  const stack = [f]; for (let i = 0; stack.length && i < 4000 && !client; i++) { const x = stack.pop(); if (!x) continue; if (x.memoizedProps?.client?.getQueryCache) client = x.memoizedProps.client; stack.push(x.sibling, x.child); }
  if (!client) return ['画面の中の状態を読めない'];
  return client.getQueryCache().getAll().map((q) => [JSON.stringify(q.queryKey), q]).filter(([s]) => /planning-board/i.test(s) && !/chips|target|resource|due-detail/i.test(s)).map(([s, q]) => `${s.replace(/"fseibans":\[[^\]]*\]/, '"fseibans":…').slice(0, 260)} | ${q.state.status}/${q.state.fetchStatus} 見ている ${q.getObserversCount()} 無効 ${q.state.isInvalidated} 更新 ${q.state.dataUpdatedAt ? Math.round((Date.now() - q.state.dataUpdatedAt) / 1000) + '秒前' : 'なし'}${q.state.error ? ' 誤り ' + String(q.state.error).slice(0, 120) : ''}`);
}).catch((e) => [`読めない: ${String(e).slice(0, 120)}`]);
// どちらの工程の盤面かは、必ずある加工機で見分ける。通常の方式は一覧を少しずつ受け取るので、列の並びの全部では比べられない
const MARK = { 切削: '021', 研削: '581' };
const all = [], rows = [], aborted = []; let stuck = 0, opened = 0;
await step(`${DEV} 工程の切り替えの繰り返し(${N}回開く、同時に${P}つ)`, async () => {
  await Promise.all(Array.from({ length: P }, async (_, w) => {
    while (opened < N && Date.now() < END) {
      const i = opened++, gap = GAPS[i % GAPS.length]; let term;
      const sent = [], live = new Map(), errs = [], cuts = [], reqs = [], byReq = new Map();
      try {
        term = await openTerminal({ name: `cat${w}`, clientKey: keyOf(DEV), port: 4530 + w, profileDir: `/tmp/profile-cat-${i}-${Date.now()}`, path: BOARD });
        const p = term.page;
        p.on('request', (r) => { const u = r.url(); if (!/\/grinding-planning-board(\?|\/)/.test(u) || /process-chips|target-times|arrival-revision|resource-/.test(u)) return; const e = [Date.now(), `${r.method()} ${new URL(u).pathname.split('/grinding-planning-board')[1] || '一覧'} ${new URL(u).searchParams.get('category') ?? ''}`]; sent.push(e); live.set(r, e[1]); if (/一覧|changes/.test(e[1])) { const q = { at: e[0], what: e[1], end: null, how: null }; reqs.push(q); byReq.set(r, q); } });
        p.on('requestfinished', (r) => { live.delete(r); const q = byReq.get(r); if (q) { q.end = Date.now(); q.how = 'ok'; } });
        // 画面の側が打ち切った一覧の要求(端末の制限時間は15秒)
        p.on('requestfailed', (r) => { const q0 = byReq.get(r); if (q0) { q0.end = Date.now(); q0.how = r.failure()?.errorText; } const w = live.get(r); live.delete(r); if (!w || !/一覧|changes/.test(w)) return; const e = sent.find((x) => x[1] === w && !x[2]) ?? []; const c = { at: Date.now(), what: w, err: r.failure()?.errorText, sec: e[0] ? (Date.now() - e[0]) / 1000 : null }; cuts.push(c); aborted.push({ i, ...c }); });
        p.on('pageerror', (e) => errs.push(String(e).slice(0, 200))); p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });
        await until('最初の棒', async () => (await view(p)).n, (n) => n > 0, 180_000);
        const b = p.locator('button[aria-label="工程"]'), now = async () => (await b.innerText()).replace('▾', '').trim(), lanes = { [await now()]: (await view(p)).l }; await sleep(gap * 1000);
        for (let k = 0; k < 3; k++) {
          const from = await now(), to = from === '切削' ? '研削' : '切削', before = (await view(p)).l, busyAt = [...live.values()];
          const pick = async (label) => { await b.click(); await p.locator('button[aria-pressed]').filter({ hasText: new RegExp(`^${label}$`) }).last().click(); };
          const t0 = Date.now(); await pick(to);
          const good = (v) => v.n > 0 && v.l.split(',').includes(MARK[to]), ok = await until('列', () => view(p), good, 60_000).then(() => true, () => false), sec = (Date.now() - t0) / 1000;
          all.push(sec); rows.push({ dev: DEV, i, k, gap, to, sec, ok, busyAt, t0, reqs });
          if (!ok) {
            const n = ++stuck, since = () => sent.filter((x) => x[0] >= t0).map((x) => `${((x[0] - t0) / 1000).toFixed(1)}秒 ${x[1]}`).join(' / ') || 'なし';
            await p.screenshot({ path: `${OUT}/stuck-${n}.png` }).catch(() => {});
            console.log(`     !! 止まった ${n}件目: 開いて${gap}秒後の${k + 1}番目 ${from}→${to}(${new Date(t0).toISOString()})`);
            console.log(`        [${n}件目] 押す直前に動いていた要求: ${busyAt.join(' / ') || 'なし'}\n        [${n}件目] 押した後に送った要求: ${since()}\n        [${n}件目] 返事待ち: ${[...live.values()].join(' / ') || 'なし'}\n        [${n}件目] 画面のエラー: ${errs.slice(-5).join(' | ') || 'なし'}`);
            for (const q of await queries(p)) console.log(`        [${n}件目] 読み込みの状態: ${q}`);
            console.log(`        [${n}件目] 打ち切られた一覧の要求: ${cuts.filter((c) => c.at >= t0).map((c) => `切り替えの ${((c.at - t0) / 1000).toFixed(1)} 秒後 ${c.what} ${c.err}`).join(' / ') || 'なし'}`);
            const fixed = await until('放置', () => view(p), good, 330_000 - (Date.now() - t0) + 30_000).then(() => true, () => false);
            console.log(`        [${n}件目] 放っておく(6分まで): ${fixed ? `${((Date.now() - t0) / 1000).toFixed(0)} 秒で直った` : '直らない'}。選んだ工程の一覧の要求: ${sent.filter((x) => x[0] >= t0 && /一覧|changes/.test(x[1])).map((x) => `${((x[0] - t0) / 1000).toFixed(1)}秒 ${x[1]}`).join(' / ') || '一度も出ない'}`);
            if (!fixed) {
              await pick(from); await sleep(3000); await pick(to); const again = await until('直る', () => view(p), good, 90_000).then(() => true, () => false); console.log(`        [${n}件目] 工程を選び直す: ${again ? '直った' : '直らない'}`);
              if (!again) { await term.reopen(BOARD); console.log(`        [${n}件目] 開き直す: ${await until('棒', async () => (await view(term.page)).n, (x) => x > 0, 120_000).then(() => '盤面が出た', () => '盤面が出ない')}`); }
            }
            console.log(`        [${n}件目] 画面のエラー(全部で${errs.length}件): ${[...new Set(errs)].slice(-8).join(' | ') || 'なし'}。控えの保存の失敗: ${errs.some((x) => /snapshot save failed/.test(x)) ? 'あり' : 'なし'}`);
            break;
          }
          lanes[to] = (await view(p)).l; await sleep(1500 * k);
        }
      } catch (e) { rows.push({ dev: DEV, i, gap, error: String(e).slice(0, 200) }); console.log(`     流せず ${i + 1}: ${String(e).slice(0, 160)}`); } finally { await term?.close().catch(() => {}); }
    }
  }));
  const s = [...all].sort((a, b) => a - b), bad = rows.filter((r) => r.error).length;
  console.log(`     開いた ${opened} 回、切り替え ${all.length} 回、止まった ${stuck} 回、流せず ${bad} 回。秒: 中央 ${s[s.length >> 1]?.toFixed(1)}、最大 ${s.at(-1)?.toFixed(1)}`);
  // 打ち切りまでの秒ごとの件数と、同じ端末から /changes が同時に2本出た回数
  const seen = new Set(), every = rows.flatMap((x) => x.reqs ?? []).filter((q) => !seen.has(q) && seen.add(q)), failed = every.filter((q) => q.how && q.how !== 'ok');
  const twice = [...new Set(rows.map((x) => x.reqs).filter(Boolean))].reduce((n, q) => { const c = q.filter((y) => /changes/.test(y.what)).sort((a, b) => a.at - b.at); return n + c.filter((y, j) => j > 0 && c.slice(0, j).some((z) => (z.end ?? Infinity) > y.at + 50)).length; }, 0);
  console.log(`     /changes と一覧の要求 ${every.length} 件、打ち切り ${failed.length} 件(秒: ${failed.map((q) => ((q.end - q.at) / 1000).toFixed(1)).sort((a, b) => a - b).join(' ') || 'なし'})。/changes が同時に2本以上: ${twice} 回`);
  const long = aborted.filter((c) => c.sec >= 13); console.log(`     打ち切られた一覧の要求 ${aborted.length} 件、うち制限時間(15秒)によるもの ${long.length} 件: ${Object.entries(long.reduce((o, c) => ({ ...o, [c.what]: (o[c.what] ?? 0) + 1 }), {})).map(([k, v]) => `${k} ${v}`).join(' / ') || 'なし'}`);
  if (stuck) throw new Error(`工程の切り替えが ${stuck}/${all.length} 回止まった`);
  if (bad) throw new Error(`流せず: ${bad} 回`);
  if (!all.length) throw new Error('流せず: 1回も切り替えていない');
});
(await import('node:fs')).writeFileSync(`${OUT}/switch.json`, JSON.stringify(rows));
await closeAll(); finish('category-switch-repeat');
