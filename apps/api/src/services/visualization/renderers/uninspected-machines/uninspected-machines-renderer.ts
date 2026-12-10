import sharp from 'sharp';
import type { Renderer } from '../renderer.interface.js';
import type { RenderConfig, RenderOutput, TableVisualizationData, VisualizationData } from '../../visualization.types.js';
import {
  dark, darkBackground, darkCard, darkDefs, darkFont, darkSplitPane, darkText, fitDarkTextSize,
} from '../../shared/signage-dark.js';
import { estimateTextWidth } from '../../shared/loan-inspection-card/instrument-name-text.js';

type UninspectedMetadata = {
  date?: string;
  totalRunningMachines?: number;
  inspectedRunningCount?: number;
  uninspectedCount?: number;
  error?: string;
};

function toNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

/** 機械名と番号は全角の英数記号を半角にして出す。 */
function toHalfWidth(value: string): string {
  return value.replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)).replace(/\u3000/g, ' ').trim();
}

function parseInspectionResult(value: string): { normal: number; abnormal: number; isUnused: boolean } {
  if (value === '未使用') {
    return { normal: 0, abnormal: 0, isUnused: true };
  }
  const normalMatch = value.match(/正常\s*(\d+)/);
  const abnormalMatch = value.match(/異常\s*(\d+)/);
  const normal = normalMatch ? Number(normalMatch[1]) : 0;
  const abnormal = abnormalMatch ? Number(abnormalMatch[1]) : 0;
  return { normal, abnormal, isUnused: false };
}

export class UninspectedMachinesRenderer implements Renderer {
  readonly type = 'uninspected_machines';

  async render(data: VisualizationData, config: RenderConfig): Promise<RenderOutput> {
    const { width, height } = config;
    const split = darkSplitPane in config;
    const rasterize = async (body: string): Promise<RenderOutput> => {
      const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg" font-family="${darkFont}">
        ${darkDefs()}${split ? '' : darkBackground()}${body}
      </svg>`;
      const image = sharp(Buffer.from(svg));
      return split
        ? { buffer: await image.png().toBuffer(), contentType: 'image/png' }
        : { buffer: await image.jpeg({ quality: 90 }).toBuffer(), contentType: 'image/jpeg' };
    };
    const message = (value: string) => rasterize(
      darkText(value, width / 2, height / 2, Math.max(24, width / 40), dark.ink, 600, 'middle')
    );
    if (data.kind !== 'table') return message('可視化データが不正です');

    const table = data as TableVisualizationData;
    const metadata = (table.metadata ?? {}) as UninspectedMetadata;
    if (metadata.error) return message(`加工機点検状況: ${metadata.error}`);
    if (table.columns.length === 0) return message('表示列がありません');

    const title = (config.title ?? '加工機点検状況')
      .replace(/[（(]\s*日時集約\s*[）)]/g, '')
      .replace(/日時集約/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const maxRows = Number.isFinite(config.maxRows)
      ? Math.max(1, Math.floor(Number(config.maxRows)))
      : table.rows.length;
    const [numberColumn, nameColumn, resultColumn] = table.columns;
    const rows = table.rows.slice(0, maxRows).filter((row) => String(row[numberColumn] ?? '') !== '40033');
    const scale = Math.min(width / (width < height * 1.3 ? 954 : 1920), height / (split ? 1032 : 1080));
    const padding = 24 * scale;
    const contentWidth = width - 2 * padding;

    // 見出し・日付・件数を1行にまとめ、カードに高さを回す。
    const headerY = 52 * scale;
    const date = metadata.date ?? '-';
    const uninspected = toNumber(metadata.uninspectedCount, table.rows.length);
    const kpis = [
      { label: '稼働中', value: toNumber(metadata.totalRunningMachines), accent: dark.ink },
      { label: '点検済み', value: toNumber(metadata.inspectedRunningCount), accent: dark.green },
      { label: '未点検', value: uninspected, accent: uninspected > 0 ? dark.red : dark.green },
    ];
    const kpiLabelSize = 22 * scale;
    const kpiValueSize = 36 * scale;
    let kpiX = width - padding;
    const kpiSvg = [...kpis].reverse().map(({ label, value, accent }) => {
      const valueWidth = estimateTextWidth(String(value), kpiValueSize) * 1.1;
      const labelWidth = estimateTextWidth(label, kpiLabelSize);
      const fragment = darkText(value, kpiX, headerY, kpiValueSize, accent, 700, 'end') +
        darkText(label, kpiX - valueWidth - 8 * scale, headerY, kpiLabelSize, dark.sub, 500, 'end');
      kpiX -= valueWidth + 8 * scale + labelWidth + 28 * scale;
      return fragment;
    }).join('');
    const dateSize = 20 * scale;
    const titleRoom = kpiX + 28 * scale - padding - estimateTextWidth(date, dateSize) - 36 * scale;
    const titleSize = fitDarkTextSize(title, titleRoom, 38 * scale);
    const titleWidth = estimateTextWidth(title, titleSize);

    const parsedRows = rows.map((row) => ({
      number: toHalfWidth(String(row[numberColumn] ?? '')),
      name: toHalfWidth(String(row[nameColumn] ?? '')),
      ...parseInspectionResult(String(row[resultColumn] ?? '')),
    }));
    const used = parsedRows.filter((row) => !row.isUnused);
    const unused = parsedRows.filter((row) => row.isUnused);

    // 点検記録のまだ無い機械(未使用)は、使用中の下に小さめのカードで6列に並べる。
    const cardsTop = headerY + 24 * scale;
    const numColumns = 4;
    const unusedColumns = 6;
    const usedRows = Math.ceil(used.length / numColumns);
    const unusedRows = Math.ceil(unused.length / unusedColumns);
    const cardGapX = 8 * scale;
    const cardGapY = 8 * scale;
    const sectionGap = used.length && unused.length ? 14 * scale : 0;
    const cardWidth = (contentWidth - cardGapX * (numColumns - 1)) / numColumns;
    const unusedWidth = (contentWidth - cardGapX * (unusedColumns - 1)) / unusedColumns;
    const unusedRatio = 0.72;
    const cardsHeight = Math.max(1, height - cardsTop - 12 * scale - sectionGap
      - cardGapY * Math.max(0, usedRows + unusedRows - 1));
    // 台数が少ない日にカードだけ縦に伸びないよう、高さに上限を置く。
    const unit = cardsHeight / Math.max(1, usedRows + unusedRatio * unusedRows);
    const cardHeight = Math.min(104 * scale, unit);
    const unusedHeight = Math.min(96 * scale, unit * unusedRatio);
    const innerPad = 10 * scale;
    const innerWidth = cardWidth - 2 * innerPad;
    const numberBase = Math.min(32 * scale, cardHeight * 0.41);
    const nameBase = Math.min(26 * scale, cardHeight * 0.32);
    const statusValueSize = Math.min(30 * scale, cardHeight * 0.38);
    const statusLabelSize = statusValueSize * 0.66;

    const cards = used.map(({ number, name, normal, abnormal }) => {
      // 状態は一番大事な1つだけ: 異常があれば異常の数、なければ正常の数、0件なら未点検。
      const status = abnormal > 0
        ? { label: '異常', value: String(abnormal), accent: dark.red, tint: 'red' as const }
        : normal > 0
          ? { label: '正常', value: String(normal), accent: dark.green, tint: 'green' as const }
          : { label: '未点検', value: '', accent: dark.red, tint: undefined };
      const statusWidth = status.value
        ? estimateTextWidth(status.label, statusLabelSize) + 5 * scale + estimateTextWidth(status.value, statusValueSize) * 1.1
        : estimateTextWidth(status.label, statusLabelSize * 1.15);
      const fitNumber = fitDarkTextSize(number, (innerWidth - statusWidth - 8 * scale) / 1.1, numberBase);
      return { number, name, status, fitNumber };
    });
    // 通常の長さの番号は全カードで同じ大きさにそろえ、長い番号だけ個別に縮める。
    const commonNumberSize = Math.min(numberBase, ...cards.filter((c) => c.number.length <= 6).map((c) => c.fitNumber));

    const cardsSvg = cards.map(({ number, name, status, fitNumber }, i) => {
      const x = padding + (i % numColumns) * (cardWidth + cardGapX);
      const y = cardsTop + Math.floor(i / numColumns) * (cardHeight + cardGapY);
      const left = x + innerPad;
      const right = x + cardWidth - innerPad;
      const firstY = y + cardHeight * 0.46;
      const secondY = y + cardHeight * 0.86;
      const statusSvg = status.value
        ? darkText(status.value, right, firstY, statusValueSize, status.accent, 700, 'end') +
          darkText(status.label, right - estimateTextWidth(status.value, statusValueSize) * 1.1 - 5 * scale, firstY, statusLabelSize, dark.sub, 500, 'end')
        : darkText(status.label, right, firstY, statusLabelSize * 1.15, status.accent, 700, 'end');
      const nameSize = fitDarkTextSize(name, innerWidth / 1.06, nameBase);
      return `<g>
        ${darkCard(x, y, cardWidth, cardHeight, 8 * scale, status.tint, true)}
        ${darkText(number, left, firstY, Math.min(commonNumberSize, fitNumber), dark.ink, 800)}
        ${statusSvg}
        ${darkText(name, left, secondY, nameSize, dark.sub, 500)}
      </g>`;
    }).join('');

    const unusedTop = cardsTop + usedRows * (cardHeight + cardGapY) + sectionGap;
    const unusedNumberBase = Math.min(28 * scale, unusedHeight * 0.4);
    const unusedNameBase = Math.min(20 * scale, unusedHeight * 0.3);
    const unusedSvg = unused.map(({ number, name }, i) => {
      const x = padding + (i % unusedColumns) * (unusedWidth + cardGapX);
      const y = unusedTop + Math.floor(i / unusedColumns) * (unusedHeight + cardGapY);
      const inner = unusedWidth - 2 * innerPad;
      return `<g opacity="0.6">
        ${darkCard(x, y, unusedWidth, unusedHeight, 8 * scale, undefined, false)}
        ${darkText(number, x + innerPad, y + unusedHeight * 0.46, fitDarkTextSize(number, inner / 1.1, unusedNumberBase), dark.ink, 800)}
        ${darkText(name, x + innerPad, y + unusedHeight * 0.84, fitDarkTextSize(name, inner / 1.06, unusedNameBase), dark.sub, 500)}
      </g>`;
    }).join('');
    const empty = rows.length === 0
      ? darkText('対象加工機はありません', padding, cardsTop + 34 * scale, 18 * scale, dark.sub)
      : '';

    return rasterize(
      darkText(title, padding, headerY, titleSize, dark.ink, 700) +
      darkText(date, padding + titleWidth + 18 * scale, headerY, dateSize, dark.sub, 500) +
      kpiSvg + cardsSvg + unusedSvg + empty
    );
  }
}
