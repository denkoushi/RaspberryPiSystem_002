import { createOutboxPresence } from '../../outboxPresence';

export const {
  has: hasStoredPhotoBorrowOutboxRecords, set: setStoredPhotoBorrowOutboxRecords, subscribe: subscribePhotoBorrowOutboxPresence
} = createOutboxPresence('kiosk.photo-borrow.outbox.has-records');
