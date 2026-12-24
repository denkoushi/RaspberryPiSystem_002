import { z } from 'zod';

export const inspectionDrawingEnvShape = {
  INSPECTION_DRAWING_SIBLING_CANDIDATE_LIMIT: z.coerce.number().int().min(1).max(30).default(12),
  INSPECTION_DRAWING_SIBLING_VISION_ENABLED: z
    .preprocess((v) => typeof v === 'string' ? v.trim().toLowerCase() : v, z.enum(['true', 'false']).default('true'))
    .transform((v) => v === 'true'),
  INSPECTION_DRAWING_LAYOUT_PLACEMENT_ENABLED: z
    .preprocess((v) => typeof v === 'string' ? v.trim().toLowerCase() : v, z.enum(['true', 'false']).default('true'))
    .transform((v) => v === 'true'),
  INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED: z
    .preprocess((v) => typeof v === 'string' ? v.trim().toLowerCase() : v, z.enum(['true', 'false']).default('true'))
    .transform((v) => v === 'true'),
  INSPECTION_DRAWING_TRANSFER_JEV_ENABLED: z
    .preprocess((v) => typeof v === 'string' ? v.trim().toLowerCase() : v, z.enum(['true', 'false']).default('false'))
    .transform((v) => v === 'true'),
  INSPECTION_DRAWING_REFERENCE_PLACEMENT_ENABLED: z
    .preprocess((v) => typeof v === 'string' ? v.trim().toLowerCase() : v, z.enum(['true', 'false']).default('false'))
    .transform((v) => v === 'true'),
  // Comma-separated non-secret device identifiers (ClientDevice.name or statusClientId) that may see baseline proposals; `*` means every caller.
  INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS: z
    .string()
    .default('')
    .transform((v) => v.split(',').map((entry) => entry.trim()).filter((entry) => entry !== '')),
  // Nightly backfill that computes baseline proposals with the in-image Python worker (default OFF).
  INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_ENABLED: z
    .preprocess((v) => typeof v === 'string' ? v.trim().toLowerCase() : v, z.enum(['true', 'false']).default('false'))
    .transform((v) => v === 'true'),
  // Drawings computed per scheduler run (the scheduler runs hourly from 00:20 to 05:20).
  INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_LIMIT: z.coerce.number().int().min(1).max(50).default(10),
  INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_TIMEOUT_MS: z.coerce.number().int().min(60000).max(3600000).default(1200000),
  INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_MAX_RUN_MS: z.coerce.number().int().positive().default(2400000),
  INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_MAX_PIXELS: z.coerce.number().int().positive().default(130000000),
  INSPECTION_DRAWING_TRANSFER_JEV_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(20000),
};
