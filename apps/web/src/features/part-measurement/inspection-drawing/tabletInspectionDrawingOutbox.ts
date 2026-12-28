import { isAxiosError } from 'axios';

import { getKioskInspectionDrawingTemplate, getResolvedClientKey } from '../../../api/client';
import { getApiErrorMessage } from '../../../api/errors';
import { readViteApiTimeoutMs } from '../../../lib/api-timeout-ms';
import { isRetryableHttpError } from '../../../lib/retryable-http-error';
import { mobileRequest } from '../../mobile-placement/connectivity';
import { createOfflineQueueStore } from '../../mobile-placement/haizen/offline/haizenOfflineQueueStore';
import { mobileLocalDataStore } from '../../mobile-placement/local-data/mobileLocalDataStore';
import { canSyncNow } from '../../mobile-placement/sync/networkGate';
import { registerSyncJob, retainSyncScheduler } from '../../mobile-placement/sync/syncScheduler';

import { sendInspectionDrawingSave } from './inspectionDrawingCreateSave';
import { tabletDrawingStorageKey } from './tabletInspectionDrawingData';

import type { PartMeasurementTemplateDto } from '../types';
import type { InspectionDrawingSaveRequest } from './inspectionDrawingCreateSave';
import type { InspectionDrawingPoint } from './types';

export function tabletDrawingRevision(template: PartMeasurementTemplateDto) {
  return JSON.stringify([
    template.id, template.version, template.isActive, template.processGroup, template.siblingGroupId,
    template.siblingGroup?.updatedAt, [...(template.siblingGroup?.activeResourceCds ?? [])].sort()
  ]);
}

export const tabletDrawingConflictMessage = '版がぶつかりました。下書きを残しました。';

export type TabletDrawingSaveRecord = {
  clientRecordId: string;
  scannedAt: string;
  clientKey: string | undefined;
  draftId: string;
  base: { id: string; revision: string } | null;
  request: InspectionDrawingSaveRequest;
  sentPoints?: InspectionDrawingPoint[];
  attempted?: boolean;
} & (
  | { status: 'pending' | 'needs_check'; reason?: string }
  | { status: 'sent'; saved: PartMeasurementTemplateDto }
);

export const tabletDrawingOutbox = createOfflineQueueStore<TabletDrawingSaveRecord>('inspection-drawing-offline-queue', true);

let owners = 0;
let dispose: (() => void) | undefined;

export function retainTabletDrawingOutbox() {
  if (owners++ === 0) {
    const unregister = registerSyncJob({
      name: 'inspection-drawing-outbox',
      lane: 'drawing',
      run: () => flushTabletDrawingOutbox(getResolvedClientKey()),
      hasPendingWork: async () => (await tabletDrawingOutbox.list()).some((entry) => entry.status === 'pending')
    });
    const release = retainSyncScheduler();
    dispose = () => { unregister(); release(); };
  }
  return () => { if (--owners === 0) dispose?.(); };
}

async function flushTabletDrawingOutbox(clientKey: string | undefined) {
  for (const record of await tabletDrawingOutbox.list()) {
    if (!canSyncNow()) break;
    if (record.status !== 'pending' || record.clientKey !== clientKey) continue;
    const { base, request } = record;
    const replayable = Boolean(request.body.placementFeedback ?? request.body.saveId);
    let saved: PartMeasurementTemplateDto | undefined;
    try {
      if (base && !(record.attempted && replayable)) {
        const current = await mobileRequest(() => getKioskInspectionDrawingTemplate(base.id, clientKey));
        if (!current.isActive || tabletDrawingRevision(current) !== base.revision) {
          await tabletDrawingOutbox.put({ ...record, status: 'needs_check', reason: tabletDrawingConflictMessage });
          continue;
        }
      }
      if (!canSyncNow()) break;
      if (replayable && !record.attempted) {
        record.attempted = true;
        await tabletDrawingOutbox.put(record);
      }
      // Let Axios time out the request before the mobile wrapper can offer it for retry.
      saved = await mobileRequest(() => sendInspectionDrawingSave(request, clientKey),
        { timeoutMs: readViteApiTimeoutMs() + 1000 });
    } catch (error) {
      const status = isAxiosError(error) ? error.response?.status : undefined;
      const needsCheck = status !== undefined && !isRetryableHttpError(error);
      const reason = getApiErrorMessage(error, 'サーバーに接続できません。', { responseMessageOnly: true });
      await tabletDrawingOutbox.put({
        ...record, status: needsCheck ? 'needs_check' : 'pending',
        reason: status === 409 ? `${tabletDrawingConflictMessage} ${reason}` : reason
      });
      if (!needsCheck) break;
      continue;
    }
    if (!saved) {
      await tabletDrawingOutbox.put({ ...record, status: 'needs_check', reason: '保存結果の取得に失敗しました。一覧を確認してください。' });
      continue;
    }
    await mobileLocalDataStore.writeFeatureData(tabletDrawingStorageKey(`template:${saved.id}`, clientKey), saved)
      .catch(() => undefined);
    // Record the result first so a restart can recover even between the two writes.
    await tabletDrawingOutbox.put({ ...record, status: 'sent', saved });
    await removeTabletDrawingDraft(record.clientRecordId, record.draftId);
  }
}

export function removeTabletDrawingDraft(key: string, id: string) {
  return mobileLocalDataStore.removeFeatureData(key, (value) => (value as { id?: string } | undefined)?.id === id);
}
