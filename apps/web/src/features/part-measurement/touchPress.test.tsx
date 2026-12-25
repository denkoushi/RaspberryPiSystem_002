import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { showTouchPress } from './touchPress';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it.each(['button', 'link'])('%s に触れた瞬間に印が付き、離した64ms後に消える', (role) => {
  vi.useFakeTimers();
  render(<div onPointerDown={showTouchPress}><button>押す</button><a href="#list">一覧へ戻る</a></div>);
  const pressed = screen.getByRole(role);
  fireEvent.pointerDown(pressed);
  expect(pressed).toHaveAttribute('data-touch-press');
  fireEvent.pointerUp(pressed);
  vi.advanceTimersByTime(63);
  expect(pressed).toHaveAttribute('data-touch-press');
  vi.advanceTimersByTime(1);
  expect(pressed).not.toHaveAttribute('data-touch-press');
});

it('押せないボタンには付けない', () => {
  render(<div onPointerDown={showTouchPress}><button disabled>押す</button></div>);
  fireEvent.pointerDown(screen.getByRole('button'));
  expect(screen.getByRole('button')).not.toHaveAttribute('data-touch-press');
});

it('スクロールする箱の直下のボタンには付けない', () => {
  render(<div onPointerDown={showTouchPress} style={{ overflow: 'auto' }}><button>行</button></div>);
  fireEvent.pointerDown(screen.getByRole('button'));
  expect(screen.getByRole('button')).not.toHaveAttribute('data-touch-press');
});
