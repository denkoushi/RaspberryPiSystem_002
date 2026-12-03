import { z } from 'zod';

/** An ISO date-time with an explicit offset that also parses to a real instant. */
export const offsetDateTimeSchema = z.string().datetime({ offset: true }).refine((value) => Number.isFinite(Date.parse(value)));
