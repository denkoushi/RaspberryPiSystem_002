import { useEffect, useState } from 'react';

import { getApiErrorMessage } from '../../../api/errors';
import { mobileLocalDataStore } from '../../mobile-placement/local-data/mobileLocalDataStore';
import { runSyncOperation, subscribeSync } from '../../mobile-placement/sync/syncScheduler';

import { listTabletDrawingDraftKeys } from './tabletInspectionDrawingData';
import { retainTabletDrawingOutbox, tabletDrawingOutbox } from './tabletInspectionDrawingOutbox';
import { tabletEditorPaths } from './tabletInspectionDrawingRoutes';

import type { TabletDrawingDraft } from './useTabletInspectionDrawingDraft';
import type { ComponentType, ReactNode } from 'react';

type LocalRow = { key: string; to: string; name: string; status: string; sent: boolean };

export function TabletInspectionDrawingLocalRows({ clientKey, EditorLink }: {
  clientKey: string | undefined;
  EditorLink: ComponentType<{ to: string; children: ReactNode; className?: string }>;
}) {
  const [rows, setRows] = useState<LocalRow[]>([]);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let active = true;
    let reading = false;
    let refreshAgain = false;
    const refresh = async () => {
      if (reading) { refreshAgain = true; return; }
      reading = true;
      try {
        const [keys, records] = await Promise.all([listTabletDrawingDraftKeys(clientKey), tabletDrawingOutbox.list()]);
        const queued = new Map(records.filter((record) => record.clientKey === clientKey)
          .map((record) => [record.clientRecordId, record]));
        const entries = await Promise.all([...new Set([...queued.keys(), ...keys])].map(async (key) => {
          const stored = await mobileLocalDataStore.readFeatureData<TabletDrawingDraft>(key);
          const record = queued.get(key);
          if (!stored && !record) return [];
          const [, draftKey] = JSON.parse(key.slice('inspection-drawing:'.length)) as [string, string];
          const newer = stored && stored.id !== record?.draftId;
          const sent = record?.status === 'sent';
          const form = (!sent || newer) ? stored?.form : undefined;
          const body = record?.request.body;
          const name = form?.selectedVisualLabel || form?.fhincd || form?.templateName ||
            (sent ? record.saved.visualTemplate?.name || record.saved.fhincd : undefined) ||
            (body && 'fhincd' in body ? body.fhincd : undefined) || body?.name ||
            (body && 'displayName' in body ? body.displayName : undefined) || '検査図面';
          const to = sent && !newer ? tabletEditorPaths.edit(record.saved.id)
            : draftKey.startsWith('draft:new:') ? tabletEditorPaths.resume(draftKey.slice('draft:new:'.length))
            : tabletEditorPaths.edit(draftKey.slice('draft:template:'.length));
          const status = sent ? `送信済み ${record.request.message}`
            : record?.status === 'needs_check' ? record.reason ?? '送信に失敗しました。'
            : record?.status === 'pending' ? '未送信' : '下書き';
          return [{ row: { key, to, name, status, sent }, receipt: sent && !newer ? record : undefined }];
        }));
        if (!active) return;
        const local = entries.flat();
        setRows((previous) => {
          const next = new Map(previous.filter((row) => row.sent).map((row) => [row.key, row]));
          local.forEach(({ row }) => next.set(row.key, row));
          return [...next.values()];
        });
        setError(undefined);
        const receipts = local.flatMap(({ receipt }) => receipt ? [receipt] : []);
        if (receipts.length) {
          await runSyncOperation(async () => {
            const current = await tabletDrawingOutbox.list();
            for (const receipt of receipts) {
              if (current.some((record) => record.status === 'sent' && record.clientRecordId === receipt.clientRecordId &&
                record.draftId === receipt.draftId)) await tabletDrawingOutbox.remove(receipt.clientRecordId);
            }
          }, 'drawing');
        }
      } catch (err) {
        if (active && typeof indexedDB !== 'undefined') {
          setError(getApiErrorMessage(err, '端末の下書きを読み込めませんでした。', { responseMessageOnly: true }));
        }
      } finally {
        reading = false;
        if (active && refreshAgain) {
          refreshAgain = false;
          void refresh();
        }
      }
    };
    const unsubscribe = subscribeSync(() => { void refresh(); });
    const release = retainTabletDrawingOutbox();
    void refresh();
    return () => { active = false; unsubscribe(); release(); };
  }, [clientKey]);

  if (!rows.length && !error) return null;
  return (
    <section aria-label="端末の下書きと送信状況" className="max-h-[30dvh] shrink-0 overflow-y-auto border-b border-inv-line bg-inv-s2">
      {error && <p role="status" className="px-2 py-1 text-sm text-amber-200">{error}</p>}
      {rows.map(({ key, to, name, status }) => (
        <EditorLink key={key} to={to} className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 border-b border-inv-line px-2 py-1">
          <b>{name}</b><span className="text-sm text-inv-muted">{status}</span>
        </EditorLink>
      ))}
    </section>
  );
}
