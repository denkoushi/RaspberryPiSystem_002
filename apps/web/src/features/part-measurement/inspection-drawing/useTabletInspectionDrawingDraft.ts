import { createContext, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { getApiErrorMessage } from '../../../api/errors';
import { createHaizenClientRecordId } from '../../mobile-placement/haizen/offline/haizenOfflineQueueStore';
import { mobileLocalDataStore } from '../../mobile-placement/local-data/mobileLocalDataStore';
import { requestSync, runSyncOperation, subscribeSync } from '../../mobile-placement/sync/syncScheduler';

import { loadCurrentTabletDrawingTemplate, tabletDrawingStorageKey } from './tabletInspectionDrawingData';
import {
  removeTabletDrawingDraft, retainTabletDrawingOutbox, tabletDrawingConflictMessage,
  tabletDrawingOutbox, tabletDrawingRevision
} from './tabletInspectionDrawingOutbox';

import type { PartMeasurementTemplateDto, SelfInspectionMode } from '../types';
import type { InspectionDrawingSourceTemplateDraft, InspectionDrawingVisualSource } from './inspectionDrawingCreateDraft';
import type { InspectionDrawingSaveRequest } from './inspectionDrawingCreateSave';
import type { TabletDrawingSaveRecord } from './tabletInspectionDrawingOutbox';
import type { InspectionDrawingPoint } from './types';
import type { RefObject } from 'react';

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
  tracking?: InspectionDrawingPoint['placedDuring'];
  selectedPointId: string | null;
};

export type TabletDrawingDraft = { id: string; form: TabletDrawingForm; base: TabletDrawingSaveRecord['base'] };
export const TabletDrawingRecoveryContext = createContext<{
  action: RefObject<((keepDraft: boolean) => void) | null>;
  setConflict: (conflict: boolean) => void;
  onRecovered: (id: string) => void;
} | null>(null);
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
  const [recovering, setRecovering] = useState(false);
  const recovery = useContext(TabletDrawingRecoveryContext);
  const draft = useRef<TabletDrawingDraft>(undefined);
  const lastBase = useRef<TabletDrawingDraft['base']>(null);
  const lastForm = useRef<TabletDrawingForm>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const applied = useRef<string>(undefined);
  const submitting = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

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
  const queueConflict = record?.status === 'needs_check' && record.reason?.startsWith(tabletDrawingConflictMessage);
  const conflict = Boolean(ready && base && record?.status !== 'sent' &&
    (queueConflict || (restoredBase && restoredBase.revision !== base.revision)));
  useLayoutEffect(() => recovery?.setConflict(conflict), [conflict, recovery]);
  useLayoutEffect(() => {
    if (!key || !ready || recovering || record?.status === 'sent') return;
    const previousBase = lastBase.current;
    lastBase.current = base;
    const previous = lastForm.current;
    lastForm.current = form;
    // After initialization only this editor's direct mutations replace the template here.
    const ownChange = template && base && previousBase?.id === base.id && previousBase.revision !== base.revision;
    if (ownChange) {
      void mobileLocalDataStore.writeFeatureData(tabletDrawingStorageKey(`template:${base.id}`, clientKey), template)
        .catch((err: unknown) => setError(storageFailure(err)));
      if (draft.current && !queueConflict && draft.current.base?.revision === previousBase.revision) {
        clearTimeout(timer.current);
        timer.current = undefined;
        draft.current = { ...draft.current, form, base };
        setRestoredBase(base);
        void mobileLocalDataStore.writeFeatureData(key, draft.current).catch((err: unknown) => setError(storageFailure(err)));
        return;
      }
      if (!draft.current) return;
    }
    if (!previous || (Object.keys(form) as (keyof TabletDrawingForm)[]).every((field) => previous[field] === form[field])) return;
    draft.current = { id: createHaizenClientRecordId(), form, base: draft.current?.base ?? base };
    setRestoredBase(draft.current.base);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      void mobileLocalDataStore.writeFeatureData(key, draft.current).catch((err: unknown) => setError(storageFailure(err)));
    }, 500);
  }, [base, clientKey, form, key, queueConflict, ready, record?.status, recovering, template]);

  useImperativeHandle(recovery?.action, () => (keepDraft) => {
    if (!key || !template || !conflict || recovering || !recovery) return;
    setRecovering(true);
    setError(undefined);
    void runSyncOperation(async () => {
      const latest = await loadCurrentTabletDrawingTemplate(template, clientKey);
      if (keepDraft && !latest.isActive) {
        setError('現在の有効版が見つかりません。');
        return;
      }
      const records = await tabletDrawingOutbox.list();
      const queued = records.find((entry) => entry.clientRecordId === key);
      if (queued?.status === 'sent' || !mounted.current) return;
      const nextKey = tabletDrawingStorageKey(`draft:template:${latest.id}`, clientKey);
      if (keepDraft && key !== nextKey &&
          (records.some((entry) => entry.clientRecordId === nextKey && entry.status !== 'sent') ||
            await mobileLocalDataStore.readFeatureData<TabletDrawingDraft>(nextKey))) {
        setError('最新版に別の下書きがあります。');
        return;
      }
      await mobileLocalDataStore.writeFeatureData(tabletDrawingStorageKey(`template:${latest.id}`, clientKey), latest);
      clearTimeout(timer.current);
      timer.current = undefined;
      if (keepDraft) {
        const rebased = {
          id: draft.current?.id ?? createHaizenClientRecordId(), form,
          base: { id: latest.id, revision: tabletDrawingRevision(latest) }
        };
        await mobileLocalDataStore.writeFeatureData(nextKey, rebased);
      }
      if (!keepDraft || key !== nextKey) await mobileLocalDataStore.removeFeatureData(key, () => true);
      await tabletDrawingOutbox.remove(key);
      if (mounted.current) recovery.onRecovered(latest.id);
    }, 'drawing').catch((err: unknown) => {
      setError(getApiErrorMessage(err, '最新版を読み込めませんでした。', { responseMessageOnly: true }));
    }).finally(() => setRecovering(false));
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
        const savedKeys = new Set(record.saved.items.map((item) => item.placementOrigin?.pointKey));
        newer.form = {
          ...newer.form, resourceCd: record.saved.resourceCd, resourceCds: [record.saved.resourceCd],
          points: newer.form.points.map((point) => point.placementOrigin && savedKeys.has(point.placementOrigin.pointKey)
            ? { ...point, pendingApproval: undefined }
            : point)
        };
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

  const submit = async (request: InspectionDrawingSaveRequest, sentPoints: InspectionDrawingPoint[]) => {
    if (!key || !ready || submitting.current || record?.status === 'pending' || conflict || recovering) return;
    clearTimeout(timer.current);
    timer.current = undefined;
    const submitted = draft.current ?? { id: createHaizenClientRecordId(), form, base };
    draft.current = submitted;
    const pending = {
      clientRecordId: key, clientKey, draftId: submitted.id, base: submitted.base, request, sentPoints,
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
    sending: record?.status === 'sent' || recovering,
    message: error ?? (record?.status === 'pending' || record?.status === 'needs_check' ? record.reason : undefined) ??
      (conflict ? tabletDrawingConflictMessage : success),
    conflict
  };
}
