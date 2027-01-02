// 台本が開いた画面(screens.jsonl)を App.tsx の画面の一覧と突き合わせて「届いた/届いていない」を出す。
//   node coverage.mjs [--json] [--app=<App.tsx>] [--stdin] [<記録のフォルダ>…]
// App.tsx は自前の小さな走査で読む。読めない形は黙って飛ばさず、エラーにする。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { maskPath } from './screen-log.mjs';

export const DEFAULT_APP = fileURLToPath(new URL('../../apps/web/src/App.tsx', import.meta.url));
const WRAPPERS = ['Suspense', 'RouteLoadingScreen', 'lazyRouteElement', 'KioskPrintWebUpdate'];

// ---- ソースの走査 ----
function fail(file, src, pos, message) {
  const line = src.slice(0, pos).split('\n').length;
  throw new Error(`${file}:${line} ${message}: 「${src.slice(pos, pos + 80).replace(/\s+/g, ' ')}」`);
}

// i が文字列・テンプレート・正規表現の始まりなら終わりの次を、違えば i を返す
function skipLiteral(src, i) {
  const c = src[i];
  if (c === '`') {
    for (let j = i + 1; j < src.length; j++) {
      if (src[j] === '\\') j++;
      else if (src[j] === '`') return j + 1;
      else if (src[j] === '$' && src[j + 1] === '{') j = balanced(src, j + 1) - 1;
    }
    return i + 1;
  }
  const regex = c === '/' && !'/*>'.includes(src[i + 1]) && /(^|[(,=:[!&|?;]|\breturn)\s*$/.test(src.slice(Math.max(0, i - 20), i));
  if (c !== "'" && c !== '"' && !regex) return i;
  for (let j = i + 1; j < src.length && src[j] !== '\n'; j++) {
    if (src[j] === '\\') j++;
    else if (src[j] === c) return j + 1;
  }
  return i + 1; // 行の中で閉じないものは、JSX の本文の ' などとみなす
}

// src[i] の括弧に対応する閉じ括弧の次の位置
function balanced(src, i) {
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    const end = skipLiteral(src, j);
    if (end > j) j = end - 1;
    else if ('{(['.includes(src[j])) depth++;
    else if ('})]'.includes(src[j]) && --depth === 0) return j + 1;
  }
  throw new Error(`括弧が閉じていません: 「${src.slice(i, i + 80)}」`);
}

// コメントを空白にする(行番号は保つ)
function stripComments(src) {
  let out = '';
  for (let i = 0; i < src.length;) {
    const two = src.slice(i, i + 2);
    let end = i;
    if (two === '//' || two === '/*') {
      const at = src.indexOf(two === '//' ? '\n' : '*/', i + 2);
      end = at < 0 ? src.length : at + (two === '//' ? 0 : 2);
      out += src.slice(i, end).replace(/[^\n]/g, ' ');
    } else {
      end = Math.max(skipLiteral(src, i), i + 1);
      out += src.slice(i, end);
    }
    i = end;
  }
  return out;
}

const load = (file) => stripComments(fs.readFileSync(file, 'utf8'));

function resolveFile(from, spec) {
  const base = path.resolve(path.dirname(from), spec);
  const found = ['.ts', '.tsx', '/index.ts', '/index.tsx'].map((ext) => base + ext).find((f) => fs.existsSync(f));
  if (!found) throw new Error(`${from}: 読み込み先が見つかりません: ${spec}`);
  return found;
}

// 定数を解く。{type: 'value', value} | {type: 'object', file, text} | {type: 'jsx', file, src, pos}
function resolveConst(file, name) {
  const src = load(file);
  const m = new RegExp(`(?:^|\\n)[ \\t]*(?:export\\s+)?const\\s+${name}\\b[^=\\n]*=\\s*`).exec(src);
  if (!m) {
    for (const [, names, spec] of src.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"](\.[^'"]*)['"]/g)) {
      for (const item of names.split(',')) {
        const [original, local = original] = item.trim().split(/\s+as\s+/);
        if (local === name) return resolveConst(resolveFile(file, spec), original);
      }
    }
    throw new Error(`${file}: 定数 ${name} が見つかりません`);
  }
  const i = m.index + m[0].length;
  const rest = src.slice(i);
  if (rest.startsWith('<>')) return { type: 'jsx', file, src, pos: i + 2 };
  if (rest.startsWith('{')) return { type: 'object', file, text: src.slice(i + 1, balanced(src, i) - 1) };
  const end = skipLiteral(src, i);
  if (end > i + 1 && /^[ \t]*(as const)?[ \t]*(;|\n|$)/.test(src.slice(end))) {
    let value = src.slice(i + 1, end - 1);
    if (src[i] === '`') value = value.replace(/\$\{\s*(\w+)\s*\}/g, (_all, ref) => stringConst(file, ref));
    if (!value.includes('${')) return { type: 'value', value };
  }
  const word = /^([A-Za-z_]\w*)[ \t]*(;|\n|$)/.exec(rest)?.[1];
  if (word === 'true' || word === 'false') return { type: 'value', value: word === 'true' };
  if (word) return resolveConst(file, word);
  return fail(file, src, i, `定数 ${name} の形が読めません`);
}

function stringConst(file, name) {
  const found = resolveConst(file, name);
  if (typeof found.value !== 'string') throw new Error(`${file}: ${name} は文字列の定数ではありません`);
  return found.value;
}

function objectProps(file, name) {
  const found = resolveConst(file, name);
  if (found.type !== 'object') throw new Error(`${file}: ${name} はオブジェクトではありません`);
  const props = {};
  let from = 0;
  const { text } = found;
  for (let i = 0; i <= text.length; i++) {
    const end = i < text.length ? skipLiteral(text, i) : i;
    if (end > i) i = end - 1;
    else if ('{(['.includes(text[i] || ' ')) i = balanced(text, i) - 1;
    else if (i === text.length || text[i] === ',') {
      const part = text.slice(from, i).trim();
      from = i + 1;
      if (!part) continue;
      const m = /^(\w+)\s*:\s*([\s\S]+)$/.exec(part);
      if (!m) throw new Error(`${found.file}: ${name} の中が読めません: 「${part}」`);
      props[m[1]] = m[2];
    }
  }
  return { file: found.file, props };
}

const literal = (file, text) => {
  const m = /^(['"])(.*)\1$/s.exec(text.trim());
  if (!m) throw new Error(`${file}: 文字列ではありません: 「${text}」`);
  return m[2];
};

// <Name の後ろの属性を、タグの終わりまで読む
function readTag(file, src, i) {
  const attrs = [];
  for (;;) {
    i += /^\s*/.exec(src.slice(i))[0].length;
    if (src.startsWith('/>', i)) return { attrs, selfClosing: true, end: i + 2 };
    if (src[i] === '>') return { attrs, selfClosing: false, end: i + 1 };
    if (src[i] === '{') {
      const end = balanced(src, i);
      attrs.push({ spread: src.slice(i + 1, end - 1).trim() });
      i = end;
      continue;
    }
    const name = /^[\w-]+/.exec(src.slice(i))?.[0];
    if (!name) fail(file, src, i, 'タグの属性が読めません');
    i += name.length;
    if (src[i] !== '=') {
      attrs.push({ name });
      continue;
    }
    const start = ++i;
    i = src[i] === '{' ? balanced(src, i) : skipLiteral(src, i);
    if (i <= start) fail(file, src, start, '属性の値が読めません');
    attrs.push({ name, raw: src.slice(start, i) });
  }
}

// element の中で最後に出る部品(包みを除く)と、その属性
function componentOf(file, element) {
  let found = null;
  for (const m of element.matchAll(/<([A-Z][\w.]*)/g)) {
    if (WRAPPERS.includes(m[1])) continue;
    const at = m.index + m[0].length;
    const tag = readTag(file, element, at);
    const props = element.slice(at, tag.end - (tag.selfClosing ? 2 : 1)).replace(/\s+/g, ' ').trim();
    found = { name: m[1], text: props ? `${m[1]} ${props}` : m[1] };
  }
  if (!found) throw new Error(`${file}: element の部品が読めません: 「${element}」`);
  return found;
}

// ---- <Routes> の中を読む ----
const join = (base, sub) => (sub.startsWith('/') ? sub : `${base}/${sub}`).replace(/\/+/g, '/').replace(/(.)\/$/, '$1') || '/';

function childRoutesFile(file, component) {
  const src = load(file);
  const spec = new RegExp(`const\\s+${component}\\s*=\\s*\\w*[Ll]azy\\w*(?:<[^>]*>)?\\(\\s*(?:async\\s*)?\\(\\)\\s*=>\\s*import\\(\\s*'([^']+)'`).exec(src)?.[1]
    ?? new RegExp(`import\\s+(?:${component}|\\{[^}]*\\b${component}\\b[^}]*\\})\\s+from\\s+'([^']+)'`).exec(src)?.[1];
  if (!spec) throw new Error(`${file}: 子の <Routes> を持つ部品 ${component} の読み込み先が読めません`);
  return resolveFile(file, spec);
}

function routesOfFile(file, base, dev, out) {
  const src = load(file);
  const starts = [...src.matchAll(/<Routes(?=[\s>])/g)];
  if (starts.length !== 1) throw new Error(`${file}: <Routes> が ${starts.length} 個あります(1個だけ読めます)`);
  const open = src.indexOf('>', starts[0].index) + 1;
  const end = parseNodes({ file, src, out }, open, base, dev);
  if (!src.startsWith('</Routes>', end)) fail(file, src, end, '<Routes> の中に読めない物があります');
}

// 子の並びを読み、読めない所(閉じタグなど)の位置を返す
function parseNodes(ctx, i, base, dev) {
  const { file, src } = ctx;
  for (;;) {
    i += /^\s*/.exec(src.slice(i))[0].length;
    if (src.startsWith('<>', i)) {
      const end = parseNodes(ctx, i + 2, base, dev);
      if (!src.startsWith('</>', end)) fail(file, src, end, '断片の中に読めない物があります');
      i = end + 3;
    } else if (/^<Route[\s/>]/.test(src.slice(i, i + 7))) {
      i = parseRoute(ctx, i, base, dev);
    } else if (src[i] === '{') {
      const end = balanced(src, i);
      parseExpression(ctx, i, end, base, dev);
      i = end;
    } else return i;
  }
}

function parseExpression(ctx, i, end, base, dev) {
  const { file, src } = ctx;
  const inner = src.slice(i + 1, end - 1).trim();
  if (!inner) return; // コメントだけだった所
  if (/^[A-Za-z_]\w*$/.test(inner)) {
    const found = resolveConst(file, inner);
    if (found.type !== 'jsx') fail(file, src, i, `${inner} は JSX の断片ではありません`);
    const stop = parseNodes({ file: found.file, src: found.src, out: ctx.out }, found.pos, base, dev);
    if (!found.src.startsWith('</>', stop)) fail(found.file, found.src, stop, '断片の中に読めない物があります');
    return;
  }
  const m = /^(\w+)\s*\?\s*\(\s*(?=<>)/.exec(inner);
  if (!m || !/<\/>\s*\)\s*:\s*null$/.test(inner)) fail(file, src, i, '読めない形の式です');
  let isDev = m[1] === 'isDevelopment';
  if (!isDev) {
    const { value } = resolveConst(file, m[1]);
    if (typeof value !== 'boolean') fail(file, src, i, `${m[1]} が true か false か解けません`);
    isDev = !value;
  }
  const from = src.indexOf('<>', i);
  const stop = parseNodes(ctx, from, base, dev || isDev);
  if (!/^\)\s*:\s*null\s*\}/.test(src.slice(stop, end))) fail(file, src, stop, '条件の中に読めない物があります');
}

function parseRoute(ctx, i, base, dev) {
  const { file, src, out } = ctx;
  const tag = readTag(file, src, i + '<Route'.length);
  let own = null;
  let element = null;
  let index = false;
  for (const attr of tag.attrs) {
    if (attr.spread !== undefined) {
      const name = /^\.\.\.(\w+)$/.exec(attr.spread)?.[1];
      if (!name) fail(file, src, i, '読めない展開です');
      const { file: from, props } = objectProps(file, name);
      if (Object.keys(props).some((k) => k !== 'path' && k !== 'element')) fail(file, src, i, `${name} に path と element 以外があります`);
      if (props.path) own = literal(from, props.path);
      element = props.element ?? element;
    } else if (attr.name === 'index') {
      index = true;
    } else if (attr.name === 'path') {
      const ref = /^\{\s*(\w+)(\.path)?\s*\}$/.exec(attr.raw);
      if (!ref) own = literal(file, attr.raw);
      else own = ref[2] ? literal(file, objectProps(file, ref[1]).props.path ?? '') : stringConst(file, ref[1]);
    } else if (attr.name === 'element') {
      element = attr.raw.replace(/\b(\w+)\.element\b/g, (_all, name) => objectProps(file, name).props.element);
    } else fail(file, src, i, `知らない属性 ${attr.name} があります`);
  }
  const full = own === '*' && !base ? '*' : join(base, own ?? '');
  let end = tag.end;
  let children = false;
  if (!tag.selfClosing) {
    const before = out.length;
    const stop = parseNodes(ctx, end, own === null ? base : full, dev);
    if (!src.startsWith('</Route>', stop)) fail(file, src, stop, '<Route> の中に読めない物があります');
    children = out.length > before;
    end = stop + '</Route>'.length;
  }
  if (children) return end; // 枠は画面に数えない
  if ((own === null && !index) || !element) fail(file, src, i, '道か element の無い Route です');
  const component = componentOf(file, element);
  if (full.endsWith('/*')) routesOfFile(childRoutesFile(file, component.name), full.slice(0, -2), dev, out);
  else out.push({ path: full, name: component.name, component: component.text, dev });
  return end;
}

export function readRoutes(appFile) {
  const found = [];
  routesOfFile(path.resolve(appFile), '', false, found);
  const routes = found.map(({ path: p, name, component, dev }) => {
    let kind = 'screen';
    if (name === 'Navigate' || name.endsWith('Redirect') || p === '*') kind = 'redirect';
    else if (dev) kind = 'dev';
    else if (name.startsWith('MovedTo')) kind = 'moved';
    return { path: p, kind, component };
  });
  const groups = new Map();
  for (const route of routes.filter((r) => r.kind === 'screen')) {
    const parts = route.path.split('/');
    const key = JSON.stringify([route.component, parts.at(-1), parts.filter((s) => s.startsWith(':'))]);
    groups.set(key, [...(groups.get(key) ?? []), route]);
  }
  for (const group of groups.values()) {
    const origin = group.find((r) => !r.path.startsWith('/preview')) ?? group[0];
    for (const route of group) if (route !== origin) Object.assign(route, { kind: 'alias', aliasOf: origin.path });
  }
  return routes;
}

// ---- 突き合わせ ----
function matcher(routes) {
  const patterns = [];
  for (const route of routes) {
    if (route.path === '*') continue;
    let forms = [[]];
    for (const seg of route.path.split('/').filter(Boolean)) {
      const optional = seg.startsWith(':') && seg.endsWith('?');
      forms = forms.flatMap((f) => (optional ? [f, [...f, seg]] : [[...f, seg]]));
    }
    for (const segs of forms) {
      // react-router と同じく、固定の部分を : より優先する
      patterns.push({ route, segs, score: segs.reduce((n, s) => n + (s.startsWith(':') ? 3 : 10), segs.length) });
    }
  }
  patterns.sort((a, b) => b.score - a.score);
  return (recorded) => {
    const parts = recorded.split('/').filter(Boolean);
    return patterns.find((p) => p.segs.length === parts.length && p.segs.every((s, i) => s.startsWith(':') || s === parts[i]))?.route;
  };
}

// ログインへ追い返された管理画面の道を除いた画面の行(追い返すのは /admin だけ。遅い設定では、追い返すまでに何秒も掛かる)
function visits(rows) {
  const pages = new Map();
  for (const row of rows.filter((r) => r.path)) {
    const key = JSON.stringify([row.name, row.page]);
    if (!pages.has(key)) pages.set(key, []);
    pages.get(key).push(row);
  }
  return [...pages.values()].flatMap((list) => list.filter((row, i) => {
    const next = list[i + 1];
    return !(/^\/admin(\/|$)/.test(row.path) && next?.path === '/login' && Date.parse(next.t) - Date.parse(row.t) < 30_000);
  }));
}

const day = (iso) => new Date(Date.parse(iso) + 9 * 3600_000).toISOString().slice(0, 10); // JST の日

export function buildCoverage(routes, runs) {
  const match = matcher(routes);
  const hits = new Map(); // 画面の道 -> {last, scripts, via}
  const unknown = new Set();
  const apis = new Map();
  for (const run of runs) {
    for (const row of visits(run.rows)) {
      const route = match(row.path);
      if (!route) {
        unknown.add(row.path);
        continue;
      }
      const target = route.aliasOf ?? route.path;
      const hit = hits.get(target) ?? { last: '', scripts: new Set(), via: new Set() };
      if (row.t > hit.last) hit.last = row.t;
      hit.scripts.add(run.script);
      if (route.aliasOf) hit.via.add(route.path);
      hits.set(target, hit);
    }
    for (const row of run.rows.filter((r) => r.api)) {
      const api = apis.get(row.api) ?? { last: '', scripts: new Set() };
      if (row.t > api.last) api.last = row.t;
      api.scripts.add(run.script);
      apis.set(row.api, api);
    }
  }
  const screens = routes.filter((r) => r.kind === 'screen');
  const opened = screens.filter((r) => hits.has(r.path)).map((r) => {
    const hit = hits.get(r.path);
    return { path: r.path, last: day(hit.last), scripts: [...hit.scripts].sort(), via: [...hit.via].sort() };
  });
  const skipped = routes.filter((r) => r.kind !== 'screen');
  const count = (kind) => skipped.filter((r) => r.kind === kind).length;
  return {
    summary: {
      screens: screens.length, opened: opened.length, unopened: screens.length - opened.length,
      redirect: count('redirect'), moved: count('moved'), dev: count('dev'), alias: count('alias'), runs: runs.length,
    },
    unopened: screens.filter((r) => !hits.has(r.path)).map((r) => r.path),
    opened,
    skipped: skipped.map(({ path: p, kind, aliasOf }) => ({ path: p, kind, ...(aliasOf ? { aliasOf } : {}) })),
    unknown: [...unknown].sort(),
    apis: [...apis].sort(([a], [b]) => a.localeCompare(b)).map(([api, v]) => ({ api, scripts: [...v.scripts].sort(), last: day(v.last) })),
  };
}

// ---- 記録を読む ----
const RUN = /^run-(.+)-\d{8}-\d{6}$/;

function toRun(dirName, site, lines) {
  const run = { script: RUN.exec(dirName)[1], site, rows: [] };
  let broken = 0;
  for (const line of lines.filter((l) => l.trim())) {
    try {
      const row = JSON.parse(line);
      if (Number.isNaN(Date.parse(row.t)) || typeof (row.path ?? row.api) !== 'string') throw new Error('形が違う');
      run.rows.push(row);
    } catch {
      broken++;
    }
  }
  // 写しの重なりを見分ける印。別の番号で同じ秒に始めた同じ台本は、最初の行が違う
  return { id: JSON.stringify([dirName, run.rows[0]]), run, broken };
}

function readDir(dir, found) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const full = path.join(dir, entry.name);
    if (!RUN.test(entry.name)) {
      readDir(full, found);
      continue;
    }
    const file = path.join(full, 'screens.jsonl');
    if (fs.existsSync(file)) found.push(toRun(entry.name, Number(/\/sites\/(\d+)\//.exec(full)?.[1] ?? 1), fs.readFileSync(file, 'utf8').split('\n')));
  }
}

// remote.sh がまとめて流す物: 「# <番号> run-…」の見出しの後に、そのファイルの行
function readStream(text, found) {
  let head = null;
  let lines = [];
  let broken = 0;
  const flush = () => {
    if (head) found.push(toRun(head[2], Number(head[1]), lines));
    lines = [];
  };
  for (const line of text.split('\n')) {
    const m = /^# (\d+) (\S+)$/.exec(line);
    if (m && RUN.test(m[2])) {
      flush();
      head = m;
    } else if (head) lines.push(line);
    else if (line.trim()) broken++;
  }
  flush();
  return broken;
}

function render(report, notes) {
  const s = report.summary;
  const kinds = { redirect: '転送だけ', moved: '移った案内だけ', dev: '開発用', alias: '同じ画面への別の道' };
  const list = (items) => (items.length ? items : ['(なし)']).map((x) => `- ${x}`);
  return [
    `画面 ${s.screens} のうち、開いた ${s.opened}、開いていない ${s.unopened}(${Object.entries(kinds).map(([k, v]) => `${v} ${s[k]}`).join('、')} は数に入れていない)`,
    '開いた = 台本がその画面を出しただけ。操作や保存まで確かめたという意味ではない',
    ...notes,
    '', '## 開いていない画面', ...list(report.unopened),
    '', '## 開いた画面',
    ...list(report.opened.map((o) => `${o.path}  ${o.last}  ${o.scripts.join(', ')}${o.via.length ? `  (別の道: ${o.via.join(', ')})` : ''}`)),
    '', '## 数に入れていない道',
    ...Object.entries(kinds).flatMap(([kind, label]) => [
      `### ${label}`,
      ...list(report.skipped.filter((r) => r.kind === kind).map((r) => (r.aliasOf ? `${r.path} → ${r.aliasOf}` : r.path))),
    ]),
    '', '## 一覧に無い道', ...list(report.unknown),
    '', '## 成功した保存などの API(画面から送った物だけ。API の全体のうちどれだけかは出せない)',
    ...list(report.apis.map((a) => `${a.api}  ${a.last}  ${a.scripts.join(', ')}`)),
  ].join('\n');
}

function main(args) {
  let json = false;
  let stdin = false;
  let app = DEFAULT_APP;
  const dirs = [];
  for (const arg of args) {
    if (arg === '--json') json = true;
    else if (arg === '--stdin') stdin = true;
    else if (arg.startsWith('--app=')) app = arg.slice('--app='.length);
    else if (arg.startsWith('-')) throw new Error(`知らない引数です: ${arg}`);
    else dirs.push(arg);
  }
  const routes = readRoutes(app);
  for (const route of routes) {
    for (const seg of route.path.split('/').filter((s) => s && s !== '*' && !s.startsWith(':'))) {
      if (maskPath(seg) !== `/${seg}`) {
        throw new Error(`道 ${route.path} の「${seg}」は記録で :id に消えるので、突き合わせられません。screen-log.mjs の maskPath を直してください`);
      }
    }
  }
  const found = [];
  const notes = [];
  for (const dir of dirs) {
    if (fs.existsSync(dir)) readDir(dir, found);
    else notes.push(`フォルダがありません: ${dir}`);
  }
  let broken = stdin ? readStream(fs.readFileSync(0, 'utf8'), found) : 0;
  const runs = new Map(); // 同じ回の写しは、行が多い方を1回だけ数える
  for (const item of found) {
    const prev = runs.get(item.id);
    if (!prev || item.run.rows.length > prev.run.rows.length) runs.set(item.id, item);
  }
  for (const item of runs.values()) broken += item.broken;
  const list = [...runs.values()].map((item) => item.run);
  if (!list.some((r) => r.rows.length)) notes.push('記録が0件です(画面は全部「開いていない」に出ます)');
  const report = buildCoverage(routes, list);
  if (json) console.log(JSON.stringify({ ...report, notes, broken }, null, 2));
  else console.log(`${render(report, notes)}${broken ? `\n\n壊れた行を ${broken} 行飛ばしました` : ''}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`[coverage] ${e.message}`);
    process.exit(1);
  }
}
