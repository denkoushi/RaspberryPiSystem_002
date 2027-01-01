export const PORTS = { 完了: 'PUT :rowId/completion', チップ完了: 'PUT :rowId/completion', チップ取消: 'PUT :rowId/completion', 知らせの戻す: 'PUT :rowId/completion', 並べ替え: 'PUT placements', 機械の移動: 'PUT placements(別の機械へ。画面の実測)', 固定: 'PUT pins', 固定の解除: 'PUT pins', 段取り: 'PUT overrides(取り付け・パレット)', 取り外し: 'PUT overrides', 計時の移動: 'PUT mount-timing', 納期順: 'PUT resource-order/bulk(推定)', 案の適用: 'PUT resource-order/bulk(推定)', 稼働時間: 'PUT resource-capacity', 休憩: 'PUT resource-capacity', 品番の値: 'PUT resource-minutes/value', テスト棒作る: 'POST test-bars', テスト棒の名前: 'PUT test-bars/:id/name', テスト棒の時間: 'PUT test-bars/:id/minutes', テスト棒の完了: 'PUT test-bars/:id/completion', テスト棒の投入: 'PUT test-bars/:id/mount', テスト棒の消去: 'DELETE test-bars/:id', 片の分割: 'POST pieces/split', 工程の分け: 'POST pieces/ops/configure', 工程のまとめ: 'POST pieces/ops/clear', 片の完了: 'PUT pieces/:id/completion', 製番の表示: 'PUT seiban-checks', 製番の順番: 'PUT seiban-order', 製番の登録: 'POST seiban-order(addByDueDate)', 個別番号: 'PUT placements|resource-order|rank', 一括の日付: 'PUT overrides', 一括の資源: 'PUT overrides', 着: 'PUT arrival', 着の取消: 'DELETE arrival', 初工程の着: 'PUT first-process-arrival', 初工程の外: 'PUT first-process-arrival', 初工程の取消: 'PUT first-process-arrival', 組の登録: 'POST pairs', 組の解除: 'DELETE pairs/:id', 同型機の追加: 'PUT same-model-resource-groups', 同型機の解除: 'PUT same-model-resource-groups', 納期の範囲: 'PUT seiban/:id/due-scope', 特別納期の今日中: 'PUT overrides(specialDue)', 特別納期の朝まで: 'PUT overrides(specialDue)', 特別納期の解除: 'PUT overrides(specialDue)', 片のまとめ: 'POST pieces/merge', '工程の✂': 'POST pieces/ops/split', 工程の完了: 'PUT pieces/:id/ops/:n/completion', 工程の完了取消: 'PUT pieces/:id/ops/:n/completion', テスト棒の復元: 'POST test-bars/:id/restore', テスト棒の完了の後の上の戻す: 'DELETE test-bars/:id(実際。期待は PUT completion)', テスト棒の完了取消: 'PUT test-bars/:id/completion', テスト棒の取り外し: 'PUT test-bars/:id/mount', テスト棒の並べ替え: 'PUT rank(テスト棒)', 一覧の行の並べ替え: 'PUT resource-order', 一覧の行の移動: 'PUT resource-move', 加工時間の切替: 'PUT resource-minutes/source', 全て解除: 'PUT seiban-checks', 投入: 'PUT overrides(entered)', 投入の取り外し: 'PUT overrides(entered)' };

export const REFUSAL = /できません|置けません|しませんでした|再読み込み|確認してください|失敗|重なった/;
export const MAX_SELECTABLE_RANK = 10;

/** 記録に残す文。番号らしい並びを伏せ、長い文は max 文字で切る */
export const scrub = (s, max = 160) => String(s ?? '').replace(/[A-Za-z0-9-]{7,}/g, '…').replace(/\s+/g, ' ').slice(0, max);

/** 「組の登録」「組の解除」を2つ続けたときの、件数の元の値。n は両方の準備が済んだ後の件数で、もう片方の1組分を足し引きする。ほかの操作は null */
export const pairCountBase = (a, b, n) => (a !== b ? null : a === '組の登録' ? n + 1 : a === '組の解除' ? n - 1 : null);

/** 組の件数が、基準の n からちょうど1組分だけ動いたか(「組の登録」は増え、「組の解除」は減る) */
export const pairSaved = (name, n, count) => count === (name === '組の登録' ? n + 1 : n - 1);

/** 押した行の表示が変わるはずの操作の、ねらいの欄と値(解除は表示なし='')。ほかの操作は null */
export const shownAim = (name, t) => (name === '個別番号' ? { field: 'rank', value: String(t.n) } : Object.hasOwn(SPECIAL_AIM, name) ? { field: 'special', value: SPECIAL_AIM[name] } : null);
const SPECIAL_AIM = { 特別納期の今日中: '今日中', 特別納期の朝まで: '朝まで', 特別納期の解除: '' };

/** 押した行の表示が、ねらいと違う値からねらいの値に変わったときだけ、その文を返す。before / after は行の一覧 [{ id, rank, special }] */
export function shownReaction(name, t, before, after) {
  const aim = shownAim(name, t), was = before.find(r => r.id === t.id), now = after.find(r => r.id === t.id);
  if (!aim || !was || !now || was[aim.field] === aim.value || now[aim.field] !== aim.value) return null;
  return `押した行の表示「${was[aim.field] || 'なし'}」→「${now[aim.field] || 'なし'}」`;
}

const placementOf = (body, id) => (Array.isArray(body.placements) ? body.placements.find(p => Array.isArray(p.items) && p.items.some(i => i.itemId === id)) : undefined);
const placesItem = (body, id) => Boolean(placementOf(body, id));

export function isOwnRequest(name, t, { method, path, body = {} }) {
  const [verb, port] = (PORTS[name] ?? '').split('(')[0].split(' ');
  if (!port || method !== verb) return false;
  if (!port.split('|').some(route => new RegExp('/' + route.replace(/:\w+/g, '[^/]+') + '$').test(path))) return false;
  if (name === '個別番号') {
    if (path.endsWith('/placements')) return placesItem(body, t.id);
    return !path.includes('/test-bars/') && body.itemId === t.id;
  }
  if (name === 'チップ完了') return path.endsWith('/' + t.rowId + '/completion') && body.intent === 'complete';
  if (name === '片の完了') return path.endsWith('/' + t.pieceId + '/completion') && body.intent === 'complete';
  if (name === '取り外し') return Array.isArray(body.items) && body.items.some(i => i.itemId === t.key && i.mountedResourceCd === null);
  if (name.startsWith('テスト棒') && port.includes(':id') && t.id && !path.includes('/test-bars/' + t.id)) return false;
  return !port.endsWith('/mount') || body.intent === (name === 'テスト棒の投入' ? 'mount' : 'unmount');
}

/** 「↶ 戻す」(t2.undoAt)が、保存の済んだ1つ目を戻したと通信で確かめられたか。準備で消した棒(t2.id)への復元が出ていれば false */
export function undidFirst(name, t1, t2, writes) {
  const own = (op, intent) => w => isOwnRequest(op, t1, w) && (!intent || w.body.intent === intent);
  const moves = w => isOwnRequest('機械の移動', t1, w) && placesItem(w.body, t1.key);
  const placed = [w => moves(w) && !w.body.restore, w => moves(w) && w.body.restore === true]; // どちらも PUT placements で、戻す要求は restore:true
  const [saves, undoes] = {
    テスト棒の完了: [own('テスト棒の完了', 'complete'), own('テスト棒の完了取消', 'incomplete')],
    テスト棒の消去: [own('テスト棒の消去'), own('テスト棒の復元')],
    テスト棒の復元: [own('テスト棒の復元'), own('テスト棒の消去')],
    機械の移動: placed,
    並べ替え: placed,
  }[name] ?? [];
  if (!saves) return false;
  const ok = writes.filter(w => w.status >= 200 && w.status < 300);
  const undo = ok.find(w => w.at >= t2.undoAt && undoes(w));
  // 並べ替えは同じ機械への戻し(機械の移動は戻す先の機械が違う)
  const lane = w => placementOf(w.body, t1.key)?.resourceCd;
  return Boolean(undo) && ok.some(w => w.end <= undo.at && saves(w) && (name !== '並べ替え' || lane(w) === lane(undo))) && !writes.some(w => w.at >= t2.undoAt && isOwnRequest('テスト棒の復元', t2, w));
}

/** DB の個別順位で、並べ替え(after=false は相手の前へ置いた)が元の順に戻っているか */
export function reorderUndone(after, rank, refRank) {
  const [first, second] = after ? [rank, refRank] : [refRank, rank];
  return first != null && (second == null || second > first);
}

// row: のみ。投入済みの行があれば、その機械では必ず投入済み帯が有効。
const band = row => row.entered === true
  ? ''
  : (row.specialDueKind === 'today' || row.specialDueKind === 'overnight')
    ? (row.specialDueExpiresAt ?? null)
    : null;

export function selectReachableRankCandidate(rows, taken, burn, usedRanks) {
  const groups = new Map();
  const takenLanes = new Set();
  for (const row of rows) {
    if (taken.has(row.id)) takenLanes.add(row.res);
    if (row.rank == null) continue;
    const key = JSON.stringify([row.res, band(row)]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const rangeOverlaps = (from, to) => {
    const lo = Math.min(from, to), hi = Math.max(from, to);
    for (let k = lo; k <= hi; k++) if (usedRanks.has(k)) return true;
    return false;
  };
  const ordered = [...groups.values()].sort((a, b) => Number(takenLanes.has(a[0].res)) - Number(takenLanes.has(b[0].res)));
  for (const group of ordered) {
    const sameLaneTaken = takenLanes.has(group[0].res);
    for (const { id, rank: was, shown: shownWas, disabled } of group) {
      if (disabled || taken.has(id) || burn.has(id)) continue;
      for (const target of group) {
        const n = target.shown;
        // PlanningBoardItemTable の CONTIGUOUS_RANKS。範囲外は自分の現在値しか選べない。
        if (n === shownWas || n < 1 || n > MAX_SELECTABLE_RANK) continue;
        // 同じ機械では先の操作の影響区間と交わる移動を避け、押し合いによる誤不合格を防ぐ。
        if (sameLaneTaken && (taken.has(target.id) || rangeOverlaps(shownWas, n))) continue;
        return { id, was, shownWas, n };
      }
    }
  }
  return null;
}

// movable の同一機械・左から順の棒を受け取る(到着待ちはレーンに描画されない)。
export function selectReorderPair(bars) {
  const available = bars.filter(b => !b.dragDisabled);
  for (const left of available) {
    // 移動先が順位未設定だと末尾の未設定が維持され、DB順位比較で誤不合格になる。
    if (left.rank == null) continue;
    const right = available.find(b => b.x > left.x && b.key !== left.key && band(b) === band(left));
    if (right) return { key: right.key, ref: left.key };
  }
  return null;
}

/** 動かす棒 key の相手を今の画面から選び直す。画面と DB で前後が同じ一番近い棒だけを選ぶ(動かす前から保存済みの順に見える相手だと、保存されなくても合格になる) */
export function selectReorderRef(bars, key) {
  const self = bars.find(b => b.key === key);
  if (!self) return null;
  const same = b => (b.x < self.x ? self.rank == null || b.rank < self.rank : self.rank != null && b.rank > self.rank);
  return bars.filter(b => b !== self && !b.dragDisabled && b.rank != null && band(b) === band(self) && same(b))
    .sort((a, b) => Math.abs(a.x - self.x) - Math.abs(b.x - self.x))[0]?.key ?? null;
}

export function reorderDropPoint(src, ref) {
  const after = src.x < ref.x;
  const x = ref.x + (after ? ref.w - 4 : Math.min(4, Math.max(1, ref.w / 4)));
  return { after, x, y: ref.y + ref.h / 2 };
}
