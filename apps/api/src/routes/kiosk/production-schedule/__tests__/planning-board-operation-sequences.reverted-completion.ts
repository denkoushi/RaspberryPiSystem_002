/**
 * 「棒を完了 → 同じ機械の並びの変更 → 完了を戻す」を送信前にした時の並びのずれだけを、既知かどうか決める。DB も画面のコードも使わない。
 * 本体の不具合(完了の棒だけ古い順番の番号が残る。services の lanePositions・gappedOrderRanks と画面の planningBoardProjection の食い違い)を直したら、
 * このファイルと試験と呼び出しを外す。
 */
export type History = { kind: '完了'; itemId: string; resourceCd: string; value: boolean } | { kind: '並び'; resourceCd: string };
export type Shown = { lanes: Record<string, string[]>; items: Record<string, Record<string, unknown>> };

/**
 * progress(工程の数)は、並べ替えの保存の応答が読み込んだ列の行だけで数えるので、読み直すまで少ないことがある。画面では使っていない。
 * 違った棒は progressItemIds で返し、読み直した後に端末とサーバーが一致することは呼ぶ側で確かめる。
 */
const IGNORED = ['itemRevision', 'version', 'alternateRank', 'progress'];
const union = (a: object, b: object) => [...new Set([...Object.keys(a), ...Object.keys(b)])];

/** undefined・null・無いキーを同じにして比べる形にする。 */
const plain = (value: unknown): unknown => Array.isArray(value) ? value.map(plain)
  : value && typeof value === 'object' && !(value instanceof Date)
    ? Object.fromEntries(Object.entries(value).filter(([, v]) => v != null).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, plain(v)]))
    : value ?? null;
const same = (a: unknown, b: unknown) => JSON.stringify(plain(a)) === JSON.stringify(plain(b));

/** 画面は完了の時刻を入れず、読み直した時にサーバーが付ける。両側とも完了で画面側にだけ無い場合は差にしない。 */
const awaitsCompletedAt = (key: string, screen: Record<string, unknown>, server: Record<string, unknown>) =>
  key === 'completedAt' && screen.isCompleted === true && server.isCompleted === true && screen.completedAt == null;

/** 完了 → その機械の並び → 戻し、がこの順にある棒。 */
function revertedItems(history: History[]) {
  const stages = new Map<string, { itemId: string; resourceCd: string; reordered: boolean }>(), found = new Set<string>();
  for (const entry of history) {
    if (entry.kind === '並び') {
      for (const stage of stages.values()) stage.reordered ||= stage.resourceCd === entry.resourceCd;
      continue;
    }
    const key = `${entry.itemId} ${entry.resourceCd}`;
    if (entry.value) { if (!stages.has(key)) stages.set(key, { itemId: entry.itemId, resourceCd: entry.resourceCd, reordered: false }); continue; }
    if (stages.get(key)?.reordered) found.add(entry.itemId);
    for (const [other, stage] of stages) if (stage.itemId === entry.itemId) stages.delete(other);
  }
  return [...found];
}

export function judgeOrder({ history, before, after, missing }: { history: History[]; before: Shown; after: Shown; missing: string[] }) {
  const itemIds = revertedItems(history);
  const lanes = union(before.lanes, after.lanes).map(cd => [before.lanes[cd] ?? [], after.lanes[cd] ?? []] as const);
  const values = union(before.items, after.items).flatMap(id => {
    const a = before.items[id], b = after.items[id];
    if (!a || !b) return [`${id}の有無`];
    return union(a, b).filter(key => !IGNORED.includes(key) && !awaitsCompletedAt(key, a, b) && !(key === 'orderPinned' ? !!a[key] === !!b[key] : same(a[key], b[key])))
      .map(key => `${id}.${key}`);
  });
  const others = (lane: string[]) => lane.filter(id => !itemIds.includes(id));
  const reasons = [
    !itemIds.length && '完了→並びの変更→戻し の順の棒が無い',
    lanes.some(([a, b]) => !same([...a].sort(), [...b].sort())) && '列に入っている棒が違う',
    values.length > 0 && `並びの番号と版のほかの値が違う: ${values.slice(0, 3).join(', ')}`,
    missing.length > 0 && '消えた・取り下げられた操作がある',
    // 戻した棒が無い時は、除く物が無いので見ない(上の理由で既知にならない)。
    itemIds.length > 0 && lanes.some(([a, b]) => !same(others(a), others(b))) && '戻した棒を除いても並びが違う'
  ].filter((reason): reason is string => !!reason);
  const progressItemIds = Object.keys(before.items).filter(id => after.items[id] && !same(before.items[id]!.progress, after.items[id]!.progress));
  return { known: !reasons.length, itemIds, reasons, progressItemIds };
}
