import type { PointerEvent } from 'react';

/**
 * 触れた瞬間に押した色(index.css)を付ける。Android の Chrome は、指を離すまで :active を付けない。
 * いま送れる一覧の中のボタンは、送り始めに光ってしまうので付けない。
 */
export function showTouchPress({ target, pointerId }: PointerEvent) {
  const pressed = (target as Element).closest<HTMLElement>('button:enabled, a');
  if (!pressed) return;
  const box = pressed.parentElement!;
  if (/auto|scroll/.test(getComputedStyle(box).overflow)
    && (box.scrollHeight > box.clientHeight || box.scrollWidth > box.clientWidth)) return;
  const press = String(pointerId);
  pressed.dataset.touchPress = press;
  const released = new AbortController();
  // pointerdown は2本目の指(拡大の始まり)。capture にして、いま処理中の pointerdown では消えないようにする。
  for (const type of ['pointerup', 'pointercancel', 'pointerdown']) {
    window.addEventListener(type, () => {
      released.abort();
      // 短く押しても見えるように、離した後も少しだけ残す(Android の標準のボタンと同じ長さ)。
      window.setTimeout(() => {
        // すぐ押し直した分は消さない。
        if (pressed.dataset.touchPress === press) delete pressed.dataset.touchPress;
      }, 64);
    }, { capture: true, signal: released.signal });
  }
}
