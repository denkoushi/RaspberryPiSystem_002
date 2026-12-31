// 最初の盤面の読み込みの途中で「工程」を替えても、選んだ工程の一覧になるかを見る(sendai01 と stonebase01)。
// 流し方: site.sh run <このファイルの絶対パス>。DB には何も書かない。直す前の版では最後の手順が不合格になる(次の読み直しは5分後)。
// 前の工程の棒が一度でも出たら不合格。比べる値として、開き終えた後のふつうの切り替えの秒も出す。
// 盤面の読み込み(GET …/grinding-planning-board? と POST …/changes)を止めている間に押すので、押した時機がずれない。止まっていなければ「条件が作れない」で落とす。
import { BOARD, closeAll, finish, openDevice, step, until } from './lib.mjs';

const READ = /\/grinding-planning-board(\?|\/changes(\?|$))/;
const LIMIT = 60_000; // 5分ごとの読み直しに救われる前に決める
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const button = (p) => p.locator('button[aria-label="工程"]');
const shown = async (p) => (await button(p).innerText()).replace('▾', '').trim();
const lanes = (p) => p.evaluate(() => [...document.querySelectorAll('[data-gantt-lane]')].map((l) => l.getAttribute('data-resource-code')).sort().join(','));
const bars = (p) => p.locator('[data-gantt-bar-item]').count();
const pick = async (p, label) => {
  await button(p).click();
  await p.locator('button[aria-pressed]').filter({ hasText: new RegExp(`^${label}$`) }).last().click();
};
const categoryOf = (q) => q.method() === 'POST' ? q.postDataJSON()?.category : new URL(q.url()).searchParams.get('category');

for (const name of ['sendai01', 'stonebase01']) {
  const ctx = {};
  let dev;
  await step(`${name} 切削と研削の、正しい加工機の列を控える`, async () => {
    dev = await openDevice(name);
    await until('棒', () => bars(dev.page), (n) => n > 0, 90_000);
    for (const label of ['切削', '研削']) {
      const before = await lanes(dev.page);
      const already = (await shown(dev.page)) === label;
      if (!already) {
        await pick(dev.page, label);
        await until(`${label}の列`, () => lanes(dev.page), (l) => l && l !== before, LIMIT);
      }
      await sleep(3000);
      ctx[label] = await lanes(dev.page);
    }
    if (ctx.切削 === ctx.研削) throw new Error('台本: 切削と研削の列が同じ');
  });
  await step(`${name} 最初の読み込みを止めている間に、工程を替える`, async () => {
    ctx.reads = [];
    ctx.held = [];
    ctx.holding = true;
    await dev.terminal.context.route(READ, async (route) => {
      ctx.reads.push({ at: Date.now(), category: categoryOf(route.request()) });
      if (ctx.holding) await new Promise((r) => ctx.held.push(r));
      await route.continue().catch(() => {}); // 止めている間に画面が打ち切った分
    });
    try {
      await dev.reopen(BOARD);
      await until('止めた読み込み', () => ctx.held.length, (n) => n > 0, 60_000);
      await button(dev.page).waitFor({ timeout: 10_000 }).catch(() => { throw new Error('条件が作れない: 最初の読み込みの間は「工程」が画面に無い'); });
      ctx.from = ctx.reads[0].category === 'cutting' ? '切削' : '研削';
      ctx.to = ctx.from === '切削' ? '研削' : '切削';
      await pick(dev.page, ctx.to);
      ctx.pickedAt = Date.now();
      await until('工程の表示', () => shown(dev.page), (t) => t === ctx.to, 10_000);
      await sleep(1000);
      console.log(`     止めている間の、替えた後の工程の読み込み: ${ctx.reads.some((r) => r.category !== ctx.reads[0].category) ? '出た' : '出ない'}`);
      // ここから先に画面へ出た列と棒の数を、画面の中で 100ms おきに控える
      await dev.page.evaluate(() => {
        window.__seen = [];
        const look = () => {
          const l = [...document.querySelectorAll('[data-gantt-lane]')].map((x) => x.getAttribute('data-resource-code')).sort().join(',');
          const n = document.querySelectorAll('[data-gantt-bar-item]').length, last = window.__seen.at(-1);
          if (!last || last.l !== l || (last.n > 0) !== (n > 0)) window.__seen.push({ t: Date.now(), l, n });
        };
        look(); setInterval(look, 100);
      });
    } finally {
      ctx.holding = false;
      ctx.releasedAt = Date.now();
      for (const go of ctx.held) go();
    }
  });
  await step(`${name} 選んだ工程の加工機の列になる(${LIMIT / 1000}秒以内)`, async () => {
    if (!ctx.pickedAt) throw new Error('前の手順が済んでいない');
    try {
      await until(`${ctx.to}の列`, () => lanes(dev.page), (l) => l === ctx[ctx.to], LIMIT);
      await until('棒', () => bars(dev.page), (n) => n > 0, 10_000);
      console.log(`     ${ctx.from}→${ctx.to}: 読み込みを通してから ${((Date.now() - ctx.releasedAt) / 1000).toFixed(1)} 秒`);
    } finally {
      console.log(`     盤面の読み込み: ${ctx.reads.map((r) => `${r.category} ${((r.at - ctx.releasedAt) / 1000).toFixed(1)}秒`).join(' / ')}`);
    }
  });
  await step(`${name} 選んだ工程が出るまで、前の工程の棒が一度も出ない`, async () => {
    const seen = await dev.page.evaluate(() => window.__seen);
    const old = seen.filter((x) => x.n > 0 && x.l === ctx[ctx.from]);
    console.log(`     画面に出た順: ${seen.map((x) => `${((x.t - ctx.releasedAt) / 1000).toFixed(1)}秒 ${x.l === ctx[ctx.to] ? ctx.to : x.l === ctx[ctx.from] ? ctx.from : x.l ? '別の列' : '列なし'} 棒${x.n > 0 ? 'あり' : 'なし'}`).join(' / ')}`);
    if (old.length) throw new Error(`前の工程(${ctx.from})の棒が出た`);
  });
  await step(`${name} 開き終えた後の、ふつうの工程の切り替え`, async () => {
    await sleep(10_000);
    for (const label of [ctx.from, ctx.to, ctx.from]) {
      const t = Date.now();
      await pick(dev.page, label);
      await until(`${label}の列と棒`, async () => (await lanes(dev.page)) === ctx[label] && (await bars(dev.page)) > 0, Boolean, LIMIT);
      console.log(`     ${label}へ: ${((Date.now() - t) / 1000).toFixed(1)} 秒`);
      await sleep(3000);
    }
  });
  await dev?.close();
}
await closeAll();
finish('scope-during-first-read');
