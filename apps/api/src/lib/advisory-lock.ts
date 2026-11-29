import type { Prisma } from '@prisma/client';

/** 同じキーの処理を直列化する(取引の終わりで解放)。 */
export async function lockByTextKey(tx: Pick<Prisma.TransactionClient, '$executeRaw'>, key: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}
