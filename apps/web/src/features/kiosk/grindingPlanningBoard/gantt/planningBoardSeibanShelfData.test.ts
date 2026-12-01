import { describe, expect, it } from 'vitest';

import { buildPlanningBoardSeibanShelf } from './planningBoardSeibanShelfData';

import type { GanttBar } from './planningBoardGanttLayout';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

const item = (itemId: string, values: Partial<GrindingPlanningBoardItem> = {}): GrindingPlanningBoardItem => ({
  itemId, kind: 'piece', fseiban: 'S1', fhincd: 'P1', fhinmei: 'フランジ', machineName: 'MX-520', productNo: '1',
  processOrder: '10', plannedQuantity: 1, parentPlannedQuantity: 2, originalResourceCd: '021', effectiveResourceCd: null,
  originalDueDate: '2026-11-13', effectiveDueDate: null, ...values
} as GrindingPlanningBoardItem);
const colors = new Map([['S2', 'bg-amber-400'], ['S1', 'bg-sky-400']]);

describe('buildPlanningBoardSeibanShelf', () => {
  it('counts actual items on the displayed resources, including the second machine and deduplicating input', () => {
    const a = item('a'); const b = item('b', { originalResourceCd: '022' });
    const c = item('c', { originalResourceCd: null });
    const d = item('d', { originalResourceCd: '503', effectiveResourceCd: '021' });
    const single = buildPlanningBoardSeibanShelf([a, b, c, d, a], [], ['021'], colors)[0]!;
    expect(single).toMatchObject({ placed: 2, total: 4, model: 'MX-520', due: '2026-11-13' });
    expect(single.parts[0]!.units.flat().map(tile => [tile.resource, tile.placed])).toEqual([
      ['021', true], ['022', false], [null, false], ['021', true]
    ]);
    expect(buildPlanningBoardSeibanShelf([a, b, c, d], [], ['021', '022'], colors)[0]!.placed).toBe(3);
  });
  it('keeps added completed tiles without changing counts, due, lateness or columns', () => {
    const a = item('a'); const done = item('done', { isCompleted: true, originalDueDate: '2026-11-01', machineName: 'ZZ-1' });
    const other = item('x', { fseiban: 'S9', isCompleted: true });
    const result = buildPlanningBoardSeibanShelf([a], [{ item: done, tone: 'late' }] as GanttBar[], ['021'], colors, undefined, false, [done, a, other]);
    expect(result.map(column => column.seiban)).toEqual(['S1']);
    expect(result[0]).toMatchObject({ placed: 1, total: 1, due: '2026-11-13', model: 'MX-520', late: false });
    expect(result[0]!.parts[0]!.units.flat().map(tile => tile.item.itemId)).toEqual(['a', 'done']);
  });
  it('puts a fully completed part back between the open parts without moving them', () => {
    const open = (id: string, productNo: string, values: Partial<GrindingPlanningBoardItem> = {}) => item(id, { fhincd: id, productNo, ...values });
    const done = open('done', '2', { isCompleted: true });
    const names = (members: GrindingPlanningBoardItem[], enteredOnly = false) =>
      buildPlanningBoardSeibanShelf(members, [], ['021', '022'], colors, undefined, enteredOnly, [done])[0]!.parts.map(part => part.code);
    expect(names([open('a', '1'), open('b', '3'), open('c', '1', { originalResourceCd: '022' })])).toEqual(['a', 'done', 'b', 'c']);
    expect(names([open('b', '3'), open('a', '1')], true)).toEqual(['a', 'done', 'b']);
    expect(names([open('a', '1')])).toEqual(['a', 'done']);
    const completed = (id: string, fhincd: string, originalDueDate: string) => item(id, { fhincd, originalDueDate, isCompleted: true });
    const codes = (extra: GrindingPlanningBoardItem[]) => buildPlanningBoardSeibanShelf(
      [item('b', { fhincd: 'b' }), item('c', { fhincd: 'c', originalDueDate: '2026-11-20' })], [], ['021'], colors, undefined, false, extra)[0]!.parts.map(part => part.code);
    expect(codes([completed('late', 'done', '2026-11-30'), completed('early', 'done', '2026-11-01')])).toEqual(['done', 'b', 'c']);
    expect(codes([completed('x', 'x', '2026-11-15'), completed('y', 'y', '2026-11-16'), completed('z', 'z', '2026-11-14')])).toEqual(['b', 'z', 'x', 'y', 'c']);
    expect(codes([completed('late', 'y', '2026-11-28'), completed('end', 'z', '2026-11-30')])).toEqual(['b', 'c', 'y', 'z']);
    expect(codes([completed('b-done', 'b', '2026-11-01'), completed('x', 'x', '2026-11-05')])).toEqual(['x', 'b', 'c']);
  });
  it('joins operation ranges by physical piece within a part, in operation order', () => {
    const first = item('first', { pieceId: 'u1', piecePosition: 1, opRange: { fromOpNo: 1, toOpNo: 2 } });
    const last = item('last', { pieceId: 'u1', piecePosition: 1, opRange: { fromOpNo: 3, toOpNo: 4 }, originalResourceCd: '503' });
    const second = item('second', { pieceId: 'u2', piecePosition: 2 });
    const result = buildPlanningBoardSeibanShelf([second, last, first], [], ['021'], colors)[0]!;
    expect(result.parts[0]!.units.map(unit => unit.map(tile => tile.item.itemId))).toEqual([['first', 'last'], ['second']]);
    expect(result.parts[0]!.quantity).toBe(2);
    expect(result).toMatchObject({ total: 3, placed: 2 });
  });
  it('follows color order, earliest effective due date, and scheduled lateness without mutating inputs', () => {
    const items = [item('a'), item('b', { fseiban: 'S2', effectiveDueDate: '2026-11-12' }), item('c', { fseiban: 'hidden' })];
    const bars = [{ item: items[1], tone: 'late' }] as GanttBar[];
    const result = buildPlanningBoardSeibanShelf(Object.freeze(items), bars, ['021'], colors);
    expect(result.map(column => column.seiban)).toEqual(['S2', 'S1']);
    expect(result[0]).toMatchObject({ late: true, due: '2026-11-12' });
    expect(result[0]!.parts[0]!.units[0]![0]!.late).toBe(true);
    expect(result[1]!.late).toBe(false);
  });
  it('shows the machine name in half-width upper case', () => {
    expect(buildPlanningBoardSeibanShelf([item('a', { machineName: 'ｍｘ－５２０' })], [], ['021'], colors)[0]!.model).toBe('MX-520');
  });
  it('keeps the part order fixed on the entered view when pieces are entered', () => {
    const a = item('a', { fhincd: 'P1', productNo: '1' });
    const b = item('b', { fhincd: 'P2', productNo: '2' });
    const order = (items: GrindingPlanningBoardItem[]) => buildPlanningBoardSeibanShelf(
      items, [], ['021', '022'], colors, 'cutting', true
    )[0]!.parts.map(part => part.units.flat().map(tile => tile.item.itemId).join());
    expect(order([{ ...b, entered: true }, a])).toEqual(order([a, b]));
  });
  it('keeps unassigned product numbers separate and handles missing quantities and empty input', () => {
    const unknownColors = new Map([['********', 'bg-slate-400']]);
    const items = ['1', '2'].map(productNo => item(productNo, { fseiban: '********', productNo, plannedQuantity: null, parentPlannedQuantity: null }));
    const result = buildPlanningBoardSeibanShelf(items, [], [], unknownColors);
    expect(result[0]!.parts).toHaveLength(2);
    expect(result[0]!.parts[0]!.quantity).toBeNull();
    expect(buildPlanningBoardSeibanShelf([], [], [], colors)).toEqual([]);
  });
});
