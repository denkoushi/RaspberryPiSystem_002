import { Prisma } from '@prisma/client';

export function isSerializationFailure(error: unknown): boolean {
  // A conflict raised at COMMIT (the deferred lane-version bump) arrives as the raw adapter error.
  if (error instanceof Error && error.name === 'DriverAdapterError') {
    const cause = (error as { cause?: { kind?: string; originalCode?: string } }).cause;
    return cause?.kind === 'TransactionWriteConflict' || cause?.originalCode === '40001' || cause?.originalCode === '40P01';
  }
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code === 'P2034') return true;
  if (error.code !== 'P2010') return false;
  const meta = error.meta as { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } | undefined;
  const sqlState = meta?.driverAdapterError?.cause?.originalCode ?? meta?.code;
  return sqlState === '40001' || sqlState === '40P01';
}
