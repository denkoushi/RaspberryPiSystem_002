import { render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { expect, it, vi } from 'vitest';

import { preloadableLazy } from './preloadableLazy';

const Fallback = vi.fn(() => <p>待ち</p>);
const show = (node: React.ReactNode) => <Suspense fallback={<Fallback />}>{node}</Suspense>;

it('先に読み終えていれば、待ちの表示を挟まずに描く', async () => {
  Fallback.mockClear();
  const Screen = preloadableLazy(async () => ({ default: ({ name }: { name: string }) => <p>{name}</p> }));
  await Screen.preload();
  render(show(<Screen name="一覧" />));
  expect(screen.getByText('一覧')).toBeInTheDocument();
  expect(Fallback).not.toHaveBeenCalled();
});

it('読み終えていなければ待ちを出し、描いた後の先読みで作り直さない', async () => {
  const Screen = preloadableLazy(async () => ({ default: () => <input aria-label="値" /> }));
  const view = render(show(<Screen />));
  expect(screen.getByText('待ち')).toBeInTheDocument();
  const input = await screen.findByLabelText('値');
  await Screen.preload();
  view.rerender(show(<Screen />));
  expect(screen.getByLabelText('値')).toBe(input);
});

it('先読みに失敗しても、描くときに読み直す', async () => {
  const load = vi.fn(async () => ({ default: () => <p>一覧</p> })).mockRejectedValueOnce(new Error('offline'));
  const Screen = preloadableLazy(load);
  await expect(Screen.preload()).rejects.toThrow('offline');
  render(show(<Screen />));
  expect(await screen.findByText('一覧')).toBeInTheDocument();
});
