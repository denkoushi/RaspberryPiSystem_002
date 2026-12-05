import { isStocktakeComplete, STOCKTAKE_PHOTO_SLOTS, type StocktakeMailScope, type StocktakeTargetDto } from '@raspi-system/slip-match-core';
import sharp from 'sharp';

import { env } from '../../config/env.js';
import { ApiError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { procedureManualGmailSender } from '../assembly/procedure-manual-gmail-send.js';
import { isProcedureManualMailLocalPart } from '../assembly/procedure-manual-mail-address.js';
import { PlaywrightHtmlToPdfAdapter } from '../kiosk-documents/adapters/playwright-html-to-pdf.adapter.js';
import { normalizeMachineNameForSignage } from '../signage/kiosk-progress-overview/progress-overview-signage-format.js';

import { listStocktakeTargets } from './stocktake-targets.js';

const columns = ['品名', '製番', '品番', '機種名', '個数', '棚', '移動票 / 現品票', '写真'];
const tokyoTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});
const maxPdfBytes = 14_000_000;
const maxThumbnailBytes = 18_000_000;
const pdfTooLarge = '件数が多すぎて送れません。未完了だけで送ってください';
const renderTimeoutMs = 75_000;
const escapeHtml = (value: string | number | null) => String(value ?? '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#39;');

async function buildStocktakePdfHtml(targets: StocktakeTargetDto[], dateTime: string) {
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
          .autoOrient().resize(180, 240, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 75 }).toBuffer();
      } catch {
        continue;
      }
      thumbnailBytes += image.length;
      if (thumbnailBytes > maxThumbnailBytes) throw new ApiError(413, pdfTooLarge);
      thumbnails.set(photo.targetId + ':' + photo.slot, image.toString('base64'));
    }
    for (const target of batch) {
      const fields = [target.partName, target.fseiban, target.fhincd, normalizeMachineNameForSignage(target.machineName), target.quantity, target.shelfName];
      const slips = [target.transferOrderBarcodeRaw, target.actualSlipRaw].filter(Boolean).map(escapeHtml).join(' / ');
      const slipCell = target.slipMatch === false ? '<td class="mismatch">' : '<td>';
      const images = STOCKTAKE_PHOTO_SLOTS.map(slot => {
        const image = thumbnails.get(target.id + ':' + slot);
        return image ? '<img alt="写真' + slot + '" src="data:image/jpeg;base64,' + image + '">' : '<span></span>';
      }).join('');
      rows.push('<tr>' + fields.map(field => '<td>' + escapeHtml(field) + '</td>').join('')
        + slipCell + slips + '</td><td><div class="photos">' + images + '</div></td></tr>');
    }
  }

  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><style>
body { font: 10px "Noto Sans CJK JP", "Hiragino Sans", sans-serif; color: #111; }
h1 { font-size: 15px; }
table { width: 100%; table-layout: fixed; border-collapse: collapse; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
td, th { text-align: left; border: 1px solid #999; padding: 3px 4px; overflow-wrap: anywhere; }
.mismatch { color: #b91c1c; }
.photos { display: flex; gap: 2px; }
.photos > * { box-sizing: border-box; width: 30px; height: 40px; object-fit: contain; }
.photos span { border: 1px dashed #aaa; }
</style></head><body>
<h1>棚卸し 対象部品 ${targets.length}件\u3000${dateTime} JST</h1>
<table><colgroup><col><col style="width:10%"><col style="width:12%"><col style="width:10%">
<col style="width:6%"><col style="width:12%"><col style="width:20%"><col style="width:106px"></colgroup>
<thead><tr>${columns.map(column => '<th>' + column + '</th>').join('')}</tr></thead>
<tbody>${rows.join('')}</tbody></table></body></html>`;
}

let sending = false;
let rendering = false;

async function renderStocktakePdf(html: string) {
  const timeoutError = new ApiError(504, 'PDF の作成が時間切れになりました');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeoutError), renderTimeoutMs);
  });
  try {
    rendering = true;
    const render = new PlaywrightHtmlToPdfAdapter().convert(html).finally(() => { rendering = false; });
    return await Promise.race([render, timeout]);
  } catch (error) {
    if (error === timeoutError || (error instanceof Error && error.name === 'TimeoutError')) throw timeoutError;
    logger.error({ err: error }, 'Failed to render a stocktake PDF');
    throw new ApiError(503, '棚卸しの PDF を作成できませんでした');
  } finally {
    clearTimeout(timer);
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
    await procedureManualGmailSender.assertAvailable();
    const dateTime = tokyoTime.format(new Date());
    const targets = await listStocktakeTargets();
    const selected = scope === 'todo' ? targets.filter(target => !isStocktakeComplete(target)) : targets;
    const html = await buildStocktakePdfHtml(selected, dateTime);
    const pdf = await renderStocktakePdf(html);
    if (pdf.length > maxPdfBytes) throw new ApiError(413, pdfTooLarge);
    const to = localPart + '@' + domain;
    const { id } = await procedureManualGmailSender.send({
      to,
      subject: '棚卸し 対象部品 ' + selected.length + '件',
      filename: '棚卸し-' + dateTime.slice(0, 10) + '.pdf',
      text: '棚卸しの対象部品一覧を添付しました。',
      pdf
    }, async () => {});
    logger.info({ clientDeviceId, to, count: selected.length, scope }, 'Sent a stocktake PDF');
    return { messageId: id };
  } finally {
    sending = false;
  }
}
