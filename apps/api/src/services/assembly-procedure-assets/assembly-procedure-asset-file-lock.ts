import type { Prisma } from '@prisma/client';

import { lockByTextKey } from '../assembly/assembly-advisory-lock.js';
import { runAssemblyTransaction } from '../assembly/assembly-transaction.js';
import type { AssemblyProcedureAssetStoragePort } from './assembly-procedure-asset-storage.port.js';

/** 同じ storageKey のファイルの書き込み・削除を直列化する(取引の終わりで解放)。 */
export async function lockAssemblyProcedureAssetFile(tx: Prisma.TransactionClient, storageKey: string): Promise<void> {
  await lockByTextKey(tx, storageKey);
}

/**
 * 同じ storageKey を指す行が残っていないときだけファイルを消す。
 * ロックを持ったまま数えて消すので、同じキーを指す行の追加と競合しない。
 */
export async function deleteAssemblyProcedureAssetFileIfUnreferenced(
  storageKey: string,
  storage: Pick<AssemblyProcedureAssetStoragePort, 'delete'>,
): Promise<boolean> {
  return runAssemblyTransaction(async (tx) => {
    await lockAssemblyProcedureAssetFile(tx, storageKey);
    if ((await tx.assemblyProcedureAsset.count({ where: { storageKey } })) > 0) return false;
    await storage.delete({ storageKey });
    return true;
  });
}
