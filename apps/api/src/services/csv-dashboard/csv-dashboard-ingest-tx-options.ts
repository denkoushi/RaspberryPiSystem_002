/** Limits for the per-chunk transactions of a CSV ingest (row creates, row updates, progress sync). */
export const CSV_INGEST_CHUNK_TX_OPTIONS = { timeout: 30_000, maxWait: 15_000 };
