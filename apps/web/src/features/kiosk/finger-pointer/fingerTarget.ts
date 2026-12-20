const selector = [
  'button', 'a[href]', '[role="button"]', '[role="link"]', '[role="tab"]',
  '[role="menuitem"]', '[role="option"]', 'input[type="checkbox"]', 'input[type="radio"]',
  'summary', 'label:has(input)', '[data-finger-value]'
].join(',');

function available(el: HTMLElement, board: HTMLElement | null) {
  if (!(el instanceof HTMLElement) || !el.isConnected || (board && !board.contains(el))) return false;
  if (el.closest('[disabled],:disabled,[aria-disabled="true"],[inert],[hidden]')) return false;
  if (el instanceof HTMLLabelElement && el.control?.matches(':disabled,[aria-disabled="true"],[inert]')) return false;
  if (el instanceof HTMLInputElement && !el.matches('[type="checkbox"],[type="radio"]')) return false;
  const rect = el.getBoundingClientRect();
  if (!rect.width || !rect.height) return false;
  if (el.checkVisibility) return el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
  }
  return true;
}

function distance(rect: DOMRect, x: number, y: number) {
  return Math.hypot(Math.max(rect.left - x, 0, x - rect.right), Math.max(rect.top - y, 0, y - rect.bottom));
}

// ダイアログやスクロール領域の裏側にある要素には吸い付かない。
export function stillVisible(el: HTMLElement, board: HTMLElement | null, x: number, y: number) {
  const rect = el.getBoundingClientRect();
  if (!available(el, board)) return false;
  const dx = Math.min(5, rect.width / 2);
  const dy = Math.min(5, rect.height / 2);
  const hit = document.elementFromPoint(
    Math.max(rect.left + dx, Math.min(x, rect.right - dx)),
    Math.max(rect.top + dy, Math.min(y, rect.bottom - dy))
  );
  return !!hit && el.contains(hit);
}

export const SNAP_RADIUS = 24;
const offsets = [12, SNAP_RADIUS].flatMap((radius) => Array.from({ length: 8 }, (_, i) => {
  const angle = i * Math.PI / 4;
  return { x: radius * Math.cos(angle), y: radius * Math.sin(angle) };
}));

export function fingerTarget(x: number, y: number, current: HTMLElement | null, board: HTMLElement | null) {
  const targets = board ? '[data-finger-value]' : selector;
  const at = (px: number, py: number) => document.elementFromPoint(px, py)?.closest<HTMLElement>(targets);
  const direct = at(x, y);
  if (direct && available(direct, board)) return direct;
  if (board) {
    // 隙間だけで前のタイルを優先。直撃は常に上の判定を使う。
    const nearby = [];
    for (const tile of board.querySelectorAll<HTMLElement>('[data-finger-value]')) {
      const gap = distance(tile.getBoundingClientRect(), x, y);
      if (gap <= SNAP_RADIUS) nearby.push({ tile, gap });
    }
    nearby.sort((a, b) => a.gap - b.gap);
    const held = nearby.find(({ tile, gap }) => tile === current && gap <= 16);
    if (held && held.gap <= nearby[0].gap + 4 && stillVisible(held.tile, board, x, y)) return held.tile;
    return nearby.find(({ tile }) => stillVisible(tile, board, x, y))?.tile ?? null;
  }
  if (current && distance(current.getBoundingClientRect(), x, y) <= 16 && stillVisible(current, board, x, y)) {
    return current;
  }

  let nearest: HTMLElement | null = null;
  let best = SNAP_RADIUS;
  const seen = new Set<HTMLElement>();
  for (const offset of offsets) {
    const candidate = at(x + offset.x, y + offset.y);
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    const gap = distance(candidate.getBoundingClientRect(), x, y);
    if (gap <= best && available(candidate, board)) {
      nearest = candidate;
      best = gap;
    }
  }
  return nearest;
}

export function isDangerous(target: HTMLElement) {
  // Button / ConfirmDialog と kioskFlowButtonClass (通常・選択中) の danger は DOM に背景クラスだけが残る。
  return ['bg-red-600', 'bg-red-950/50', 'bg-red-400'].some((name) => target.classList.contains(name))
    || (target.innerText ?? target.textContent ?? '').includes('削除')
    || !!target.getAttribute('aria-label')?.includes('削除');
}
