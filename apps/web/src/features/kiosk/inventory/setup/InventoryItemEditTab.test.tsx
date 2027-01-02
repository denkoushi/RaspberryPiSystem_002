import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readInventoryPhotoRegion, resolveInventoryTag } from '../../../../api/client';
import { useInventoryItems, useInventoryMutations, useInventoryToolFieldOptions, useInventoryToolFieldValues } from '../../../../api/hooks';

import { InventoryItemEditTab } from './InventoryItemEditTab';

import type { NfcEvent } from '../../../../hooks/useNfcStream';

const nfc = vi.hoisted(() => ({ event: null as NfcEvent | null }));
const area = '30007_KSJP-55';

vi.mock('../../../../components/common/ProtectedImage', () => ({
  ProtectedImage: ({ path, ...props }: { path: string } & import('react').ImgHTMLAttributes<HTMLImageElement>) => <img {...props} src={path} />,
}));

vi.mock('../../../../api/client', () => ({ inventoryThumbnailUrl: (value: string) => value, readInventoryPhotoRegion: vi.fn(), resolveInventoryTag: vi.fn(), api: { get: vi.fn() } }));
vi.mock('../../../../components/kiosk/useInventoryFullPhoto', () => ({ useInventoryFullPhoto: (url: string) => ({ imageUrl: url, error: false }) }));
vi.mock('../../../../api/hooks', () => ({
  useInventoryItems: vi.fn(() => ({
    data: [{
      id: 'item-1', itemCode: 'RI-1', name: '治具A', model: null, usage: null, maker: 'OSG', category: null, area, note: null,
      photos: [{ id: 'photo-1', photoIndex: 1, photoUrl: '/p/1.jpg', originalFilename: 'a.jpg' }],
      compartments: [{ id: 'comp-1', labelNumber: 42, stockQuantity: 5, area, shelfNumber: 1, drawerNumber: 1, itemTagUid: 'tag-1', item: {} }],
    }, {
      id: 'item-2', itemCode: 'RI-2', name: 'ItemlistRaspi 7', model: null, usage: null, category: null, area, note: null, photos: [], compartments: [],
    }],
    isLoading: false,
  })),
  useInventoryLocations: vi.fn(() => ({
    data: [{
      id: 'shelf-1', area, shelfNumber: 1,
      drawers: [
        { id: 'drawer-1', drawerNumber: 1, shelf: { area, shelfNumber: 1 }, compartments: [{ id: 'comp-1' }] },
        { id: 'drawer-2', drawerNumber: 2, shelf: { area, shelfNumber: 1 }, compartments: [] },
      ],
    }],
  })),
  useInventoryUnits: vi.fn(() => ({ data: [{ id: 'u1', name: '個' }, { id: 'u2', name: 'ケース' }] })),
  useInventoryToolFieldOptions: vi.fn(() => ({ data: { name: ['チップ', '治具A'], maker: ['OSG', '京セラ'], toolName: [], workMaterial: [], toolSize: [], model: [], usage: [] } })),
  useInventoryToolFieldValues: vi.fn(() => ({ data: { name: [{ value: '治具A', count: 1 }], maker: [], toolName: [], workMaterial: [], toolSize: [], model: [], usage: [] } })),
  useInventoryMutations: vi.fn(),
}));
vi.mock('../../../../hooks/useNfcStream', () => ({
  useNfcStream: vi.fn((enabled: boolean) => (enabled ? nfc.event : null)),
}));

function mutation() {
  return { mutateAsync: vi.fn().mockResolvedValue({}), isPending: false };
}

describe('InventoryItemEditTab', () => {
  let mutations: Record<string, ReturnType<typeof mutation>>;

  beforeEach(() => {
    nfc.event = null;
    vi.stubGlobal('PointerEvent', MouseEvent);
    vi.mocked(readInventoryPhotoRegion).mockReset().mockResolvedValue({ candidates: ['OCR-MODEL'], status: 'ok' });
    vi.mocked(resolveInventoryTag).mockReset().mockResolvedValue(null);
    mutations = {
      replaceTag: mutation(), move: mutation(), bindCompartment: mutation(), deleteItemPhoto: mutation(), rotateItemPhoto: { mutateAsync: vi.fn().mockResolvedValue({}), isPending: false }, reorderItemPhotos: mutation(), deleteItem: mutation(),
      setReorderPoint: mutation(), setOrdered: mutation(), restock: mutation(),
      setItemUnit: mutation(), createUnit: mutation(), updateItemDetails: mutation(),
      renameToolFieldValue: mutation(), addToolFieldValue: mutation(), deleteToolFieldValue: mutation(),
    };
    vi.mocked(useInventoryMutations).mockReturnValue(mutations as never);
  });

  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('keeps units and price in the title row and lets the drawer list grow', () => {
    render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(screen.getByRole('button', { name: /治具A/ }));
    const row = screen.getByRole('heading', { name: '治具A', level: 2 }).parentElement!;
    expect(within(row).getByRole('region', { name: '単位の設定' })).toBeInTheDocument();
    expect(within(row).getByLabelText('単価')).toBeInTheDocument();
    expect(within(row).getByText('RI-1')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'アイテムを削除' })).toBeInTheDocument();
    expect(row.parentElement!.parentElement).toHaveClass('min-h-[280px]');
    const input = screen.getByLabelText('発注点');
    const drawer = input.closest('form')!.parentElement!.parentElement!;
    expect(drawer.parentElement).not.toHaveClass('overflow-y-auto');
    expect(input.closest('form')!.parentElement).toHaveClass('border-t');
    expect(within(input.closest('form')!).getByRole('button', { name: '保存' })).toHaveClass('h-11', 'text-[15px]');
  });

  it.each([['発注点', 0], ['補充', 1]] as const)('steps %s without submitting and respects its lower bound', (label, min) => {
    render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(screen.getByRole('button', { name: /治具A/ }));
    const input = screen.getByLabelText(label);
    const form = within(input.closest('form')!);
    const minus = form.getByRole('button', { name: '1減らす' });
    const plus = form.getByRole('button', { name: '1増やす' });
    fireEvent.click(minus);
    expect(input).toHaveValue(null);
    fireEvent.click(plus);
    expect(input).toHaveValue(min);
    fireEvent.click(minus);
    expect(input).toHaveValue(min);
    fireEvent.click(plus);
    expect(input).toHaveValue(min + 1);
    fireEvent.change(input, { target: { value: '7' } });
    fireEvent.click(minus);
    expect(input).toHaveValue(6);
    fireEvent.click(plus);
    expect(input).toHaveValue(7);
    expect(mutations.setReorderPoint.mutateAsync).not.toHaveBeenCalled();
    expect(mutations.restock.mutateAsync).not.toHaveBeenCalled();
  });

  it.each([
    { points: [null, null], ordered: [false, false], edge: null },
    { points: [4, 4], ordered: [false, false], edge: null },
    { points: [5, 6], ordered: [true, false], edge: 'border-inv-red' },
    { points: [5, 6], ordered: [true, true], edge: 'border-inv-blue' },
    { points: [5, null], ordered: [true, false], edge: 'border-inv-blue' },
  ])('frames the item across all drawers: %j', ({ points, ordered, edge }) => {
    const original = vi.mocked(useInventoryItems).getMockImplementation()!;
    const data = original().data!;
    const first = data[0];
    vi.mocked(useInventoryItems).mockReturnValue({ data: [{ ...first, compartments: points.map((reorderPoint, i) => ({ ...first.compartments[0], id: `c-${i}`, reorderPoint, reorderedAt: ordered[i] ? '2026-11-01T00:00:00Z' : null })) }], isLoading: false } as never);
    render(<InventoryItemEditTab accessPassword="2520" />);
    const row = screen.getByRole('button', { name: /治具A/ });
    if (edge) expect(row).toHaveClass('border-2', edge);
    else expect(row).toHaveClass('border-b', 'border-inv-line');
    fireEvent.click(row);
    expect(row).toHaveClass('ring-inv-cyan', 'bg-inv-cyan/[0.12]');
    if (edge) expect(row).toHaveClass('border-2', edge);
    vi.mocked(useInventoryItems).mockImplementation(original);
  });

  it('saves and clears reorder points, restocks, and reports failures beside the drawer', async () => {
    render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(screen.getByRole('button', { name: /治具A/ }));
    const places = within(screen.getByRole('region', { name: '置き場所' }));
    const input = places.getByLabelText('発注点');
    const save = within(input.closest('form')!).getByRole('button', { name: '保存' });
    fireEvent.change(input, { target: { value: '0' } });
    await act(async () => { fireEvent.click(save); });
    expect(mutations.setReorderPoint.mutateAsync).toHaveBeenCalledWith({ id: 'comp-1', reorderPoint: 0 });
    fireEvent.change(input, { target: { value: '8' } });
    await act(async () => { fireEvent.click(save); });
    expect(mutations.setReorderPoint.mutateAsync).toHaveBeenLastCalledWith({ id: 'comp-1', reorderPoint: 8 });
    const restockInput = places.getByLabelText('補充');
    fireEvent.change(restockInput, { target: { value: '3' } });
    await act(async () => { fireEvent.click(places.getByRole('button', { name: '補充' })); });
    expect(mutations.restock.mutateAsync).toHaveBeenCalledWith({ id: 'comp-1', quantity: 3, idempotencyKey: expect.any(String) });
    expect(restockInput).toHaveValue(null);
    mutations.restock.mutateAsync.mockRejectedValueOnce(new Error('補充できませんでした'));
    fireEvent.change(restockInput, { target: { value: '2' } });
    await act(async () => { fireEvent.click(places.getByRole('button', { name: '補充' })); });
    expect(places.getByRole('alert')).toHaveTextContent('補充できませんでした');
    expect(restockInput).toHaveValue(2);
    expect(screen.queryByRole('button', { name: '数が合わないときは直す' })).not.toBeInTheDocument();
  });

  it('reuses the restock idempotency key on retry and resets it on success, quantity change, or item switch', async () => {
    render(<InventoryItemEditTab accessPassword="2520" />);
    const nav = within(screen.getByRole('navigation', { name: 'アイテム一覧' }));
    fireEvent.click(nav.getByRole('button', { name: /治具A/ }));
    const places = within(screen.getByRole('region', { name: '置き場所' }));
    const restockInput = places.getByLabelText('補充');
    const restockForm = within(restockInput.closest('form')!);
    const submit = () => act(async () => { fireEvent.click(restockForm.getByRole('button', { name: '補充' })); });

    // Failure followed by retry with the same quantity reuses the same key.
    mutations.restock.mutateAsync.mockRejectedValueOnce(new Error('通信が切れました'));
    fireEvent.change(restockInput, { target: { value: '3' } });
    await submit();
    const firstKey = mutations.restock.mutateAsync.mock.calls[0]?.[0]?.idempotencyKey;
    expect(firstKey).toEqual(expect.any(String));

    await submit();
    expect(mutations.restock.mutateAsync.mock.calls[1]?.[0]).toEqual({ id: 'comp-1', quantity: 3, idempotencyKey: firstKey });

    // After success, submitting the same quantity uses a fresh key.
    fireEvent.change(restockInput, { target: { value: '3' } });
    await submit();
    const afterSuccessKey = mutations.restock.mutateAsync.mock.calls[2]?.[0]?.idempotencyKey;
    expect(afterSuccessKey).not.toBe(firstKey);

    // Changing the quantity after failure resets the key (even if stepped back to the same number).
    mutations.restock.mutateAsync.mockRejectedValueOnce(new Error('通信が切れました'));
    fireEvent.change(restockInput, { target: { value: '4' } });
    await submit();
    const failedKey = mutations.restock.mutateAsync.mock.calls[3]?.[0]?.idempotencyKey;
    fireEvent.click(restockForm.getByRole('button', { name: '1増やす' }));
    fireEvent.click(restockForm.getByRole('button', { name: '1減らす' }));
    await submit();
    const afterChangeKey = mutations.restock.mutateAsync.mock.calls[4]?.[0]?.idempotencyKey;
    expect(afterChangeKey).not.toBe(failedKey);

    // Reopening the same item keeps the pending restock key for the remaining input.
    mutations.restock.mutateAsync.mockRejectedValueOnce(new Error('通信が切れました'));
    fireEvent.change(restockInput, { target: { value: '2' } });
    await submit();
    const sameItemKey = mutations.restock.mutateAsync.mock.calls[5]?.[0]?.idempotencyKey;
    fireEvent.click(nav.getByRole('button', { name: /治具A/ }));
    await submit();
    expect(mutations.restock.mutateAsync.mock.calls[6]?.[0]).toEqual({ id: 'comp-1', quantity: 2, idempotencyKey: sameItemKey });

    // Switching to another item and back resets the key.
    mutations.restock.mutateAsync.mockRejectedValueOnce(new Error('通信が切れました'));
    fireEvent.change(restockInput, { target: { value: '2' } });
    await submit();
    const beforeSwitchKey = mutations.restock.mutateAsync.mock.calls[7]?.[0]?.idempotencyKey;
    fireEvent.click(nav.getByRole('button', { name: /ItemlistRaspi 7/ }));
    fireEvent.click(nav.getByRole('button', { name: /治具A/ }));
    const reopenedInput = within(screen.getByRole('region', { name: '置き場所' })).getByLabelText('補充');
    fireEvent.change(reopenedInput, { target: { value: '2' } });
    await act(async () => { fireEvent.click(within(reopenedInput.closest('form')!).getByRole('button', { name: '補充' })); });
    const afterSwitchKey = mutations.restock.mutateAsync.mock.calls[8]?.[0]?.idempotencyKey;
    expect(afterSwitchKey).not.toBe(beforeSwitchKey);
  });

  it('tracks restock idempotency keys independently per compartment', async () => {
    const original = vi.mocked(useInventoryItems).getMockImplementation()!;
    const data = original().data!;
    const first = data[0]!;
    const secondCompartment = { ...first.compartments[0]!, id: 'comp-2', drawerNumber: 2, labelNumber: 43, itemTagUid: 'tag-2' };
    vi.mocked(useInventoryItems).mockReturnValue({ data: [{ ...first, compartments: [first.compartments[0]!, secondCompartment] }, ...data.slice(1)] } as never);
    try {
      render(<InventoryItemEditTab accessPassword="2520" />);
      fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
      const places = within(screen.getByRole('region', { name: '置き場所' }));
      const [input1, input2] = places.getAllByLabelText('補充');
      const [submit1, submit2] = places.getAllByRole('button', { name: '補充' });

      mutations.restock.mutateAsync.mockRejectedValueOnce(new Error('通信が切れました'));
      fireEvent.change(input1!, { target: { value: '3' } });
      await act(async () => { fireEvent.click(submit1!); });
      const comp1Key = mutations.restock.mutateAsync.mock.calls[0]?.[0]?.idempotencyKey;

      // Restocking another compartment does not overwrite comp-1's pending retry key.
      fireEvent.change(input2!, { target: { value: '5' } });
      await act(async () => { fireEvent.click(submit2!); });
      expect(mutations.restock.mutateAsync.mock.calls[1]?.[0]).toEqual({ id: 'comp-2', quantity: 5, idempotencyKey: expect.any(String) });
      expect(mutations.restock.mutateAsync.mock.calls[1]?.[0]?.idempotencyKey).not.toBe(comp1Key);

      await act(async () => { fireEvent.click(submit1!); });
      expect(mutations.restock.mutateAsync.mock.calls[2]?.[0]).toEqual({ id: 'comp-1', quantity: 3, idempotencyKey: comp1Key });
    } finally {
      vi.mocked(useInventoryItems).mockImplementation(original);
    }
  });

  it.each([null, 4, 5, 6])('allows ordered only at or below threshold %s and clears a saved threshold', async point => {
    const original = vi.mocked(useInventoryItems).getMockImplementation()!;
    const data = original().data!;
    const first = data[0];
    vi.mocked(useInventoryItems).mockReturnValue({ data: [{ ...first, compartments: [{ ...first.compartments[0], reorderPoint: point, reorderedAt: point === 6 ? '2026-11-04T00:00:00Z' : null }] }] } as never);
    try {
      render(<InventoryItemEditTab accessPassword="2520" />);
      fireEvent.click(screen.getByRole('button', { name: /治具A/ }));
      const places = within(screen.getByRole('region', { name: '置き場所' }));
      const ordered = places.getByRole('button', { name: '発注済み' });
      expect(ordered).toHaveAttribute('aria-pressed', point === 6 ? 'true' : 'false');
      expect(ordered).toHaveClass('!border-inv-blue', point === 6 ? '!bg-inv-blue' : '!bg-inv-blue/10');
      if (point == null || point < 5) expect(ordered).toBeDisabled();
      else {
        expect(ordered).toBeEnabled();
        await act(async () => { fireEvent.click(ordered); });
        expect(mutations.setOrdered.mutateAsync).toHaveBeenCalledWith({ id: 'comp-1', ordered: point !== 6 });
      }
      if (point !== null) {
        fireEvent.change(places.getByLabelText('発注点'), { target: { value: '' } });
        await act(async () => { fireEvent.click(within(places.getByLabelText('発注点').closest('form')!).getByRole('button', { name: '保存' })); });
        expect(mutations.setReorderPoint.mutateAsync).toHaveBeenCalledWith({ id: 'comp-1', reorderPoint: null });
      }
    } finally { vi.mocked(useInventoryItems).mockImplementation(original); }
  });

  it('stably prioritizes items with any low-stock compartment in all, department and shelf lists', () => {
    const original = vi.mocked(useInventoryItems).getMockImplementation()!;
    const first = original().data![0];
    const make = (id: string, shelfNumber: number, low: boolean, ordered: boolean) => ({ ...first, id, name: id, compartments: [{ ...first.compartments[0], id: `place-${id}`, area: '機械課 北', shelfNumber, reorderPoint: low ? 5 : null, reorderedAt: ordered ? '2026-11-04T00:00:00Z' : null }] });
    const items = [make('ordinary-a', 1, false, false), make('low-a', 1, true, false), make('low-b', 2, true, true), make('ordinary-b', 2, false, false)];
    // The first compartment can be healthy while another place needs a reorder.
    items[2].compartments.unshift({ ...items[2].compartments[0], id: 'healthy', reorderPoint: null });
    vi.mocked(useInventoryItems).mockReturnValue({ data: items } as never);
    try {
      render(<InventoryItemEditTab accessPassword="2520" />);
      const list = within(screen.getByRole('navigation', { name: 'アイテム一覧' }));
      const names = () => list.getAllByRole('button').map(button => items.find(item => button.textContent?.includes(item.name))?.name).filter(Boolean);
      expect(names()).toEqual(['low-a', 'low-b', 'ordinary-a', 'ordinary-b']);
      fireEvent.click(list.getByRole('button', { name: '機械課 4件' }));
      expect(names()).toEqual(['low-a', 'low-b', 'ordinary-a', 'ordinary-b']);
      fireEvent.click(list.getByRole('button', { name: '機械課 北・棚1 2件' }));
      expect(names()).toEqual(['low-a', 'ordinary-a']);
    } finally { vi.mocked(useInventoryItems).mockImplementation(original); }
  });

  it('places red items before blue items even when the blue shelf comes first', () => {
    const original = vi.mocked(useInventoryItems).getMockImplementation()!;
    const first = original().data![0];
    const items = [true, false].map((ordered, i) => ({ ...first, id: `item-${i}`, name: ordered ? 'blue' : 'red', compartments: [{ ...first.compartments[0], id: `place-${i}`, shelfNumber: i + 1, reorderPoint: 5, reorderedAt: ordered ? '2026-11-04T00:00:00Z' : null }] }));
    vi.mocked(useInventoryItems).mockReturnValue({ data: items } as never);
    try {
      render(<InventoryItemEditTab accessPassword="2520" />);
      const list = within(screen.getByRole('navigation', { name: 'アイテム一覧' }));
      expect(list.getAllByRole('button', { name: /red|blue/ }).map(button => button.textContent)).toEqual([
        expect.stringContaining('red'), expect.stringContaining('blue'),
      ]);
    } finally { vi.mocked(useInventoryItems).mockImplementation(original); }
  });

  it('searches padded labels, highlights matches and selects shelves in the tree', () => {
    render(<InventoryItemEditTab accessPassword="2520" />);
    const list = within(screen.getByRole('navigation', { name: 'アイテム一覧' }));
    fireEvent.change(list.getByLabelText('品名・型式・番号で探す'), { target: { value: '００４２' } });
    expect(list.getByRole('button', { name: /治具A/ })).toHaveTextContent('0042');
    expect(list.queryByRole('button', { name: /ItemlistRaspi/ })).not.toBeInTheDocument();
    expect(list.getByText('0042').tagName).toBe('MARK');
    fireEvent.click(list.getByRole('button', { name: `${area}・棚1 1件` }));
    expect(list.getByRole('button', { name: `${area}・棚1 1件` })).toHaveAttribute('aria-pressed', 'true');
    expect(list.queryByRole('heading', { level: 3 })).not.toBeInTheDocument();
    fireEvent.change(list.getByLabelText('品名・型式・番号で探す'), { target: { value: '治具' } });
    expect(list.getByText('治具').tagName).toBe('MARK');
    expect(list.getByRole('button', { name: 'すべて 1件' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(list.getByRole('button', { name: '消す' }));
    expect(list.getByLabelText('品名・型式・番号で探す')).toHaveValue('');
    expect(list.getByRole('button', { name: /ItemlistRaspi/ })).toBeInTheDocument();
  });

  it('filters departments and scopes the board by the first placement, not imported area', () => {
    const original = vi.mocked(useInventoryItems).getMockImplementation()!;
    const data = original().data!;
    vi.mocked(useInventoryItems).mockReturnValue({ data: [
      { ...data[0], area: '機械課', compartments: [{ ...data[0].compartments[0], area: '生産技術課 北' }, { ...data[0].compartments[0], id: 'c2', area: '機械課 南' }] }, data[1],
    ] } as never);
    try {
      render(<InventoryItemEditTab accessPassword="2520" />);
      const list = within(screen.getByRole('navigation', { name: 'アイテム一覧' }));
      fireEvent.click(list.getByRole('button', { name: '生産技術課 1件' }));
      expect(list.queryByRole('button', { name: /ItemlistRaspi/ })).not.toBeInTheDocument();
      fireEvent.click(list.getByRole('button', { name: /治具A/ }));
      expect(screen.getByText('生産技術課の選択肢')).toBeInTheDocument();
      expect(useInventoryToolFieldOptions).toHaveBeenLastCalledWith(true, 'seigi');
      fireEvent.click(screen.getByRole('button', { name: 'まとめて直す' }));
      expect(useInventoryToolFieldValues).toHaveBeenLastCalledWith('2520', true, true, 'seigi');
    } finally { vi.mocked(useInventoryItems).mockImplementation(original); }
  });

  it('keeps empty tree nodes visible and counts after search and provisional filtering', () => {
    render(<InventoryItemEditTab accessPassword="2520" />);
    const list = within(screen.getByRole('navigation', { name: 'アイテム一覧' }));
    fireEvent.click(list.getByRole('button', { name: '仮名だけ 1件' }));
    const shelf = list.getByRole('button', { name: `${area}・棚1 0件` });
    expect(shelf).toHaveClass('opacity-[0.32]');
    expect(list.getByRole('button', { name: 'すべて 1件' })).toBeInTheDocument();
    expect(list.queryByRole('button', { name: /治具A/ })).not.toBeInTheDocument();
    fireEvent.click(shelf);
    expect(list.getByText('見つかりません')).toBeInTheDocument();
    fireEvent.change(list.getByLabelText('品名・型式・番号で探す'), { target: { value: '治具' } });
    expect(list.getByRole('button', { name: 'すべて 0件' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(list.getByRole('button', { name: '仮名だけ 1件' }));
    expect(list.getByText('治具').tagName).toBe('MARK');
    expect(list.getByRole('button', { name: `${area}・棚1 1件` })).not.toHaveClass('opacity-[0.32]');
  });

  it('shows shelf headings for a department and keeps deletion in its confirmation flow', async () => {
    render(<InventoryItemEditTab accessPassword="2520" />);
    const list = within(screen.getByRole('navigation', { name: 'アイテム一覧' }));
    fireEvent.click(list.getByRole('button', { name: `${area} 1件` }));
    expect(list.getByRole('heading', { level: 3, name: `${area}・棚1 1件` })).toBeInTheDocument();
    fireEvent.click(list.getByRole('button', { name: /治具A/ }));
    expect(screen.getByRole('heading', { name: '治具A' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'アイテムを削除' }));
    expect(mutations.deleteItem.mutateAsync).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'やめる' }));
    expect(screen.queryByRole('button', { name: '削除する' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'アイテムを削除' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '削除する' })); });
    expect(mutations.deleteItem.mutateAsync).toHaveBeenCalledWith('item-1');
  });

  it('keeps replacement open with the usage location and accepts a different manual UID', async () => {
    mutations.replaceTag.mutateAsync.mockRejectedValueOnce({ response: { data: { message: 'このUIDは既に使用されています', details: { usedBy: { itemName: 'ドリル', area: '生産技術課 北', shelfNumber: 2, drawerNumber: 3 } } } } });
    render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
    expect(screen.getByText('タグ …tag-1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'タグを交換' }));
    expect(screen.getByText('新しい品物タグをかざす')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'IDを手で入れる' }));
    fireEvent.change(screen.getByLabelText('タグのID'), { target: { value: 'used' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '使う' })); });
    expect(screen.getByRole('alert')).toHaveTextContent('このタグは「ドリル」（生産技術課 北・棚2・引き出し3）で使っています。別のタグをかざしてください');
    expect(screen.getByText('新しい品物タグをかざす')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('タグのID'), { target: { value: 'new-12345' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '使う' })); });
    expect(screen.queryByText('新しい品物タグをかざす')).not.toBeInTheDocument();
    expect(screen.getByText(`${area}・棚1・引き出し1 のタグを交換しました`)).toBeInTheDocument();
    expect(screen.getByText('古いタグは使えなくなりました')).toBeInTheDocument();
    expect(screen.getByText('…12345')).toBeInTheDocument();
  });

  it('shows タグなし as the old UID when binding a replacement to an untagged place', async () => {
    const original = vi.mocked(useInventoryItems).getMockImplementation()!;
    const data = original().data!;
    vi.mocked(useInventoryItems).mockReturnValue({ data: [{ ...data[0], compartments: [{ ...data[0].compartments[0], itemTagUid: null }] }] } as never);
    try {
      render(<InventoryItemEditTab accessPassword="2520" />);
      fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
      fireEvent.click(screen.getByRole('button', { name: 'タグを交換' }));
      fireEvent.click(screen.getByRole('button', { name: 'IDを手で入れる' }));
      fireEvent.change(screen.getByLabelText('タグのID'), { target: { value: 'new-12345' } });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '使う' })); });
      expect(screen.getByText('タグを交換しました')).toHaveTextContent('タグなし→…12345');
      expect(screen.queryByText('古いタグは使えなくなりました')).not.toBeInTheDocument();
    } finally { vi.mocked(useInventoryItems).mockImplementation(original); }
  });

  it('rotates the selected photo with its parent and photo IDs', async () => {
    render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '写真1を右に回す' })); });
    expect(vi.mocked(useInventoryMutations)().rotateItemPhoto.mutateAsync).toHaveBeenCalledWith({ itemId: 'item-1', photoId: 'photo-1' });
  });

  it.each([['250', 250], ['0', 0], ['', null]])('saves the unit price %s using item details', async (value, expected) => {
    const current = vi.mocked(useInventoryItems)();
    vi.mocked(useInventoryItems).mockReturnValue({ ...current, data: current.data?.map(item => ({ ...item, unitPrice: 100 })) } as never);
    render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
    const input = screen.getByRole('spinbutton', { name: '単価' });
    expect(input).toHaveAttribute('max', '10000000');
    expect(screen.getByText('円 / 個')).toBeInTheDocument();
    fireEvent.change(input, { target: { value } });
    await act(async () => { fireEvent.click(within(input.closest('form')!).getByRole('button', { name: '保存', exact: true })); });
    expect(mutations.updateItemDetails.mutateAsync).toHaveBeenCalledWith({ itemId: 'item-1', details: { unitPrice: expected } });
    vi.mocked(useInventoryItems).mockReturnValue(current);
  });

  it.each([false, true])('keeps region text in the form without saving automatically (edited: %s)', async edited => {
    render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
    fireEvent.click(screen.getByRole('button', { name: '写真1を拡大' }));
    const dialog = within(screen.getByRole('dialog', { name: '在庫写真' }));
    fireEvent.load(dialog.getByRole('img'));
    const surface = dialog.getByRole('application', { name: '文字を囲む' });
    surface.setPointerCapture = vi.fn();
    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 100, height: 100 } as DOMRect);
    await act(async () => {
      fireEvent.pointerDown(surface, { button: 0, clientX: 10, clientY: 10 });
      fireEvent.pointerUp(surface, { clientX: 80, clientY: 40 });
    });
    expect(readInventoryPhotoRegion).toHaveBeenCalledWith(expect.objectContaining({ source: 'item', itemId: 'item-1', photoId: 'photo-1' }), '2520', expect.any(AbortSignal));
    fireEvent.click(dialog.getByRole('button', { name: '型式に入れる' }));
    expect(dialog.getByRole('textbox', { name: '型式の値' })).toHaveValue('OCR-MODEL');
    const value = edited ? '手入力で修正した型式' : 'OCR-MODEL';
    if (edited) fireEvent.change(dialog.getByRole('textbox', { name: '型式の値' }), { target: { value } });
    fireEvent.click(dialog.getByRole('button', { name: '閉じる' }));
    expect(screen.getByLabelText('型式の値')).toHaveValue(value);
    expect(mutations.updateItemDetails.mutateAsync).not.toHaveBeenCalled();
    await act(async () => { fireEvent.mouseDown(screen.getByRole('button', { name: '型式を確定' })); });
    expect(mutations.updateItemDetails.mutateAsync).toHaveBeenCalledWith({ itemId: 'item-1', details: { model: value } });
  });

  it('moves a compartment to another drawer in the same area', async () => {
    render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
    fireEvent.click(screen.getByRole('button', { name: '別の引き出しへ移す' }));

    expect(screen.queryByRole('button', { name: '棚1 引き出し1' })).not.toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '棚1 引き出し2' })); });

    expect(mutations.move.mutateAsync).toHaveBeenCalledWith({ id: 'comp-1', drawerId: 'drawer-2' });
    expect(screen.getByText('棚1 / 引き出し2 へ移しました')).toBeInTheDocument();
  });

  it('adds another drawer with a held tag and a keypad count', async () => {
    const view = render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
    fireEvent.click(screen.getByRole('button', { name: '別の引き出しにも置く' }));
    expect(screen.getByRole('button', { name: '引き出し1' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '引き出し2' }));

    nfc.event = { uid: 'new-tag', eventId: 5, timestamp: new Date().toISOString() } as NfcEvent;
    view.rerender(<InventoryItemEditTab accessPassword="2520" />);
    expect(await screen.findByText('new-tag')).toBeInTheDocument();
    const keypad = screen.getByRole('group', { name: '入っている数のテンキー' });
    fireEvent.click(Array.from(keypad.querySelectorAll('button')).find((button) => button.textContent === '4')!);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'この引き出しを追加する' })); });

    expect(mutations.bindCompartment.mutateAsync).toHaveBeenCalledWith({ itemId: 'item-1', shelfId: 'shelf-1', drawerId: 'drawer-2', itemTagUid: 'new-tag', initialQuantity: 4 });
  });

  it('changes the unit the item is counted in', async () => {
    render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
    expect(screen.getByRole('button', { name: '個' })).toHaveAttribute('aria-pressed', 'true');

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'ケース' })); });

    expect(mutations.setItemUnit.mutateAsync).toHaveBeenCalledWith({ itemId: 'item-1', unit: 'ケース' });
    expect(screen.getByText('単位を「ケース」にしました')).toBeInTheDocument();
  });

  it('changes one field of the open item with a tap and can take it back', async () => {
    render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
    const makers = within(screen.getByRole('group', { name: 'メーカー' }));
    expect(makers.getByRole('button', { name: 'OSG' })).toHaveAttribute('aria-pressed', 'true');

    await act(async () => { fireEvent.click(makers.getByRole('button', { name: '京セラ' })); });
    expect(mutations.updateItemDetails.mutateAsync).toHaveBeenCalledWith({ itemId: 'item-1', details: { maker: 'OSG・京セラ' } });
    expect(screen.getByRole('status')).toHaveTextContent('メーカーを「OSG・京セラ」にしました');

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '元に戻す' })); });
    expect(mutations.updateItemDetails.mutateAsync).toHaveBeenLastCalledWith({ itemId: 'item-1', details: { maker: 'OSG' } });
    expect(screen.queryByRole('button', { name: '元に戻す' })).not.toBeInTheDocument();
  });


  it('pages photos without reordering and keeps deletion and photo actions available', async () => {
    const original = vi.mocked(useInventoryItems).getMockImplementation()!;
    const data = original().data!;
    vi.mocked(useInventoryItems).mockReturnValue({ data: [{ ...data[0], photos: [...data[0].photos, { id: 'photo-2', photoIndex: 2, photoUrl: '/p/2.jpg', originalFilename: 'b.jpg' }] }], isLoading: false } as never);
    try {
      render(<InventoryItemEditTab accessPassword="2520" />);
      fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
      expect(screen.getByRole('button', { name: '前の写真' })).toHaveClass('bottom-2', 'left-2');
      expect(screen.getByRole('button', { name: '次の写真' })).toHaveClass('bottom-2', 'left-[60px]');
      fireEvent.click(screen.getByRole('button', { name: '次の写真' }));
      expect(within(screen.getByRole('region', { name: '写真' })).getByAltText('b.jpg')).toBeInTheDocument();
      expect(screen.getByText('2/2')).toBeInTheDocument();
      expect(mutations.reorderItemPhotos.mutateAsync).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'アイテムを削除' })).toBeVisible();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '写真2を前へ' })); });
      expect(mutations.reorderItemPhotos.mutateAsync).toHaveBeenCalledWith({ itemId: 'item-1', photoIds: ['photo-2', 'photo-1'] });
      fireEvent.click(screen.getByRole('button', { name: '写真2を削除' }));
      expect(mutations.deleteItemPhoto.mutateAsync).not.toHaveBeenCalled();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '削除' })); });
      expect(mutations.deleteItemPhoto.mutateAsync).toHaveBeenCalledWith({ itemId: 'item-1', photoId: 'photo-2' });
      fireEvent.click(screen.getByRole('button', { name: '次の写真' }));
      expect(screen.getByText('1/2')).toBeInTheDocument();
    } finally { vi.mocked(useInventoryItems).mockImplementation(original); }
  });


  it('keeps successive selections while a details save is pending and sends them in order', async () => {
    let finish!: (value: object) => void;
    mutations.updateItemDetails.mutateAsync.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
    const makers = within(screen.getByRole('group', { name: 'メーカー' }));
    await act(async () => { fireEvent.click(makers.getByRole('button', { name: '京セラ' })); });
    fireEvent.click(makers.getByRole('button', { name: 'OSG' }));
    expect(makers.getByRole('textbox', { name: 'メーカーの値' })).toHaveValue('京セラ');
    expect(mutations.updateItemDetails.mutateAsync).toHaveBeenCalledTimes(1);
    await act(async () => { finish({}); });
    expect(mutations.updateItemDetails.mutateAsync.mock.calls.map(([input]) => input.details.maker)).toEqual(['OSG・京セラ', '京セラ']);
  });

  it('restores the previous field value when saving a toggle fails', async () => {
    mutations.updateItemDetails.mutateAsync.mockRejectedValueOnce(new Error('保存できません'));
    render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
    const makers = within(screen.getByRole('group', { name: 'メーカー' }));
    await act(async () => { fireEvent.click(makers.getByRole('button', { name: '京セラ' })); });
    expect(makers.getByRole('textbox', { name: 'メーカーの値' })).toHaveValue('OSG');
    expect(makers.getByRole('alert')).toHaveTextContent('保存できません');
  });

  it('keeps a deselection that matches the cache until all saves for that field settle', async () => {
    const original = vi.mocked(useInventoryItems).getMockImplementation()!;
    const data = original().data!;
    const finishes: Array<(value: object) => void> = [];
    mutations.updateItemDetails.mutateAsync.mockImplementation(() => new Promise((resolve) => { finishes.push(resolve); }));
    const view = render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
    const makers = within(screen.getByRole('group', { name: 'メーカー' }));
    const publishMaker = (maker: string) => {
      vi.mocked(useInventoryItems).mockReturnValue({ data: [{ ...data[0], maker }, data[1]], isLoading: false } as never);
      view.rerender(<InventoryItemEditTab accessPassword="2520" />);
    };
    try {
      await act(async () => { fireEvent.click(makers.getByRole('button', { name: '京セラ' })); });
      fireEvent.click(makers.getByRole('button', { name: '京セラ' }));
      expect(makers.getByRole('textbox', { name: 'メーカーの値' })).toHaveValue('OSG');
      expect(mutations.updateItemDetails.mutateAsync).toHaveBeenCalledTimes(1);

      // The first refetch contains the selection that the second queued save removes.
      publishMaker('OSG・京セラ');
      await act(async () => { finishes[0]({}); });
      expect(makers.getByRole('button', { name: '京セラ' })).toHaveAttribute('aria-pressed', 'false');
      expect(makers.getByRole('textbox', { name: 'メーカーの値' })).toHaveValue('OSG');
      fireEvent.click(makers.getByRole('button', { name: 'OSG' }));
      expect(makers.getByRole('textbox', { name: 'メーカーの値' })).toHaveValue('');

      publishMaker('OSG');
      await act(async () => { finishes[1]({}); });
      expect(makers.getByRole('textbox', { name: 'メーカーの値' })).toHaveValue('');
      expect(mutations.updateItemDetails.mutateAsync.mock.calls.map(([input]) => input.details.maker)).toEqual(['OSG・京セラ', 'OSG', '']);
      publishMaker('');
      await act(async () => { finishes[2]({}); });
      // Once settled, later server changes must be visible again.
      publishMaker('京セラ');
      expect(makers.getByRole('textbox', { name: 'メーカーの値' })).toHaveValue('京セラ');
    } finally { vi.mocked(useInventoryItems).mockImplementation(original); }
  });

  it('drops a failed optimistic field and uses the latest server value', async () => {
    const original = vi.mocked(useInventoryItems).getMockImplementation()!;
    const data = original().data!;
    let fail!: (reason: Error) => void;
    mutations.updateItemDetails.mutateAsync.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    const view = render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
    const makers = within(screen.getByRole('group', { name: 'メーカー' }));
    try {
      await act(async () => { fireEvent.click(makers.getByRole('button', { name: '京セラ' })); });
      vi.mocked(useInventoryItems).mockReturnValue({ data: [{ ...data[0], maker: '京セラ' }], isLoading: false } as never);
      view.rerender(<InventoryItemEditTab accessPassword="2520" />);
      await act(async () => { fail(new Error('保存できません')); });
      expect(makers.getByRole('textbox', { name: 'メーカーの値' })).toHaveValue('京セラ');
      expect(makers.getByRole('alert')).toHaveTextContent('保存できません');
    } finally { vi.mocked(useInventoryItems).mockImplementation(original); }
  });

  it('resets optimistic fields when switching items while a save is pending', async () => {
    let finish!: (value: object) => void;
    mutations.updateItemDetails.mutateAsync.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    render(<InventoryItemEditTab accessPassword="2520" />);
    const list = within(screen.getByRole('navigation', { name: 'アイテム一覧' }));
    fireEvent.click(list.getByRole('button', { name: /治具A/ }));
    await act(async () => { fireEvent.click(within(screen.getByRole('group', { name: 'メーカー' })).getByRole('button', { name: '京セラ' })); });
    fireEvent.click(list.getByRole('button', { name: /ItemlistRaspi 7/ }));
    expect(within(screen.getByRole('group', { name: 'メーカー' })).getByRole('textbox', { name: 'メーカーの値' })).toHaveValue('');
    await act(async () => { finish({}); });
    expect(within(screen.getByRole('group', { name: 'メーカー' })).getByRole('textbox', { name: 'メーカーの値' })).toHaveValue('');
    expect(screen.queryByText('メーカーを「OSG・京セラ」にしました')).not.toBeInTheDocument();
    fireEvent.click(list.getByRole('button', { name: /治具A/ }));
    expect(within(screen.getByRole('group', { name: 'メーカー' })).getByRole('textbox', { name: 'メーカーの値' })).toHaveValue('OSG');
  });

  it('removes a selected component from a joined field', async () => {
    const original = vi.mocked(useInventoryItems).getMockImplementation()!;
    const data = original().data!;
    vi.mocked(useInventoryItems).mockReturnValue({ data: [{ ...data[0], maker: 'OSG・京セラ' }], isLoading: false } as never);
    try {
      render(<InventoryItemEditTab accessPassword="2520" />);
      fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
      const makers = within(screen.getByRole('group', { name: 'メーカー' }));
      expect(makers.getByRole('button', { name: '京セラ' })).toHaveAttribute('aria-pressed', 'true');
      await act(async () => { fireEvent.click(makers.getByRole('button', { name: 'OSG' })); });
      expect(mutations.updateItemDetails.mutateAsync).toHaveBeenCalledWith({ itemId: 'item-1', details: { maker: '京セラ' } });
    } finally { vi.mocked(useInventoryItems).mockImplementation(original); }
  });

  it('keeps a registered item named: a second tap or an emptied field does not clear the name', async () => {
    render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
    const names = within(screen.getByRole('group', { name: '名前' }));

    fireEvent.click(names.getByRole('button', { name: '治具A' }));
    fireEvent.change(names.getByRole('textbox', { name: '名前の値' }), { target: { value: '' } });
    fireEvent.blur(names.getByRole('textbox', { name: '名前の値' }));

    expect(mutations.updateItemDetails.mutateAsync).not.toHaveBeenCalled();
    expect(names.getByRole('textbox', { name: '名前の値' })).toHaveValue('治具A');
  });

  it('marks provisional names, lists only those on request, and names one from the board', async () => {
    render(<InventoryItemEditTab accessPassword="2520" />);
    const list = within(screen.getByRole('navigation', { name: 'アイテム一覧' }));
    fireEvent.click(list.getByRole('button', { name: '仮名だけ 1件' }));
    expect(list.queryByRole('button', { name: /治具A/ })).not.toBeInTheDocument();

    fireEvent.click(list.getByRole('button', { name: /ItemlistRaspi 7/ }));
    const names = within(screen.getByRole('group', { name: '名前' }));
    expect(names.getByRole('textbox', { name: '名前の値' })).toHaveValue('');
    await act(async () => { fireEvent.click(names.getByRole('button', { name: 'チップ' })); });

    expect(mutations.updateItemDetails.mutateAsync).toHaveBeenCalledWith({ itemId: 'item-2', details: { name: 'チップ' } });
  });

  it('asks before deleting the item', async () => {
    render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));

    fireEvent.click(screen.getByRole('button', { name: 'アイテムを削除' }));
    expect(mutations.deleteItem.mutateAsync).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '削除する' })); });

    expect(mutations.deleteItem.mutateAsync).toHaveBeenCalledWith('item-1');
  });

  it('shows an item deletion failure inside the confirmation overlay', async () => {
    mutations.deleteItem.mutateAsync.mockRejectedValueOnce(new Error('削除できません'));
    render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
    fireEvent.click(screen.getByRole('button', { name: 'アイテムを削除' }));
    const overlay = screen.getByRole('button', { name: '削除する' }).closest('.absolute')!;
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '削除する' })); });
    expect(within(overlay as HTMLElement).getByRole('alert')).toHaveTextContent('削除できません');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('button', { name: '削除する' })).toBeEnabled();
  });

  it('keeps a photo error visible inside its confirmation overlay', async () => {
    mutations.reorderItemPhotos.mutateAsync.mockRejectedValueOnce(new Error('写真を変更できません'));
    const original = vi.mocked(useInventoryItems).getMockImplementation()!;
    const data = original().data!;
    vi.mocked(useInventoryItems).mockReturnValue({ data: [{ ...data[0], photos: [...data[0].photos, { ...data[0].photos[0], id: 'photo-2' }] }], isLoading: false } as never);
    try {
      render(<InventoryItemEditTab accessPassword="2520" />);
      fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '写真1を後ろへ' })); });
      fireEvent.click(screen.getByRole('button', { name: '写真1を削除' }));
      const overlay = screen.getByRole('button', { name: '削除' }).closest('.absolute')!;
      expect(within(overlay as HTMLElement).getByRole('alert')).toHaveTextContent('写真を変更できません');
      expect(screen.getAllByRole('alert')).toHaveLength(1);
    } finally { vi.mocked(useInventoryItems).mockImplementation(original); }
  });
  it('opens a registered item by NFC even when it is filtered out', async () => {
    vi.mocked(resolveInventoryTag).mockResolvedValue({ kind: 'ITEM', compartment: { item: { id: 'item-1' } } } as never);
    const view = render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.change(screen.getByLabelText('品名・型式・番号で探す'), { target: { value: '見つからない名前' } });
    nfc.event = { uid: 'tag-1', eventId: 1, timestamp: '2026-10-08' } as NfcEvent;
    await act(async () => { view.rerender(<InventoryItemEditTab accessPassword="2520" />); });
    expect(resolveInventoryTag).toHaveBeenCalledWith('tag-1', 'mishima');
    expect(screen.getByRole('heading', { name: '治具A' })).toBeInTheDocument();
    expect(screen.getByText('品物を開きました')).toBeInTheDocument();
  });
  it('ignores a tag lookup that answers after an item was picked by hand', async () => {
    let answer: (tag: unknown) => void = () => undefined;
    vi.mocked(resolveInventoryTag).mockReturnValue(new Promise((resolve) => { answer = resolve; }) as never);
    const view = render(<InventoryItemEditTab accessPassword="2520" />);
    nfc.event = { uid: 'tag-1', eventId: 1, timestamp: '2026-10-08' } as NfcEvent;
    await act(async () => { view.rerender(<InventoryItemEditTab accessPassword="2520" />); });
    fireEvent.click(screen.getAllByRole('button', { pressed: false }).find((button) => button.textContent?.includes('治具A'))!);
    await act(async () => { answer({ kind: 'ITEM', compartment: { item: { id: 'item-1' } } }); });
    expect(screen.queryByText('品物を開きました')).not.toBeInTheDocument();
  });

  it.each([['QUANTITY', '数量タグです'], ['RESTOCK', '補充タグです'], [null, '未登録のタグです']])('only reports %s tags without changing the open item', async (kind, message) => {
    vi.mocked(resolveInventoryTag).mockResolvedValue(kind ? { kind, compartment: null } as never : null);
    const view = render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
    nfc.event = { uid: 'other-tag', eventId: 1, timestamp: '2026-10-08' } as NfcEvent;
    await act(async () => { view.rerender(<InventoryItemEditTab accessPassword="2520" />); });
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '治具A' })).toBeInTheDocument();
    expect(mutations.replaceTag.mutateAsync).not.toHaveBeenCalled();
  });

  it('replaces the tag of the selected compartment with the next held UID', async () => {
    const view = render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
    fireEvent.click(screen.getByRole('button', { name: 'タグを交換' }));
    nfc.event = { uid: 'replacement', eventId: 2, timestamp: '2026-10-08' } as NfcEvent;
    await act(async () => { view.rerender(<InventoryItemEditTab accessPassword="2520" />); });
    expect(mutations.replaceTag.mutateAsync).toHaveBeenCalledWith({ id: 'comp-1', uid: 'replacement' });
    expect(resolveInventoryTag).not.toHaveBeenCalled();
    expect(screen.getByText('タグを交換しました')).toBeInTheDocument();
  });

  it('shows a failed tag replacement at the scanner and keeps waiting', async () => {
    mutations.replaceTag.mutateAsync.mockRejectedValue({ response: { data: { errorCode: 'TAG_ALREADY_REGISTERED', message: 'このタグは使用中です' } } });
    const view = render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
    fireEvent.click(screen.getByRole('button', { name: 'タグを交換' }));
    nfc.event = { uid: 'used', eventId: 2, timestamp: '2026-10-08' } as NfcEvent;
    await act(async () => { view.rerender(<InventoryItemEditTab accessPassword="2520" />); });
    expect(screen.getByRole('region', { name: '置き場所' })).toContainElement(screen.getByRole('alert'));
    expect(screen.getByRole('alert')).toHaveTextContent('このタグは使用中です');
    expect(screen.getByText('新しい品物タグをかざす')).toBeInTheDocument();
  });

  it('refreshes a stale item list when a registered tag belongs to an item missing from the cache', async () => {
    const original = vi.mocked(useInventoryItems).getMockImplementation()!;
    const loaded = original();
    const refetch = vi.fn().mockImplementation(async () => {
      vi.mocked(useInventoryItems).mockReturnValue(loaded);
      return { data: loaded.data };
    });
    vi.mocked(useInventoryItems).mockReturnValue({ data: [], isLoading: false, refetch } as never);
    vi.mocked(resolveInventoryTag).mockResolvedValue({ kind: 'ITEM', compartment: { item: { id: 'item-1' } } } as never);
    try {
      const view = render(<InventoryItemEditTab accessPassword="2520" />);
      nfc.event = { uid: 'tag-1', eventId: 1, timestamp: '2026-10-08' } as NfcEvent;
      await act(async () => { view.rerender(<InventoryItemEditTab accessPassword="2520" />); });
      expect(refetch).toHaveBeenCalledWith({ throwOnError: true });
      expect(screen.getByRole('heading', { name: '治具A' })).toBeInTheDocument();
    } finally { vi.mocked(useInventoryItems).mockImplementation(original); }
  });

  it('ignores item-opening scans while an added drawer quantity is being entered', async () => {
    vi.mocked(resolveInventoryTag).mockResolvedValue({ kind: 'ITEM', compartment: { item: { id: 'item-2' } } } as never);
    const view = render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
    fireEvent.click(screen.getByRole('button', { name: '別の引き出しにも置く' }));
    fireEvent.click(screen.getByRole('button', { name: '引き出し2' }));
    nfc.event = { uid: 'add-tag', eventId: 1, timestamp: '2026-10-08' } as NfcEvent;
    await act(async () => { view.rerender(<InventoryItemEditTab accessPassword="2520" />); });
    fireEvent.click(within(screen.getByRole('group', { name: '入っている数のテンキー' })).getByRole('button', { name: '5', exact: true }));
    nfc.event = { uid: 'item-tag', eventId: 2, timestamp: '2026-10-08' } as NfcEvent;
    await act(async () => { view.rerender(<InventoryItemEditTab accessPassword="2520" />); });
    expect(resolveInventoryTag).not.toHaveBeenCalled();
    expect(screen.getByLabelText('入っている数')).toHaveTextContent('5');
    expect(screen.getByRole('heading', { name: '治具A' })).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'この引き出しを追加する' })); });
    expect(mutations.bindCompartment.mutateAsync).toHaveBeenCalledWith({ itemId: 'item-1', shelfId: 'shelf-1', drawerId: 'drawer-2', itemTagUid: 'add-tag', initialQuantity: 5 });
  });

  it.each(['add', 'replace'])('uses the %s waiting mode without opening another item', async (mode) => {
    vi.mocked(resolveInventoryTag).mockResolvedValue({ kind: 'ITEM', compartment: { item: { id: 'item-2' } } } as never);
    let finish!: (value: object) => void;
    if (mode === 'replace') mutations.replaceTag.mutateAsync.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const view = render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
    if (mode === 'add') {
      fireEvent.click(screen.getByRole('button', { name: '別の引き出しにも置く' }));
      fireEvent.click(screen.getByRole('button', { name: '引き出し2' }));
    } else fireEvent.click(screen.getByRole('button', { name: 'タグを交換' }));
    nfc.event = { uid: 'item-tag', eventId: 1, timestamp: '2026-10-08' } as NfcEvent;
    await act(async () => { view.rerender(<InventoryItemEditTab accessPassword="2520" />); });
    expect(resolveInventoryTag).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: '治具A' })).toBeInTheDocument();
    if (mode === 'add') expect(screen.getByLabelText('入っている数')).toBeInTheDocument();
    else {
      expect(mutations.replaceTag.mutateAsync).toHaveBeenCalledWith({ id: 'comp-1', uid: 'item-tag' });
      nfc.event = { uid: 'next-item-tag', eventId: 2, timestamp: '2026-10-08' } as NfcEvent;
      await act(async () => { view.rerender(<InventoryItemEditTab accessPassword="2520" />); });
      expect(mutations.replaceTag.mutateAsync).toHaveBeenCalledTimes(1);
      expect(resolveInventoryTag).not.toHaveBeenCalled();
      await act(async () => { finish({}); });
    }
  });

  it('does not open an item while a location panel or text input is open', async () => {
    const view = render(<InventoryItemEditTab accessPassword="2520" />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'アイテム一覧' })).getByRole('button', { name: /治具A/ }));
    const input = screen.getByRole('textbox', { name: '名前の値' });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '書きかけ' } });
    nfc.event = { uid: 'item-tag', eventId: 1, timestamp: '2026-10-08' } as NfcEvent;
    await act(async () => { view.rerender(<InventoryItemEditTab accessPassword="2520" />); });
    expect(resolveInventoryTag).not.toHaveBeenCalled();
    expect(input).toHaveValue('書きかけ');
    fireEvent.blur(input);
    fireEvent.click(screen.getByRole('button', { name: '別の引き出しにも置く' }));
    nfc.event = { uid: 'item-tag-2', eventId: 2, timestamp: '2026-10-08' } as NfcEvent;
    await act(async () => { view.rerender(<InventoryItemEditTab accessPassword="2520" />); });
    expect(resolveInventoryTag).not.toHaveBeenCalled();
    expect(screen.getByLabelText('追加する引き出し')).toBeInTheDocument();
  });

});
