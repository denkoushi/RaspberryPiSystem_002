import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { getApiErrorMessage } from '../../../api/errors';
import { createHaizenClientRecordId } from '../../mobile-placement/haizen/offline/haizenOfflineQueueStore';
import { mobileLocalDataStore } from '../../mobile-placement/local-data/mobileLocalDataStore';
import { requestSync, subscribeSync } from '../../mobile-placement/sync/syncScheduler';

import { tabletDrawingStorageKey } from './tabletInspectionDrawingData';
import {
  removeTabletDrawingDraft, retainTabletDrawingOutbox, tabletDrawingConflictMessage,
  tabletDrawingOutbox, tabletDrawingRevision
} from './tabletInspectionDrawingOutbox';

import type { PartMeasurementTemplateDto, SelfInspectionMode } from '../types';
import type { InspectionDrawingSourceTemplateDraft, InspectionDrawingVisualSource } from './inspectionDrawingCreateDraft';
import type { InspectionDrawingSaveRequest } from './inspectionDrawingCreateSave';
import type { TabletDrawingSaveRecord } from './tabletInspectionDrawingOutbox';
import type { InspectionDrawingPoint } from './types';

export type TabletDrawingForm = {
  fhincd: string;
  fkojun: string;
  processGroup: 'cutting' | 'grinding';
  resourceCd: string;
  resourceCds: string[];
  templateName: string;
  templateNameAutoMode: boolean;
  selfInspectionMode: SelfInspectionMode;
  selfInspectionFixedCount: string;
  groupSaveMode: 'group' | 'single';
  visualSource: InspectionDrawingVisualSource;
  selectedVisualTemplateId: string | null;
  selectedVisualLabel: string | null;
  serverDrawingPath: string | null;
  sourceTemplateDraft: InspectionDrawingSourceTemplateDraft | null;
  points: InspectionDrawingPoint[];
  selectedPointId: string | null;
};

type TabletDrawingDraft = { id: string; form: TabletDrawingForm; base: TabletDrawingSaveRecord['base'] };
const storageFailure = (error: unknown) =>
  getApiErrorMessage(error, '端末に保存できませんでした。', { responseMessageOnly: true });

export function useTabletInspectionDrawingDraft({
  draftKey, clientKey, initialized, template, form, restore, onSaved
}: {
  draftKey: string | undefined;
  clientKey: string | undefined;
  initialized: boolean;
  template: PartMeasurementTemplateDto | null;
  form: TabletDrawingForm;
  restore: (form: TabletDrawingForm) => void;
  onSaved: (record: Extract<TabletDrawingSaveRecord, { status: 'sent' }>, extraForm?: TabletDrawingForm) => void;
}) {
  const key = draftKey && tabletDrawingStorageKey(`draft:${draftKey}`, clientKey);
  const [ready, setReady] = useState(false);
  const [record, setRecord] = useState<TabletDrawingSaveRecord>();
  const [error, setError] = useState<string>();
  const [success, setSuccess] = useState<string>();
  const [restoredBase, setRestoredBase] = useState<TabletDrawingDraft['base']>(null);
  const draft = useRef<TabletDrawingDraft>(undefined);
  const lastForm = useRef<TabletDrawingForm>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const applied = useRef<string>(undefined);
  const submitting = useRef(false);

  // This editor is keyed by draftKey. Keep the initial read independent of form changes.
  const callbacks = useRef({ restore, onSaved });
  useLayoutEffect(() => { callbacks.current = { restore, onSaved }; });

  useEffect(() => {
    if (!key || !initialized) return;
    let active = true;
    void (async () => {
      const [stored, records] = await Promise.all([
        mobileLocalDataStore.readFeatureData<TabletDrawingDraft>(key), tabletDrawingOutbox.list()
      ]);
      if (!active) return;
      const saved = records.find((entry) => entry.clientRecordId === key);
      setRecord(saved);
      if (stored && !(saved?.status === 'sent' && saved.draftId === stored.id)) {
        draft.current = stored;
        setRestoredBase(stored.base);
        callbacks.current.restore(stored.form);
      }
    })().catch((err: unknown) => {
      if (active) setError(storageFailure(err));
    }).finally(() => { if (active) setReady(true); });
    return () => { active = false; };
  }, [initialized, key]);

  useEffect(() => {
    if (!key || !ready) return;
    let active = true;
    const refresh = () => {
      void tabletDrawingOutbox.list().then((records) => {
        if (active) setRecord(records.find((entry) => entry.clientRecordId === key));
      }).catch((err: unknown) => { if (active) setError(storageFailure(err)); });
    };
    const unsubscribe = subscribeSync(refresh);
    const release = retainTabletDrawingOutbox();
    refresh();
    return () => { active = false; unsubscribe(); release(); };
  }, [key, ready]);

  const base = useMemo(() => template ? { id: template.id, revision: tabletDrawingRevision(template) } : null, [template]);
  const conflict = Boolean(ready && restoredBase && base &&
    restoredBase.revision !== base.revision && record?.status !== 'sent');

  useLayoutEffect(() => {
    if (!key || !ready || record?.status === 'sent') return;
    const previous = lastForm.current;
    lastForm.current = form;
    if (!previous || (Object.keys(form) as (keyof TabletDrawingForm)[]).every((field) => previous[field] === form[field])) return;
    draft.current = { id: createHaizenClientRecordId(), form, base: draft.current?.base ?? base };
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      void mobileLocalDataStore.writeFeatureData(key, draft.current).catch((err: unknown) => setError(storageFailure(err)));
    }, 500);
  });

  useEffect(() => {
    if (!key) return;
    const flush = () => {
      if (!timer.current) return;
      clearTimeout(timer.current);
      timer.current = undefined;
      void mobileLocalDataStore.writeFeatureData(key, draft.current).catch(() => undefined);
    };
    const onVisibilityChange = () => { if (document.visibilityState === 'hidden') flush(); };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [key]);

  useEffect(() => {
    if (!key || !ready || record?.status !== 'sent' || applied.current === record.draftId) return;
    applied.current = record.draftId;
    clearTimeout(timer.current);
    timer.current = undefined;
    void (async () => {
      const newer = draft.current?.id !== record.draftId ? draft.current : undefined;
      if (newer) {
        newer.base = { id: record.saved.id, revision: tabletDrawingRevision(record.saved) };
        newer.form = { ...newer.form, resourceCd: record.saved.resourceCd, resourceCds: [record.saved.resourceCd] };
        const nextKey = tabletDrawingStorageKey(`draft:template:${record.saved.id}`, clientKey);
        await mobileLocalDataStore.writeFeatureData(nextKey, newer);
        if (key !== nextKey) await removeTabletDrawingDraft(key, newer.id);
      } else {
        await removeTabletDrawingDraft(key, record.draftId);
      }
      await mobileLocalDataStore.writeFeatureData(tabletDrawingStorageKey(`template:${record.saved.id}`, clientKey), record.saved);
      await tabletDrawingOutbox.remove(key);
      draft.current = newer;
      lastForm.current = undefined;
      setRecord(undefined);
      setRestoredBase(newer?.base ?? null);
      setSuccess(record.request.message);
      callbacks.current.onSaved(record, newer?.form);
    })().catch((err: unknown) => setError(storageFailure(err)));
  }, [clientKey, key, ready, record]);

  const submit = async (request: InspectionDrawingSaveRequest) => {
    if (!key || !ready || submitting.current || record?.status === 'pending' || conflict) return;
    clearTimeout(timer.current);
    timer.current = undefined;
    const submitted = draft.current ?? { id: createHaizenClientRecordId(), form, base };
    draft.current = submitted;
    const pending = {
      clientRecordId: key, clientKey, draftId: submitted.id, base: submitted.base, request,
      scannedAt: new Date().toISOString(), status: 'pending' as const
    };
    submitting.current = true;
    try {
      await mobileLocalDataStore.writeFeatureData(key, submitted);
      await tabletDrawingOutbox.put(pending);
    } finally {
      submitting.current = false;
    }
    setError(undefined);
    setSuccess(undefined);
    setRecord(pending);
    requestSync('submit');
  };
  return {
    ready: !key || ready, submit,
    pending: record?.status === 'pending',
    sending: record?.status === 'sent',
    message: error ?? (record?.status === 'pending' || record?.status === 'needs_check' ? record.reason : undefined) ??
      (conflict ? tabletDrawingConflictMessage : success),
    conflict
  };
}
