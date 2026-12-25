import './touchPress.css';

import type { PointerEvent } from 'react';

/**
 * 触れた瞬間に押した色を付ける。Android の Chrome は、指を離すまで :active を付けない。
 * 指で送る一覧の中のボタンは、送り始めに光ってしまうので付けない。
 */
export function showTouchPress({ target }: PointerEvent) {
  const pressed = (target as Element).closest<HTMLElement>('button:enabled, a');
  if (!pressed || /auto|scroll/.test(getComputedStyle(pressed.parentElement!).overflow)) return;
  pressed.dataset.touchPress = '';
  const released = new AbortController();
  for (const type of ['pointerup', 'pointercancel']) {
    window.addEventListener(type, () => {
      released.abort();
      // 短く押しても見えるように、離した後も少しだけ残す(Android の標準のボタンと同じ長さ)。
      window.setTimeout(() => { delete pressed.dataset.touchPress; }, 64);
    }, { signal: released.signal });
  }
}
