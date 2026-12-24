const selector = [
  'button', 'a[href]', '[role="button"]', '[role="link"]', '[role="tab"]',
  '[role="menuitem"]', '[role="option"]', 'input:not([type="hidden"])', 'textarea',
  'summary', 'label:has(input)', '[data-finger-value]'
].join(',');

// 合成クリックでネイティブピッカーを開けない input 型は対象外にする。
const UNSUPPORTED_INPUT_TYPES = new Set([
  'hidden', 'file', 'date', 'time', 'datetime-local', 'month', 'week', 'color'
]);

function available(el: HTMLElement, board: HTMLElement | null) {
  if (!(el instanceof HTMLElement) || !el.isConnected || (board && !board.contains(el))) return false;
  if (el.closest('[disabled],:disabled,[aria-disabled="true"],[inert],[hidden]')) return false;
  if (el instanceof HTMLLabelElement) {
    if (el.control?.matches(':disabled,[aria-disabled="true"],[inert]')) return false;
    if (el.control instanceof HTMLInputElement && UNSUPPORTED_INPUT_TYPES.has(el.control.type)) return false;
  }
  if (el instanceof HTMLInputElement && UNSUPPORTED_INPUT_TYPES.has(el.type)) return false;
  const rect = el.getBoundingClientRect();
  if (!rect.width || !rect.height) return false;
  if (el.checkVisibility) return el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
  }
  return true;
}

type Bounds = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'>;

function distance(rect: Bounds, x: number, y: number) {
  return Math.hypot(Math.max(rect.left - x, 0, x - rect.right), Math.max(rect.top - y, 0, y - rect.bottom));
}

// ダイアログやスクロール領域の裏側にある要素には吸い付かない。
export function stillVisible(el: HTMLElement, board: HTMLElement | null, x: number, y: number, topmost = false) {
  const rect = el.getBoundingClientRect();
  if (!available(el, board)) return false;
  const dx = Math.min(5, rect.width / 2);
  const dy = Math.min(5, rect.height / 2);
  const hit = document.elementFromPoint(
    Math.max(rect.left + dx, Math.min(x, rect.right - dx)),
    Math.max(rect.top + dy, Math.min(y, rect.bottom - dy))
  );
  // topmost は、入れ子になった押せる要素の外側を選ばないため。
  return !!hit && (topmost ? hit.closest(selector) === el : el.contains(hit));
}

export const SNAP_RADIUS = 32;
export const STICKY_RELEASE_RADIUS = 22;
const NON_STICKY_HOLD_RADIUS = 16;
const MAX_SLOW_CENTER_PULL = 36;
const MAX_LOCKED_CENTER_PULL = 88;
const MAX_CENTER_SNAP_SPAN = 260;
const CENTER_SNAP_INPUT_TYPES = new Set(['button', 'submit', 'reset', 'checkbox', 'radio']);

function canCenterSnap(target: HTMLElement) {
  if (target instanceof HTMLTextAreaElement) return false;
  if (target instanceof HTMLInputElement) return CENTER_SNAP_INPUT_TYPES.has(target.type);
  return true;
}

export function innerPoint(rect: Bounds, x: number, y: number) {
  const padX = Math.min(8, rect.width / 2);
  const padY = Math.min(8, rect.height / 2);
  return {
    x: Math.max(rect.left + padX, Math.min(x, rect.right - padX)),
    y: Math.max(rect.top + padY, Math.min(y, rect.bottom - padY))
  };
}

export function magneticPoint(x: number, y: number, rect: Bounds, locked: boolean, centerSnap = true) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { x: 0, y: 0 };
  const gap = distance(rect, x, y);
  if (!(rect.width > 0 && rect.height > 0 && gap <= SNAP_RADIUS)) return { x, y };
  const snapX = centerSnap && rect.width <= MAX_CENTER_SNAP_SPAN;
  const snapY = centerSnap && rect.height <= MAX_CENTER_SNAP_SPAN;
  const inner = gap > 0 ? innerPoint(rect, x, y) : { x, y };
  // 未ロック時の中心寄せ軸は縁を基準にし、要素境界(gap=0)をまたぐときの跳びを無くす。
  let aimX = gap > 0 && !locked && snapX ? Math.max(rect.left, Math.min(x, rect.right)) : inner.x;
  let aimY = gap > 0 && !locked && snapY ? Math.max(rect.top, Math.min(y, rect.bottom)) : inner.y;
  if (snapX || snapY) {
    const dx = snapX ? rect.left + rect.width / 2 - aimX : 0;
    const dy = snapY ? rect.top + rect.height / 2 - aimY : 0;
    const dist = Math.hypot(dx, dy);
    if (dist > 0) {
      const pull = locked ? Math.min(0.85, MAX_LOCKED_CENTER_PULL / dist) : Math.min(0.35, MAX_SLOW_CENTER_PULL / dist);
      aimX += dx * pull;
      aimY += dy * pull;
    }
  }
  if (gap === 0 || locked) return { x: aimX, y: aimY };
  const edgePull = 0.8 + 0.2 * (1 - gap / SNAP_RADIUS);
  return { x: x + (aimX - x) * edgePull, y: y + (aimY - y) * edgePull };
}

export function magneticCursorPosition(x: number, y: number, target: HTMLElement | null, locked: boolean) {
  return target ? magneticPoint(x, y, target.getBoundingClientRect(), locked, canCenterSnap(target)) : { x, y };
}

// 1点ずつの elementFromPoint は手の検出と同時だと1回2〜3msかかり、周囲を何点も調べると描画が止まる。
// 押せる要素の位置を短い間だけ控えて計算で絞り、残った候補だけを画面で確かめる。
const PLACES_MS = 500;
let places: { at: number; list: { el: HTMLElement; rect: DOMRect }[] } | null = null;

export function forgetPlaces() {
  places = null;
}

function nearestTarget(x: number, y: number) {
  const now = performance.now();
  if (!places || now - places.at >= PLACES_MS || now < places.at) {
    const list = [];
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      const rect = el.getBoundingClientRect();
      if (rect.width && rect.height) list.push({ el, rect });
    }
    places = { at: now, list };
  }
  const near = [];
  for (const { el, rect } of places.list) {
    const gap = distance(rect, x, y);
    if (gap <= SNAP_RADIUS) near.push({ el, gap });
  }
  near.sort((a, b) => a.gap - b.gap);
  // 控えた後に動いた・隠れた要素は、今の位置と表示で落とす。
  return near.find(({ el }) => distance(el.getBoundingClientRect(), x, y) <= SNAP_RADIUS &&
    stillVisible(el, null, x, y, true))?.el ?? null;
}

export function fingerTarget(x: number, y: number, current: HTMLElement | null, board: HTMLElement | null, options?: { sticky?: boolean; nearby?: boolean }) {
  const targets = board ? '[data-finger-value]' : selector;
  const at = (px: number, py: number) => document.elementFromPoint(px, py)?.closest<HTMLElement>(targets);
  const direct = at(x, y);
  if (!board && options?.sticky && current && direct !== current) {
    const gap = distance(current.getBoundingClientRect(), x, y);
    if (gap <= STICKY_RELEASE_RADIUS && stillVisible(current, board, x, y)) {
      const rect = direct?.getBoundingClientRect();
      const tinyCenter = rect && Math.min(rect.width, rect.height) <= STICKY_RELEASE_RADIUS &&
        gap > 4 && Math.hypot(rect.left + rect.width / 2 - x, rect.top + rect.height / 2 - y) < gap;
      if (!tinyCenter) return current;
    }
  }
  if (direct && available(direct, board)) return direct;
  if (board) {
    // 隙間だけで前のタイルを優先。直撃は常に上の判定を使う。
    const nearby = [];
    for (const tile of board.querySelectorAll<HTMLElement>('[data-finger-value]')) {
      const gap = distance(tile.getBoundingClientRect(), x, y);
      if (gap <= SNAP_RADIUS) nearby.push({ tile, gap });
    }
    nearby.sort((a, b) => a.gap - b.gap);
    const held = nearby.find(({ tile, gap }) => tile === current && gap <= NON_STICKY_HOLD_RADIUS);
    if (held && held.gap <= nearby[0].gap + 4 && stillVisible(held.tile, board, x, y)) return held.tile;
    return nearby.find(({ tile }) => stillVisible(tile, board, x, y))?.tile ?? null;
  }
  if (current && distance(current.getBoundingClientRect(), x, y) <= (options?.sticky ? STICKY_RELEASE_RADIUS : NON_STICKY_HOLD_RADIUS) && stillVisible(current, board, x, y)) {
    return current;
  }

  return options?.nearby === false ? null : nearestTarget(x, y);
}

export function isDangerous(target: HTMLElement) {
  // Button / ConfirmDialog と kioskFlowButtonClass (通常・選択中) の danger は DOM に背景クラスだけが残る。
  return ['bg-red-600', 'bg-red-950/50', 'bg-red-400'].some((name) => target.classList.contains(name))
    || (target.innerText ?? target.textContent ?? '').includes('削除')
    || !!target.getAttribute('aria-label')?.includes('削除');
}
