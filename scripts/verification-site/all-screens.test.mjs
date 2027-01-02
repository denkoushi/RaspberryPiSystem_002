import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_APP, readRoutes } from './coverage.mjs';
import { cancelledByScreen, compareScreens, judge, SCREENS, screenUrl, SITE_CANNOT, splitFailures } from './all-screens.mjs';

const ok = { expected: '/a', actual: '/a', text: '在庫', mainBlank: false, media: 1, alerts: [], problems: [] };

test('今の App.tsx の画面は全部、行き先の表にある(余りも無い)', () => {
  assert.deepEqual(compareScreens(readRoutes(DEFAULT_APP)), { missing: [], stale: [] });
  assert.equal(new Set(SCREENS.map((s) => s.path)).size, SCREENS.length);
});

test('画面の足し忘れを見つける', () => {
  assert.deepEqual(compareScreens([{ path: '/new', kind: 'screen' }, { path: '/old', kind: 'redirect' }], []).missing, ['/new']);
});

test('道を埋める', () => {
  assert.equal(screenUrl('/x/:id/edit', { id: 'a b' }), '/x/a%20b/edit');
  assert.equal(screenUrl('/x/:id/edit'), null);
  assert.equal(screenUrl('/x/editor/:id?'), '/x/editor');
  assert.equal(screenUrl('/x', { a: '1', b: null }, 'query'), '/x?a=1');
});

test('合格と不合格', () => {
  assert.deepEqual(judge(ok), []);
  for (const bad of [
    { actual: '/login' },
    { text: ' ', media: 0 },
    { mainBlank: true },
    { alerts: ['保存できません'] },
    { text: '一覧の取得に失敗しました' },
    { problems: ['通信の失敗: GET /api/x → 500'] },
    { timedOut: '読み込み中のまま' },
  ]) assert.equal(judge({ ...ok, ...bad }).length, 1, JSON.stringify(bad));
});

test('開くと別の画面へ移る画面は、移って合格', () => {
  const start = { ...ok, expected: '/s/start', movesTo: '/s/sessions/' };
  assert.deepEqual(judge({ ...start, actual: '/s/sessions/1' }), []);
  for (const actual of ['/s/start', '/login', '/s/sessions/', '/s/sessions/1/inspector']) assert.equal(judge({ ...start, actual }).length, 1, actual);
});

test('画面が自分で取り消した縮小画像だけを、失敗から外す', () => {
  const thumb = '/api/signage/switcher/thumbnail/kiosk_progress_overview/default';
  assert.equal(cancelledByScreen(thumb, 'net::ERR_ABORTED'), true);
  assert.equal(cancelledByScreen(thumb, 'net::ERR_CONNECTION_REFUSED'), false);
  assert.equal(cancelledByScreen('/api/signage/schedules', 'net::ERR_ABORTED'), false);
});

test('検証場で確かめられない画面は、不合格と分けて数える(行き先の表にある画面だけ書ける)', () => {
  const paths = new Set(SCREENS.map((s) => s.path));
  assert.deepEqual(Object.keys(SITE_CANNOT).filter((p) => !paths.has(p)), []);
  const results = [{ screen: '/a', reasons: ['白い画面'] }, { screen: '/b', reasons: ['白い画面'] }, { screen: '/c', reasons: [] }];
  assert.deepEqual(splitFailures(results, { '/b': 'x', '/c': 'y' }), { failed: [results[0]], unverifiable: [results[1], results[2]] });
});
