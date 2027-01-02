import { describe, expect, it } from 'vitest';

import { MeasurementSheetDraft } from './measurementSheetDraft';

import type { PartMeasurementSheetDto } from './types';

const items = [{ id: 'item-1' }];

function sheet(quantity: number, ...values: Array<string | null>) {
  return {
    quantity,
    results: values.flatMap((value, pieceIndex) =>
      value === null ? [] : [{ id: `result-${pieceIndex}`, pieceIndex, templateItemId: 'item-1', value }]),
  } as unknown as PartMeasurementSheetDto;
}

function draftOf(initial: PartMeasurementSheetDto) {
  const draft = new MeasurementSheetDraft();
  draft.reset(initial);
  return draft;
}

const type = (draft: MeasurementSheetDraft, pieceIndex: number, value: string) => {
  draft.cells = { ...draft.cells, [`${pieceIndex}:item-1`]: value };
};

const cell = (pieceIndex: number, value: string | null) => ({ pieceIndex, templateItemId: 'item-1', value });
const known = (pieceIndex: number, ...values: Array<string | null>) => ({ pieceIndex, templateItemId: 'item-1', values });

describe('MeasurementSheetDraft', () => {
  it('adds the values sent without a response to the next base', () => {
    const draft = draftOf(sheet(1, '10'));
    type(draft, 0, '11');
    draft.markUnconfirmed(draft.buildPatch(items));
    type(draft, 0, '12');
    expect(draft.buildPatch(items)).toEqual({ results: [cell(0, '12')], base: { results: [known(0, '10', '11')] } });
  });

  it('keeps the value sent last at the end of the base', () => {
    const draft = draftOf(sheet(1, '10'));
    for (const value of ['11', '12', '11']) {
      type(draft, 0, value);
      draft.markUnconfirmed(draft.buildPatch(items));
    }
    expect(draft.buildPatch(items).base.results).toEqual([known(0, '10', '12', '11')]);
  });

  it('trusts only the value sent last once another terminal held the sheet, and keeps it unsaved', () => {
    const draft = draftOf(sheet(1, '10'));
    type(draft, 0, '11');
    draft.markUnconfirmed(draft.buildPatch(items));
    draft.markHeldByOther();
    expect(draft.merge(sheet(1, '10'))).toBe(false);
    expect(draft.cells['0:item-1']).toBe('11');
    expect(draft.buildPatch(items)).toEqual({ results: [cell(0, '11')], base: { results: [known(0, '10', '11')] } });
  });

  it('sends the time of the saved value it knows, and keeps it while a sent value is unconfirmed', () => {
    const at = (value: string, updatedAt: string) => {
      const dto = sheet(1, value);
      return { ...dto, results: dto.results.map((r) => ({ ...r, updatedAt })) };
    };
    const savedAt = () => draft.buildPatch(items).base.results[0]?.savedAt;
    const draft = draftOf(at('10', 't1'));
    type(draft, 0, '11');
    expect(savedAt()).toBe('t1');
    draft.merge(at('10', 't2'));
    expect(savedAt()).toBe('t2');
    const patch = draft.buildPatch(items);
    draft.markUnconfirmed(patch);
    draft.merge(at('10', 't3'));
    expect(savedAt()).toBe('t2');
    type(draft, 0, '12');
    draft.merge(at('11', 't4'), patch);
    expect(savedAt()).toBe('t4');
    draft.resolveConflict({ cells: [{ ...cell(0, '13'), savedAt: 't5' }] }, 'mine');
    expect(savedAt()).toBe('t5');
  });

  it('sends the time a cell was emptied', () => {
    const dto = { quantity: 1, results: [{ ...cell(0, null), id: 'result-0', updatedAt: 't1' }] } as unknown as PartMeasurementSheetDto;
    const draft = draftOf(dto);
    expect(draft.hasUnsaved(items)).toBe(false);
    type(draft, 0, '11');
    expect(draft.buildPatch(items).base.results).toEqual([{ ...known(0, null), savedAt: 't1' }]);
  });

  it('keeps a row typed while waiting when another terminal reduced the quantity', () => {
    const draft = draftOf(sheet(2));
    type(draft, 0, '11');
    const patch = draft.buildPatch(items);
    type(draft, 1, '21');
    draft.merge(sheet(1, '11'), patch);
    expect(draft.quantityInput).toBe('2');
    expect(draft.hasUnsaved(items)).toBe(true);
    expect(draft.buildPatch(items)).toEqual({ results: [cell(1, '21')], base: { results: [known(1, null)] } });
    draft.resolveConflict({ quantity: 1, cells: [] }, 'mine');
    expect(draft.buildPatch(items)).toMatchObject({ quantity: 2, results: [cell(1, '21')], base: { quantities: [1] } });
  });

  it('takes a reduced quantity from another terminal when no unsaved row is lost', () => {
    const draft = draftOf(sheet(2, '10', '20'));
    expect(draft.merge(sheet(1, '10'))).toBe(true);
    expect(draft.quantityInput).toBe('1');
    expect(draft.hasUnsaved(items)).toBe(false);
  });

  it('does not remove a value from another terminal that was never on the screen when reducing the quantity', () => {
    const draft = draftOf(sheet(2, '10'));
    draft.quantityInput = '1';
    draft.merge(sheet(2, '10', '20'));
    expect(draft.buildPatch(items)).toEqual({ quantity: 1, base: { quantities: [2], results: [] } });
    draft.resolveConflict({ quantity: 2, cells: [cell(1, '20')] }, 'mine');
    expect(draft.buildPatch(items).base.results).toEqual([known(1, '20')]);
  });

  it('knows a value from another terminal once the quantity brings its row back on the screen', () => {
    const draft = draftOf(sheet(2, '10'));
    draft.quantityInput = '1';
    draft.merge(sheet(2, '10', '20'));
    draft.quantityInput = '2';
    expect(draft.cells['1:item-1']).toBe('20');
    draft.quantityInput = '1';
    expect(draft.buildPatch(items).base.results).toEqual([known(1, '20')]);
  });

  it('treats 10.0 and 10 as the same value', () => {
    const draft = draftOf(sheet(1, '10'));
    type(draft, 0, '10.0');
    expect(draft.hasUnsaved(items)).toBe(false);
    expect(draft.merge(sheet(1, '10.00'))).toBe(false);
  });

  it('resends rows removed by a saved quantity reduction when the quantity is restored', () => {
    const draft = draftOf(sheet(2, '10', '20'));
    draft.quantityInput = '1';
    const patch = draft.buildPatch(items);
    expect(patch).toEqual({ quantity: 1, base: { quantities: [2], results: [known(1, '20')] } });
    draft.merge(sheet(1, '10'), patch);
    draft.quantityInput = '2';
    expect(draft.buildPatch(items)).toEqual({ quantity: 2, results: [cell(1, '20')], base: { quantities: [1], results: [known(1, null)] } });
  });

  it('keeps a value typed again while it was being saved', () => {
    const draft = draftOf(sheet(1, '10'));
    type(draft, 0, '11');
    const patch = draft.buildPatch(items);
    type(draft, 0, '12');
    expect(draft.merge(sheet(1, '11'), patch)).toBe(false);
    expect(draft.cells['0:item-1']).toBe('12');
    expect(draft.buildPatch(items)).toEqual({ results: [cell(0, '12')], base: { results: [known(0, '11')] } });
  });

  it('takes untouched values from another terminal and keeps touched ones when merging a takeover', () => {
    const draft = draftOf(sheet(2, '10', '20'));
    type(draft, 0, '11');
    expect(draft.merge(sheet(2, '10.5', '21'))).toBe(true);
    expect(draft.cells).toEqual({ '0:item-1': '11', '1:item-1': '21' });
    expect(draft.buildPatch(items)).toEqual({ results: [cell(0, '11')], base: { results: [known(0, '10')] } });
  });

  it.each([
    ['10.0', '10', true],
    ['010', '10', true],
    ['.50', '0.5', true],
    ['-0', '0', true],
    ['1e3', '1000', true],
    ['100', '10', false],
    ['-1', '1', false],
    ['999999999999.000002', '999999999999.000001', false],
  ])('compares %s with the saved %s', (typed, saved, same) => {
    const draft = draftOf(sheet(1, saved));
    type(draft, 0, typed);
    expect(draft.hasUnsaved(items)).toBe(!same);
  });

  it.each([
    ['saved', '12', '3', {}],
    ['mine', '11', '1', { quantity: 1, results: [cell(0, '11')] }],
  ] as const)('resolves a cell and quantity conflict with %s', (keep, value, quantity, expected) => {
    const draft = draftOf(sheet(2, '10', '20'));
    type(draft, 0, '11');
    draft.quantityInput = '1';
    draft.resolveConflict({ quantity: 3, cells: [cell(0, '12')] }, keep);
    expect(draft.cells['0:item-1']).toBe(value);
    expect(draft.quantityInput).toBe(quantity);
    expect(draft.buildPatch(items)).toMatchObject(expected);
    expect(draft.hasUnsaved(items)).toBe(keep === 'mine');
  });

  it('restores the quantity and the row when a reduction would have removed a value from another terminal', () => {
    const draft = draftOf(sheet(2, '10'));
    draft.quantityInput = '1';
    draft.resolveConflict({ quantity: 2, cells: [cell(1, '5')] }, 'saved');
    expect(draft.quantityInput).toBe('2');
    expect(draft.cells['1:item-1']).toBe('5');
    expect(draft.hasUnsaved(items)).toBe(false);
  });
});
