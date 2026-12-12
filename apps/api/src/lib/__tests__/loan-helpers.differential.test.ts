import { Prisma } from '@prisma/client';
import * as fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../logger.js';
import { isUniqueConstraintViolation } from '../prisma-errors.js';
import { resolveLoanReadAt } from '../read-at-resolution.js';
import { isLegacyUniqueConstraintViolation, resolveLegacyLoanReadAt } from './legacy/loan-helpers.legacy.js';

vi.mock('../logger.js', () => ({ logger: { warn: vi.fn() } }));

const warn = vi.mocked(logger.warn);
const BASE = Date.UTC(2026, 0, 1);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

describe('resolveLoanReadAt', () => {
  beforeEach(() => warn.mockClear());

  it('returns the same times and logs the same warning as before the move', () => {
    const offset = fc.oneof(
      fc.integer({ min: -9 * DAY, max: 10 * MINUTE }),
      fc.constantFrom(5 * MINUTE, 5 * MINUTE - 1, -7 * DAY, -7 * DAY - 1, 0),
    );
    const readAt = fc.oneof(
      fc.constant(undefined),
      fc.constant(new Date(Number.NaN)),
      offset.map(delta => new Date(BASE + delta)),
    );
    fc.assert(fc.property(readAt, fc.option(fc.integer({ min: 0, max: 4_102_444_800_000 }), { nil: undefined }), (value, received) => {
      const receivedAt = received === undefined ? undefined : new Date(received);
      const args = (received === undefined ? [value] : [value, receivedAt]) as [Date | undefined, Date?];
      if (received === undefined) {
        vi.useFakeTimers();
        vi.setSystemTime(BASE);
      }
      try {
        warn.mockClear();
        const actual = resolveLoanReadAt(...args);
        const actualWarnings = warn.mock.calls.slice();
        warn.mockClear();
        const expected = resolveLegacyLoanReadAt(...args);
        expect(actual).toEqual(expected);
        expect(actualWarnings).toEqual(warn.mock.calls);
      } finally {
        vi.useRealTimers();
      }
    }), { numRuns: 1000 });
  });

  it('matches for readAt values around the base time with the base time as receivedAt', () => {
    fc.assert(fc.property(fc.integer({ min: -9 * DAY, max: 10 * MINUTE }), delta => {
      const receivedAt = new Date(BASE);
      const readAt = new Date(BASE + delta);
      expect(resolveLoanReadAt(readAt, receivedAt)).toEqual(resolveLegacyLoanReadAt(readAt, receivedAt));
    }));
  });
});

describe('isUniqueConstraintViolation', () => {
  it('gives the same answer as before the move for Prisma errors and other values', () => {
    const known = fc.tuple(fc.constantFrom('P2002', 'P2025', 'P2000', 'P1001', ''), fc.string())
      .map(([code, message]) => new Prisma.PrismaClientKnownRequestError(message, { code, clientVersion: 'test' }));
    const other = fc.oneof(
      fc.string().map(message => new Error(message)),
      fc.string(),
      fc.constantFrom(null, undefined, 0),
      fc.record({ code: fc.constantFrom('P2002', 'P2025') }),
    );
    fc.assert(fc.property(fc.oneof(known, other), error => {
      expect(isUniqueConstraintViolation(error)).toBe(isLegacyUniqueConstraintViolation(error));
    }), { numRuns: 500 });
  });
});
