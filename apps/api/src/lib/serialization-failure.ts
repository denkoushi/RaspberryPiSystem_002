import { Prisma } from '@prisma/client';

import { ApiError } from './errors.js';

export function getSqlState(error: unknown, { includeNativeCode = true }: { includeNativeCode?: boolean } = {}): string | undefined {
  if (error instanceof Error && error.name === 'DriverAdapterError') {
    return (error as { cause?: { originalCode?: string } }).cause?.originalCode;
  }
  const meta = (error as { meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } } | null)?.meta;
  return meta?.driverAdapterError?.cause?.originalCode ?? (includeNativeCode ? meta?.code : undefined);
}

export function isSerializationFailure(error: unknown): boolean {
  // A conflict raised at COMMIT (the deferred lane-version bump) arrives as the raw adapter error.
  if (error instanceof Error && error.name === 'DriverAdapterError') {
    const cause = (error as { cause?: { kind?: string } }).cause;
    if (cause?.kind === 'TransactionWriteConflict') return true;
  } else {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
    if (error.code === 'P2034') return true;
    if (error.code !== 'P2010') return false;
  }
  const sqlState = getSqlState(error);
  return sqlState === '40001' || sqlState === '40P01';
}

/** Turns a write conflict (and optionally a unique violation) into the caller's 409; rethrows anything else. */
export function rethrowWriteConflict(
  error: unknown, code: string, message = '同時更新がありました。再読み込みしてください', { uniqueViolation = false } = {}
): never {
  if (isSerializationFailure(error) || (uniqueViolation && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) {
    throw new ApiError(409, message, undefined, code);
  }
  throw error;
}
