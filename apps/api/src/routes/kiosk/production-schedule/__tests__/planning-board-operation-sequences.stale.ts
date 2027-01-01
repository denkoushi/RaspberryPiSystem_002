/** 版の古さ(STALE)の断りを、記録だけから既知かどうか決める。DB も画面のコードも使わない。 */

// 断られた操作は、読み直した盤面で作り直してから続けて送る。端末は1台で送信は1件ずつなので、作り直した後に版が上がることはなく、1回で通るはず。
// 本体の上限 MAX_REBUILDS(10回)より厳しく見る。断りの応答を失って同じ操作を送り直した分は、作り直しではないので数えない。
export const MAX_STALE_REBUILDS = 1;

/** 送った操作。moved は対象と payload の品、anchors は置く位置の目印(after と before)。 */
export type Op = { operationId: string; originalId: string; operationType: string; type: string; sequence: number; moved: string[]; anchors: string[] };
/** 成功した保存。waiting は、送る瞬間にまだ1度も送らず待っていた先の操作。 */
export type Save = Op & {
  lost: boolean; // 応答を端末へ渡さなかったことがある
  steps: Record<string, { from: string; to: string }>; // 品の版。応答を止めた・失った保存は、列の版も入れる
  waiting: { operationId: string; waitsForLost: boolean }[];
};
export type Refusal = {
  op: Op;
  /** 断りの種類。'列' の refs は品ではなく列の版で、itemId には列の名前が入る。 */
  kind: '品' | '列';
  refs: { itemId: string; revision: string; current: string | undefined }[];
  saves: Save[]; // 断られた時点までに成功した保存。成功順
  later: { succeeded: boolean; refusedIds: number; dropped: boolean };
};
export type Judgement = { shape: string; known: '応答を失った先の操作' | '応答を失った先の操作(列の版)' | '追い越し' | null; reasons: string[] };

const shares = (a: string[], b: string[]) => a.some(id => b.includes(id));
const overlaps = (a: Op, b: Op) => shares(a.moved, [...b.moved, ...b.anchors]) || shares(b.moved, a.anchors);

export function judgeStale({ op, kind: target, refs, saves, later }: Refusal): Judgement {
  // 古い品ごとに、断られた操作の版から版を上げた保存を順にたどる。
  const columns = refs.filter(ref => ref.current !== ref.revision).map(ref => {
    let revision = ref.revision;
    const column: Save[] = [];
    for (const save of saves) {
      const step = save.steps[ref.itemId];
      if (step?.from !== revision) continue;
      column.push(save);
      revision = step.to;
    }
    return { column, reached: revision === ref.current };
  });
  const found = columns.length > 0 && columns.every(c => c.column.length);
  const causes = [...new Set(columns.flatMap(c => c.column))];
  const types = found ? [...new Set(causes.map(c => c.type + (c.sequence > op.sequence ? '(追い越し)' : '')))].sort().join('と') : '不明';
  const shape = `${op.operationType}${target === '列' ? '(列の版)' : ''} ← ${types}`;
  const failed = (checks: [boolean, string][]) => checks.filter(([ok]) => !ok).map(([, reason]) => reason);
  const common = failed([[later.succeeded, '後で成功していない'], [later.refusedIds <= MAX_STALE_REBUILDS, '作り直しが上限超え'],
    [!later.dropped, '取りやめ等がある']]);
  if (!found) return { shape, known: null, reasons: ['原因が不明', ...common] };
  const lost = failed([[columns.every(c => c.column[0]!.sequence < op.sequence), '1つ目の原因が後の操作'],
    [columns.every(c => c.column[0]!.lost), '1つ目の原因の応答は届いた'],
    [columns.every(c => c.reached), '列が今の版に届かない']]);
  // 列の版で既知にするのは、応答を失った先の操作だけ。
  const overtaken = target === '列' ? ['列の版の追い越しは既知にしない'] : failed([
    [causes.every(c => c.sequence > op.sequence), '列に先の操作がある'],
    [columns.every(c => c.reached), '列が今の版に届かない'],
    [!causes.some(c => overlaps(op, c)), '対象の品が重なる'],
    [causes.every(c => c.waiting.some(w => w.operationId === op.operationId && w.waitsForLost)), '応答を失った操作を待っていない']]);
  const kind = !lost.length ? (target === '列' ? '応答を失った先の操作(列の版)' as const : '応答を失った先の操作' as const) : !overtaken.length ? '追い越し' as const : null;
  const reasons = [...common, ...(kind ? [] : [...lost, ...overtaken])];
  return { shape, known: reasons.length ? null : kind, reasons };
}
