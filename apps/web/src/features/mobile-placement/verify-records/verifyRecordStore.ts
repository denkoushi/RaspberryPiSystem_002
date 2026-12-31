import { createOfflineRecordStore } from '../offline/offlineRecordStore';

export type VerifyRecord = {
  clientVerifyId: string;
  verifiedAt: string;
  transferOrderBarcodeRaw: string;
  transferPartRaw?: string;
  actualOrderBarcodeRaw: string;
  actualFseibanRaw: string;
  actualPartRaw?: string;
  outcome: 'match' | 'mismatch' | 'not_found' | 'error';
  reason?: string;
  expectedFseiban?: string;
  expectedFhincd?: string;
  expectedPartName?: string;
  actualResolvedFseiban?: string;
  actualPartCode?: string;
  matchedBy?: 'part_name';
  clientRecordId?: string;
};
export interface VerifyRecordStore {
  list(): Promise<VerifyRecord[]>;
  put(record: VerifyRecord): Promise<void>;
  remove(record: VerifyRecord): Promise<void>;
}
export function createVerifyRecordStore(): VerifyRecordStore {
  const store = createOfflineRecordStore<VerifyRecord>({ name: 'mobile-verify-records-v1', keyPath: 'clientVerifyId', orderBy: 'verifiedAt' });
  let queue = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const pending = queue.then(work);
    queue = pending.then(() => {}, () => {});
    return pending;
  };
  return {
    list: () => serial(store.list),
    put: (record) => serial(() => store.put(record)),
    // A link added during the upload needs a second POST, even if the first succeeded.
    remove: (record) => serial(() => store.remove(record.clientVerifyId, (current) => current.clientRecordId === record.clientRecordId))
  };
}
export const verifyRecordStore = createVerifyRecordStore();
