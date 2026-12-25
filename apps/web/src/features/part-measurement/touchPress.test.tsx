import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { showTouchPress } from './touchPress';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// jsdom に PointerEvent が無いので、pointerId は MouseEvent に足して送る。
const pointer = (element: Element, type: 'down' | 'up', pointerId: number) =>
  fireEvent(element, Object.assign(new MouseEvent(`pointer${type}`, { bubbles: true }), { pointerId }));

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

it('送れる箱の直下のボタンには付けない', () => {
  render(<div onPointerDown={showTouchPress} style={{ overflow: 'auto' }}><button>行</button></div>);
  const button = screen.getByRole('button');
  Object.defineProperty(button.parentElement!, 'scrollHeight', { value: 200 });
  fireEvent.pointerDown(button);
  expect(button).not.toHaveAttribute('data-touch-press');
});

it('overflow: auto でも送れない箱の直下のボタンには付ける', () => {
  render(<div onPointerDown={showTouchPress} style={{ overflow: 'auto' }}><button>行</button></div>);
  fireEvent.pointerDown(screen.getByRole('button'));
  expect(screen.getByRole('button')).toHaveAttribute('data-touch-press');
});

it('2本目の指が別の所に触れたら、離す前でも64ms後に消える', () => {
  vi.useFakeTimers();
  render(<div onPointerDown={showTouchPress}><button>押す</button></div>);
  const button = screen.getByRole('button');
  pointer(button, 'down', 1);
  pointer(document.body, 'down', 2);
  vi.advanceTimersByTime(64);
  expect(button).not.toHaveAttribute('data-touch-press');
});

it('離してすぐ押し直した分は、前の分のタイマーで消えない', () => {
  vi.useFakeTimers();
  render(<div onPointerDown={showTouchPress}><button>押す</button></div>);
  const button = screen.getByRole('button');
  pointer(button, 'down', 1);
  pointer(button, 'up', 1);
  vi.advanceTimersByTime(10);
  pointer(button, 'down', 2);
  vi.advanceTimersByTime(64);
  expect(button).toHaveAttribute('data-touch-press', '2');
});
