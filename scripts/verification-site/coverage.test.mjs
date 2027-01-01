import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildCoverage, readRoutes } from './coverage.mjs';
import { maskPath, recordScreens } from './screen-log.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, 'coverage.mjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-'));
const write = (dir, name, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
  return path.join(dir, name);
};

const APP = `
import { Navigate, Route, Routes } from 'react-router-dom';
import { CONST_PATH, ENABLED, DISABLED } from './paths';
import { spreadRoute, adminRoute, fragment } from './parts';
const Sub = lazy(() => import('./Sub'));
export default function App() {
  return <Routes>
    {/* コメント <Route path="/ghost" /> */}
    // <Route path="/ghost2" />
    {fragment}
    <Route path="/" element={<KioskRedirect />} />
    <Route path="/login" element={<LoginPage />} />
    <Route element={<Layout><Outlet /></Layout>}>
      <Route path={CONST_PATH} element={<ConstPage />} />
      <Route {...spreadRoute} />
      <Route path="/edit/:id?" element={<EditPage />} />
      <Route path="/items/new" element={<NewPage />} />
      <Route path="/items/:itemId" element={<ItemPage />} />
      <Route path="/sub/*" element={<Suspense fallback={<RouteLoadingScreen />}><Sub /></Suspense>} />
      {isDevelopment ? (<><Route path="/dev/one" element={<One />} /></>) : null}
      {ENABLED ? (<><Route path="/print" element={<KioskPrintWebUpdate>{lazyRouteElement(<Print />)}</KioskPrintWebUpdate>} /></>) : null}
      {DISABLED ? (<><Route path="/off" element={<Off />} /></>) : null}
    </Route>
    <Route path="/preview" element={<AdminLayout />}>
      <Route path="tools" element={<ToolsPage />} />
    </Route>
    <Route path="/admin" element={<AdminLayout />}>
      <Route index element={<Home />} />
      <Route path="nest"><Route path="tools" element={<ToolsPage />} /></Route>
      <Route path="tools" element={<ToolsPage />} />
      <Route path={adminRoute.path} element={lazyRouteElement(adminRoute.element)} />
      <Route path="old" element={<MovedToDesk />} />
      <Route path="go" element={<Navigate to="/admin" replace />} />
    </Route>
    <Route path="*" element={<Navigate to="/" replace />} />
  </Routes>;
}
`;

function fixture(app = APP) {
  const dir = tmp();
  write(dir, 'paths.ts', "const PREFIX = '/kiosk';\nexport const CONST_PATH = `${PREFIX}/const`;\nexport const ENABLED = true;\nexport const DISABLED = false;\n");
  write(dir, 'parts.tsx', "export const spreadRoute = {\n  path: '/spread',\n  element: <SpreadPage />\n};\nexport const adminRoute = { path: 'jig', element: <JigPage /> };\nexport const fragment = <>\n  <Route path=\"/fragment\" element={<FragmentPage />} />\n</>;\n");
  write(dir, 'Sub.tsx', 'export default function Sub() { return <Routes><Route index element={<SubList />} /><Route path="s/:sid" element={<div><SubItem mode="a" /></div>} /></Routes>; }\n');
  return write(dir, 'App.tsx', app);
}
const kinds = (routes) => Object.fromEntries(routes.map((r) => [r.path, r.kind]));

test('作り物の App.tsx の形を読み分ける', () => {
  const routes = readRoutes(fixture());
  assert.deepEqual(kinds(routes), {
    '/fragment': 'screen', '/': 'redirect', '/login': 'screen', '/kiosk/const': 'screen', '/spread': 'screen',
    '/edit/:id?': 'screen', '/items/new': 'screen', '/items/:itemId': 'screen', '/sub': 'screen', '/sub/s/:sid': 'screen',
    '/dev/one': 'dev', '/print': 'screen', '/off': 'dev', '/preview/tools': 'alias', '/admin': 'screen',
    '/admin/nest/tools': 'screen', '/admin/tools': 'alias', '/admin/jig': 'screen', '/admin/old': 'moved', '/admin/go': 'redirect', '*': 'redirect',
  });
  const by = Object.fromEntries(routes.map((r) => [r.path, r]));
  assert.equal(by['/preview/tools'].aliasOf, '/admin/nest/tools');
  assert.equal(by['/sub/s/:sid'].component, 'SubItem mode="a"');
  assert.equal(by['/admin/jig'].component, 'JigPage');
  assert.equal(by['/print'].component, 'Print');
});

test('読めない形はファイル名つきのエラー', () => {
  for (const bad of ['<Other />', '{list.map(x)}', '<Route path={make()} element={<A />} />', '<Route path="/x" />', 'text']) {
    assert.throws(() => readRoutes(fixture(APP.replace('{fragment}', bad))), /App\.tsx/, bad);
  }
});

test('Route を足すと自動で開いていないに出る', () => {
  const routes = readRoutes(fixture(APP.replace('{fragment}', '<Route path="/added" element={<Added />} />')));
  assert.ok(buildCoverage(routes, []).unopened.includes('/added'));
});

test('本物の App.tsx を読める', () => {
  const routes = readRoutes(path.join(here, '../../apps/web/src/App.tsx'));
  const by = kinds(routes);
  for (const p of ['/admin/clients', '/kiosk/viewer/self-inspection/sessions/:sessionId', '/kiosk/assembly/templates/:templateId/edit']) assert.equal(by[p], 'screen', p);
  assert.equal(by['/kiosk'], 'redirect');
  assert.equal(by['/dev/kiosk-assembly-home'], 'dev');
  assert.equal(by['/admin/machines'], 'alias');
  for (const seg of routes.flatMap((r) => r.path.split('/')).filter((s) => s && s !== '*' && !s.startsWith(':'))) assert.equal(maskPath(seg), `/${seg}`);
});

test('maskPath は ID と query を残さない', () => {
  assert.equal(maskPath('/'), '/');
  assert.equal(maskPath('/kiosk/zero2w-status/?clientKey=x#y'), '/kiosk/zero2w-status');
  for (const id of ['0f8b6c1e-1111-4a2b-9c3d-123456789012', 'cjld2cjxh0000qzrmn831i7rn', '42', 'ABC', '%E3%81%82', 'あ', 'client-key-kenshoba-mac']) {
    assert.equal(maskPath(`/a/${id}/edit`), '/a/:id/edit', id);
  }
});

const at = (sec) => `2027-01-01T00:00:${String(sec).padStart(2, '0')}.000Z`;
const row = (sec, p, page = 1) => ({ t: at(sec), name: 'k', page, path: p });

test('固定優先、ログインの追い返し、alias、一覧に無い道', () => {
  const routes = readRoutes(fixture());
  const report = buildCoverage(routes, [{ script: 'a-b', site: 1, rows: [
    row(0, '/items/new'), row(1, '/admin/jig'), row(2, '/login'), row(3, '/kiosk/const'), row(4, '/login'),
    row(41, '/preview/tools'), row(42, '/preview'), row(43, '/edit'), row(44, '/sub/s/:id'),
    { t: '2027-01-01T15:00:00.000Z', name: 'k', api: 'POST /api/x', status: 201 },
  ] }]);
  const opened = report.opened.map((o) => o.path);
  assert.deepEqual(opened.sort(), ['/admin/nest/tools', '/edit/:id?', '/items/new', '/kiosk/const', '/login', '/sub/s/:sid']);
  assert.deepEqual(report.opened.find((o) => o.path === '/admin/nest/tools').via, ['/preview/tools']);
  assert.deepEqual(report.unknown, ['/preview']);
  assert.deepEqual(report.apis, [{ api: 'POST /api/x', scripts: ['a-b'], last: '2027-01-02' }]);
});

test('壊れた行、--stdin とフォルダの重なり、記録0件', () => {
  const app = fixture();
  const dir = tmp();
  const name = 'run-a-b-20270101-090000';
  const line = JSON.stringify(row(0, '/login'));
  write(dir, `sites/2/log/${name}/screens.jsonl`, `${line}\n{"t":`);
  const run = (args, input = '') => JSON.parse(execFileSync('node', [cli, '--json', `--app=${app}`, ...args], { input, encoding: 'utf8' }));
  const report = run(['--stdin', dir], `# 2 ${name}\n${line}\n{"t":\n\n`);
  assert.equal(report.summary.runs, 1);
  assert.equal(report.broken, 1);
  assert.deepEqual(report.opened.map((o) => [o.path, o.scripts]), [['/login', ['a-b']]]);
  const other = JSON.stringify({ ...row(1, '/items/new'), name: 'z' }); // 別の番号で同じ秒に始めた回
  assert.equal(run(['--stdin'], `# 2 ${name}\n${line}\n# 3 ${name}\n${other}\n`).summary.opened, 2);
  assert.match(run([tmp()]).notes.join(), /0件/);
});

test('recordScreens は道と本物の保存だけを書き、例外を出さない', async () => {
  const fake = () => {
    const context = new EventEmitter();
    const open = () => {
      const page = new EventEmitter();
      const main = { href: '', url: () => main.href };
      page.mainFrame = () => main;
      page.go = (href) => { main.href = href; page.emit('framenavigated', main); };
      return page;
    };
    const first = open();
    context.pages = () => [first];
    return { context, first, open };
  };
  const response = (method, status, addr = {}) => ({
    request: () => ({ method: () => method }),
    url: () => 'http://127.0.0.1/api/items/123?clientKey=secret-key',
    status: () => status,
    serverAddr: async () => addr,
  });
  const file = path.join(tmp(), 'screens.jsonl');
  const { context, first, open } = fake();
  recordScreens(context, { name: 'k', file });
  first.go('http://127.0.0.1/a?clientKey=secret-key');
  first.go('http://127.0.0.1/a?x=1');
  first.go('about:blank');
  first.go('http://127.0.0.1/a/98765');
  first.emit('framenavigated', { url: () => 'http://127.0.0.1/child' });
  const second = open();
  second.mainFrame().href = 'http://127.0.0.1/b'; // 知らせが来たときには開き終えている窓
  context.emit('page', second);
  for (const r of [response('POST', 201), response('POST', 200, null), response('GET', 200), response('POST', 302), response('POST', 500)]) context.emit('response', r);
  await new Promise((r) => setImmediate(r));
  const text = fs.readFileSync(file, 'utf8');
  const rows = text.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((r) => r.path ?? r.api), ['/a', '/a/:id', '/b', 'POST /api/items/:id']);
  assert.notEqual(rows[0].page, rows[2].page);
  assert.doesNotMatch(text, /secret-key|98765|child/);

  const bad = fake();
  recordScreens(bad.context, { name: 'k', file: '/nonexistent/dir/screens.jsonl' });
  bad.first.go('http://127.0.0.1/a');
  bad.context.emit('response', response('POST', 200));
  bad.context.emit('response', {});
  await new Promise((r) => setImmediate(r));
});
