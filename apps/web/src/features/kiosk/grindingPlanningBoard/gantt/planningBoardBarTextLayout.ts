/** Lays out the text of a Gantt bar by arithmetic only (no DOM measurement), so the text never overflows the bar. */

export const BAR_TEXT_MIN_WIDTH = 48;
const SEPARATOR = ' · ';
const SEPARATOR_UNITS = 1.2;
const LINE_HEIGHT_RATIO = 1.27;
const PADDING_X = 8;
const PADDING_Y = 4;

/** Display width in full-width characters: ASCII printable counts 0.75, everything else 1. */
export const textUnits = (text: string): number => {
  let units = 0;
  for (const ch of text) units += ch >= ' ' && ch <= '~' ? 0.75 : 1;
  return units;
};

export type BarTextDetails =
  /** Seiban, part number, quantity and machine, dropped from the end in that order when the bar is too small. */
  | { kind: 'item'; seiban: string; partNumber: string; quantity: string | null; machine: string }
  /** Fixed single tokens such as a duration or a continuation mark; an empty list shows the name only. */
  | { kind: 'fixed'; tokens: readonly string[] };

export type BarTextLayout = { fontSize: number; lineHeight: number; nameLines: number; details: string[] };

function fitLines(tokens: readonly string[], per: number, lines: number): string[] | null {
  const out: string[] = [];
  let current = '';
  let used = 0;
  for (const token of tokens) {
    const units = textUnits(token);
    if (current && used + SEPARATOR_UNITS + units <= per) {
      current += SEPARATOR + token;
      used += SEPARATOR_UNITS + units;
    } else {
      if (current) out.push(current);
      if (out.length >= lines || units > per) return null;
      current = token;
      used = units;
    }
  }
  if (current) out.push(current);
  return out.length <= lines ? out : null;
}

export function barTextMetrics(fontSize: number): { fontSize: number; lineHeight: number } {
  return { fontSize, lineHeight: Math.round(fontSize * LINE_HEIGHT_RATIO) };
}

export function layoutBarText({ name, details, width, fontSize, barHeight }: {
  name: string; details: BarTextDetails; width: number; fontSize: number; barHeight: number;
}): BarTextLayout | null {
  const { lineHeight } = barTextMetrics(fontSize);
  const lines = Math.floor((barHeight - PADDING_Y) / lineHeight);
  const per = Math.floor((width - PADDING_X) / fontSize * 10) / 10;
  if (width < BAR_TEXT_MIN_WIDTH || width - PADDING_X < fontSize * 2 || lines < 1) return null;
  const nameNeed = Math.max(1, Math.ceil(textUnits(name) / per));
  let tries: Array<[readonly string[], number]>;
  if (details.kind === 'fixed') tries = [[details.tokens, 2]];
  else {
    const { seiban, partNumber, quantity, machine } = details;
    const basic = [seiban, partNumber, ...(quantity ? [quantity] : [])].filter(Boolean);
    tries = [
      [[...basic, ...(machine ? [machine] : [])], 2], [basic, 2], [basic, 1],
      [[seiban, ...(quantity ? [quantity] : [])].filter(Boolean), 1], [[seiban].filter(Boolean), 1]
    ];
  }
  for (const [tokens, limit] of tries) {
    const nameLines = Math.min(nameNeed, limit, lines - 1);
    if (nameLines < 1) break;
    const rows = fitLines(tokens, per, lines - nameLines);
    if (rows) return { fontSize, lineHeight, nameLines: Math.max(nameLines, Math.min(nameNeed, lines - rows.length)), details: rows };
  }
  return { fontSize, lineHeight, nameLines: Math.min(nameNeed, lines), details: [] };
}
