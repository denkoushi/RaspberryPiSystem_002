import { alternateOrderUnchanged, reorderAlternatePartKeys } from './common/production-schedule-grinding-planning-board-write.js';

/** 製番ごとの、左ペインに並べる部品の行の順。別の製番の部品も入る。載っていない部品は自分の製番に既定の順で並ぶ。 */
export type AlternateRows = Record<string, string[]>;

/** 1つの部品を host の下へ移す。keys は移した後に端末が見ていた host の行の順。 */
export interface AlternateMove { key: string; host: string; keys: string[] }

/** rows は変えた部品の製番ごとの、変える前に端末が見ていた行の順。 */
export interface AlternateCheckChange { keys: string[]; checked: boolean; rows?: AlternateRows }

export const alternatePartSeiban = (key: string) => (JSON.parse(key) as string[])[0];

function without(rows: AlternateRows, key: string): AlternateRows {
  return Object.fromEntries(Object.entries(rows).map(([host, keys]) => [host, keys.filter(id => id !== key)]));
}

/** 別の端末が動かした行はそのまま残し、見ていた並びで直前にあった行の次へ入れる。 */
export function moveAlternateRow(rows: AlternateRows, { key, host, keys }: AlternateMove): AlternateRows {
  const next = without(rows, key);
  const placed = new Set(Object.values(next).flat());
  const list = [...next[host] ?? []];
  keys.forEach((id, index) => {
    if (id !== key && (placed.has(id) || alternatePartSeiban(id) !== host)) return;
    let before = index - 1;
    while (before >= 0 && !list.includes(keys[before])) before--;
    list.splice(before < 0 ? 0 : list.indexOf(keys[before]) + 1, 0, id);
  });
  return { ...next, [host]: list };
}

/** 外した部品は自分の製番の末尾へ、入れた部品は自分の製番の最後のチェック済みの行の次へ。 */
export function checkAlternateRows(rows: AlternateRows, checkedKeys: readonly string[], change: AlternateCheckChange): AlternateRows {
  let next = { ...rows };
  const placed = new Set(Object.values(rows).flat());
  for (const [host, keys] of Object.entries(change.rows ?? {})) {
    next[host] = [...next[host] ?? [], ...keys.filter(key => !placed.has(key) && alternatePartSeiban(key) === host)];
  }
  const checked = new Set(checkedKeys);
  for (const key of change.keys) {
    if (checked.has(key) === change.checked) continue;
    next = without(next, key);
    const list = next[alternatePartSeiban(key)];
    if (change.checked) {
      list?.splice(Math.max(...list.map((id, index) => checked.has(id) ? index + 1 : 0), 0), 0, key);
      checked.add(key);
    } else {
      list?.push(key);
      checked.delete(key);
    }
  }
  return next;
}

/** 行の順を知らない画面からの並べ替え。同じ製番の下にある部品どうしだけを入れ替え、見ていた並び(expected)と違う製番は変えない。 */
export function reorderAlternateRows(rows: AlternateRows, requested: readonly string[], expected: readonly string[] = []): AlternateRows {
  return Object.fromEntries(Object.entries(rows).map(([host, keys]) => [host, alternateOrderUnchanged(keys, expected)
    ? reorderAlternatePartKeys(keys, requested, keys.map(alternatePartSeiban)) : keys]));
}

/** 登録を外した製番の行と、その製番の部品を落とす。下にあった別の製番の部品は自分の製番へ戻る。 */
export function pruneAlternateRows(rows: AlternateRows, registered: ReadonlySet<string>): AlternateRows {
  return Object.fromEntries(Object.entries(rows).filter(([host]) => registered.has(host))
    .map(([host, keys]) => [host, keys.filter(key => registered.has(alternatePartSeiban(key)))]));
}

export function sameAlternateRows(left: AlternateRows, right: AlternateRows): boolean {
  const hosts = Object.keys(left);
  return hosts.length === Object.keys(right).length && hosts.every(host => JSON.stringify(left[host]) === JSON.stringify(right[host]));
}

/** 製番ごとの行。seibans の順で、保存された行、続けて載っていない自分の部品(defaults の順)。 */
export function alternateRowGroups(seibans: readonly string[], rows: AlternateRows, defaults: ReadonlyMap<string, readonly string[]>): Array<{ seiban: string; keys: string[] }> {
  const existing = new Set([...defaults.values()].flat());
  const placed = new Set<string>();
  const saved = new Map(seibans.map(seiban => [seiban, (rows[seiban] ?? []).filter(key => {
    if (!existing.has(key) || placed.has(key)) return false;
    placed.add(key);
    return true;
  })]));
  return seibans.map(seiban => ({ seiban, keys: [...saved.get(seiban)!, ...(defaults.get(seiban) ?? []).filter(key => !placed.has(key))] }));
}

/** 交互に回す部品の順。左ペインに見えている、チェック済みの行の順と同じ。 */
export function alternateTurnOrder(seibans: readonly string[], checkedKeys: readonly string[], rows: AlternateRows): string[] {
  const defaults = new Map<string, string[]>(seibans.map(seiban => [seiban, []]));
  for (const key of checkedKeys) defaults.get(alternatePartSeiban(key))?.push(key);
  return alternateRowGroups(seibans, rows, defaults).flatMap(group => group.keys);
}
