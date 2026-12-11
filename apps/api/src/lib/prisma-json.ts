import type { Prisma } from '@prisma/client';

/** Prisma の Json 列へ入れる値に変える(Date は ISO 文字列、Decimal は文字列、undefined のキーは落ちる)。 */
export function toInputJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}
