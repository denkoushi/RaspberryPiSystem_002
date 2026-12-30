import { isAxiosError } from 'axios';

import { postInspectionDrawingPlacementDecisions } from '../../../api/domains/part-measurement-placement';
import { isRetryableHttpError } from '../../../lib/retryable-http-error';
import { createOfflineQueueStore } from '../../mobile-placement/haizen/offline/haizenOfflineQueueStore';

import type { InspectionDrawingPoint } from './types';
import type { PlacementEvent } from '../../../api/domains/part-measurement-placement';

type PlacementSession = NonNullable<InspectionDrawingPoint['placedDuring']>;
type Pending = PlacementSession & {
  clientRecordId: string;
  scannedAt: string;
  clientKey?: string;
  events: PlacementEvent[];
};

const queue = createOfflineQueueStore<Pending>('inspection-drawing-placement-events');
const sending = new Set<string>();

async function send(record: Pending, stored?: Promise<void>) {
  const { clientRecordId, visualTemplateId, clientKey, runId, processGroup, events } = record;
  if (sending.has(clientRecordId)) return;
  sending.add(clientRecordId);
  try {
    await postInspectionDrawingPlacementDecisions(visualTemplateId, { runId, processGroup, events }, clientKey);
    await stored;
    await queue.remove(clientRecordId);
  } catch (error) {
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

export function recordPlacementEvents(session: PlacementSession, clientKey: string | undefined, events: PlacementEvent[]) {
  if (!events.length) return;
  const record = {
    ...session, clientKey, events, clientRecordId: events[0].eventKey, scannedAt: new Date().toISOString()
  };
  // Send without waiting for the queue: a page being left does not live long enough to finish writing it.
  void send(record, queue.put(record).catch(() => undefined));
}
