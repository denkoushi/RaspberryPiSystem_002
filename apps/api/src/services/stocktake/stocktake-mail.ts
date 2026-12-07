import { isStocktakeComplete, stocktakeHasPart, STOCKTAKE_PHOTO_SLOTS, STOCKTAKE_TARGETS_PER_MAIL, type StocktakeMailScope, type StocktakeTargetDto } from '@raspi-system/slip-match-core';
import sharp from 'sharp';

import { env } from '../../config/env.js';
import { ApiError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { withTimeout } from '../../lib/with-timeout.js';
import { procedureManualGmailSender } from '../assembly/procedure-manual-gmail-send.js';
import { isProcedureManualMailLocalPart } from '../assembly/procedure-manual-mail-address.js';
import { formatProcedureManualMailTime } from '../assembly/procedure-manual-mail.service.js';
import { PlaywrightHtmlToPdfAdapter } from '../kiosk-documents/adapters/playwright-html-to-pdf.adapter.js';
import { normalizeMachineNameForSignage } from '../signage/kiosk-progress-overview/progress-overview-signage-format.js';
import { escapeHtml } from '../signage/loan-grid/html/html-escape.js';

import { listStocktakeTargets } from './stocktake-targets.js';

const maxPdfBytes = 14_000_000;
const maxThumbnailBytes = 18_000_000;
const pdfTooLarge = '件数が多すぎて送れません。入力中だけで送ってください';
const renderTimeoutMs = 75_000;
const escapeCell = (value: string | number | null) => escapeHtml(String(value ?? ''));

async function buildStocktakePdfHtml(targets: StocktakeTargetDto[], heading: string) {
  const rows: string[] = [];
  let thumbnailBytes = 0;
  for (let offset = 0; offset < targets.length; offset += 8) {
    const batch = targets.slice(offset, offset + 8);
    const photos = await prisma.stocktakeTargetPhoto.findMany({
      where: { targetId: { in: batch.map(target => target.id) } },
      select: { targetId: true, slot: true, bytes: true }
    });
    const thumbnails = new Map<string, string>();
    for (const photo of photos) {
      let image: Buffer;
      try {
        image = await sharp(photo.bytes, { limitInputPixels: 16_000_000 })
          .autoOrient().resize(640, 512, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 72 }).toBuffer();
      } catch {
        continue;
      }
      thumbnailBytes += image.length;
      if (thumbnailBytes > maxThumbnailBytes) throw new ApiError(413, pdfTooLarge);
      thumbnails.set(photo.targetId + ':' + photo.slot, image.toString('base64'));
    }
    for (const target of batch) {
      const name = stocktakeHasPart(target) ? target.partName ?? target.fhincd : '部品未定';
      const spans = [target.fseiban, target.fhincd, normalizeMachineNameForSignage(target.machineName)]
        .map(value => '<span>' + escapeCell(value || '—') + '</span>');
      const slips = [target.transferOrderBarcodeRaw, target.actualSlipRaw].filter(Boolean).map(escapeCell).join(' / ');
      if (slips) spans.push('<span class="' + (target.slipMatch === false ? 'mismatch' : '') + '">' + slips + '</span>');
      const images = STOCKTAKE_PHOTO_SLOTS.map(slot => {
        const image = thumbnails.get(target.id + ':' + slot);
        return image ? '<img alt="写真' + slot + '" src="data:image/jpeg;base64,' + image + '">' : '<span></span>';
      }).join('');
      rows.push('<section class="item"><div class="top"><div class="name">' + escapeCell(name) + '</div><div class="shelf">'
        + escapeCell(target.shelfName || '—') + '</div><div class="qty"><small>個数</small>' + escapeCell(target.countedQuantity)
        + '</div><div class="meta">' + spans.join('') + '</div></div><div class="photos">' + images + '</div></section>');
    }
  }

  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><style>
body { font: 10pt/1.3 "Noto Sans CJK JP", "Hiragino Sans", sans-serif; color: #111; margin: 0; }
h1 { font-size: 13pt; margin: 0 0 3mm; }
.item { break-inside: avoid; border-top: 0.4mm solid #111; padding: 2.5mm 0; display: grid; gap: 2mm; }
.item:last-child { border-bottom: 0.4mm solid #111; }
.top { display: grid; grid-template-columns: minmax(0, 1fr) auto 22mm; column-gap: 4mm; align-items: end; }
.name { font-size: 17pt; font-weight: 800; line-height: 1.25; overflow-wrap: anywhere; }
.shelf { font-size: 15pt; font-weight: 800; text-align: right; max-width: 70mm; overflow-wrap: anywhere; }
.qty { display: flex; align-items: baseline; justify-content: flex-end; gap: 1.5mm; font-size: 28pt; font-weight: 900; line-height: 1; font-variant-numeric: tabular-nums; }
.qty small { font-size: 9pt; font-weight: 400; color: #555; }
.meta { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 0 5mm; font-size: 13pt; font-weight: 700; }
.meta span { overflow-wrap: anywhere; }
.mismatch { color: #b91c1c; }
.photos { display: grid; grid-template-columns: repeat(3, 55mm); justify-content: space-between; gap: 2mm; }
.photos > * { box-sizing: border-box; width: 55mm; height: 44mm; object-fit: contain; background: #f2f2f2; }
.photos span { border: 0.3mm dashed #aaa; background: none; }
</style></head><body>
<h1>${heading}</h1>
${rows.join('')}</body></html>`;
}

let sending = false;
let rendering = false;

async function renderStocktakePdf(html: string) {
  const timeoutMessage = 'stocktake pdf render timeout';
  try {
    rendering = true;
    const render = new PlaywrightHtmlToPdfAdapter().convert(html).finally(() => { rendering = false; });
    return await withTimeout(render, renderTimeoutMs, timeoutMessage);
  } catch (error) {
    if (error instanceof Error && (error.message === timeoutMessage || error.name === 'TimeoutError')) {
      throw new ApiError(504, 'PDF の作成が時間切れになりました');
    }
    logger.error({ err: error }, 'Failed to render a stocktake PDF');
    throw new ApiError(503, '棚卸の PDF を作成できませんでした');
  }
}

export async function sendStocktakePdf(input: { localPart: string; scope: StocktakeMailScope }, clientDeviceId: string) {
  const { scope } = input;
  const localPart = input.localPart.trim();
  const domain = env.ASSEMBLY_PROCEDURE_MAIL_DOMAIN;
  if (!domain) throw new ApiError(503, 'メール送信は設定されていません');
  if (!isProcedureManualMailLocalPart(localPart)) {
    throw new ApiError(400, 'メールアドレスの @ より前を正しく入力してください');
  }
  if (sending || rendering) throw new ApiError(409, '送信中です');
  sending = true;
  try {
    const timingsMs: Record<string, number> = {};
    let mark = performance.now();
    const lap = (stage: string) => {
      const now = performance.now();
      timingsMs[stage] = Math.round(now - mark);
      mark = now;
    };
    await procedureManualGmailSender.assertAvailable();
    lap('gmailCheck');
    const dateTime = formatProcedureManualMailTime(new Date());
    const targets = await listStocktakeTargets();
    const selected = scope === 'todo' ? targets.filter(target => !isStocktakeComplete(target)) : targets;
    lap('targets');
    const to = localPart + '@' + domain;
    const parts = Math.max(1, Math.ceil(selected.length / STOCKTAKE_TARGETS_PER_MAIL));
    let lastId = '';
    for (let part = 1; part <= parts; part++) {
      const chunk = selected.slice((part - 1) * STOCKTAKE_TARGETS_PER_MAIL, part * STOCKTAKE_TARGETS_PER_MAIL);
      const label = '棚卸 部品 ' + selected.length + '件' + (parts > 1 ? ' (' + part + '/' + parts + ')' : '');
      const html = await buildStocktakePdfHtml(chunk, label + '\u3000' + dateTime + ' JST');
      lap('photos');
      const pdf = await renderStocktakePdf(html);
      lap('render');
      if (pdf.length > maxPdfBytes) throw new ApiError(413, pdfTooLarge);
      const { id } = await procedureManualGmailSender.send({
        to,
        subject: label,
        filename: '棚卸-' + dateTime.slice(0, 10) + (parts > 1 ? '-' + part : '') + '.pdf',
        text: '棚卸の部品一覧を添付しました。',
        pdf
      }, async () => {});
      lap('gmailSend');
      lastId = id;
      logger.info({ clientDeviceId, to, count: chunk.length, scope, part, parts, pdfBytes: pdf.length, timingsMs: { ...timingsMs } }, 'Sent a stocktake PDF');
      for (const stage of ['photos', 'render', 'gmailSend']) delete timingsMs[stage];
    }
    return { messageId: lastId };
  } finally {
    sending = false;
  }
}
