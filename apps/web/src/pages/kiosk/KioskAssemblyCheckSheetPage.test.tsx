import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

import { makeCheckSheetFixture } from '../../features/assembly/checkSheet/checkSheet.fixture';

import { KioskAssemblyCheckSheetPage } from './KioskAssemblyCheckSheetPage';

const mocks = vi.hoisted(() => ({ get: vi.fn(), stamp: vi.fn() }));
vi.mock('../../hooks/useNfcStream', () => ({ useNfcStream: () => null }));
vi.mock('../../api/domains/assembly/check-sheets', () => ({
  getAssemblyCheckSheet: mocks.get,
  stampAssemblyCheckSheet: mocks.stamp,
  listAssemblyCheckSheetRevisions: () => Promise.resolve([])
}));

it('audit: clears an unstamped value when the route switches sheets', async () => {
  mocks.get.mockImplementation((id: string) => Promise.resolve({ ...makeCheckSheetFixture(), id }));
  render(<MemoryRouter initialEntries={['/sheets/first']}>
    <Link to="/sheets/second">次のシート</Link>
    <Routes><Route path="/sheets/:sheetId" element={<KioskAssemblyCheckSheetPage />} /></Routes>
  </MemoryRouter>);
  const voltage = await screen.findByRole('textbox', { name: '電圧 V' });
  fireEvent.change(voltage, { target: { value: '24' } });
  expect(voltage).toHaveValue('24');
  fireEvent.click(screen.getByRole('link', { name: '次のシート' }));
  await waitFor(() => expect(mocks.get).toHaveBeenLastCalledWith('second'));
  expect(await screen.findByRole('textbox', { name: '電圧 V' })).toHaveValue('');
  expect(mocks.stamp).not.toHaveBeenCalled();
});
