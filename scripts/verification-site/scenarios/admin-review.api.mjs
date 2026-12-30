// A4 の準備(API の箱の中で標準入力から流れる)。製品のコードで週次サマリーの PDF を作り、台本が読む形にして /tmp/prepare/ に置く。メールは送らない。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const ids = process.argv.slice(2).filter((a) => /^[A-Z]\d+[a-z]?$/.test(a));
if (ids.length && !ids.includes('A4')) process.exit(0);

const DIR = '/tmp/prepare';
const BASE = '/app/apps/api/dist/services';
const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
/** PDF を書き出し、ページごとの文字・画像の一覧・画像化も残す */
function dump(name, pdf) {
  const file = `${DIR}/${name}.pdf`;
  fs.writeFileSync(file, pdf);
  const text = run('pdftotext', ['-layout', file, '-']);
  const images = run('pdfimages', ['-list', file]);
  const info = run('pdfinfo', [file]);
  fs.writeFileSync(`${DIR}/${name}.txt`, text);
  fs.writeFileSync(`${DIR}/${name}-images.txt`, images);
  run('pdftoppm', ['-r', '60', '-png', file, `${DIR}/${name}-page`]);
  return {
    bytes: pdf.length,
    pageCount: Number(info.match(/^Pages:\s+(\d+)/m)[1]),
    pageSize: info.match(/^Page size:\s+([\d.]+) x ([\d.]+)/m).slice(1).map(Number), // pt
    pages: text.split('\f').filter((t) => t.trim()),
    // 列: page num type width height color comp bpc enc interp object ID x-ppi y-ppi size ratio
    images: images.split('\n').slice(2).filter((l) => l.trim()).map((l) => l.trim().split(/\s+/))
      .map((c) => ({ page: Number(c[0]), width: Number(c[3]), height: Number(c[4]), xppi: Number(c[12]), yppi: Number(c[13]) })),
  };
}

let result;
try {
  const { prepareWeeklySummaryBatch } = await import(`${BASE}/reports/weekly-summary/weekly-summary-mail.js`);
  const { loadWeeklySummaryPageData } = await import(`${BASE}/reports/weekly-summary/weekly-summary-report.service.js`);
  const { buildWeeklySummaryHtml, renderWeeklySummaryPdf } = await import(`${BASE}/reports/weekly-summary/weekly-summary-pdf.js`);
  const { getSharedChromium } = await import(`${BASE}/signage/loan-grid/playwright/playwright-browser-pool.js`);
  const jst = new Date(Date.now() + 9 * 3_600_000);
  const monday = new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate() - ((jst.getUTCDay() + 6) % 7)));
  const periodEnd = new Date(+monday - 86_400_000); // 今週の月曜の前日
  const { mails, tooLarge, skipped } = await prepareWeeklySummaryBatch('default', periodEnd, ['x@example.com']);
  const pdf = mails[0]?.attachments?.find((a) => a.contentType === 'application/pdf')?.content;
  if (!pdf || tooLarge || skipped.length) throw new Error(`添付の PDF が作れていない(tooLarge=${tooLarge} skipped=${skipped.length})`);
  const pageData = await loadWeeklySummaryPageData(monday.toISOString().slice(0, 10));
  const { clients, network } = pageData.ledger;
  result = { weekly: { ...dump('weekly', pdf), clients: clients.map((c) => c.name), network } };
  // 同じデータを、#3754 で直す前の斜線(グラデーション)で描いた物。大きさを比べるため
  const swap = (html, from, to) => { if (html.split(from).length !== 2) throw new Error('斜線の描き方が変わっていて、直す前の形を作れない'); return html.replace(from, () => to); };
  const oldHtml = swap(swap(buildWeeklySummaryHtml(pageData), '.q-before{background:#fff;', '.q-before{background:repeating-linear-gradient(135deg,#aeb6be 0 1px,#fff 1px 4px);'),
    "of root.querySelectorAll('.q-before')", 'of []');
  const page = await (await getSharedChromium()).newPage({ viewport: { width: 900, height: 1200 } });
  await page.setContent(oldHtml, { waitUntil: 'load' });
  await page.evaluate('document.fonts.ready.then(() => true)');
  result.before = dump('weekly-before', await page.pdf({ format: 'A4', printBackground: true, margin: { top: '0', right: '0', bottom: '0', left: '0' }, tagged: false, outline: false }));
  await page.close();
  // 続きのページが必ず出るように、台帳の端末を約80台にした2本目
  if (!clients.length) throw new Error('機器台帳の端末が0台で、2本目を作れない');
  const many = structuredClone(pageData);
  many.ledger.clients = Array.from({ length: 80 }, (_, i) => ({ ...clients[i % clients.length], name: `検証端末${String(i + 1).padStart(3, '0')}` }))
    .sort((a, b) => a.group.localeCompare(b.group));
  result.many = { ...dump('weekly-many', await renderWeeklySummaryPdf(await getSharedChromium(), many)), clients: many.ledger.clients.map((c) => c.name), network };
} catch (e) {
  result = { error: String(e?.stack ?? e).slice(0, 2000) }; // A1〜A3 は流したいので、ここでは落とさず A4 で不合格にする
}
fs.writeFileSync(`${DIR}/weekly.json`, JSON.stringify(result));
process.exit(0);
