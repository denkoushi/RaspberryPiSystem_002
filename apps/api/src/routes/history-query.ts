import { z } from 'zod';

const date = z.union([z.iso.date(), z.iso.datetime({ local: true, offset: true })]).pipe(z.coerce.date());
const integer = z.string().regex(/^\d+$/).pipe(z.coerce.number<string>().int());

export const historyQuerySchema = z.object({
  startDate: date.optional(),
  endDate: date.optional(),
  offset: integer.optional(),
  limit: integer.pipe(z.number().positive()).optional(),
});
