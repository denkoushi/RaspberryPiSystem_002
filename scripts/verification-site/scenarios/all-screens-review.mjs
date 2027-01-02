// site.sh [--site N] run all-screens-review [道の一部 …]
// 総点検の順番4・1段目: 全部の画面を順に開く(開くだけ)。エラー表示・通信の失敗・白い画面が1つでもあれば不合格。
// 検証場では確かめられない画面(all-screens.mjs の SITE_CANNOT)は、名前を出して合否に数えない。
// 画面ごとの「開くまでの秒」と通信の回数は screens.json に残す。引数を付けると、その文字を含む道だけ開く。
import fs from 'node:fs';
import { DEFAULT_APP, readRoutes } from '../coverage.mjs';
import { compareScreens, SCREENS, SITE_CANNOT, splitFailures } from '../all-screens.mjs';
import { closeAll, finish, OUT, step } from './lib.mjs';
import { createScreenSession, visitScreen } from './all-screens-common.mjs';

const only = process.argv.slice(2);
const results = [];
const noData = [];
const screens = SCREENS.filter((s) => !only.length || only.some((o) => s.path.includes(o)));
const save = () => fs.writeFileSync(`${OUT}/screens.json`, JSON.stringify({ results, noData }, null, 2));

await step('画面一覧(App.tsx)と行き先の表を突き合わせる', async () => {
  const { missing, stale } = compareScreens(readRoutes(DEFAULT_APP));
  if (!screens.length) throw new Error(`指定に合う画面が無い: ${only.join(' ')}`);
  if (stale.length) console.log(`     表にあるが画面一覧に無い(開く前に表を直す): ${stale.join(' ')}`);
  if (missing.length) throw new Error(`台本に行き先が無い画面: ${missing.join(' ')}`);
});

const session = createScreenSession();
try {
  for (const screen of screens) {
    let dev;
    let url;
    let row;
    // 行き先を決める(端末を替えて、要れば実在の ID を取る)。ここで落ちたら不合格。
    // 端末の起動とログインの失敗は、確かめられない画面でも不合格にする
    let prepared = false;
    let broken;
    await session.prepare(screen).then((r) => {
      ({ dev, row, url, prepared } = r);
    }).catch((e) => {
      broken = e;
      prepared = Boolean(e?.prepared);
    });
    // データが無い画面は、合格にも不合格にも数えない
    if (!broken && !url) {
      noData.push(screen.path);
      save();
      console.log(`     開けなかった(データなし): ${screen.path}`);
      continue;
    }
    await step(screen.path, async () => {
      const record = (more) => { results.push({ screen: screen.path, terminal: screen.dev, url, ...more }); save(); };
      let result;
      try {
        if (broken) throw broken;
        result = await visitScreen(dev, url, screen.ids?.use === 'state' ? row : undefined, screen.movesTo);
      } catch (e) {
        record({ opened: false, reasons: [String(e?.message ?? e).split('\n')[0]] });
        if (SITE_CANNOT[screen.path] && prepared) return;
        throw e;
      }
      record({ opened: true, ...result });
      console.log(`     ${result.seconds}s 通信 ${result.requests} 回(API ${result.apiRequests}) ${screen.path}`);
      if (result.reasons.length && !SITE_CANNOT[screen.path]) throw new Error(result.reasons.slice(0, 4).join(' / ')); // 画像は step が fail-<番号>-<端末>.png に残す
    });
  }
} finally {
  save();
  await closeAll();
}
const { failed, unverifiable } = splitFailures(results);
console.log(`開いた画面 ${results.filter((r) => r.opened).length}(表 ${SCREENS.length})、うち不合格 ${failed.length}、開けなかった(データなし) ${noData.length}、検証場では確かめられない ${unverifiable.length}`);
for (const r of failed) console.log(`  不合格 ${r.screen}: ${r.reasons.join(' / ')}`);
for (const r of unverifiable) console.log(`  確かめられない ${r.screen}(${SITE_CANNOT[r.screen]}): ${r.reasons.join(' / ') || '理由は出ていない'}`);
for (const s of noData) console.log(`  データなし ${s}`);
finish('all-screens-review');
