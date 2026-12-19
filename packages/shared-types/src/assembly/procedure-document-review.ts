import { z } from 'zod';

const pageIndex = z.number().int().nonnegative();
const elementId = z.string().trim().min(1).max(120);
const nonBlank = z.string().regex(/\S/);

export const procedureDocumentReviewRequestSchema = z.object({
  pageIndex,
  elementId: elementId.optional(),
  expectedEditVersion: z.number().int().nonnegative()
});

export const procedureDocumentReviewQuerySchema = z.object({
  pageIndex: z.string().regex(/^\d+$/).transform(Number).pipe(pageIndex).optional(),
  elementId: elementId.optional()
});

const item = z.object({
  id: z.string(),
  pageIndex,
  elementId,
  elementTextHash: z.string().regex(/^[a-f0-9]{64}$/),
  anchor: nonBlank,
  note: nonBlank,
  before: z.null(),
  after: z.null(),
  options: z.null()
});

export const procedureDocumentReviewItemSchema = z.discriminatedUnion('kind', [
  item.extend({ kind: z.literal('REWRITE'), before: nonBlank, after: nonBlank }),
  item.extend({ kind: z.literal('ADD'), after: nonBlank }),
  item.extend({ kind: z.literal('DECIDE'), options: z.array(nonBlank).min(2).max(3) }),
  item.extend({ kind: z.literal('QUESTION') })
]);

export const procedureDocumentReviewResponseSchema = z.object({
  review: z.object({
    id: z.string(),
    createdAt: z.string().datetime(),
    editVersion: z.number().int().nonnegative(),
    scope: z.enum(['ELEMENT', 'PAGE']),
    pageIndex,
    elementId: elementId.nullable(),
    items: z.array(procedureDocumentReviewItemSchema)
  }).nullable()
});

export type ProcedureDocumentReviewRequest = z.infer<typeof procedureDocumentReviewRequestSchema>;
export type ProcedureDocumentReviewItem = z.infer<typeof procedureDocumentReviewItemSchema>;
export type ProcedureDocumentReviewResponse = z.infer<typeof procedureDocumentReviewResponseSchema>;
