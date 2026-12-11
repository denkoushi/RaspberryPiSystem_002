import JSZip from 'jszip';

import { jstDate } from '../../lib/jst-date.js';
import { prisma } from '../../lib/prisma.js';
import { WEEKLY_SUMMARY_ATTACHMENT_LIMIT } from '../reports/weekly-summary/weekly-summary.config.js';
import {
  getProcedureManualPrintPages, procedureManualPdfRenderer, renderProcedureManualPdf,
  type ProcedureManualPdfRenderer,
} from './procedure-manual-pdf.js';
import { loadWeeklyProcedureManualAttributes } from './procedure-manual-weekly-attributes.js';
import { buildWeeklyProcedureManualPages } from './procedure-manual-weekly-json.js';
import { resolvePublished } from './procedure-manual.service.js';

type WeeklyInput = {
  period: { start: Date; end: Date };
  enabledRevisionRootIds: ReadonlySet<string>;
  asOf: string;
};

type WeeklyDocument = {
  name: string;
  revisionNumber: number;
  kind: '新規' | '改訂';
  documentId: string;
  revisionRootId: string;
};

type SelectionDb = Pick<typeof prisma, 'assemblyProcedureDocument' | 'assemblyProcedureDocumentRevision'>;
type WeeklyDb = SelectionDb & Pick<typeof prisma, 'procedureManualAssignment' | '$queryRaw'>;

export async function selectWeeklyProcedureManuals(
  { period: { start, end }, enabledRevisionRootIds }: WeeklyInput,
  db: SelectionDb = prisma,
) {
  if (enabledRevisionRootIds.size === 0) return [];
  const roots = [...enabledRevisionRootIds];
  const candidates = await db.assemblyProcedureDocument.findMany({
    where: {
      status: 'PUBLISHED', isActive: true, publishedAt: { gte: start, lt: end },
      procedureManualApprovals: { some: {} },
      OR: [
        { revisionMetadata: { is: { revisionRootId: { in: roots } } } },
        { revisionMetadata: { is: null }, id: { in: roots } },
      ],
    },
    select: { id: true, revisionMetadata: { select: { revisionRootId: true } } },
  });
  const candidatesByRoot = new Map<string, Set<string>>();
  for (const candidate of candidates) {
    const rootId = candidate.revisionMetadata?.revisionRootId ?? candidate.id;
    const ids = candidatesByRoot.get(rootId) ?? new Set<string>();
    ids.add(candidate.id);
    candidatesByRoot.set(rootId, ids);
  }

  const selected = [];
  for (const [revisionRootId, ids] of candidatesByRoot) {
    const document = await resolvePublished(revisionRootId, db);
    if (!document || !ids.has(document.id) || !document.procedureManualApprovals.length) continue;
    const { publishedAt } = document;
    if (!publishedAt || publishedAt < start || publishedAt >= end) continue;
    const revisionNumber = document.revisionMetadata?.revisionNumber ?? 1;
    const metadata: WeeklyDocument = {
      name: document.name, documentId: document.id, revisionRootId, revisionNumber,
      kind: revisionNumber === 1 ? '新規' : '改訂',
    };
    selected.push({ document, metadata, publishedAt });
  }
  return selected.sort((a, b) =>
    a.metadata.name.localeCompare(b.metadata.name, 'ja')
    || a.metadata.documentId.localeCompare(b.metadata.documentId)
  );
}

type ZipAttachment = { filename: string; buffer: Buffer; documents: WeeklyDocument[] };
type SkippedDocument = WeeklyDocument & { reason: string };

function reserveFolderName({ name, revisionNumber }: WeeklyDocument, used: Set<string>) {
  const safeName = name.replace(/\p{Cc}/gu, '').replace(/[<>:"/\\|?*]/g, '_').trim() || '要領書';
  const revision = `_第${revisionNumber}版`;
  let folder = safeName + revision;
  let suffix = 2;
  const key = () => folder.normalize('NFKC').toLowerCase();
  while (used.has(key())) folder = `${safeName}_${suffix++}${revision}`;
  used.add(key());
  return folder;
}

export class ProcedureManualWeeklyZipService {
  constructor(
    private readonly renderer: ProcedureManualPdfRenderer = procedureManualPdfRenderer,
    private readonly db: WeeklyDb = prisma,
  ) {}

  async build(input: WeeklyInput, signal?: AbortSignal): Promise<{ zips: ZipAttachment[]; skipped: SkippedDocument[] }> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.asOf)) throw new Error('asOf は YYYY-MM-DD 形式で指定してください');
    const [year, month, day] = input.asOf.split('-').map(Number);
    const basename = `週次サマリー_要領書_${input.asOf}`;
    const asOfNotice = `${year}年${month}月${day}日 時点。最新版はキオスクで確認してください。`;
    const parts: Omit<ZipAttachment, 'filename'>[] = [];
    const skipped: SkippedDocument[] = [];
    const usedFolders = new Set<string>();
    let zip = new JSZip();
    let accepted: Omit<ZipAttachment, 'filename'> | undefined;

    for (const { document, metadata, publishedAt } of await selectWeeklyProcedureManuals(input, this.db)) {
      signal?.throwIfAborted();
      let pdf: Buffer;
      let contents: Awaited<ReturnType<typeof buildWeeklyProcedureManualPages>>;
      try {
        const pages = await getProcedureManualPrintPages(document);
        const attributes = await loadWeeklyProcedureManualAttributes(metadata.revisionRootId, this.db);
        pdf = await renderProcedureManualPdf(pages.map((page, index) => ({
          ...page,
          title: metadata.name,
          revisionLabel: `第${metadata.revisionNumber}版`,
          pageLabel: `${index + 1} / ${pages.length}`,
          informationLabel: '', outputLabel: '',
          frame: { attributes, asOfNotice },
        })), this.renderer, { wait: true, signal });
        contents = await buildWeeklyProcedureManualPages(pages);
      } catch (error) {
        signal?.throwIfAborted();
        skipped.push({ ...metadata, reason: error instanceof Error ? error.message : '要領書の ZIP 用データを作成できませんでした' });
        continue;
      }

      // A PDF or photos over the limit alone cannot fit when stored without recompression.
      if (pdf.length + [...contents.photos.values()].reduce((bytes, photo) => bytes + photo.length, 0) > WEEKLY_SUMMARY_ATTACHMENT_LIMIT) {
        skipped.push({ ...metadata, reason: '1冊の ZIP が添付上限の 14 MB を超えています' });
        continue;
      }

      const folder = `${basename}/${reserveFolderName(metadata, usedFolders)}`;
      const addBook = (archive: JSZip) => {
        const book = archive.folder(folder)!;
        book.file('要領書.pdf', pdf);
        book.file('要領書.json', JSON.stringify({
          文書名: metadata.name, 版: metadata.revisionNumber, 区分: metadata.kind,
          公開日: jstDate(publishedAt), ページ: contents.pageJson,
        }, null, 2), { compression: 'DEFLATE' });
        const photos = book.folder('photos')!;
        for (const [filename, buffer] of contents.photos) photos.file(filename.slice('photos/'.length), buffer);
        return archive.generateAsync({ type: 'nodebuffer' });
      };

      let buffer = await addBook(zip);
      if (buffer.length <= WEEKLY_SUMMARY_ATTACHMENT_LIMIT) {
        accepted = { buffer, documents: [...(accepted?.documents ?? []), metadata] };
        continue;
      }

      if (accepted) {
        // Check the single-book archive before closing the previous one.
        const next = new JSZip();
        buffer = await addBook(next);
        if (buffer.length <= WEEKLY_SUMMARY_ATTACHMENT_LIMIT) {
          parts.push(accepted);
          zip = next;
          accepted = { buffer, documents: [metadata] };
          continue;
        }
      }
      zip.remove(folder);
      skipped.push({ ...metadata, reason: '1冊の ZIP が添付上限の 14 MB を超えています' });
    }

    if (accepted) parts.push(accepted);
    return {
      zips: parts.map((part, index) => ({
        ...part,
        filename: `${basename}${parts.length > 1 ? `_${index + 1}` : ''}.zip`,
      })),
      skipped,
    };
  }
}
