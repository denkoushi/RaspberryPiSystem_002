const SEIBAN_COLORS = [
  'bg-sky-400', 'bg-amber-400', 'bg-violet-400', 'bg-green-400', 'bg-pink-400',
  'bg-orange-400', 'bg-teal-300', 'bg-lime-300', 'bg-indigo-300', 'bg-cyan-200'
] as const;

/** The first position of each seiban in the order, as indexOf finds it, for callers that look up many seibans. */
export function planningBoardSeibanIndexes(seibanOrder: readonly string[]): ReadonlyMap<string, number> {
  const indexes = new Map<string, number>();
  seibanOrder.forEach((seiban, index) => { if (!indexes.has(seiban)) indexes.set(seiban, index); });
  return indexes;
}

export function planningBoardSeibanColor(seiban: string, seibanOrder: readonly string[], indexes?: ReadonlyMap<string, number>): string {
  if (seiban === '********') return 'bg-slate-400';
  const index = indexes ? indexes.get(seiban) ?? -1 : seibanOrder.indexOf(seiban);
  if (index >= 0) return SEIBAN_COLORS[index % SEIBAN_COLORS.length]!;
  let hash = 0;
  for (let i = 0; i < seiban.length; i += 1) hash = (Math.imul(hash, 31) + seiban.charCodeAt(i)) >>> 0;
  return SEIBAN_COLORS[hash % SEIBAN_COLORS.length]!;
}

const COLOR_HEX: Record<string, string> = {
  'bg-sky-400': '#38bdf8', 'bg-amber-400': '#fbbf24', 'bg-violet-400': '#a78bfa',
  'bg-green-400': '#4ade80', 'bg-pink-400': '#f472b6', 'bg-orange-400': '#fb923c',
  'bg-teal-300': '#5eead4', 'bg-lime-300': '#bef264', 'bg-indigo-300': '#a5b4fc',
  'bg-cyan-200': '#a5f3fc', 'bg-slate-400': '#94a3b8', 'bg-rose-400': '#fb7185'
};
export function operationSplitColor(color: string | undefined, index: number) {
  const base = COLOR_HEX[color ?? 'bg-sky-400'] ?? '#38bdf8';
  return index === 0 ? base : `color-mix(in srgb, ${base}, #fff ${Math.min(index * 22, 66)}%)`;
}
/** ガントの棒と下の帯「工程のつながり」で同じ背景色を出す。 */
export function ganttBarBackground(color: string | undefined, late: boolean, index = 0) {
  return operationSplitColor(color ?? (late ? 'bg-rose-400' : undefined), index);
}
