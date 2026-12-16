import { z } from 'zod';
import { PRODUCTION_SCHEDULE_PLANTS, type ProductionSchedulePlant } from '@raspi-system/shared-types';

/** 三島・仙台の工場。読み取りの絞り込みに使う。省略時は三島。 */
export const productionSchedulePlantSchema = z.enum(PRODUCTION_SCHEDULE_PLANTS);
export type { ProductionSchedulePlant };
