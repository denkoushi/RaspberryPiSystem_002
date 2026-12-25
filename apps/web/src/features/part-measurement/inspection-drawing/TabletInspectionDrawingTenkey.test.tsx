import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { TabletInspectionDrawingTenkey } from './TabletInspectionDrawingTenkey';

afterEach(cleanup);

function setup(disabled = false) {
  const onKey = vi.fn();
  render(<TabletInspectionDrawingTenkey onKey={onKey} disabled={disabled} nextDisabled={disabled} landscape={false} />);
  return { onKey, key: (name: string) => screen.getByRole('button', { name }) };
}

it.each(['7', 'C', '⌫'])('%s は触れた瞬間に1回だけ効き、続く click では増えない', (name) => {
  const { onKey, key } = setup();
  fireEvent.pointerDown(key(name));
  fireEvent.click(key(name), { detail: 1 });
  expect(onKey.mock.calls).toEqual([[name]]);
});

it('マウスの右ボタンでは入らない', () => {
  const { onKey, key } = setup();
  fireEvent(key('7'), new MouseEvent('pointerdown', { bubbles: true, button: 2 }));
  expect(onKey).not.toHaveBeenCalled();
});

it('「次へ」は触れただけでは動かず、click で動く', () => {
  const { onKey, key } = setup();
  fireEvent.pointerDown(key('次へ'));
  expect(onKey).not.toHaveBeenCalled();
  fireEvent.click(key('次へ'), { detail: 1 });
  expect(onKey.mock.calls).toEqual([['次へ']]);
});

it('キーボードや読み上げの click(detail 0)で数字が入る', () => {
  const { onKey, key } = setup();
  fireEvent.click(key('3'), { detail: 0 });
  expect(onKey.mock.calls).toEqual([['3']]);
});

it('無効のときは触れても入らない', () => {
  const { onKey, key } = setup(true);
  fireEvent.pointerDown(key('7'));
  expect(onKey).not.toHaveBeenCalled();
});
