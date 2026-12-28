// 総点検の台本2本(self-inspection-review、inspection-drawing-review)が共有する部品。
// 記録: observations.jsonl(秒・画面の文字・DB の値)、events.jsonl は lib.mjs が書く(4xx/5xx・pageerror・console error)、PNG。
// 「期待外:」で始まる失敗は不具合の候補、それ以外(タイムアウトなど)は台本側の問題の可能性が高い。
import fs from 'node:fs';
import { closeOpen, OUT, step } from './lib.mjs';

/** これを超えたら「遅い」と記録する秒 */
const SLOW_SECONDS = 2;
/** 台本が作る物の名前の頭(本番の図面と見分ける) */
export const TEST_PREFIX = '検証台本';
// 流す番号に数えるのは番号の形の引数(V10b・B8s・S5・D1 など)だけ。PW=… や ONLYPLAIN、NOSLOT は選択に使わない
const only = new Set(process.argv.slice(2).filter((a) => /^[A-Z]\d+[a-z]?$/.test(a)));
let soft = [];

export const obs = (id, row) => fs.appendFileSync(`${OUT}/observations.jsonl`, `${JSON.stringify({ t: new Date().toISOString(), id, ...row })}\n`);
const events = () => (fs.existsSync(`${OUT}/events.jsonl`) ? fs.readFileSync(`${OUT}/events.jsonl`, 'utf8').split('\n').filter(Boolean) : []);
export const note = (id, text, extra = {}) => { console.log(`     ${text}`); obs(id, { kind: 'note', text, ...extra }); };
export const expect = (cond, msg) => { if (!cond) throw new Error(`期待外: ${msg}`); };
/** 続きも見たい期待。番号の最後にまとめて落とす */
export const softExpect = (cond, msg) => { if (!cond) { soft.push(msg); console.log(`     期待外(続行): ${msg}`); } };
export const shot = (dev, id, name) => dev.page.screenshot({ path: `${OUT}/${id}-${name}.png` }).catch(() => {});
export const bodyText = async (page) => (await page.locator('body').innerText()).replace(/\s+/g, ' ');

/** 秒を測って残す(limit 秒を超えたら slow) */
export async function timed(id, label, fn, limit = SLOW_SECONDS) {
  const t0 = Date.now();
  const value = await fn();
  const seconds = Math.round((Date.now() - t0) / 100) / 10;
  obs(id, { kind: 'time', label, seconds, slow: seconds > limit });
  console.log(`     ${seconds}s ${label}${seconds > limit ? '  (遅い)' : ''}`);
  return value;
}

/** t0 からの秒を残す */
export function timeObs(id, label, t0) {
  const seconds = (Date.now() - t0) / 1000;
  obs(id, { kind: 'time', label, seconds, slow: seconds > SLOW_SECONDS });
}

/** 番号ごとに流す。台本の引数に番号を付けるとその番号だけ。番号の前に、開いたままの端末を閉じる */
export async function S(id, title, fn) {
  if (only.size && !only.has(id)) return;
  await closeOpen();
  const before = events().length;
  soft = [];
  await step(`${id} ${title}`, async () => {
    await fn(id);
    if (soft.length) throw new Error(`期待外: ${soft.join(' / ')}`);
  });
  const fresh = events().slice(before);
  for (const e of fresh) console.log(`     EVENT ${e}`);
  obs(id, { kind: 'events', events: fresh.map((e) => JSON.parse(e)) });
}
