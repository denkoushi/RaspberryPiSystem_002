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
    const date = metadata.date ?? '-';
    const compact = width < height * 1.3;
    const scale = Math.min(width / (compact ? 954 : 1920), height / (split ? 1032 : 1080));
    const padding = (compact ? 24 : 64) * scale;
    const contentWidth = width - 2 * padding;
    const titleY = (split ? 56 : compact ? 64 : 112) * scale;
    const dateSize = (compact ? 24 : 30) * scale;
    const titleSize = fitDarkTextSize(title, contentWidth - estimateTextWidth(date, dateSize) - 24 * scale, (compact ? 40 : 60) * scale);
    const kpiTop = (split ? 76 : compact ? 96 : 168) * scale;
    const kpiHeight = 58 * scale;
    const kpiGap = 12 * scale;
    const kpiWidth = (contentWidth - 2 * kpiGap) / 3;
    const uninspected = toNumber(metadata.uninspectedCount, table.rows.length);
    const kpis = [
      { label: '稼働中', value: toNumber(metadata.totalRunningMachines), accent: dark.ink },
      { label: '点検済み', value: toNumber(metadata.inspectedRunningCount), accent: dark.green },
      { label: '未点検', value: uninspected, accent: uninspected > 0 ? dark.red : dark.green },
    ];
    const kpiSvg = kpis.map(({ label, value, accent }, i) => {
      const x = padding + i * (kpiWidth + kpiGap);
      const valueSize = fitDarkTextSize(String(value), kpiWidth * 0.48, 40 * scale);
      return darkCard(x, kpiTop, kpiWidth, kpiHeight, 14 * scale) +
        `<circle cx="${x + 22 * scale}" cy="${kpiTop + kpiHeight / 2}" r="${6 * scale}" fill="${accent === dark.ink ? dark.sub : accent}"/>` +
        darkText(label, x + 38 * scale, kpiTop + kpiHeight / 2 + 8 * scale, 24 * scale, dark.sub, 500) +
        darkText(value, x + kpiWidth - 22 * scale, kpiTop + kpiHeight / 2 + 14 * scale, valueSize, accent, 700, 'end');
    }).join('');

    const cardsTop = kpiTop + kpiHeight + 14 * scale;
    const numColumns = 4;
    const numRows = Math.max(1, Math.ceil(rows.length / numColumns));
    const cardGapX = 10 * scale;
    const cardWidth = (contentWidth - cardGapX * (numColumns - 1)) / numColumns;
    const cardsHeight = Math.max(1, height - cardsTop - 16 * scale);
    const cardGapY = Math.min(9 * scale, cardsHeight / (2 * numRows));
    const cardHeight = (cardsHeight - cardGapY * (numRows - 1)) / numRows;
    const tileScale = Math.min(scale, cardHeight / 58);
    const innerPad = 14 * tileScale;
    const innerWidth = cardWidth - 2 * innerPad;

    const parsed = rows.map((row) => {
      const number = String(row[numberColumn] ?? '');
      const name = String(row[nameColumn] ?? '');
      const result = parseInspectionResult(String(row[resultColumn] ?? ''));
      // 「正常 n 異常 n」を右端から置く。値の右端 x を右から順に返す。
      const parts = result.isUnused ? [] : [
        { label: '異常', value: result.abnormal, accent: dark.red },
        { label: '正常', value: result.normal, accent: dark.green },
      ].map((part) => ({ ...part, valueWidth: estimateTextWidth(String(part.value), 18 * tileScale) * 1.1, labelWidth: estimateTextWidth(part.label, 15 * tileScale) }));
      const statusWidth = result.isUnused
        ? estimateTextWidth('未使用', 15 * tileScale)
        : parts.reduce((sum, part) => sum + part.labelWidth + 4 * tileScale + part.valueWidth, 0) + 8 * tileScale;
      const numberBase = 20 * tileScale;
      // 番号は状態と重ならない大きさまで縮める。
      const fitNumber = fitDarkTextSize(number, (innerWidth - statusWidth - 8 * tileScale) / 1.1, numberBase);
      return { number, name, ...result, parts, statusWidth, fitNumber };
    });
    // 通常の長さの番号は全カードで同じ大きさにそろえ、長い番号だけ個別に縮める。
    const commonNumberSize = Math.min(20 * tileScale, ...parsed.filter((p) => p.number.length <= 6).map((p) => p.fitNumber));

    const cardsSvg = parsed.map(({ number, name, normal, abnormal, isUnused, parts, fitNumber }, i) => {
      const x = padding + (i % numColumns) * (cardWidth + cardGapX);
      const y = cardsTop + Math.floor(i / numColumns) * (cardHeight + cardGapY);
      const tint = isUnused ? undefined : abnormal > 0 ? 'red' : normal > 0 ? 'green' : undefined;
      const left = x + innerPad;
      const right = x + cardWidth - innerPad;
      const firstY = y + cardHeight * 0.45;
      const secondY = y + cardHeight * 0.82;
      let status = darkText('未使用', right, firstY, 15 * tileScale, dark.sub, 500, 'end');
      if (!isUnused) {
        let statusX = right;
        status = parts.map(({ label, value, accent, valueWidth, labelWidth }) => {
          const labelX = statusX - valueWidth - 4 * tileScale;
          const fragment = darkText(value, statusX, firstY, 18 * tileScale, value ? accent : dark.mute, 700, 'end') +
            darkText(label, labelX, firstY, 15 * tileScale, dark.sub, 400, 'end');
          statusX = labelX - labelWidth - 8 * tileScale;
          return fragment;
        }).join('');
      }
      const numberSize = Math.min(commonNumberSize, fitNumber);
      const nameSize = fitDarkTextSize(name, innerWidth / 1.06, 17 * tileScale);
      return `<g${isUnused ? ' opacity="0.55"' : ''}>
        ${darkCard(x, y, cardWidth, cardHeight, 8 * tileScale, tint, !isUnused)}
        ${darkText(number, left, firstY, numberSize, dark.ink, 800)}
        ${status}
        ${darkText(name, left, secondY, nameSize, dark.sub, 500)}
      </g>`;
    }).join('');
    const empty = rows.length === 0
      ? darkText('対象加工機はありません', padding, cardsTop + 34 * scale, 18 * scale, dark.sub)
      : '';

    return rasterize(
      darkText(title, padding, titleY, titleSize, dark.ink, 700) +
      darkText(date, width - padding, titleY, dateSize, dark.sub, 500, 'end') +
      kpiSvg + cardsSvg + empty
    );
  }
}
