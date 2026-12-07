import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { isSerializationFailure } from '../serialization-failure.js';

const known = (code: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError('failed', { code, clientVersion: 'test', meta });
const adapter = (cause: Record<string, unknown>) =>
  Object.assign(new Error('commit failed'), { name: 'DriverAdapterError', cause });

describe('isSerializationFailure', () => {
  it.each([
    ['P2034', known('P2034')],
    ['raw 40001', known('P2010', { code: '40001' })],
    ['adapter 40P01', known('P2010', { driverAdapterError: { cause: { originalCode: '40P01' } } })],
    ['COMMIT write conflict', adapter({ kind: 'TransactionWriteConflict' })],
    ['COMMIT 40001', adapter({ originalCode: '40001' })],
    ['COMMIT 40P01', adapter({ originalCode: '40P01' })]
  ])('retries %s', (_name, error) => {
    expect(isSerializationFailure(error)).toBe(true);
  });

  it.each([
    ['P2002', known('P2002')],
    ['raw unique violation', known('P2010', { code: '23505' })],
    ['COMMIT lock timeout', adapter({ originalCode: '55P03' })],
    ['plain error', new Error('x')],
    ['null', null]
  ])('does not retry %s', (_name, error) => {
    expect(isSerializationFailure(error)).toBe(false);
  });
});
