import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';

import { getProcedureReview, recordProcedureReviewOutcome, requestProcedureReview } from '../../../api/domains/assembly/procedure-review';
import { readAssemblyApiErrorMessage } from '../assemblyUiHelpers';

import { useAssemblyProcedureDocumentEditor } from './AssemblyProcedureDocumentEditorContext';
import { reviewedText, reviewTextHash } from './procedureReviewText';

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
  const [review, setReview] = useState<Review>(null);
  const [running, setRunning] = useState(false);
  const [recording, setRecording] = useState(false);
  const request = useRef<AbortController | null>(null);
  const applied = useRef(new Map<string, string>());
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
    applied.current.clear();
    close();
    setEnabledId(undefined);
    if (!id) return;
    const controller = new AbortController();
    void getProcedureReview(id, { pageIndex: 0 }, controller.signal).then(() => {
      if (!controller.signal.aborted) setEnabledId(id);
    }).catch(error => {
      if (!controller.signal.aborted && statusOf(error) !== 404) reportLoadError(error);
    });
    return () => controller.abort();
  // reportLoadError は useEffectEvent なので依存配列に入れない。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, close]);

  useEffect(() => {
    setReview(null);
    setRunning(false);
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
        if (!signal.aborted) setReview(latest);
      } catch (error) {
        if (signal.aborted) return;
        if (statusOf(error) === 404) setEnabledId(undefined);
        else reportLoadError(error);
      }
    })();
    return () => request.current?.abort();
  // reportLoadError は useEffectEvent なので依存配列に入れない。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, reviewOpen, pageIndex, selectedOverlayId, elementId]);

  const locked = editor.readOnly || !editor.editLeaseMine || editor.editLeaseUnavailable || editor.conflict;
  useEffect(() => {
    if (locked && running) {
      request.current?.abort();
      setRunning(false);
    }
  }, [locked, running]);
  const disabled = locked || editor.busy || running || recording;
  const run = async () => {
    if (!id || disabled || !reviewOpen) return;
    request.current?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setRunning(true);
    setErrorMessage(null);
    try {
      const expectedEditVersion = editor.isDirty ? await editor.save() : editor.document?.editVersion ?? 0;
      if (signal.aborted || expectedEditVersion == null) return;
      const next = await requestProcedureReview(id, { pageIndex, elementId, expectedEditVersion }, editLeaseToken, signal);
      if (!signal.aborted) setReview(next);
    } catch (error) {
      if (!signal.aborted && !editor.onEditLeaseError(error)) setErrorMessage(reviewError(error));
    } finally {
      if (!signal.aborted) setRunning(false);
    }
  };

  const elements = editor.pagePreviewElements ?? editor.elements;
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
    // 採用後の文字列だけを例外にする。手入力は含めず、Undo で前の採用状態に戻った場合も照合する。
    const previous = applied.current.get(`${review.id}:${element.id}:${hash}`);
    if (hash !== item.elementTextHash && (!previous || previous === item.id)) return null;
    const text = reviewedText(element.text, item, decision);
    return text === null ? null : { ...element, text };
  };

  const record = async (item: Item, result: Result) => {
    if (disabled || !id || !review) return;
    if (result.outcome === 'ACCEPTED' || result.outcome === 'DECIDED') {
      const next = change(item, result.outcomeText ?? undefined);
      if (!next) return;
      editor.updateElement(next);
      applied.current.set(`${review.id}:${item.elementId}:${reviewTextHash(next.text)}`, item.id);
    }
    setRecording(true);
    try {
      await recordProcedureReviewOutcome(id, item.id, result, editLeaseToken);
      setReview(current => current?.id === review.id ? {
        ...current, items: current.items.map(row => row.id === item.id
          ? { ...row, outcome: result.outcome, outcomeText: result.outcomeText ?? null } : row)
      } : current);
    } catch (error) {
      if (!editor.onEditLeaseError(error)) setErrorMessage('添削の結果を保存できませんでした。');
    } finally {
      setRecording(false);
    }
  };
  return { feedbackButton, close, reviewOpen, review, elementId, disabled, running, run, change, record };
}
