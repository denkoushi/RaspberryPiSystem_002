// 要領書編集の総点検(E1〜E5)。site.sh run <この台本の絶対パス> [E1 E3 …] [EXPECT_FAIL=E1]
// 番号なしは全部。写真は同名の .api.mjs が準備し、確定・配置・保存は画面から行う。
import fs from 'node:fs';
import { closeAll, finish, openDevice, OUT, sql, until } from './lib.mjs';
import { S, TEST_PREFIX, expect, obs, shot, softExpect } from './review-lib.mjs';

const manuals = '/kiosk/assembly/manuals';
const editor = /\/procedure-documents\/([^/?]+)\/edit/;
const wrong = process.argv.find(a => a.startsWith('EXPECT_FAIL='))?.split('=')[1];
const button = (p, name) => p.getByRole('button', { name, exact: true });
// 工房の「作る」は、型番と工程を選んだ後だけ出る。割り当てのある組を1つ選んで開く。
async function workshop() {
  const [row] = await sql(`select a."modelCodeKey" as model, a."processId" as process from "ProcedureManualAssignment" a
    join "ProcedureManualProcess" p on p.id=a."processId"
    where p.active and p."parentId" is not null and p."subjectKind"='MODEL' order by a."createdAt",a.id limit 1`);
  need(row, '型番と工程の割り当てがない');
  return manuals + '/workshop?' + new URLSearchParams(row);
}
const sheet = p => p.getByTestId('document-editor-overlay-surface');
const frames = p => sheet(p).locator('[data-overlay-id]');
const spread = p => button(p, '2ページで表示');
const parts = p => p.locator('aside[aria-label="部品"]');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function need(ok, reason) {
  if (!ok) throw new Error('流せず: ' + reason);
}
function fixture(id) {
  const path = OUT + '/prepare/assembly.json';
  const row = fs.existsSync(path) && JSON.parse(fs.readFileSync(path))[id];
  need(row, id + ' の写真が未準備');
  return row;
}
async function open(path) {
  const dev = await openDevice('stonebase01', path);
  dev.page.setDefaultTimeout(12000);
  return dev;
}
async function ready(p) {
  expect(await p.waitForURL(editor).then(() => true, () => false), '要領書の編集画面に遷移しない');
  need(await p.getByTestId('assembly-document-editor-layout').waitFor().then(() => true, () => false), '要領書の編集画面を開けない');
  return p.url().match(editor)[1];
}
async function blank(p, id) {
  await button(p, '作る').click();
  await button(p, '名前を直接入力').click();
  await p.getByLabel('要領書名', { exact: true }).fill(TEST_PREFIX + id + Date.now());
  await button(p, '作成してエディタへ').click();
  const doc = await ready(p);
  await sheet(p).waitFor();
  return doc;
}
async function save(p) {
  await button(p, '未保存の変更を保存する').click();
  expect(await button(p, '保存済み').waitFor().then(() => true, () => false), '保存が完了しない');
}
const elements = doc => sql('select e.id,e.kind,e.text,e."pageIndex",e."assetId",a."storageKey",a."materialStorageKey", ' +
  'e."xRatio"::float8 x,e."yRatio"::float8 y,e."widthRatio"::float8 w,e."heightRatio"::float8 h ' +
  'from "AssemblyProcedureOverlayElement" e left join "AssemblyProcedureAsset" a on a.id=e."assetId" ' +
  'where e."documentId"=$1 order by e."pageIndex",y,x,e.id', [doc]);

async function photos(p, n) {
  const imgs = frames(p).locator('img');
  await until('期待外: 写真' + n + '枚の読み込み', () => imgs.evaluateAll(nodes => nodes.filter(img =>
    img.complete && img.naturalWidth && img.naturalHeight && img.getBoundingClientRect().width && img.getBoundingClientRect().height &&
    img.checkVisibility({ opacityProperty: true, visibilityProperty: true })).length), count => count === n, 12000);
  return imgs;
}
async function place(p, name) {
  if (!await parts(p).isVisible()) await button(p, '部品を開く').click();
  await button(parts(p), '素材').click();
  const material = button(p, '素材を置く: ' + name);
  need(await material.waitFor().then(() => true, () => false), '棚に準備した写真がない');
  await material.click();
  await photos(p, 1);
}
async function single(p) {
  if (await spread(p).getAttribute('aria-pressed') === 'true') await spread(p).click();
  expect(await spread(p).getAttribute('aria-pressed') === 'false', '1ページに戻らない');
}

// 期待: 配置済みの同じ棚写真を再選択でき、保存後も両方が読めて実体は1つ。
await S('E1', '棚の同じ写真を2回置く', async id => {
  const { name, storageKey } = fixture(id);
  const dev = await open(await workshop()), p = dev.page;
  const doc = await blank(p, id);
  await place(p, name);
  // 2枚目も中央に来るので、先に1枚目を上へ移す(Shift+矢印は2%ずつ)。
  for (let i = 0; i < 13; i++) await frames(p).press('Shift+ArrowUp');
  await button(p, '素材を置く').click();
  await p.getByRole('tab', { name: /^配置済み/ }).click();
  const placed = p.getByRole('checkbox', { name, exact: true });
  expect(await placed.waitFor().then(() => true, () => false), '配置済みの同じ写真を選べない');
  await placed.check();
  await button(p, '現在ページに配置').click();
  await photos(p, 2);
  await save(p);
  const imgs = await photos(p, 2);
  const boxes = await imgs.evaluateAll(nodes => nodes.map(img => img.getBoundingClientRect().toJSON()));
  const rows = (await elements(doc)).filter(e => e.kind === 'IMAGE');
  obs(id, { doc, rows, boxes });
  await shot(dev, id, '保存後');
  expect(boxes[0].bottom <= boxes[1].top + 1 || boxes[1].bottom <= boxes[0].top + 1, '写真が重なっている');
  expect(rows.length === 2 && new Set(rows.map(e => e.assetId)).size === 2 &&
    rows.every(e => e.storageKey && e.materialStorageKey === storageKey), '同じ素材のIMAGEが別々のassetで2件にならない');
  expect(new Set(rows.map(e => e.storageKey)).size === (wrong === id ? 2 : 1), '写真のstorageKey数が期待と違う');
});

// 「ページ目」で終わる列を数の組に分ける。開いた範囲・文書外だけ・指定なしは全ページ。
function visible(text, pages, count) {
  const ranges = [];
  const groups = /(\d+(?:\s*(?:ページ目?)?\s*(?:[、,・/&とや~〜–—−-]|および|及び|から)\s*\d+)*)\s*ページ目\s*(まで|以降|以後|以前|から|より)?/g;
  for (const [, list, suffix] of text.normalize('NFKC').matchAll(groups)) {
    let range = false;
    for (const [, sep, digits] of list.matchAll(/(\D*)(\d+)/g)) {
      const n = Number(digits);
      range = /から|[~〜–—−-]/.test(sep);
      const start = range ? ranges.pop()[0] : n;
      ranges.push([Math.min(n, start), Math.max(n, start)]);
    }
    if (suffix && !(range && suffix === 'まで')) return true;
  }
  const valid = ranges.filter(([lo, hi]) => hi >= 1 && lo <= count);
  return !valid.length || pages.some(n => valid.some(([lo, hi]) => lo <= n && n <= hi));
}
async function feedbackCase() {
  const rows = await sql(`with latest as (
    select distinct on ("revisionRootId") * from "AssemblyProcedureDocumentFeedback"
    order by "revisionRootId","sourceUpdatedAt" desc,"revisionNumber" desc)
    select d.id,d.name,f.questions,f.missing,f.unclear,f.ideas,
      (select count(*)::int from "AssemblyProcedureDocumentPage" where "documentId"=d.id) as n
    from latest f left join "AssemblyProcedureDocumentRevision" r
      on r."revisionRootId"=f."revisionRootId" and r."isRevisionHead"
    join "AssemblyProcedureDocument" d on d.id=coalesce(r."documentId",f."documentId")
    where d."isActive" order by (d.name like '%段取_交換%') desc,f."createdAt" desc`);
  for (const row of rows) {
    const items = [row.questions, row.missing, row.unclear, row.ideas].flat();
    const list = pages => items.filter(t => visible(t, pages, row.n));
    // 最初の見開き(1,2)の外を選ぶ。最終ページなら直前と組になる。
    for (let n = 3; n <= row.n; n++) {
      const pair = n === row.n ? [n - 1, n] : [n, n + 1];
      if (!same(list([1, 2]), list(pair)) && !same(list([1]), list([n]))) return { row, list, n, pair };
    }
  }
  need(false, '見開きの移動と単ページの両方で感想が変わる要領書がない');
}

// 期待: 版の最新の感想から表示ページ分だけが順に並ぶ。見開きでは部品が閉じ、感想欄が 200px から 318px へ広がる(1ページ表示の 400px は変わらない)。
await S('E2', 'ページ別の読んだ感想', async id => {
  const { row, list, n, pair } = await feedbackCase();
  const dev = await open('/kiosk/assembly/procedure-documents/' + row.id + '/edit'), p = dev.page;
  await ready(p);
  need(await p.locator('[data-reorder-page]').count() === row.n, '開いた版のページ数がDBと異なる');
  await single(p);
  if (!await parts(p).isVisible()) await button(p, '部品を開く').click();
  expect(await button(p, '読んだ感想').click().then(() => true, () => false), 'DBに感想があるのに開けない');
  const panel = p.locator('section[aria-label="読んだ感想"]');
  expect(await panel.waitFor().then(() => true, () => false), '感想欄が出ない');
  async function check(pages) {
    const expected = list(pages);
    if (wrong === id && pages.length === 1 && pages[0] === 1) expected.push('誤った期待値');
    const actual = await panel.locator('[data-feedback-body] li').evaluateAll(nodes => nodes.map(li => li.firstChild.textContent));
    const width = (await panel.boundingBox()).width;
    obs(id, { doc: row.id, pages, expected, actual, width });
    softExpect(same(actual, expected), pages + 'ページの感想が不一致');
    if (pages.length === 2) {
      const shown = await p.locator('[data-editor-spread-page]').evaluateAll(nodes => nodes.map(el => Number(el.dataset.editorSpreadPage) + 1));
      softExpect(same(shown, pages) && !await parts(p).isVisible(), '見開きのページか部品欄が期待と違う');
    } else softExpect(await button(p, pages[0] + 'ページ目（選択中）').isVisible() && await parts(p).isVisible(), '単ページの選択か部品欄が不一致');
    return width;
  }
  const wide = w => Math.abs(w - 318) <= 2; // 直す前の見開きは 200px
  await check([1]);
  await spread(p).click();
  softExpect(wide(await check([1, 2])), '見開きで感想欄が広がらない');
  await button(p, n + 'ページ目').click();
  expect(await button(p, n + 'ページ目（選択中）').waitFor().then(() => true, () => false), '指定ページに移動しない');
  softExpect(wide(await check(pair)), '移動後の見開きで感想欄が広がらない');
  await shot(dev, id, '見開き');
  await single(p);
  await check([n]);
});

// 台紙と各枠を同じ時点で測る。DBの比率との比較でも、画面上の丸めは1 CSS pxまで。
async function geometry(p, rows) {
  const page = await sheet(p).boundingBox();
  const result = {};
  for (const e of rows) {
    const frame = sheet(p).locator('[data-overlay-id="' + e.id + '"]');
    expect(await frame.isVisible(), e.kind + 'の枠がない');
    const b = await frame.boundingBox();
    const actual = [b.x - page.x, b.y - page.y, b.width, b.height];
    const target = [e.x * page.width, e.y * page.height, e.w * page.width, e.h * page.height];
    expect(actual.every((v, i) => Math.abs(v - target[i]) <= 1), e.kind + 'の位置・寸法がDBと異なる');
    result[e.id] = { x: actual[0], y: actual[1], w: b.width, h: b.height };
  }
  return result;
}
async function orientation(p, horizontal) {
  await until('期待外: 台紙の向き', () => sheet(p).evaluateAll(nodes => {
    if (nodes.length !== 1) return null;
    const rect = nodes[0].getBoundingClientRect();
    const img = nodes[0].parentElement.querySelector(':scope > img');
    return img?.complete && img.naturalWidth && rect.height > 0 && rect.width > 0 &&
      Math.abs(rect.width / rect.height - img.naturalWidth / img.naturalHeight) < 0.005
      ? { w: rect.width, h: rect.height } : null;
  }), b => b && (horizontal ? b.w > b.h : b.w < b.h), 12000);
}
async function imageColors(p, horizontal) {
  const image = await sheet(p).evaluate(node => {
    const img = node.parentElement.querySelector(':scope > img');
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 4;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, 4, 4);
    const colors = [[0, 0], [3, 0], [3, 3], [0, 3]].map(([x, y]) =>
      Array.from(ctx.getImageData(x, y, 1, 1).data));
    const b = img.getBoundingClientRect();
    return { colors, aspect: b.width / b.height, natural: img.naturalWidth / img.naturalHeight };
  });
  const ratio = horizontal ? 1.5 : 2 / 3;
  const expected = [[255, 0, 0, 255], [0, 255, 0, 255], [255, 255, 0, 255], [0, 0, 255, 255]];
  if (horizontal) expected.unshift(expected.pop()); // 横へは時計回り90度
  obs('E3', { horizontal, image });
  expect(Math.abs(image.aspect - ratio) < 0.005 && Math.abs(image.natural - ratio) < 0.00001, '取り込み写真の縦横比が変化');
  expect(image.colors.every((pixel, i) => pixel.every((v, c) => Math.abs(v - expected[i][c]) <= 10)), '四隅の色の向きが違う');
}

// 期待: 白紙の文字・図形は台紙内に収まり、往復後はDBで0.000001、画面で1px以内。写真は比率と向きを保つ。
await S('E3', '白紙と取り込み写真の縦横', async id => {
  const dev = await open('/kiosk/assembly/library'), p = dev.page;
  const names = {};
  for (const [kind, ext, mimeType] of [['写真', 'png', 'image/png'], ['PDF', 'pdf', 'application/pdf']]) {
    const file = OUT + '/prepare/E3.' + ext;
    need(fs.existsSync(file), '取り込み用の' + kind + 'がない');
    const name = names[kind] = TEST_PREFIX + kind + Date.now();
    if (kind === 'PDF') await dev.goto('/kiosk/assembly/library');
    await p.locator('[data-kiosk-sop-target="assembly-file-register"]').click();
    await p.locator('input[type=file][accept*=".png"]').setInputFiles({ name: name + '.' + ext, mimeType, buffer: fs.readFileSync(file) });
    await button(p, '先頭ページを確認').click();
    await button(p, '下書きとして登録').click();
    await until('流せず: 取り込み元が登録されない', () => sql('select id from "AssemblyProcedureDocument" where name=$1', [name]), a => a.length === 1, 30000);
  }
  await dev.goto(await workshop());
  const doc = await blank(p, id);
  await button(p, '文字を置く').click();
  await p.locator('[data-kiosk-sop-target="assembly-document-editor-text-value"]').fill('縦横確認');
  await button(p, '図形を置く').click();
  // 新規の図形と文字の初期位置は同じ。図形を下にずらす。
  await frames(p).nth(1).waitFor();
  for (let i = 0; i < 10; i++) await frames(p).last().press('Shift+ArrowDown');
  await save(p);
  let original, originalBoxes;
  for (const imported of [null, '写真', 'PDF']) {
    if (imported) {
      await button(p, 'ほかの要領書から入れる').click();
      const sources = p.locator('section[aria-label="コピー元の要領書一覧"]');
      // 初めは編集中の要領書の型番と工程で絞られている。取り込んだだけの写真には割り当てが無い
      for (const label of ['機種の絞り込みを外す', '工程の絞り込みを外す']) await button(p, label).click();
      await sources.getByLabel('名前で絞り込み').fill(names[imported]);
      await sources.getByRole('button').filter({ hasText: names[imported] }).click();
      await button(p.locator('section[aria-label="コピー元のページ"]'), '1ページ目').click();
      await button(p, '1ページを入れる').click();
      expect(await button(p, (imported === 'PDF' ? 3 : 2) + 'ページ目（選択中）').waitFor().then(() => true, () => false), '写真のページが追加されない');
      await single(p);
    }
    for (const phase of ['元', '横', '縦']) {
      const horizontal = phase === '横';
      if (phase !== '元') await button(p, horizontal ? '台紙を横にする' : '台紙を縦にする').click();
      await orientation(p, horizontal);
      const page = await sheet(p).boundingBox();
      await shot(dev, id, (imported ?? '白紙') + phase);
      if (imported) {
        await imageColors(p, horizontal);
        continue;
      }
      if (horizontal) softExpect((page.width > page.height) === (wrong !== id), '横にした台紙の幅と高さが期待と違う');
      const rows = await elements(doc);
      expect(rows.length === 2 && rows.some(e => e.kind === 'TEXT' && e.text === '縦横確認') &&
        rows.some(e => e.kind === 'SHAPE'), '文字と図形が残っていない');
      const boxes = await geometry(p, rows);
      obs(id, { phase, page, rows, boxes });
      if (phase === '元') { original = rows; originalBoxes = boxes; }
      for (const e of rows) {
        const b = boxes[e.id];
        expect(e.pageIndex === 0 && e.x >= 0 && e.y >= 0 && e.w > 0 && e.h > 0 &&
          e.x + e.w <= 1 && e.y + e.h <= 1, e.kind + 'のDB比率が台紙外');
        expect(b.x >= -1 && b.y >= -1 && b.x + b.w <= page.width + 1 && b.y + b.h <= page.height + 1, e.kind + 'の枠が台紙外');
        if (phase === '縦') {
          const before = original.find(r => r.id === e.id);
          expect(before && ['x','y','w','h'].every(k => Math.abs(e[k] - before[k]) <= 0.000001 &&
            Math.abs(b[k] - originalBoxes[e.id][k]) <= 1), e.kind + 'の位置・大きさが戻らない');
        }
      }
    }
  }
});

async function confirmPhotos(p, id) {
  const { partNumber, steps } = fixture(id);
  const [badge] = await sql(`select id,name,color from "ProcessBadge" b where enabled
    and (select count(*) from "ProcessBadge" c where c.enabled and c.name=b.name)=1
    and name not in ('研削','切削','確定') order by "sortOrder",id limit 1`);
  need(badge, '有効な工程バッジがない');
  const draft = await sql('select 1 from "PhotoProcessProcedureDraft" where "partNumber"=$1', [partNumber]);
  need(!draft.length, 'すでに下書きがある品番');
  await p.getByRole('link', { name: '作る・直す' }).click();
  await p.getByRole('link', { name: '写真の工程バッジ' }).click();
  await button(p, '品番').click();
  const dialog = p.getByRole('dialog', { name: '品番を探す' });
  await button(dialog, '英数').click();
  for (const key of partNumber) {
    need(await button(dialog, key).click().then(() => true, () => false), '準備した品番を検索できない');
  }
  const hit = dialog.getByRole('button').filter({ has: p.locator('b', { hasText: partNumber }) }); // 入力欄のボタンにも同じ文字が出る
  need(await hit.waitFor().then(() => true, () => false), '準備した品番が見つからない');
  await hit.click();
  const side = p.locator('aside[aria-label="写真の確定"]');
  const count = p.locator('output[aria-label="確定数"]');
  for (const { step, text } of steps) {
    const label = side.getByText('研削・手順' + step + '　' + text, { exact: true });
    need(await label.waitFor().then(() => true, () => false), '作業手順の写真' + step + 'を選べない');
    need(await count.innerText() === (step - 1) + ' / ' + steps.length, '写真数または確定済みの枚数が違う');
    need(await side.getByAltText('作業指示の写真').waitFor().then(() => true, () => false), '作業手順の写真を取得できない');
    await button(side, badge.name).click();
    await button(side, '確定').click();
    await until('期待外: 工程写真の確定', () => count.innerText(), t => t === step + ' / ' + steps.length, 12000);
  }
  return badge;
}

// 期待: 写真3枚が1列、各行の右にその工程の文章。画面の左端・上端は1px以内。
await S('E4', '写真の工程から下書きを作る', async id => {
  const dev = await open(manuals), p = dev.page;
  const { partNumber, steps } = fixture(id);
  await confirmPhotos(p, id);
  await button(p, '要領書の下書きを作る').click();
  const doc = await ready(p);
  const [draft] = await sql('select "documentId" from "PhotoProcessProcedureDraft" where "partNumber"=$1', [partNumber]);
  expect(draft?.documentId === doc, '作成した品番の下書きと編集画面が違う');
  const rows = await elements(doc);
  const images = rows.filter(e => e.kind === 'IMAGE');
  expect(images.length === 3 && rows.length === 6 && rows.every(e => e.pageIndex === 0), '写真と文章が3組ではない');
  await photos(p, 3);
  const boxes = await geometry(p, rows);
  obs(id, { doc, rows, boxes });
  await shot(dev, id, '下書き');
  for (const [i, photo] of images.entries()) {
    const caption = rows.find(e => e.kind === 'TEXT' && e.text === steps[i].text);
    expect(photo.x === (wrong === id ? 0.15 : 0.05) && (!i || photo.y > images[i - 1].y), 'DBの写真が指定の左端から縦に並ばない');
    expect(caption && caption.y === photo.y && caption.x > photo.x + photo.w, 'DBの写真の右に文章がない');
    const b = boxes[photo.id], t = boxes[caption.id];
    expect(Math.abs(b.x - boxes[images[0].id].x) <= 1 && (!i || b.y > boxes[images[i - 1].id].y), '画面の写真が縦に並ばない');
    expect(t.x > b.x + b.w && Math.abs(t.y - b.y) <= 1 && await frames(p).getByText(caption.text, { exact: true }).isVisible(),
      '画面の写真の右に同じ工程の文章がない');
  }
});

// 期待: 同じバイト列の作業手順写真で確定したバッジが、要領書の保存前から写真上端の中央に出る。
await S('E5', '保存前の工程バッジ', async id => {
  const dev = await open(manuals), p = dev.page;
  const badge = await confirmPhotos(p, id);
  await dev.goto(await workshop());
  let saves = 0;
  p.on('request', r => {
    if (r.method() === 'PUT' && /\/assembly\/procedure-documents\/[^/]+\/overlays$/.test(new URL(r.url()).pathname)) saves++;
  });
  const doc = await blank(p, id);
  await place(p, fixture(id).name);
  const pill = sheet(p).getByText(badge.name, { exact: true });
  expect(await pill.waitFor().then(() => true, () => false), '保存前に工程バッジが出ない');
  const box = await frames(p).boundingBox(), tag = await pill.boundingBox();
  const style = await pill.evaluate(el => {
    const s = getComputedStyle(el);
    return { color: s.backgroundColor, radius: parseFloat(s.borderTopLeftRadius), opacity: s.opacity };
  });
  const color = 'rgb(' + badge.color.slice(1).match(/../g).map(v => parseInt(v, 16)).join(', ') + ')';
  await shot(dev, id, '未保存');
  const rows = await elements(doc);
  obs(id, { doc, box, tag, style, color, saves });
  expect(saves === 0 && !rows.length && await button(p, '未保存の変更を保存する').isVisible(), '保存要求または保存済み要素がある');
  expect(Math.abs(tag.x + tag.width / 2 - box.x - box.width / 2) <= 1 &&
    tag.y >= box.y && tag.y <= box.y + 6 && tag.y + tag.height <= box.y + box.height, 'バッジが写真の上中央にない');
  expect(style.opacity === '1' && style.radius >= tag.height / 2 &&
    style.color === (wrong === id ? 'transparent' : color), '丸みかバッジ色が期待と違う');
});

await closeAll();
finish('assembly-editor-review');
