import { z } from 'zod';

import { placementOriginSchema } from './placement-feedback.js';

const calloutDimsSchema = z.array(z.object({
  dir: z.enum(['x', 'y']),
  baseXRatio: z.number().min(0).max(1),
  baseYRatio: z.number().min(0).max(1),
  offsetRatio: z.number().finite().transform((value) => Math.min(1, Math.max(0, value)))
})).max(2).refine((dims) => new Set(dims.map((dim) => dim.dir)).size === dims.length, {
  message: 'Duplicate dimension direction'
}).optional().nullable();

export const templateItemSchema = z.object({
  placementOrigin: placementOriginSchema.optional(),
  sortOrder: z.number().int().min(0).max(999),
  datumSurface: z.string().min(1).max(500),
  measurementPoint: z.string().min(1).max(500),
  measurementLabel: z.string().min(1).max(500),
  displayMarker: z.string().max(40).optional().nullable(),
  unit: z.string().max(50).optional().nullable(),
  allowNegative: z.boolean().optional(),
  decimalPlaces: z.number().int().min(0).max(6).optional(),
  markerXRatio: z.number().min(0).max(1).optional().nullable(),
  markerYRatio: z.number().min(0).max(1).optional().nullable(),
  calloutTipXRatio: z.number().min(0).max(1).optional().nullable(),
  calloutTipYRatio: z.number().min(0).max(1).optional().nullable(),
  calloutDims: calloutDimsSchema,
  nominalValue: z.number().optional().nullable(),
  lowerLimit: z.number().optional().nullable(),
  upperLimit: z.number().optional().nullable(),
  depthMode: z.enum(['measured', 'through']).optional().default('measured'),
  valueKind: z.enum(['numeric', 'judgement']).optional().default('numeric')
});
