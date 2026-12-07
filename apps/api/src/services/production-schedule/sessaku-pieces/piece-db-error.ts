/** Prisma native and PG driver-adapter errors expose SQLSTATE in different places. */
export function sessakuPieceSqlState(error: unknown): string | undefined {
  // A failure at COMMIT (the deferred lane-version flush) arrives as the raw adapter error.
  if (error instanceof Error && error.name === 'DriverAdapterError') {
    return (error as { cause?: { originalCode?: string } }).cause?.originalCode;
  }
  const meta = (error as { meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } } | null)?.meta;
  return meta?.driverAdapterError?.cause?.originalCode ?? meta?.code;
}

export function isAutoUnitSplitBusyError(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === 'P2028' || code === 'P2024' || ['55P03', '57014'].includes(sessakuPieceSqlState(error) ?? '');
}
