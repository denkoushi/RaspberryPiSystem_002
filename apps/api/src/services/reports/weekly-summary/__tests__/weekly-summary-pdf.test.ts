import type { Browser } from 'playwright';
import { afterAll, describe, expect, it, vi } from 'vitest';

import * as browserPool from '../../../signage/loan-grid/playwright/playwright-browser-pool.js';
import { aggregateInventoryUsage, inventoryPeriod } from '../inventory-usage.js';
import { assembleWeeklySummaryPageData, buildLabels } from '../page-data.js';
import { buildWeeklySummaryHtml, renderWeeklySummaryPdf } from '../weekly-summary-pdf.js';
import { EMPTY, makePageData, NORMAL, type FixtureSize } from './page-fixture.js';

const pdfWithPages = (n: number) => Buffer.from(Array.from({ length: n }, () => '<< /Type /Page /Parent 1 0 R >>').join('\n'), 'latin1');

function mockBrowser(evaluateResults: unknown[], pdf: Buffer) {
  const evaluate = vi.fn();
  for (const r of evaluateResults) evaluate.mockResolvedValueOnce(r);
  const page = { setDefaultTimeout: vi.fn(), on: vi.fn(), setContent: vi.fn(), evaluate, pdf: vi.fn().mockResolvedValue(pdf), close: vi.fn().mockResolvedValue(undefined) };
  const context = { routeWebSocket: vi.fn(), route: vi.fn(), newPage: vi.fn(async () => page), close: vi.fn().mockResolvedValue(undefined) };
  const browser = { newContext: vi.fn(async () => context) } as unknown as Browser;
  return { browser, context, page };
}

describe('renderWeeklySummaryPdf (mock)', () => {
  const data = makePageData(NORMAL);

  it('外への通信を全部止め、ページ数が合う PDF を返し、最後に閉じる', async () => {
    const { browser, context, page } = mockBrowser([true, { sections: 3, problems: [] }], pdfWithPages(3));
    const pdf = await renderWeeklySummaryPdf(browser, data);
    expect(pdf.length).toBeGreaterThan(0);
    expect(browser.newContext).toHaveBeenCalledWith(expect.objectContaining({ serviceWorkers: 'block' }));
    const abort = vi.fn();
    await context.route.mock.calls[0]![1]({ abort });
    expect(abort).toHaveBeenCalledOnce();
    expect(context.route.mock.calls[0]![0]).toBe('**/*');
    const close = vi.fn();
    context.routeWebSocket.mock.calls[0]![1]({ close });
    expect(close).toHaveBeenCalledOnce();
    expect(page.pdf).toHaveBeenCalledWith(expect.objectContaining({ tagged: false, outline: false, format: 'A4' }));
    expect(page.close).toHaveBeenCalledOnce();
    expect(context.close).toHaveBeenCalledOnce();
  });

  it('あふれたページは、ページ番号と種類だけをエラーにして、閉じる', async () => {
    const { browser, context, page } = mockBrowser([true, { sections: 3, problems: [[2, 'height'], [3, 'width']] }], pdfWithPages(3));
    await expect(renderWeeklySummaryPdf(browser, data)).rejects.toThrow('2ページ目で高さがあふれた、3ページ目で文字が横にはみ出した');
    expect(page.pdf).not.toHaveBeenCalled();
    expect(page.close).toHaveBeenCalledOnce();
    expect(context.close).toHaveBeenCalledOnce();
  });

  it('PDF のページ数がセクション数と違えばエラーにして、閉じる', async () => {
    const { browser, context } = mockBrowser([true, { sections: 3, problems: [] }], pdfWithPages(4));
    await expect(renderWeeklySummaryPdf(browser, data)).rejects.toThrow('4ページ');
    expect(context.close).toHaveBeenCalledOnce();
  });

  it('描画の途中で失敗しても閉じる', async () => {
    const { browser, context, page } = mockBrowser([], pdfWithPages(1));
    page.setContent.mockRejectedValueOnce(new Error('boom'));
    await expect(renderWeeklySummaryPdf(browser, data)).rejects.toThrow('boom');
    expect(page.close).toHaveBeenCalledOnce();
    expect(context.close).toHaveBeenCalledOnce();
  });
});

describe('buildWeeklySummaryHtml', () => {
  it('データは JSON の script 要素に入り、< は文字コードで書かれる', () => {
    const html = buildWeeklySummaryHtml(makePageData(NORMAL, { name: '</script><script>alert(1)</script>' }));
    expect(html.match(/<script/g)).toHaveLength(2);
    expect(html).toContain('\\u003c/script');
  });
});

const BROWSER = process.env.WEEKLY_SUMMARY_PDF_BROWSER_TEST === '1';
const LARGE: FixtureSize = {
  parts: 40, itemsPerPart: 60, points: 60, machines: 1, serials: 120, columns: 100, daily: 30, dailyMachines: 130, abnormal: 60, riggings: 200, instruments: 200,
};

async function renderReal(size: FixtureSize, name?: string) {
  const data = makePageData(size, { name });
  const browser = await browserPool.getSharedChromium();
  const pdf = await renderWeeklySummaryPdf(browser, data);
  const context = await browser.newContext({ viewport: { width: 900, height: 1200 }, serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    await page.route('**/*', (r) => r.abort());
    await page.setContent(buildWeeklySummaryHtml(data), { waitUntil: 'load' });
    const text = (await page.evaluate('document.body.innerText')) as string;
    const sections = (await page.evaluate('document.querySelectorAll("section.page").length')) as number;
    const fired = (await page.evaluate('typeof window._f !== "undefined"')) as boolean;
    const counts = (await page.evaluate(
      '({ detail: document.querySelectorAll(".irow").length, numeric: document.querySelectorAll(".apx tbody tr:not(.g)").length, serial: document.querySelectorAll(".cov td.s").length, cell: document.querySelectorAll(".cov td.c").length, abnormal: document.querySelectorAll(".abr").length })',
    )) as Record<string, number>;
    return { data, pdf, text, sections, fired, counts };
  } finally {
    await context.close();
  }
}
const pageCount = (pdf: Buffer) => pdf.toString('latin1').match(/\/Type\s*\/Page(?![\w])/g)?.length ?? 0;
const count = (text: string, token: string) => text.split(token).length - 1;

describe.runIf(BROWSER)('weekly summary PDF (real browser)', () => {
  afterAll(browserPool.closeSharedChromium);

  it('状況表の直前に切削・研削の順で各2図を置き、区画内に名前を描く', async () => {
    const data = makePageData(NORMAL);
    for (const machine of data.coverage.machines) {
      machine.cols[0]!.pg = 'A';
      machine.cols[1]!.nm = 'ＷＷＷＷＷＷＷＷ 長い部品の名前';
    }
    const browser = await browserPool.getSharedChromium();
    const pdf = await renderWeeklySummaryPdf(browser, data);
    const page = await browser.newPage();
    try {
      await page.setContent(buildWeeklySummaryHtml(data));
      const result = await page.evaluate(`(() => {
        const maps = [...document.querySelectorAll('section.covmap')];
        return {
          pages: document.querySelectorAll('section.page').length,
          order: maps.map(s => s.querySelector('.sub').textContent.split(' ')[0]),
          next: maps.map(s => s.nextElementSibling.querySelector('h1').textContent),
          diagrams: maps.flatMap(s => [...s.querySelectorAll('svg')].map(svg => {
            const cells = [...svg.querySelectorAll('rect:not(.frame)')];
            return cells.length;
          })),
          outlines: maps.every(s => [...s.querySelectorAll('.area')].every(g =>
            g.querySelectorAll('.outline > text').length === 16 * (g.firstElementChild.children.length - 1)
            && new Set([...g.querySelectorAll('.outline > text')].map(t => t.getAttribute('transform'))).size === 16
            && [...g.querySelectorAll('text')].every(t => getComputedStyle(t).stroke === 'none'))),
          // 縁取りの写しは名前の枠の外へ少し出てよい(前の stroke の縁と同じ)ので、外してから測る
          fits: maps.every(s => s.querySelector('.area') && [...s.querySelectorAll('.area')].every(g => {
            g.querySelector('.outline').remove();
            return g.getBBox().width <= +g.dataset.width + 0.1 && g.getBBox().height <= +g.dataset.height + 0.1;
          })),
        };
      })()`);
      expect(result).toEqual({
        pages: pageCount(pdf), order: ['切削', '研削'], next: ['機種別自主検査マップ', '機種別自主検査状況'],
        diagrams: [15, 15, 66, 66], outlines: true, fits: true,
      });
    } finally {
      await page.close();
    }
  }, 120_000);

  it('件数の少ない区画があっても、大きい区画のマスは潰れない', async () => {
    const data = makePageData(NORMAL);
    data.coverage.machines = [{
      m: 'A-1',
      cols: [{ nm: '大', h: '', pg: 'A', dr: true }, { nm: '小', h: '', pg: 'B', dr: true }],
      rows: Array.from({ length: 300 }, (_, i) => ({ s: String(i), cells: ['todo', i === 0 ? 'done' : 'none'] })),
    }];
    const browser = await browserPool.getSharedChromium();
    const page = await browser.newPage();
    try {
      await page.setContent(buildWeeklySummaryHtml(assembleWeeklySummaryPageData(data as never)));
      const widths = await page.evaluate(`(() => {
        const svg = document.querySelector('section.covmap svg');
        return [...svg.querySelectorAll('rect:not(.frame)')].map(c => +c.getAttribute('width'));
      })()`) as number[];
      expect(widths).toHaveLength(301);
      expect(Math.max(...widths)).toBeGreaterThan(15);
    } finally {
      await page.close();
    }
  }, 120_000);

  it('1つの図の中では、マスの大きさが同じで、全部のマスが共通のマス目に乗る', async () => {
    const data = makePageData(NORMAL);
    data.coverage.machines = Array.from({ length: 5 }, (_, m) => ({
      m: `M${m}-1`,
      cols: Array.from({ length: 4 + m * 3 }, (_, c) => ({ nm: `部品${c}`, h: `H${c}`, pg: `R${m}${c % 3}`, dr: true })),
      rows: Array.from({ length: 6 + m * 4 }, (_, r) => ({ s: String(r), cells: Array.from({ length: 4 + m * 3 }, (_, c) => ['done', 'missm', 'nd', 'todo', 'none'][(r + c * m) % 5]!) })),
    }));
    const browser = await browserPool.getSharedChromium();
    const page = await browser.newPage();
    try {
      await page.setContent(buildWeeklySummaryHtml(assembleWeeklySummaryPageData(data as never)));
      const grids = await page.evaluate(`[...document.querySelectorAll('section.covmap svg')].map(svg => {
        const cells = [...svg.querySelectorAll('rect:not(.frame)')].map(c => ['x', 'y', 'width'].map(k => +c.getAttribute(k)));
        const xs = [...new Set(cells.map(c => c[0]))].sort((a, b) => a - b), ys = [...new Set(cells.map(c => c[1]))].sort((a, b) => a - b);
        const step = Math.min(...xs.slice(1).map((x, i) => x - xs[i])), span = xs.at(-1) - xs[0];
        const pitch = span / Math.round(span / step); // 座標は 0.1px に丸めてあるので、端から端の幅で刻みを求める
        const onGrid = v => v.length < 2 || !isFinite(pitch) || v.every(x => Math.abs(x - v[0] - Math.round((x - v[0]) / pitch) * pitch) < 0.2);
        return { cells: cells.length, sizes: new Set(cells.map(c => c[2])).size, grid: onGrid(xs) && onGrid(ys) };
      })`) as { cells: number; sizes: number; grid: boolean }[];
      expect(grids.length).toBeGreaterThan(0);
      for (const grid of grids) expect(grid).toMatchObject({ sizes: 1, grid: true });
    } finally {
      await page.close();
    }
  }, 120_000);

  it('(a) 普通の件数: ページ数が一致し、PDF に動くものが無い', async () => {
    const { pdf, sections } = await renderReal(NORMAL);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pageCount(pdf)).toBe(sections);
    // 圧縮された中身を除いて調べる
    const text = pdf.toString('latin1').replace(/stream[\s\S]*?endstream/g, 'stream endstream');
    expect(text).not.toMatch(/\/JavaScript|\/JS\b|\/EmbeddedFile|\/AcroForm|\/URI/);
  }, 120_000);

  it('(b) 多い件数: 例外なく、全部の行が出て、ページ数が一致する', async () => {
    const { data, pdf, text, sections, counts } = await renderReal(LARGE);
    expect(pageCount(pdf)).toBe(sections);
    expect(data.layout.details.length).toBeGreaterThan(40);
    // 表の列を分けたときは、製番がその分だけ出る
    const first = data.layout.coverage.filter((c) => c.rows.start === 0).length;
    expect(first).toBeGreaterThan(1);
    for (let i = 0; i < 120; i++) expect(count(text, `SN0-${String(i).padStart(4, '0')}`)).toBe(first);
    expect(counts).toEqual({ detail: 40 * 60, numeric: 40 * 60, serial: 120 * first, cell: 120 * 100, abnormal: 60 * 2 });
    for (let i = 0; i < 130; i++) expect(count(text, `設備${String(i).padStart(4, '0')}`)).toBeGreaterThanOrEqual(i < 60 ? 2 : 1);
    for (let i = 0; i < 200; i++) expect(count(text, `治具${String(i).padStart(4, '0')}`)).toBe(1);
    for (let i = 0; i < 200; i++) expect(count(text, `計器${String(i).padStart(4, '0')}`)).toBe(1);
  }, 600_000);

  it('(c) 全部空でも1冊の PDF になる', async () => {
    const { pdf, sections } = await renderReal(EMPTY);
    expect(sections).toBeGreaterThan(0);
    expect(pageCount(pdf)).toBe(sections);
  }, 120_000);

  it('(d) script を閉じる文字列や記号が入っても、実行されず、そのまま出る', async () => {
    for (const hostile of ['</script><script>window._f=1</script>', '&<>"\'&amp;'.repeat(6), 'とても長い試験部品の名前'.repeat(4)]) {
      const { text, fired, pdf, sections } = await renderReal(NORMAL, hostile);
      expect(fired).toBe(false);
      expect(text.replace(/\s/g, '')).toContain(hostile.replace(/\s/g, ''));
      expect(pageCount(pdf)).toBe(sections);
    }
  }, 120_000);

  it('(e) Cpk を計算できない品目は、値を作らずにそう書く', async () => {
    const data = makePageData(NORMAL);
    const part = data.self.parts.find((x) => x.verdict === 'keep' || x.verdict === 'almost')!;
    Object.assign(part, { worstItem: null, worstCpk: null, checks: { ...part.checks, sample: 'ok', cpk: 'hold' } });
    const browser = await browserPool.getSharedChromium();
    const page = await browser.newPage();
    await page.setContent(buildWeeklySummaryHtml(data));
    const text = (await page.evaluate('document.body.innerText')) as string;
    await page.close();
    expect(count(text, 'Cpk を計算できない')).toBe(2);
    expect(text).not.toContain('null');
  }, 120_000);

  it('(f) 上限が10の倍数でも「以下」の数字が変わらず、長い測定箇所名や長い所見があっても重ならない', async () => {
    const data = makePageData({ ...NORMAL, itemsPerPart: 20 });
    for (const part of data.self.parts) for (const it of part.items) Object.assign(it, { label: `とても長い測定箇所の名前${it.label}`, drift: true, cpk: 0.4, off: 0.9, dp: 0 });
    Object.assign(data.self.parts[0]!.items[0]!, { oneSided: true, lo: 0, hi: 100 });
    const browser = await browserPool.getSharedChromium();
    await renderWeeklySummaryPdf(browser, data);
    const page = await browser.newPage();
    await page.setContent(buildWeeklySummaryHtml(data));
    const text = (await page.evaluate('document.body.innerText')) as string;
    const shrunk = await page.evaluate("document.querySelectorAll('.irow [style*=font-size]').length");
    await page.evaluate("document.querySelectorAll('.irow .il,.apx tbody td:first-child').forEach(e=>{e.style.fontSize='16pt';e.style.overflow='visible'})");
    const overlaps = await page.evaluate('weeklyOverlaps(document).length');
    await page.close();
    expect(text).toContain('100 以下');
    expect(shrunk).toBeGreaterThan(0);
    expect(overlaps).toBeGreaterThan(0);
  }, 120_000);

  it('(g) 測定箇所が20個あって統計が2行でも、行の下で文字が切れない', async () => {
    const data = makePageData({ ...NORMAL, itemsPerPart: 20 });
    const page = await (await browserPool.getSharedChromium()).newPage();
    await page.setContent(buildWeeklySummaryHtml(data));
    const clipped = await page.evaluate('weeklyClipped(document).length');
    await page.evaluate("document.querySelectorAll('.irow .is').forEach(e=>{e.style.fontSize='9pt'})");
    const broken = await page.evaluate('weeklyClipped(document).length');
    await page.close();
    expect(clipped).toBe(0);
    expect(broken).toBeGreaterThan(0);
  }, 120_000);
  it('(h) 目次が伸びて表紙の下にかかる件数でも、どのページも下の余白に入り込まない', async () => {
    const context = await (await browserPool.getSharedChromium()).newContext({ viewport: { width: 900, height: 1200 }, serviceWorkers: 'block' });
    try {
      const intruded: string[] = [];
      // 書体でフッターの高さが変わる。行の高さを詰め、フッターが下に寄った場合も見る。部品名が長いと機種別の縦書きが縮む。
      const cases = [18, 20, 22, 24, 26, 28, 30, 34].flatMap((parts) => [
        { parts, css: '', name: undefined },
        { parts, css: '.foot{line-height:1}', name: '長い部品名'.repeat(5) },
      ]);
      for (const { parts, css, name } of cases) {
        const page = await context.newPage();
        await page.route('**/*', (r) => r.abort());
        const html = buildWeeklySummaryHtml(makePageData({ ...NORMAL, parts, itemsPerPart: 1, points: 3, serials: 30 }, { name }));
        await page.setContent(html.replace('</style>', `${css}</style>`), { waitUntil: 'load' });
        const pages = (await page.evaluate(`[...document.querySelectorAll('section.page')].flatMap((s, i) => {
          const limit = s.getBoundingClientRect().bottom - parseFloat(getComputedStyle(s).paddingBottom);
          return [...s.children].some((c) => !c.classList.contains('foot') && c.getBoundingClientRect().bottom > limit + 0.5) ? [i + 1] : [];
        })`)) as number[];
        if (pages.length) intruded.push(`${parts}件${css ? '(フッター下寄せ)' : ''}: ${pages.join(',')}ページ目`);
        await page.close();
      }
      expect(intruded).toEqual([]);
    } finally {
      await context.close();
    }
  }, 120_000);
  it('在庫の持出は通常1ページ、多いときは見出しと全行を残して改ページする', async () => {
    const browser = await browserPool.getSharedChromium();
    const models = ['AVGT120408PDFR-AM / KS05F', 'SOMT140520ER−GM　PR１５２５', '32A/50P 21 60G 8VNT'];
    for (const count of [6, 180, models.length]) {
      const long = count === models.length;
      // pages.js は最上位で const を宣言するので、件数ごとに新しいページで組む。
      const page = await browser.newPage();
      try {
        const items = Array.from({ length: count }, (_, i) => ({
          id: String(i), name: long ? '超硬ソリッドエンドミル仕上げ加工用ロングタイプ' + i : '工具' + i,
          model: long ? models[i]! : '型式' + i,
          compartments: [{
            labelNumber: i, stockQuantity: 0, reorderPoint: 1,
            drawer: { shelf: { area: '加工 北' } },
          }],
        }));
        const send = long ? '2026-12-07' : '2026-12-02';
        const inventory = aggregateInventoryUsage(items, [], inventoryPeriod(send).end);
        const data = { ...makePageData(EMPTY), inventory, labels: buildLabels(send, [], 90) };
        await renderWeeklySummaryPdf(browser, data);
        await page.setContent(buildWeeklySummaryHtml(data));
        const result = await page.evaluate(`(() => {
          const sections = [...document.querySelectorAll('section.inventory')];
          return {
            legend: sections[0].querySelector('.ilg')?.innerText,
            heading: sections[0].querySelector('.kp span')?.innerText,
            previous: sections[0].querySelector('.kp small')?.innerText,
            pages: sections.length,
            links: document.querySelectorAll('.toc a[href="#' + sections[0].id + '"]').length,
            next: sections.at(-1).nextElementSibling.querySelector('h1').textContent,
            rows: document.querySelectorAll('.inv tbody tr').length,
            idle: document.querySelectorAll('.idle div').length,
            headed: sections.every(s => s.querySelector('.ch') && s.querySelector('.fper')),
          };
        })()`) as Record<string, unknown>;
        expect(result).toMatchObject({ links: 1, next: '機器台帳', rows: count, idle: count, headed: true });
        expect(result.legend).toContain(long ? '先週' : '今週');
        expect(result.legend).toContain('在庫が発注点以下');
        expect(result.heading).toBe(long ? '先週の持出' : '今週の持出');
        expect(result.previous).toBe(long ? '先々週 0' : '前週 0');
        if (long) {
          const layout = await page.evaluate(`(() => {
            const cells = [...document.querySelectorAll('.inv .nm, .inv .md, .idle div span')];
            const clipped = cells.filter(cell => {
              const style = getComputedStyle(cell);
              const box = cell.getBoundingClientRect();
              const range = document.createRange();
              range.selectNodeContents(cell);
              const rects = [...range.getClientRects()];
              return cell.classList.contains('n1') || style.textOverflow === 'ellipsis' ||
                cell.scrollWidth > cell.clientWidth + 1 || cell.scrollHeight > cell.clientHeight + 1 ||
                (cell.matches('.md') && rects.length > 2) ||
                rects.some(r => r.left < box.left - 1 || r.right > box.right + 1 ||
                  r.top < box.top - 1 || r.bottom > box.bottom + 1);
            });
            return { text: cells.map(e => e.textContent), clipped: clipped.map(e => e.textContent) };
          })()`) as { text: string[]; clipped: string[] };
          expect(layout.clipped).toEqual([]);
          expect(layout.text.sort()).toEqual(items.flatMap(i => [i.name, i.model, i.name + ' ' + i.model]).sort());
        }
        if (count <= 6) expect(result.pages).toBe(1);
        else expect(result.pages).toBeGreaterThan(1);
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  it('(i) 端末が多くて機器台帳が1ページに入らなくても、縮めずに次のページへ続ける', async () => {
    const row = (group: string, i: number) => ({ group, name: `raspberrypi4-kiosk-${i}`, body: 'Raspberry Pi 4 Model B Rev 1.5', cpu: 'Cortex-A72', memory: '4GB', storage: 'SDSQXAV-128G', storageType: 'microSD', capacity: '128GB' });
    const clients = [row('サーバー', 0), ...Array.from({ length: 60 }, (_, i) => row('キオスク', i)), ...Array.from({ length: 12 }, (_, i) => row('サイネージ', i))];
    const network = Array.from({ length: 20 }, () => ({ role: '中継機', maker: 'BUFFALO', model: 'WSR-2533DHPL', spec: 'Wi-Fi 5' }));
    const data = { ...makePageData(EMPTY), ledger: { clients, network } };
    const pdf = await renderWeeklySummaryPdf(await browserPool.getSharedChromium(), data);
    const page = await (await browserPool.getSharedChromium()).newPage();
    try {
      await page.setContent(buildWeeklySummaryHtml(data));
      // 続きのページも、最初の行の上に分類の見出し(キオスク などの行か「ネットワーク機器」)がある
      const ledger = (await page.evaluate(`(() => { const t = [...document.querySelectorAll('.ledger')]; return { pages: t.length, rows: t.reduce((a, e) => a + e.querySelectorAll('tbody tr:not(.g)').length, 0), zoom: t.some((e) => e.style.zoom), headed: t.every((e) => { const f = e.querySelector('tbody tr, .ch'); return f.matches('tr.g, .ch'); }) }; })()`)) as Record<string, unknown>;
      expect(pageCount(pdf)).toBeGreaterThan(2);
      expect(ledger).toEqual({ pages: expect.any(Number), rows: clients.length + network.length, zoom: false, headed: true });
      expect(ledger.pages).toBeGreaterThan(2);
    } finally {
      await page.close();
    }
  }, 120_000);
  it('(j) 「検査図面登録前に加工」の斜線があっても、PDF にページ全体の画像が入らない', async () => {
    const { pdf } = await renderReal(NORMAL);
    const page = await (await browserPool.getSharedChromium()).newPage();
    try {
      await page.setContent(buildWeeklySummaryHtml(makePageData(NORMAL)));
      const marks = (await page.evaluate(`[...document.querySelectorAll('section .q-before')].map((e) => e.querySelectorAll('svg path').length)`)) as number[];
      expect(marks.length).toBeGreaterThan(0);
      expect(marks.every((n) => n === 1)).toBe(true);
    } finally {
      await page.close();
    }
    expect(pdf.toString('latin1')).not.toMatch(/\/Subtype\s*\/Image/);
  }, 120_000);
  it('(k) 「記録なし」の線は、マスごとの塗り模様にならない', async () => {
    const { pdf } = await renderReal(NORMAL);
    const page = await (await browserPool.getSharedChromium()).newPage();
    try {
      await page.setContent(buildWeeklySummaryHtml(makePageData(NORMAL)));
      // 凡例と表のマスの両方で、線がマスの中央に幅60%・太さ1px・#9aa1a9 で出る
      const lines = (await page.evaluate(`['.lg .q-none', 'td.c .q-none'].map((sel) => {
        const e = document.querySelector('section ' + sel);
        if (!e) return null;
        const s = getComputedStyle(e, '::before');
        return { content: s.content, ratio: parseFloat(s.width) / e.clientWidth, height: s.height, color: s.backgroundColor, align: getComputedStyle(e).alignItems };
      })`)) as Array<{ content: string; ratio: number; height: string; color: string; align: string } | null>;
      for (const line of lines) {
        expect(line).toMatchObject({ content: '""', height: '1px', color: 'rgb(154, 161, 169)', align: 'center' });
        expect(line!.ratio).toBeCloseTo(0.6, 2);
      }
    } finally {
      await page.close();
    }
    expect(pdf.toString('latin1')).not.toMatch(/\/PatternType/);
  }, 120_000);
});
