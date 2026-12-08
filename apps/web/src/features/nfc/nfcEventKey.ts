import type { NfcEvent } from '../../hooks/useNfcStream';

/** 同じ読み取りを二度処理しないための鍵。eventId が無い古い配信では uid と時刻で代用する。 */
export function getNfcEventKey(event: Pick<NfcEvent, 'uid' | 'timestamp' | 'eventId'>): string {
  return event.eventId != null ? String(event.eventId) : `${event.uid}:${event.timestamp}`;
}
