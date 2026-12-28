// Mac で、端末(devices.json)の大きさと指の操作をまねた Chrome の窓を開く。site.sh view <名前> [--yoko] から呼ばれる。
// 守っていること: Mac に足す部品は無い(Node の WebSocket と fetch だけ)。普段の Chrome の設定には触らず、一時フォルダの別の設定で開く。
// 使い方: node view-device.mjs --name aiwa --url <開く URL> [--yoko]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BLANK = 'data:text/html,<title>kenshoba</title>'; // 設定を掛けてから本物の URL へ移るための空の窓
const CHROME = process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const args = process.argv.slice(2);
const opt = (k) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : undefined);
const name = opt('name');
const url = opt('url');
const { devices } = JSON.parse(fs.readFileSync(new URL('./devices.json', import.meta.url), 'utf8'));
const device = devices[name];
if (!device || !url) {
  console.error(`使い方: view-device.mjs --name <${Object.keys(devices).join('|')}> --url <URL> [--yoko]`);
  process.exit(2);
}
const [W, H] = args.includes('--yoko') ? [device.height, device.width] : [device.width, device.height];

const prefix = path.join(os.tmpdir(), 'kenshoba-view-');
const profile = fs.mkdtempSync(prefix);
const chrome = spawn(
  CHROME,
  ['--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', `--app=${BLANK}`],
  { stdio: 'ignore' },
);

let done = false;
async function shutdown(code = 0) {
  if (done) return;
  done = true;
  if (chrome.exitCode === null) {
    chrome.kill('SIGTERM');
    await new Promise((r) => { chrome.once('exit', r); setTimeout(r, 5000); });
  }
  // 自分が作った一時フォルダだけを消す
  if (path.dirname(profile) === path.dirname(prefix) && path.basename(profile).startsWith('kenshoba-view-')) fs.rmSync(profile, { recursive: true, force: true });
  process.exit(code);
}
chrome.on('exit', () => shutdown(0));
chrome.on('error', (e) => { console.error(`Chrome を開けません: ${e.message}`); shutdown(1); });
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => shutdown(0));

async function connect() {
  if (typeof WebSocket === 'undefined') throw new Error('この Node には WebSocket がありません(Node 22 以上が要ります)');
  for (let i = 0; i < 100; i++) {
    try {
      const [port, wsPath] = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').trim().split('\n');
      const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
      await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws')); });
      return ws;
    } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('Chrome のデバッグ口につながりません');
}

const ws = await connect().catch((e) => { console.error(e.message); return shutdown(1); }); // つながらなければ窓と一時フォルダを片づけて終わる
let seq = 0;
const waiting = new Map();
const listeners = [];
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = ++seq;
  waiting.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
});
ws.onmessage = ({ data }) => {
  const m = JSON.parse(data);
  if (m.id && waiting.has(m.id)) {
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error) w.reject(new Error(`${m.error.message}`)); else w.resolve(m.result);
  } else if (m.method) for (const f of listeners) f(m);
};
ws.onclose = () => shutdown(0);

// 窓の大きさ(Mac の画面に収まる縮め方)を、最初の窓から1回だけ決める
let layout;
async function decideLayout(sessionId, targetId) {
  const { result } = await send('Runtime.evaluate', {
    expression: 'JSON.stringify([screen.availWidth, screen.availHeight, screen.availLeft ?? 0, screen.availTop ?? 0, outerWidth - innerWidth, outerHeight - innerHeight])',
    returnByValue: true,
  }, sessionId);
  const [aw, ah, al, at, dw, dh] = JSON.parse(result.value);
  const scale = Math.min(1, Math.floor(Math.min((aw - dw - 40) / W, (ah - dh - 24) / H) * 100) / 100);
  const { windowId } = await send('Browser.getWindowForTarget', { targetId });
  await send('Browser.setWindowBounds', {
    windowId,
    bounds: { windowState: 'normal', left: al + 20, top: at + 12, width: Math.round(W * scale) + dw, height: Math.round(H * scale) + dh },
  });
  return { scale };
}

// 新しい窓・ページにも、同じ大きさと指の操作を掛ける
const seen = new Set();
async function adopt({ sessionId, targetInfo }) {
  try {
    if (targetInfo.type === 'page' && !seen.has(targetInfo.targetId)) {
      seen.add(targetInfo.targetId);
      layout ??= decideLayout(sessionId, targetInfo.targetId);
      const { scale } = await layout;
      await send('Emulation.setDeviceMetricsOverride', {
        width: W, height: H, deviceScaleFactor: 0, mobile: true, scale,
        screenOrientation: W > H ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 },
      }, sessionId);
      await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, sessionId);
      await send('Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: 'mobile' }, sessionId);
      if (targetInfo.url.startsWith('data:') && !adopt.navigated) {
        adopt.navigated = true;
        await send('Page.navigate', { url }, sessionId);
        await send('Page.bringToFront', {}, sessionId).catch(() => {});
      }
    }
  } catch (e) {
    console.error(`設定を掛けられませんでした: ${e.message}`);
  } finally {
    await send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {});
  }
}
listeners.push((m) => {
  if (m.method === 'Target.attachedToTarget') adopt(m.params);
  if (m.method === 'Target.targetDestroyed') {
    // 最後の窓を閉じたら終わる(Mac の Chrome は窓が無くても動き続けるため)
    send('Target.getTargets').then(({ targetInfos }) => { if (!targetInfos.some((t) => t.type === 'page')) shutdown(0); }).catch(() => {});
  }
});
await send('Target.setDiscoverTargets', { discover: true });
await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
// すでにある窓が自動で付かなかったときは、こちらから付ける
await new Promise((r) => setTimeout(r, 500));
const { targetInfos } = await send('Target.getTargets');
for (const t of targetInfos.filter((x) => x.type === 'page' && !seen.has(x.targetId))) {
  const { sessionId } = await send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
  await adopt({ sessionId, targetInfo: t });
}
console.log(`${name} ${W}x${H}(指の操作)で開きました。窓を閉じるか Ctrl-C で終わります`);
