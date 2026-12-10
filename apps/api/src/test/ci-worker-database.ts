/**
 * In CI each Vitest worker owns `borrow_return_w<id>` (API_TEST_DB_PER_WORKER, see setup-env.ts),
 * which is disposable enough for integration suites that need a dedicated database. Returns that
 * URL only for that exact CI worker database; otherwise undefined, so local runs still need an
 * explicit TEST_DATABASE_URL. Same rule as grinding-planning-board.integration.test.ts.
 */
export function ciWorkerDatabaseUrl(): string | undefined {
  const workerId = process.env.VITEST_POOL_ID;
  const url = process.env.DATABASE_URL;
  if (process.env.CI !== 'true' || process.env.API_TEST_DB_PER_WORKER !== '1') return undefined;
  if (!/^[1-9]\d*$/.test(workerId ?? '') || !url) return undefined;
  try {
    return new URL(url).pathname === `/borrow_return_w${workerId}` ? url : undefined;
  } catch {
    return undefined;
  }
}
