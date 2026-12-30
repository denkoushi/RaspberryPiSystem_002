import { isAxiosError } from 'axios';

import { postInspectionDrawingPlacementDecisions } from '../../../api/domains/part-measurement-placement';
import { isRetryableHttpError } from '../../../lib/retryable-http-error';
import { createHaizenClientRecordId, createOfflineQueueStore } from '../../mobile-placement/haizen/offline/haizenOfflineQueueStore';

import type { InspectionDrawingPoint } from './types';
import type { PlacementEvent } from '../../../api/domains/part-measurement-placement';

type PlacementSession = NonNullable<InspectionDrawingPoint['placedDuring']>;
type Target = Pick<PlacementSession, 'visualTemplateId' | 'processGroup'>;
type Pending = Target & {
  clientRecordId: string;
  scannedAt: string;
  clientKey?: string;
} & (
  | { runId: string; events: PlacementEvent[]; rejectedIds?: never }
  // A rejection of a proposal that no tracked run covers.
  | { runId?: never; events?: never; rejectedIds: string[] }
);

const queue = createOfflineQueueStore<Pending>('inspection-drawing-placement-events');
const sending = new Set<string>();

async function send(record: Pending, stored?: Promise<void>) {
  const { clientRecordId, visualTemplateId, clientKey, processGroup } = record;
  if (sending.has(clientRecordId)) return;
  sending.add(clientRecordId);
  try {
    const body = record.rejectedIds
      ? { rejectedIds: record.rejectedIds, processGroup }
      : { runId: record.runId, processGroup, events: record.events };
    await postInspectionDrawingPlacementDecisions(visualTemplateId, body, clientKey);
    await stored;
    await queue.remove(clientRecordId);
  } catch (error) {
    if (record.rejectedIds) console.warn('AI案の却下記録に失敗しました。', error);
    await stored;
    // Keep the original keys for the next connection; a request the server refuses will never succeed.
    if (isAxiosError(error) && error.response && !isRetryableHttpError(error)) await queue.remove(clientRecordId);
  } finally {
    sending.delete(clientRecordId);
  }
}

export async function retryPlacementEvents(clientKey?: string) {
  for (const record of await queue.list()) {
    if (record.clientKey === clientKey) await send(record);
  }
}

// Send without waiting for the queue: a page being left does not live long enough to finish writing it.
function enqueue(record: Pending) {
  void send(record, queue.put(record).catch(() => undefined));
}

export function recordPlacementEvents(session: PlacementSession, clientKey: string | undefined, events: PlacementEvent[]) {
  if (!events.length) return;
  enqueue({ ...session, clientKey, events, clientRecordId: events[0].eventKey, scannedAt: new Date().toISOString() });
}

export function recordPlacementRejection(target: Target, clientKey: string | undefined, rejectedIds: string[]) {
  enqueue({ ...target, clientKey, rejectedIds, clientRecordId: createHaizenClientRecordId(), scannedAt: new Date().toISOString() });
}
