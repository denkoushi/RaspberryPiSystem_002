import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { getProcedureReview, recordProcedureReviewOutcome, requestProcedureReview } from '../../../api/domains/assembly/procedure-review';
import { readAssemblyApiErrorMessage } from '../assemblyUiHelpers';

import { useAssemblyProcedureDocumentEditor } from './AssemblyProcedureDocumentEditorContext';
import { containsReviewChange, decisionLine, reviewedText, reviewTextHash } from './procedureReviewText';

import type { AssemblyProcedureTextOverlayElement, ProcedureDocumentReviewItem, ProcedureDocumentReviewOutcome, ProcedureDocumentReviewResponse } from '@raspi-system/shared-types';

type Review = ProcedureDocumentReviewResponse['review'];
type Item = ProcedureDocumentReviewItem;
type Result = ProcedureDocumentReviewOutcome;

function statusOf(error: unknown) {
  return (error as { response?: { status?: number } })?.response?.status;
}

function reviewError(error: unknown) {
  switch (statusOf(error)) {
    case 429: return 'ほかの添削を作っています';
    case 409: return '版が変わりました。最新の要領書を読み直してください。';
    case 400: return readAssemblyApiErrorMessage(error, '添削に失敗しました。');
    default: return '添削に失敗しました。';
  }
}

export function useProcedureReview(hasFeedback: boolean) {
  const editor = useAssemblyProcedureDocumentEditor();
  const id = editor.accessGranted ? editor.document?.id : undefined;
  const { selectedPageIndex: pageIndex, selectedElement, selectedOverlayId, editLeaseToken, setErrorMessage } = editor;
  const [enabledId, setEnabledId] = useState<string>();
  const [panel, setPanel] = useState<{ id: string; review: boolean }>();
  const available = Boolean(id && enabledId === id);
  const reviewOpen = Boolean(available && panel?.id === id && panel?.review);
  const elementId = selectedElement?.kind === 'TEXT' ? selectedElement.id : undefined;
  const [loaded, setLoaded] = useState<Review>(null);
  const currentPage = useRef(pageIndex);
  useLayoutEffect(() => { currentPage.current = pageIndex; }, [pageIndex]);
  const [reload, setReload] = useState(0);
  const [running, setRunning] = useState(false);
  const [recording, setRecording] = useState(false);
  const request = useRef<AbortController | null>(null);
  const generating = useRef<AbortController | null>(null);
  const originals = useRef(new Map<string, string>());
  const [records, setRecords] = useState(new Map<string, {
    item: Item; result: Result; retry: boolean; edit?: { before: string; after: string };
  }>());
  const { cancel, state } = editor.layoutSuggestions;
  const layoutActive = state.status !== 'idle';
  const close = useCallback(() => setPanel(undefined), []);
  const feedbackButton = useMemo(() => {
    const open = Boolean(id && hasFeedback && panel?.id === id && !panel.review);
    const toggle = (isReview: boolean) => {
      if (isReview ? reviewOpen : open) close();
      else if (id) {
        if (layoutActive) cancel();
        setPanel({ id, review: isReview });
      }
    };
    return {
      available: Boolean(id && hasFeedback), open, toggle: () => toggle(false),
      review: available ? { open: reviewOpen, toggle: () => toggle(true) } : undefined
    };
  }, [available, id, hasFeedback, panel, reviewOpen, layoutActive, cancel, close]);

  const reportLoadError = useEffectEvent((error: unknown) => setErrorMessage(reviewError(error)));
  useEffect(() => {
    originals.current.clear();
    setRecords(new Map());
    close();
    setEnabledId(undefined);
    if (!id) return;
    const controller = new AbortController();
    void getProcedureReview(id, { pageIndex: 0 }, controller.signal).then(() => {
      if (!controller.signal.aborted) setEnabledId(id);
    }).catch(() => {
      // 初回は機能の有無だけを調べる。取得できなければ従来の画面を保つ。
    });
    return () => controller.abort();
  }, [id, close]);

  useEffect(() => {
    setRunning(false);
    return () => {
      generating.current?.abort();
      generating.current = null;
    };
  }, [id, reviewOpen]);

  useEffect(() => {
    if (generating.current) return;
    setLoaded(null);
    if (!reviewOpen || !id) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    void (async () => {
      try {
        let latest = await getProcedureReview(id, { pageIndex, elementId }, signal);
        if (!latest && elementId && !signal.aborted) {
          latest = await getProcedureReview(id, { pageIndex }, signal);
        }
        if (!signal.aborted) setLoaded(latest);
      } catch (error) {
        if (signal.aborted) return;
        if (statusOf(error) === 404) setEnabledId(undefined);
        else reportLoadError(error);
      }
    })();
    return () => controller.abort();
  // reportLoadError は useEffectEvent なので依存配列に入れない。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, reviewOpen, pageIndex, selectedOverlayId, elementId, reload]);

  const locked = editor.readOnly || !editor.editLeaseMine || editor.editLeaseUnavailable || editor.conflict;
  const disabled = locked || editor.busy || running || recording;
  const run = async () => {
    if (!id || disabled || !reviewOpen) return;
    request.current?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    generating.current = controller;
    setRunning(true);
    setErrorMessage(null);
    try {
      const expectedEditVersion = editor.isDirty ? await editor.save() : editor.document?.editVersion ?? 0;
      if (signal.aborted || expectedEditVersion == null) return;
      const next = await requestProcedureReview(id, { pageIndex, elementId, expectedEditVersion }, editLeaseToken, signal);
      if (!signal.aborted && currentPage.current === pageIndex) setLoaded(next);
    } catch (error) {
      if (!signal.aborted && !editor.onEditLeaseError(error)) setErrorMessage(reviewError(error));
    } finally {
      if (!signal.aborted) {
        if (currentPage.current !== pageIndex) setReload(count => count + 1);
        generating.current = null;
        setRunning(false);
      }
    }
  };

  const elements = editor.pagePreviewElements ?? editor.elements;
  // 欄を選び直した後も、この画面で採用した項目は Undo に追従させる。
  const { review, missing } = useMemo(() => {
    const missing = new Map<string, Item>();
    const items = new Map<string, Item>();
    for (const item of loaded?.items ?? []) items.set(item.id, item);
    for (const { item, result } of records.values()) {
      items.set(item.id, { ...item, outcome: result.outcome, outcomeText: result.outcomeText ?? null });
    }
    for (const item of items.values()) {
      if (item.outcome !== 'ACCEPTED' && item.outcome !== 'DECIDED') continue;
      const field = editor.elements.find(element => element.id === item.elementId);
      const beforeHash = records.get(item.id)?.result.beforeTextHash ?? item.outcomeBeforeTextHash;
      if (field?.kind !== 'TEXT' || field.text === records.get(item.id)?.edit?.before ||
          (beforeHash && reviewTextHash(field.text) === beforeHash) ||
          !containsReviewChange(field.text, item, item.outcomeText)) {
        missing.set(item.id, item);
        items.set(item.id, { ...item, outcome: null, outcomeText: null });
      }
    }
    const review = loaded?.pageIndex === pageIndex ? { ...loaded, items: loaded.items.map(item => items.get(item.id) ?? item) } : null;
    return { review, missing };
  }, [loaded, records, editor.elements, pageIndex]);
  const fields = useMemo(() => {
    const fields = new Map<string, { element: AssemblyProcedureTextOverlayElement; hash: string }>();
    if (!review) return fields;
    const ids = new Set(review.items.map(item => item.elementId));
    for (const element of elements) {
      if (element.kind === 'TEXT' && element.pageIndex === pageIndex && ids.has(element.id)) {
        fields.set(element.id, { element, hash: reviewTextHash(element.text) });
      }
    }
    return fields;
  }, [review, elements, pageIndex]);

  const change = (item: Item, decision?: string) => {
    const field = fields.get(item.elementId);
    if (!field || !review) return null;
    const { element, hash } = field;
    const original = hash === item.elementTextHash ? element.text : originals.current.get(`${review.id}:${element.id}:${hash}`);
    if (original === undefined) return null;
    const text = reviewedText(element.text, item, decision, original);
    return text === null ? null : { element: { ...element, text }, original };
  };

  const send = async (item: Item, result: Result, edit?: { before: string; after: string }) => {
    if (!id) return;
    const entry = { item, result, edit, retry: false };
    setRecords(current => new Map(current).set(item.id, entry));
    setRecording(true);
    try {
      await recordProcedureReviewOutcome(id, item.id, result, editLeaseToken);
    } catch (error) {
      setRecords(current => current.get(item.id) === entry
        ? new Map(current).set(item.id, { ...entry, retry: true }) : current);
      if (!editor.onEditLeaseError(error)) setErrorMessage('添削の結果を保存できませんでした。');
    } finally {
      setRecording(false);
    }
  };

  const clearMissing = useEffectEvent((item: Item) => void send(item, { outcome: null }));
  useEffect(() => {
    if (disabled || !id) return;
    const first = missing.values().next().value;
    if (first) clearMissing(first);
  // clearMissing は useEffectEvent なので依存配列に入れない。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missing, disabled, id]);

  const record = async (item: Item, result: Result) => {
    if (disabled || !id || !review) return;
    const field = fields.get(item.elementId);
    if (result.outcome === 'ACCEPTED' || result.outcome === 'DECIDED') {
      const next = change(item, result.outcomeText ?? undefined);
      if (!next || !field) return;
      const before = field.element.text;
      const key = `${review.id}:${item.elementId}:`;
      originals.current.set(key + reviewTextHash(next.element.text), next.original);
      editor.updateElement(next.element);
      return send(item, { ...result, beforeTextHash: reviewTextHash(before) }, { before, after: next.element.text });
    }
    const edit = records.get(item.id)?.edit;
    if (result.outcome === null && item.outcome === 'DECIDED') {
      const element = editor.elements.find(candidate => candidate.id === item.elementId);
      if (element?.kind !== 'TEXT' || !item.outcomeText) return;
      const line = '\n' + decisionLine(item.outcomeText) + '\n';
      const padded = element.text + '\n';
      const at = padded.indexOf(line);
      if (at < 0 || at !== padded.lastIndexOf(line)) return;
      const text = element.text.slice(0, at) + element.text.slice(at + line.length - 1);
      const key = `${review.id}:${item.elementId}:`;
      const original = originals.current.get(key + reviewTextHash(element.text));
      if (original !== undefined) originals.current.set(key + reviewTextHash(text), original);
      editor.updateElement({ ...element, text });
    } else if (result.outcome === null && edit && field && field.element.text === edit.after) {
      editor.updateElement({ ...field.element, text: edit.before });
    }
    return send(item, result);
  };

  const retry = (item: Item) => {
    const entry = records.get(item.id);
    if (!entry?.retry) return;
    return () => {
      if (disabled) return;
      setErrorMessage(null);
      void send(item, entry.result, entry.edit);
    };
  };
  return { feedbackButton, close, reviewOpen, review, elementId, disabled, running, run, change, record, retry };
}
