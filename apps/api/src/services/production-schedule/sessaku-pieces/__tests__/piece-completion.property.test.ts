import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { aggregateSessakuPieceCompletion } from '../piece-completion.js';
import { planLaterProcessPieceQuantities } from '../piece-quantity.js';

const pieces = fc.array(fc.record({ isCompleted: fc.boolean(), quantity: fc.integer({ min: 1, max: 50 }) }), { maxLength: 12 });
const sum = (list: readonly { quantity: number }[]) => list.reduce((total, piece) => total + piece.quantity, 0);

describe('aggregateSessakuPieceCompletion properties', () => {
  it('never completes an empty set, and an external completion completes any non-empty set', () => {
    fc.assert(fc.property(fc.boolean(), fc.option(fc.integer({ min: 0, max: 500 })), pieces, (external, planned, list) => {
      expect(aggregateSessakuPieceCompletion([], external, planned)).toBe(false);
      if (list.length) expect(aggregateSessakuPieceCompletion(list, true, planned)).toBe(true);
    }), { numRuns: 200 });
  });

  it('without a plan, completes only when every piece is completed, whatever the order', () => {
    fc.assert(fc.property(pieces.chain((list) => fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length }))), ([list, shuffled]) => {
      const expected = list.length > 0 && list.every((piece) => piece.isCompleted);
      expect(aggregateSessakuPieceCompletion(list, false)).toBe(expected);
      expect(aggregateSessakuPieceCompletion(shuffled, false)).toBe(expected);
      expect(aggregateSessakuPieceCompletion(list, false, null)).toBe(expected);
    }), { numRuns: 200 });
  });

  it('with a plan, an unfinished piece or a total below the plan keeps it incomplete; otherwise it follows the pieces', () => {
    fc.assert(fc.property(pieces, fc.integer({ min: 0, max: 700 }), (list, planned) => {
      const result = aggregateSessakuPieceCompletion(list, false, planned);
      if (list.some((piece) => !piece.isCompleted) || sum(list) < planned) expect(result).toBe(false);
      else expect(result).toBe(list.length > 0);
    }), { numRuns: 200 });
  });

  it('ignores a plan that is not a valid quantity', () => {
    fc.assert(fc.property(pieces, fc.constantFrom(Number.NaN, 2_147_483_648, 1.5, Number.POSITIVE_INFINITY), (list, planned) => {
      expect(aggregateSessakuPieceCompletion(list, false, planned)).toBe(aggregateSessakuPieceCompletion(list, false, null));
    }), { numRuns: 100 });
  });
});

const laterInput = fc.integer({ min: 0, max: 4 }).chain((sourceCount) => {
  const sources = Array.from({ length: sourceCount }, (_, index) => ({ id: `src-${index}`, position: index + 1, quantity: 1 + index * 3, isCompleted: false }));
  const link = sourceCount ? fc.option(fc.constantFrom(...sources.map((source) => source.id)), { nil: null }) : fc.constant(null);
  return fc.record({
    existing: fc.array(fc.record({ sourcePieceId: link, quantity: fc.integer({ min: 1, max: 20 }), isCompleted: fc.boolean() }), { maxLength: 8 }),
    nextTotal: fc.integer({ min: 0, max: 200 }), consolidate: fc.boolean(), sources: fc.constant(sources)
  }).map((value) => ({ ...value, linked: value.existing.map((piece, index) => ({ ...piece, id: `later-${index}`, position: index + 1 })) }));
});

describe('planLaterProcessPieceQuantities properties', () => {
  it('keeps completed pieces as they were and, without a warning, plans exactly the requested total with ascending positions', () => {
    fc.assert(fc.property(laterInput, ({ linked, sources, nextTotal, consolidate }) => {
      const result = planLaterProcessPieceQuantities(linked, sources, nextTotal, false, 100, consolidate);
      for (const piece of result.pieces) {
        expect(Number.isInteger(piece.quantity) && piece.quantity > 0).toBe(true);
        expect(piece.sourcePieceId === null || sources.some((source) => source.id === piece.sourcePieceId)).toBe(true);
      }
      for (const done of linked.filter((piece) => piece.isCompleted)) {
        expect(result.pieces.find((piece) => piece.id === done.id)).toMatchObject({ quantity: done.quantity, isCompleted: true, sourcePieceId: done.sourcePieceId });
      }
      const positions = result.pieces.map((piece) => piece.position);
      expect(positions.every((position, index) => index === 0 || position > positions[index - 1]!)).toBe(true);
      expect(new Set(result.pieces.map((piece) => piece.id)).size).toBe(result.pieces.length);
      // With nothing to plan from, an empty result is returned as is (same as planSessakuPieceQuantities).
      if (result.quantityWarning === null && (linked.length || sources.length)) expect(sum(result.pieces)).toBe(nextTotal);
    }), { numRuns: 200 });
  });

  it('rejects an invalid total and, when externally completed, leaves the positive pieces untouched', () => {
    fc.assert(fc.property(laterInput, fc.constantFrom(null, -1, 2_147_483_648, 1.5), ({ linked, sources, nextTotal }, invalid) => {
      const positive = linked.filter((piece) => piece.quantity > 0);
      expect(planLaterProcessPieceQuantities(linked, sources, invalid, false, 100))
        .toEqual({ pieces: positive, quantityWarning: 'INVALID_PLANNED_QUANTITY', nextPosition: 100 });
      expect(planLaterProcessPieceQuantities(linked, sources, nextTotal, true, 100))
        .toEqual({ pieces: positive, quantityWarning: sum(positive) > nextTotal ? 'COMPLETED_QUANTITY_EXCEEDS_PLAN' : null, nextPosition: 100 });
    }), { numRuns: 200 });
  });
});
