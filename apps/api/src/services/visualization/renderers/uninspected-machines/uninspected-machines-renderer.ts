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
    const kpiTop = (split ? 84 : compact ? 96 : 168) * scale;
    const kpiHeight = 112 * scale;
    const kpiGap = 14 * scale;
    const kpiWidth = (contentWidth - 2 * kpiGap) / 3;
    const uninspected = toNumber(metadata.uninspectedCount, table.rows.length);
    const kpis = [
      { label: '稼働中', value: toNumber(metadata.totalRunningMachines), accent: dark.ink },
      { label: '点検済み', value: toNumber(metadata.inspectedRunningCount), accent: dark.green },
      { label: '未点検', value: uninspected, accent: uninspected > 0 ? dark.red : dark.green },
    ];
    const kpiSvg = kpis.map(({ label, value, accent }, i) => {
      const x = padding + i * (kpiWidth + kpiGap);
      const valueSize = fitDarkTextSize(String(value), kpiWidth * 0.48, 68 * scale);
      return darkCard(x, kpiTop, kpiWidth, kpiHeight, 18 * scale) +
        `<circle cx="${x + 26 * scale}" cy="${kpiTop + 64 * scale}" r="${6 * scale}" fill="${accent === dark.ink ? dark.sub : accent}"/>` +
        darkText(label, x + 42 * scale, kpiTop + 72 * scale, 24 * scale, dark.sub, 500) +
        darkText(value, x + kpiWidth - 22 * scale, kpiTop + 88 * scale, valueSize, accent, 700, 'end');
    }).join('');

    const cardsTop = kpiTop + kpiHeight + 20 * scale;
    const numColumns = 4;
    const numRows = Math.max(1, Math.ceil(rows.length / numColumns));
    const cardWidth = (contentWidth - 30 * scale) / numColumns;
    const cardsHeight = Math.max(1, height - cardsTop - padding);
    const cardGapY = Math.min(10 * scale, cardsHeight / (2 * numRows));
    const cardHeight = Math.min(140 * scale, (cardsHeight - cardGapY * (numRows - 1)) / numRows);
    const tileScale = Math.min(scale, cardHeight / 86);

    const cardsSvg = rows.map((row, i) => {
      const x = padding + (i % numColumns) * (cardWidth + 10 * scale);
      const y = cardsTop + Math.floor(i / numColumns) * (cardHeight + cardGapY);
      const number = String(row[numberColumn] ?? '');
      const name = String(row[nameColumn] ?? '');
      const { normal, abnormal, isUnused } = parseInspectionResult(String(row[resultColumn] ?? ''));
      const tint = isUnused ? undefined : abnormal > 0 ? 'red' : normal > 0 ? 'green' : undefined;
      const left = x + 14 * scale;
      const right = x + cardWidth - 14 * scale;
      const firstY = y + cardHeight * 0.45;
      const secondY = y + cardHeight * 0.82;
      let status = darkText('未使用', right, firstY, 18 * tileScale, dark.sub, 500, 'end');
      if (!isUnused) {
        const counts = [
          { label: '異常', value: abnormal, accent: dark.red },
          { label: '正常', value: normal, accent: dark.green },
        ];
        let statusX = right;
        status = counts.map(({ label, value, accent }) => {
          const valueSize = fitDarkTextSize(String(value), cardWidth * 0.13, 21 * tileScale);
          const valueWidth = estimateTextWidth(String(value), valueSize);
          const labelX = statusX - valueWidth - 4 * tileScale;
          const fragment = darkText(value, statusX, firstY, valueSize, value ? accent : dark.mute, 700, 'end') +
            darkText(label, labelX, firstY, 15 * tileScale, dark.sub, 400, 'end');
          statusX = labelX - 37 * tileScale;
          return fragment;
        }).join('');
      }
      const numberSize = fitDarkTextSize(number, cardWidth * 0.34, 25 * tileScale);
      const nameSize = fitDarkTextSize(name, right - left, 20 * tileScale);
      return `<g${isUnused ? ' opacity="0.5"' : ''}>
        ${darkCard(x, y, cardWidth, cardHeight, 14 * tileScale, tint, !isUnused)}
        ${darkText(number, left, firstY, numberSize, dark.ink, 700)}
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
