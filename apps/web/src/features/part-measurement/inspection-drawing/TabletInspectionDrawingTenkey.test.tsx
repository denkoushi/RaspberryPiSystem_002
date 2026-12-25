import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { TabletInspectionDrawingTenkey } from './TabletInspectionDrawingTenkey';

afterEach(cleanup);

function setup(disabled = false) {
  const onKey = vi.fn();
  render(<TabletInspectionDrawingTenkey onKey={onKey} disabled={disabled} nextDisabled={disabled} landscape={false} />);
  return { onKey, key: (name: string) => screen.getByRole('button', { name }) };
}

it('数字は触れた瞬間に1回だけ入り、続く click では増えない', () => {
  const { onKey, key } = setup();
  fireEvent.pointerDown(key('7'));
  fireEvent.click(key('7'), { detail: 1 });
  expect(onKey.mock.calls).toEqual([['7']]);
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
