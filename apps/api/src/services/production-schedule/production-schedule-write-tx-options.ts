/** Limits shared by production-schedule writes: CSV ingest chunks (create, update, progress sync) and arrival scans. */
export const PRODUCTION_SCHEDULE_WRITE_TX_OPTIONS = { timeout: 30_000, maxWait: 15_000 };
