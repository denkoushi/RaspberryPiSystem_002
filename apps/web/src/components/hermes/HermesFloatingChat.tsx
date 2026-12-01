import axios from 'axios';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { useLocation } from 'react-router-dom';

import {
  cancelBusinessHermesConsultation,
  recordBusinessHermesFeedback,
  createBusinessHermesConsultation,
  getBusinessHermesConsultation,
  getHermesSearchTrialScope,
  getResolvedClientKey,
  listBusinessHermesConsultations,
  sendBusinessHermesChat,
  sendBusinessHermesConsultationMessage,
  sendHermesSearchTrialAnswer,
  type BusinessHermesChatResponse,
  type BusinessHermesConsultationChatResponse,
  type BusinessHermesConsultationDetail,
  type BusinessHermesConsultationItem,
  type HermesSearchTrialScope
} from '../../api/client';
import { getApiErrorMessage } from '../../api/errors';
import { useLocalLlmAvailability } from '../../api/hooks/local-llm';
import { Dialog } from '../../components/ui/Dialog';
import { useAuth } from '../../contexts/AuthContext';
import {
  claimKeyboardWedgeScanOwner,
  releaseKeyboardWedgeScanOwner,
  useKeyboardWedgeScan
} from '../../features/barcode-scan/useKeyboardWedgeScan';
import { KnowledgeDestinationChip, KnowledgeDestinationPicker } from '../../features/hermes-knowledge/KnowledgeDestinationPicker';
import { KnowledgeAttachments, KnowledgeIntakePanel } from '../../features/hermes-knowledge/KnowledgeIntakePanel';
import { KnowledgePosterBar } from '../../features/hermes-knowledge/KnowledgePosterBar';
import { KnowledgeWorkspace, KnowledgeWorkspaceChips } from '../../features/hermes-knowledge/KnowledgeWorkspace';
import { useKnowledgeDestination } from '../../features/hermes-knowledge/useKnowledgeDestination';
import { useKnowledgeIntake } from '../../features/hermes-knowledge/useKnowledgeIntake';
import { useKnowledgePoster } from '../../features/hermes-knowledge/useKnowledgePoster';
import { useKnowledgeWorkspace } from '../../features/hermes-knowledge/useKnowledgeWorkspace';
import { useKioskInquiryEntry } from '../../features/kiosk/inquiry/useKioskInquiryEntry';
import { kioskLazy } from '../../features/kiosk/kioskLazyPreload';
import { OperationGuidePrompt } from '../../features/operation-guide/OperationGuideChoices';
import { OperationGuideOverlay } from '../../features/operation-guide/OperationGuideOverlay';
import { useOperationGuide } from '../../features/operation-guide/useOperationGuide';
import { AiUnavailableBadge } from '../ui/AiUnavailableBadge';

import { useHermesPageContext } from './HermesPageContext';
import { HermesPageContextShortcuts } from './HermesPageContextShortcuts';
import { useHermesVoiceNavigation } from './useHermesVoiceNavigation';

import type { HermesChatPanelProps, HermesPanelMessage, HermesConsultationSuggestion, HermesKnowledgeMode } from './HermesChatPanel';
import type { BusinessHermesChatEvidence, HermesRecordRefine } from '../../api/domains/assembly';

import './hermes-floating-chat.css';

const HermesChatPanel = kioskLazy(() => import('./HermesChatPanel'));

const INTRO_MESSAGE: HermesPanelMessage = {
  id: 'hermes-intro',
  role: 'assistant',
  content: 'ご相談をどうぞ。'
};

type ConsultationMode = 'loading' | 'available' | 'legacy';

const ICON_SIZE = 29;
const VIEWPORT_GUTTER = 12;
const PANEL_STANDARD_WIDTH = 380;
const PANEL_INQUIRY_WIDTH = 560;
const PANEL_STANDARD_HEIGHT = 560;
const PANEL_EXPANDED_KEY = 'hermes-chat-expanded';
const ICON_POSITION_KEY = 'hermes-chat-icon-position';

function readStoredIconPosition() {
  try {
    const stored = JSON.parse(localStorage.getItem(ICON_POSITION_KEY) ?? 'null') as { left?: unknown; top?: unknown } | null;
    return stored && Number.isFinite(stored.left) && Number.isFinite(stored.top) ? { left: stored.left as number, top: stored.top as number } : null;
  } catch {
    return null;
  }
}
const HERMES_BARCODE_SCAN_OWNER = 'hermes-floating-chat';

function clampPosition(left: number, top: number, viewport: { width: number; height: number }) {
  return {
    left: Math.min(Math.max(VIEWPORT_GUTTER, left), Math.max(VIEWPORT_GUTTER, viewport.width - ICON_SIZE - VIEWPORT_GUTTER)),
    top: Math.min(Math.max(VIEWPORT_GUTTER, top), Math.max(VIEWPORT_GUTTER, viewport.height - ICON_SIZE - VIEWPORT_GUTTER))
  };
}

function getViewport() {
  if (typeof window === 'undefined') return { width: 1024, height: 768 };
  return { width: window.innerWidth, height: window.innerHeight };
}

function evidenceForMessage(evidence: readonly BusinessHermesChatEvidence[]) {
  return evidence.length > 0 ? evidence : undefined;
}

function messagesFromConsultation(detail: BusinessHermesConsultationDetail): HermesPanelMessage[] {
  return detail.messages.map((message) => ({
    id: message.id,
    role: message.role,
    content: message.content,
    guide: message.guide,
    evidence: message.evidence,
    evidenceVisible: message.evidenceVisible,
    evidenceVisibleIds: message.evidenceVisibleIds,
    recordIds: message.recordIds,
    recordView: message.recordView,
    selection: message.selection,
    feedback: message.feedback,
    createdAt: message.createdAt
  }));
}

function mergeMessages(older: HermesPanelMessage[], current: HermesPanelMessage[]): HermesPanelMessage[] {
  const seen = new Set<string>();
  return [...older, ...current].filter((message) => {
    if (seen.has(message.id)) return false;
    seen.add(message.id);
    return true;
  });
}

function isConsultationDetail(
  consultation: BusinessHermesConsultationItem | BusinessHermesConsultationDetail
): consultation is BusinessHermesConsultationDetail {
  return Array.isArray((consultation as BusinessHermesConsultationDetail).messages);
}

function pendingConfirmation(detail: BusinessHermesConsultationDetail): HermesConsultationSuggestion | null {
  const latest = detail.messages.at(-1);
  const confirmation = latest?.role === 'assistant' ? latest.confirmation : undefined;
  return confirmation ? { ...confirmation, relatedIdentifiers: confirmation.relatedIdentifiers ?? [] } : null;
}

function responseText(response: BusinessHermesChatResponse | BusinessHermesConsultationChatResponse): string | null {
  if (response.status === 'unavailable') {
    return response.evidence.length > 0
      ? '検索結果は取得できましたが、Hermesの回答生成は利用できません。表示中の根拠を確認してください。'
      : response.reasonCode === 'HERMES_NOT_CONFIGURED'
        ? 'Hermesの能力設定が未有効です。管理者の設定後に再試行してください。'
      : response.message ?? '回答を準備できませんでした。少し待って再試行してください。';
  }
  return response.message ?? response.clarificationMessage ?? (
    response.needsClarification ? '条件をもう少し教えてください。' : null
  ) ?? (response.evidence.length > 0 ? '関連する根拠を表示します。' : null);
}

export function HermesFloatingChat() {
  const { user, token } = useAuth();
  const location = useLocation();
  const operationGuide = useOperationGuide();
  const { pageContext } = useHermesPageContext();
  const [viewport, setViewport] = useState(getViewport);
  const [position, setPosition] = useState(() => {
    const initialViewport = getViewport();
    const stored = readStoredIconPosition();
    if (stored) return clampPosition(stored.left, stored.top, initialViewport);
    return clampPosition(initialViewport.width - ICON_SIZE - 22, initialViewport.height - ICON_SIZE - 22, initialViewport);
  });
  const movedByUserRef = useRef(false);
  useEffect(() => {
    if (!movedByUserRef.current) return;
    movedByUserRef.current = false;
    try { localStorage.setItem(ICON_POSITION_KEY, JSON.stringify(position)); } catch { /* position stays for this session */ }
  }, [position]);
  const [open, setOpen] = useState(false);
  const [knowledgeMode, setKnowledgeMode] = useState<HermesKnowledgeMode>('search');
  const [recordPilotScope, setRecordPilotScope] = useState<HermesSearchTrialScope & { loaded: boolean }>({ enabled: false, loaded: false });
  // The chosen size is a per-terminal convenience; storage may be unavailable.
  const [isPanelExpanded, setIsPanelExpanded] = useState(() => { try { return localStorage.getItem(PANEL_EXPANDED_KEY) === '1'; } catch { return false; } });
  const [isScanOpen, setIsScanOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [feedbackBusy, setFeedbackBusy] = useState(false);
  const [messages, setMessages] = useState<HermesPanelMessage[]>([INTRO_MESSAGE]);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [authRequired, setAuthRequired] = useState<string | null>(null);
  const [consultationMode, setConsultationMode] = useState<ConsultationMode>('loading');
  const [consultations, setConsultations] = useState<BusinessHermesConsultationItem[]>([]);
  const [activeConsultation, setActiveConsultation] = useState<BusinessHermesConsultationDetail | null>(null);
  const [consultationSuggestion, setConsultationSuggestion] = useState<HermesConsultationSuggestion | null>(null);
  const [selectionNotice, setSelectionNotice] = useState<string | null>(null);
  const [activityStatus, setActivityStatus] = useState<string | null>(null);
  const [isConsultationsLoading, setIsConsultationsLoading] = useState(false);
  const [isConsultationDetailLoading, setIsConsultationDetailLoading] = useState(false);
  const [isMessageHistoryLoading, setIsMessageHistoryLoading] = useState(false);
  const [messageHistoryError, setMessageHistoryError] = useState<string | null>(null);
  const [consultationError, setConsultationError] = useState<string | null>(null);
  const [isDocumentVisible, setIsDocumentVisible] = useState(
    () => typeof document === 'undefined' || document.visibilityState === 'visible'
  );
  const draftRevisionRef = useRef(0);
  const knowledgeModeRevisionRef = useRef(0);
  const knowledgeModeRef = useRef(knowledgeMode);
  knowledgeModeRef.current = knowledgeMode;
  const [clientKey, setClientKey] = useState(() => getResolvedClientKey());
  const clientKeyRef = useRef(clientKey);
  const inquiry = useKioskInquiryEntry(clientKey, location.pathname, open);
  const iconRef = useRef<HTMLButtonElement | null>(null);
  const scanFocusRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const messageHistoryAbortRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef(0);
  const recordPilotSessionIdRef = useRef(crypto.randomUUID());
  const consultationListRequestIdRef = useRef(0);
  const consultationRequestIdRef = useRef(0);
  const messageHistoryRequestIdRef = useRef(0);
  const identityRef = useRef('');
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startLeft: number;
    startTop: number;
    moved: boolean;
  } | null>(null);
  const suppressNextClickRef = useRef(false);

  const closeScanner = useCallback(() => {
    releaseKeyboardWedgeScanOwner(HERMES_BARCODE_SCAN_OWNER);
    setIsScanOpen(false);
  }, []);

  const identity = useMemo(
    () => `${token ?? 'anonymous'}:${user?.id ?? 'anonymous'}:${clientKey}:${location.pathname}:${location.search}`,
    [clientKey, location.pathname, location.search, token, user?.id]
  );
  const knowledge = useKnowledgeIntake(identity, activeConsultation?.id ?? null, open && !inquiry.active && knowledgeMode === 'knowledge');
  const knowledgePoster = useKnowledgePoster(open && !inquiry.active && knowledgeMode === 'knowledge' && knowledge.enabled);
  const knowledgeDestination = useKnowledgeDestination(knowledgePoster.poster, knowledgePoster.partNumber, pageContext);
  const knowledgeWorkspace = useKnowledgeWorkspace(open && !inquiry.active && knowledgeMode === 'knowledge' && knowledge.enabled, knowledgePoster.poster?.tagUid ?? null, identity);

  const invalidateChatRequest = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    requestIdRef.current += 1;
    setIsBusy(false);
  }, []);

  const invalidateMessageHistory = useCallback(() => {
    messageHistoryAbortRef.current?.abort();
    messageHistoryAbortRef.current = null;
    messageHistoryRequestIdRef.current += 1;
    setIsMessageHistoryLoading(false);
  }, []);

  const resetConversation = useCallback((options: { clearConsultations?: boolean } = {}) => {
    invalidateChatRequest();
    invalidateMessageHistory();
    consultationRequestIdRef.current += 1;
    setMessages([INTRO_MESSAGE]);
    closeScanner();
    setActiveConsultation(null);
    setConsultationSuggestion(null);
    setSelectionNotice(null);
    setActivityStatus(null);
    setDraft('');
    setIsBusy(false);
    setError(null);
    setAuthRequired(null);
    setConsultationError(null);
    setIsConsultationsLoading(false);
    setIsConsultationDetailLoading(false);
    setMessageHistoryError(null);
    recordPilotSessionIdRef.current = crypto.randomUUID();
    if (options.clearConsultations) {
      setConsultations([]);
      setConsultationMode('loading');
    }
  }, [closeScanner, invalidateChatRequest, invalidateMessageHistory]);

  useEffect(() => {
    if (!identityRef.current) {
      identityRef.current = identity;
      return;
    }
    if (identityRef.current === identity) return;
    identityRef.current = identity;
    setRecordPilotScope({ enabled: false, loaded: false });
    resetConversation({ clearConsultations: true });
  }, [identity, resetConversation]);

  useEffect(() => {
    const updateVisibility = () => setIsDocumentVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', updateVisibility);
    return () => document.removeEventListener('visibilitychange', updateVisibility);
  }, []);

  useEffect(() => {
    const icon = iconRef.current;
    if (!isDocumentVisible || !icon) return;
    const idleDelayMs = 1200;
    const pointers = new Set<number>();
    let lastActivity = 0;
    let timeoutId: number | undefined;
    const resumeWhenIdle = () => {
      timeoutId = undefined;
      if (pointers.size > 0) return;
      const remaining = idleDelayMs - (performance.now() - lastActivity);
      if (remaining > 0) {
        timeoutId = window.setTimeout(resumeWhenIdle, remaining);
      } else {
        delete icon.dataset.interacting;
      }
    };
    const onActivity = () => {
      lastActivity = performance.now();
      if (!icon.dataset.interacting) icon.dataset.interacting = 'true';
      // One pending timer; pointer movement never updates React state.
      if (timeoutId === undefined && pointers.size === 0) {
        timeoutId = window.setTimeout(resumeWhenIdle, idleDelayMs);
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      pointers.add(event.pointerId);
      onActivity();
    };
    const onPointerEnd = (event: PointerEvent) => {
      pointers.delete(event.pointerId);
      onActivity();
    };
    const onBlur = () => {
      pointers.clear();
      onActivity();
    };
    const options = { capture: true, passive: true };
    const activityEvents = ['pointermove', 'wheel', 'scroll', 'keydown'];
    activityEvents.forEach((type) => window.addEventListener(type, onActivity, options));
    window.addEventListener('pointerdown', onPointerDown, options);
    window.addEventListener('pointerup', onPointerEnd, options);
    window.addEventListener('pointercancel', onPointerEnd, options);
    window.addEventListener('blur', onBlur);
    return () => {
      activityEvents.forEach((type) => window.removeEventListener(type, onActivity, true));
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointerup', onPointerEnd, true);
      window.removeEventListener('pointercancel', onPointerEnd, true);
      window.removeEventListener('blur', onBlur);
      window.clearTimeout(timeoutId);
      delete icon.dataset.interacting;
    };
  }, [isDocumentVisible]);

  useEffect(() => {
    const updateViewport = () => {
      const nextViewport = getViewport();
      setViewport(nextViewport);
      setPosition((current) => clampPosition(current.left, current.top, nextViewport));
    };
    window.addEventListener('resize', updateViewport);
    return () => window.removeEventListener('resize', updateViewport);
  }, []);

  useEffect(() => {
    const checkClientKey = () => {
      const nextKey = getResolvedClientKey();
      if (clientKeyRef.current === nextKey) return;
      clientKeyRef.current = nextKey;
      setClientKey(nextKey);
      resetConversation({ clearConsultations: true });
    };
    const intervalId = window.setInterval(checkClientKey, 2000);
    window.addEventListener('storage', checkClientKey);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('storage', checkClientKey);
    };
  }, [resetConversation]);

  useEffect(() => () => {
    abortRef.current?.abort();
    messageHistoryAbortRef.current?.abort();
    releaseKeyboardWedgeScanOwner(HERMES_BARCODE_SCAN_OWNER);
  }, []);

  // The server may be preparing an unselected answer even while the UI is idle.
  useEffect(() => {
    if (!open || !activeConsultation?.id) return;
    const consultationId = activeConsultation.id;
    return () => { void cancelBusinessHermesConsultation(consultationId).catch(() => undefined); };
  }, [open, activeConsultation?.id]);

  const ensureCurrentClientKey = useCallback(() => {
    const nextKey = getResolvedClientKey();
    if (nextKey === clientKey) return true;
    clientKeyRef.current = nextKey;
    setClientKey(nextKey);
    resetConversation({ clearConsultations: true });
    return false;
  }, [clientKey, resetConversation]);

  const toggleOpen = useCallback(() => {
    ensureCurrentClientKey();
    inquiry.onTrigger();
    if (!open && inquiry.enabled) operationGuide.clear();
    setOpen((current) => {
      if (current) closeScanner();
      return !current;
    });
  }, [closeScanner, ensureCurrentClientKey, inquiry, open, operationGuide]);

  const handleKnowledgeModeChange = useCallback((mode: HermesKnowledgeMode) => {
    knowledgeModeRevisionRef.current += 1;
    if ((mode === 'record-pilot') !== (knowledgeMode === 'record-pilot')) resetConversation();
    operationGuide.clear();
    setKnowledgeMode(mode);
  }, [knowledgeMode, operationGuide, resetConversation]);

  const handleDraftChange = useCallback((value: string) => {
    draftRevisionRef.current += 1;
    setDraft(value);
  }, []);

  const { holdVoice, voiceMessages, setVoiceMessages, onPanelTranscript } = useHermesVoiceNavigation(isDocumentVisible, open, text => {
    draftRevisionRef.current += 1;
    setDraft(current => current ? `${current} ${text}` : text);
  }, () => {
    inquiry.leave();
    operationGuide.clear();
    closeScanner();
    setKnowledgeMode('search');
    setOpen(true);
  }, () => { setOpen(false); closeScanner(); });
  useEffect(() => { setVoiceMessages([]); }, [clientKey, token, user?.id, setVoiceMessages]);
  const { press: pressVoice, release: releaseVoice, cancel: cancelHoldVoice } = holdVoice;

  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    if (dragRef.current || event.button > 0 || event.isPrimary === false) return;
    event.preventDefault();
    suppressNextClickRef.current = false;
    pressVoice();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is unavailable in a few embedded WebViews.
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startLeft: position.left,
      startTop: position.top,
      moved: false
    };
  }, [position.left, position.top, pressVoice]);

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - drag.startX;
    const deltaY = event.clientY - drag.startY;
    if (Math.abs(deltaX) > 4 || Math.abs(deltaY) > 4) drag.moved = true;
    if (!drag.moved) return;
    cancelHoldVoice();
    movedByUserRef.current = true;
    setPosition(clampPosition(drag.startLeft + deltaX, drag.startTop + deltaY, viewport));
  }, [viewport, cancelHoldVoice]);

  const handlePointerUp = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Pointer capture is unavailable in a few embedded WebViews.
    }
    suppressNextClickRef.current = true;
    const wasHeld = releaseVoice();
    if (!drag.moved && !wasHeld) toggleOpen();
  }, [toggleOpen, releaseVoice]);

  const handlePointerCancel = useCallback(() => {
    dragRef.current = null;
    suppressNextClickRef.current = true;
    cancelHoldVoice();
  }, [cancelHoldVoice]);

  const handleButtonClick = useCallback(() => {
    if (suppressNextClickRef.current) { suppressNextClickRef.current = false; return; }
    toggleOpen();
  }, [toggleOpen]);

  const handleButtonKeyDown = useCallback((event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const distance = event.shiftKey ? 48 : 16;
      const delta = {
        ArrowLeft: { left: -distance, top: 0 },
        ArrowRight: { left: distance, top: 0 },
        ArrowUp: { left: 0, top: -distance },
        ArrowDown: { left: 0, top: distance }
      }[event.key];
      if (delta) movedByUserRef.current = true;
      if (delta) setPosition((current) => clampPosition(current.left + delta.left, current.top + delta.top, viewport));
      return;
    }
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    suppressNextClickRef.current = true;
    window.setTimeout(() => {
      suppressNextClickRef.current = false;
    }, 0);
    toggleOpen();
  }, [toggleOpen, viewport]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      closeScanner();
      setOpen(false);
      iconRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeScanner, open]);

  useEffect(() => {
    if (!open || consultationMode !== 'loading') return;
    const controller = new AbortController();
    const requestIdentity = identity;
    const listRequestId = ++consultationListRequestIdRef.current;
    setIsConsultationsLoading(true);
    setConsultationError(null);
    void listBusinessHermesConsultations(controller.signal)
      .then(({ consultations: items, enabled }) => {
        if (controller.signal.aborted || identityRef.current !== requestIdentity) return;
        if (!enabled) {
          setConsultations([]);
          setConsultationMode('legacy');
          return;
        }
        setConsultations(items);
        setConsultationMode('available');
      })
      .catch((requestError) => {
        if (controller.signal.aborted || identityRef.current !== requestIdentity) return;
        const status = axios.isAxiosError(requestError) ? requestError.response?.status : undefined;
        if (status === 404 || status === 405) {
          setConsultationMode('legacy');
          return;
        }
        setConsultationMode('available');
        setConsultationError(getApiErrorMessage(requestError, '相談一覧を読み込めませんでした。'));
      })
      .finally(() => {
        if (listRequestId === consultationListRequestIdRef.current && identityRef.current === requestIdentity) setIsConsultationsLoading(false);
      });
    return () => controller.abort();
  }, [consultationMode, identity, open]);

  useEffect(() => {
    if (!open || recordPilotScope.loaded) return;
    const controller = new AbortController();
    void getHermesSearchTrialScope(controller.signal)
      .then((scope) => {
        if (!controller.signal.aborted) setRecordPilotScope({ ...scope, loaded: true });
      })
      .catch(() => {
        if (!controller.signal.aborted) setRecordPilotScope({ enabled: false, loaded: true });
      });
    return () => controller.abort();
  }, [identity, open, recordPilotScope.loaded]);

  const replaceConsultationInList = useCallback((next: BusinessHermesConsultationItem) => {
    setConsultations((current) => {
      const without = current.filter((item) => item.id !== next.id);
      return [next, ...without];
    });
  }, []);

  const selectConsultation = useCallback(async (consultationId: string) => {
    if (consultationMode !== 'available') return;
    invalidateChatRequest();
    invalidateMessageHistory();
    const requestId = ++consultationRequestIdRef.current;
    const requestIdentity = identity;
    setActiveConsultation(null);
    setConsultationSuggestion(null);
    setMessages([INTRO_MESSAGE]);
    setConsultationError(null);
    setMessageHistoryError(null);
    setIsConsultationDetailLoading(true);
    try {
      const detail = await getBusinessHermesConsultation(consultationId);
      if (requestId !== consultationRequestIdRef.current || identityRef.current !== requestIdentity) return;
      setActiveConsultation(detail);
      setMessages(messagesFromConsultation(detail));
      setConsultationSuggestion(pendingConfirmation(detail));
      replaceConsultationInList(detail);
    } catch (requestError) {
      if (requestId !== consultationRequestIdRef.current || identityRef.current !== requestIdentity) return;
      setConsultationError(getApiErrorMessage(requestError, '相談を開けませんでした。'));
    } finally {
      if (requestId === consultationRequestIdRef.current) setIsConsultationDetailLoading(false);
    }
  }, [consultationMode, identity, invalidateChatRequest, invalidateMessageHistory, replaceConsultationInList]);

  const loadOlderMessages = useCallback(async () => {
    const consultation = activeConsultation;
    const messageCursor = consultation?.messagesNextCursor;
    if (consultationMode !== 'available' || !consultation || !messageCursor || isMessageHistoryLoading || isBusy) return;

    invalidateMessageHistory();
    const requestId = messageHistoryRequestIdRef.current;
    const requestIdentity = identity;
    const controller = new AbortController();
    messageHistoryAbortRef.current = controller;
    setMessageHistoryError(null);
    setIsMessageHistoryLoading(true);

    try {
      const olderPage = await getBusinessHermesConsultation(consultation.id, messageCursor, controller.signal);
      if (controller.signal.aborted || requestId !== messageHistoryRequestIdRef.current || identityRef.current !== requestIdentity) return;
      setActiveConsultation((current) => {
        if (!current || current.id !== olderPage.id) return current;
        return {
          ...current,
          messagesNextCursor: olderPage.messagesNextCursor,
          messages: [...olderPage.messages, ...current.messages.filter((message) => !olderPage.messages.some((older) => older.id === message.id))]
        };
      });
      setMessages((current) => mergeMessages(messagesFromConsultation(olderPage), current.filter((message) => message.id !== INTRO_MESSAGE.id)));
    } catch (requestError) {
      if (controller.signal.aborted || requestId !== messageHistoryRequestIdRef.current || identityRef.current !== requestIdentity) return;
      setMessageHistoryError(getApiErrorMessage(requestError, '以前の履歴を読み込めませんでした。'));
    } finally {
      if (requestId === messageHistoryRequestIdRef.current) {
        messageHistoryAbortRef.current = null;
        setIsMessageHistoryLoading(false);
      }
    }
  }, [activeConsultation, consultationMode, identity, invalidateMessageHistory, isBusy, isMessageHistoryLoading]);

  const createConsultation = useCallback(async () => {
    if (consultationMode !== 'available') return;
    invalidateChatRequest();
    invalidateMessageHistory();
    const requestId = ++consultationRequestIdRef.current;
    const requestIdentity = identity;
    setActiveConsultation(null);
    setConsultationSuggestion(null);
    setMessages([INTRO_MESSAGE]);
    setDraft('');
    setConsultationError(null);
    setMessageHistoryError(null);
    setIsConsultationDetailLoading(true);
    try {
      const detail = await createBusinessHermesConsultation();
      if (requestId !== consultationRequestIdRef.current || identityRef.current !== requestIdentity) return;
      setActiveConsultation(detail);
      setMessages(messagesFromConsultation(detail));
      replaceConsultationInList(detail);
    } catch (requestError) {
      if (requestId !== consultationRequestIdRef.current || identityRef.current !== requestIdentity) return;
      setConsultationError(getApiErrorMessage(requestError, '新しい相談を始められませんでした。'));
    } finally {
      if (requestId === consultationRequestIdRef.current) setIsConsultationDetailLoading(false);
    }
  }, [consultationMode, identity, invalidateChatRequest, invalidateMessageHistory, replaceConsultationInList]);

  const resetActiveConversation = useCallback(() => {
    if (consultationMode !== 'available') {
      resetConversation();
      return;
    }
    invalidateChatRequest();
    invalidateMessageHistory();
    consultationRequestIdRef.current += 1;
    setActiveConsultation(null);
    closeScanner();
    setConsultationMode('loading');
    setConsultationSuggestion(null);
    setSelectionNotice(null);
    setActivityStatus(null);
    setMessages([INTRO_MESSAGE]);
    setDraft('');
    setIsBusy(false);
    setError(null);
    setConsultationError(null);
    setIsConsultationsLoading(false);
    setIsConsultationDetailLoading(false);
    setMessageHistoryError(null);
    recordPilotSessionIdRef.current = crypto.randomUUID();
  }, [closeScanner, consultationMode, invalidateChatRequest, invalidateMessageHistory, resetConversation]);

  const stopRequest = useCallback(() => {
    if (!isBusy) return;
    invalidateChatRequest();
    setSelectionNotice(null);
    setActivityStatus(null);
    setIsConsultationDetailLoading(false);
    setError('回答を中止しました。必要ならもう一度送信してください。');
    if (activeConsultation) {
      const stopRequestId = requestIdRef.current;
      setIsBusy(true);
      void cancelBusinessHermesConsultation(activeConsultation.id)
        .catch(() => {
          if (requestIdRef.current === stopRequestId) setError('停止を確認できませんでした。少し待ってから再送信してください。');
        })
        .finally(() => {
          if (requestIdRef.current === stopRequestId) setIsBusy(false);
        });
    }
  }, [activeConsultation, invalidateChatRequest, isBusy]);

  const sendMessage = useCallback(async (messageOverride?: string, options?: { selection?: { prompt: string; option: string }; displayContent?: string; scanValue?: string; skipKnowledge?: boolean; knowledgeMode?: 'record-pilot'; refine?: HermesRecordRefine }) => {
    // A shortcut sends before the mode state has rendered.
    const sendMode = options?.knowledgeMode ?? knowledgeMode;
    const content = (typeof messageOverride === 'string' ? messageOverride : draft).trim();
    const hasKnowledgeFiles = sendMode === 'knowledge' && knowledge.files.length > 0;
    if ((!content && !hasKnowledgeFiles) || isBusy || (sendMode === 'knowledge' && knowledge.busy)) return;
    if (sendMode === 'search' && !options?.selection && !options?.scanValue && operationGuide.receive(content)) {
      setDraft('');
      return;
    }
    operationGuide.clear();
    if (!ensureCurrentClientKey()) return;
    if (sendMode === 'knowledge' && !options?.selection && !options?.scanValue && !options?.skipKnowledge) {
      const draftRevision = draftRevisionRef.current;
      const knowledgeModeRevision = knowledgeModeRevisionRef.current;
      try {
        const author = knowledgePoster.poster && knowledgeDestination.ready ? { tagUid: knowledgePoster.poster.tagUid, partNumber: knowledgePoster.partNumber, destination: knowledgeDestination.destination } : null;
        // Each post needs its own tag scan; the sent post keeps its tag for triage in memory.
        const handled = await knowledge.receive(content, author, knowledgePoster.consume);
        const canClearDraft = draftRevisionRef.current === draftRevision
          && knowledgeModeRevisionRef.current === knowledgeModeRevision
          && knowledgeModeRef.current === sendMode;
        if (handled === true) { if (canClearDraft) setDraft(''); return; }
        if (handled === null) return;
        if (knowledge.enabled) { if (canClearDraft) setDraft(''); return; }
        setError('ナレッジ機能を利用できません。');
        return;
      } catch { return; }
    }
    if (!content) return;
    if (sendMode !== 'record-pilot' && consultationMode === 'loading') {
      setConsultationError('相談を準備しています。少し待ってから送信してください。');
      return;
    }
    setError(null);
    setAuthRequired(null);
    setConsultationError(null);
    setConsultationSuggestion(null);

    const userMessage: HermesPanelMessage = {
      id: `hermes-user-${Date.now()}-${requestIdRef.current}`,
      role: 'user',
      content: options?.displayContent ?? content,
      ...(options?.selection ? { selection: options.selection } : {}),
      createdAt: new Date().toISOString()
    };
    const history = [...messages.filter((message) => message.id !== INTRO_MESSAGE.id), userMessage]
      .slice(-12)
      .map(({ role, content: messageContent }) => ({ role, content: messageContent }));

    if (!options?.selection) setMessages((current) => [...current, userMessage]);
    if (activeConsultation && !options?.selection && sendMode !== 'record-pilot') {
      setActiveConsultation((current) => current ? {
        ...current,
        messages: [...current.messages, {
          id: userMessage.id,
          role: 'user',
          content: options?.displayContent ?? content,
          evidence: [],
          createdAt: userMessage.createdAt ?? new Date().toISOString()
        }]
      } : current);
    }
    setDraft('');
    setIsBusy(true);
    if (options?.selection) {
      setSelectionNotice(options.displayContent ?? `「${options.selection.option}」が選択されました。`);
      setActivityStatus('確認中です。しばらくお待ちください。');
    }
    const controller = new AbortController();
    const requestId = ++requestIdRef.current;
    abortRef.current = controller;
    const requestIdentity = identity;

    try {
      if (sendMode === 'record-pilot') {
        const response = await sendHermesSearchTrialAnswer({
          question: content,
          sessionId: recordPilotSessionIdRef.current,
          ...(options?.refine ? { refine: options.refine } : {}),
          ...(pageContext ? { pageContext } : {})
        }, controller.signal);
        if (controller.signal.aborted || requestId !== requestIdRef.current || identityRef.current !== requestIdentity) return;
        setMessages((current) => [...current, {
          id: `hermes-assistant-${requestId}`,
          role: 'assistant',
          content: response.answer,
          display: response.display,
          planId: response.planId,
          recordIds: response.recordIds,
          createdAt: new Date().toISOString()
        }]);
        return;
      }
      let consultation = activeConsultation;
      if (consultationMode === 'available' && !consultation) {
        setIsConsultationDetailLoading(true);
        consultation = await createBusinessHermesConsultation(controller.signal);
        if (controller.signal.aborted || requestId !== requestIdRef.current || identityRef.current !== requestIdentity) return;
        setActiveConsultation({ ...consultation, messages: [...consultation.messages, {
          id: userMessage.id,
          role: 'user',
          content: options?.displayContent ?? content,
          evidence: [],
          createdAt: userMessage.createdAt ?? new Date().toISOString()
        }] });
        replaceConsultationInList(consultation);
        setIsConsultationDetailLoading(false);
      }
      const response: BusinessHermesChatResponse | BusinessHermesConsultationChatResponse = consultationMode === 'available' && consultation
        ? await sendBusinessHermesConsultationMessage({
          consultationId: consultation.id,
          message: content,
          ...(options?.selection ? { selection: options.selection } : {}),
          ...(options?.scanValue ? { scanValue: options.scanValue } : {})
        }, controller.signal)
        : await sendBusinessHermesChat({ scope: 'both', messages: history }, controller.signal);
      // A superseded request must not reset the conversation that replaced it.
      if (controller.signal.aborted || requestId !== requestIdRef.current) return;
      const identityChanged = identityRef.current !== requestIdentity || getResolvedClientKey() !== clientKey;
      if (identityChanged) {
        resetConversation({ clearConsultations: true });
        return;
      }
      const consultationResponse: BusinessHermesConsultationChatResponse | null = 'consultationId' in response
        ? response as BusinessHermesConsultationChatResponse
        : null;
      if (consultationResponse?.consultation && isConsultationDetail(consultationResponse.consultation)) {
        const nextConsultation = consultationResponse.consultation;
        setActiveConsultation(nextConsultation);
        setMessages(messagesFromConsultation(nextConsultation));
        const confirmation = consultationResponse.confirmation;
        setConsultationSuggestion(confirmation ? {
          prompt: confirmation.prompt,
          options: confirmation.options,
          title: confirmation.title,
          relatedIdentifiers: confirmation.relatedIdentifiers ?? [],
          signageProposal: confirmation.signageProposal
        } : null);
        replaceConsultationInList(nextConsultation);
      } else {
        if (consultationResponse?.consultation) {
          replaceConsultationInList(consultationResponse.consultation);
          setActiveConsultation((current) => current && current.id === consultationResponse.consultation?.id
            ? { ...current, ...consultationResponse.consultation }
            : current);
        }
        const assistantContent = responseText(response);
        if (assistantContent) {
          const assistantMessage: HermesPanelMessage = {
            id: `hermes-assistant-${requestId}`,
            role: 'assistant',
            content: assistantContent,
            guide: consultationResponse?.guide,
            evidence: evidenceForMessage(response.evidence),
            evidenceVisible: 'evidenceVisible' in response ? response.evidenceVisible : undefined,
            evidenceVisibleIds: 'evidenceVisibleIds' in response ? response.evidenceVisibleIds : undefined,
            recordIds: 'recordIds' in response ? response.recordIds : undefined,
            recordView: 'recordView' in response ? response.recordView : undefined,
            createdAt: new Date().toISOString()
          };
          setMessages((current) => [...current, assistantMessage]);
          if (activeConsultation) {
            setActiveConsultation((current) => current ? {
              ...current,
              messages: [...current.messages, {
                id: assistantMessage.id,
                role: assistantMessage.role,
                content: assistantMessage.content,
                guide: assistantMessage.guide,
                evidence: assistantMessage.evidence ? [...assistantMessage.evidence] : [],
                evidenceVisible: assistantMessage.evidenceVisible,
                evidenceVisibleIds: assistantMessage.evidenceVisibleIds ? [...assistantMessage.evidenceVisibleIds] : undefined,
                recordIds: assistantMessage.recordIds ? [...assistantMessage.recordIds] : undefined,
                recordView: assistantMessage.recordView,
                createdAt: assistantMessage.createdAt ?? new Date().toISOString()
              }]
            } : current);
          }
        }
      }
      if (response.status === 'unavailable') {
        setError(response.evidence.length > 0
          ? '回答生成が利用できないため、根拠カードのみ表示しています。'
          : response.reasonCode === 'HERMES_NOT_CONFIGURED'
            ? 'Hermesの能力設定が未有効です。管理者の設定後に再試行してください。'
          : response.message ?? 'Hermesが回答を準備できませんでした。少し待って再試行してください。');
      }
    } catch (requestError) {
      if (controller.signal.aborted || requestId !== requestIdRef.current) return;
      const status = axios.isAxiosError(requestError) ? requestError.response?.status : undefined;
      if (status === 401 || status === 403) {
        setAuthRequired('この検索にはログインまたは端末キーの権限が必要です。');
      } else {
        setError(getApiErrorMessage(requestError, 'Hermesに接続できませんでした。通信状態を確認してください。'));
      }
    } finally {
      if (requestId === requestIdRef.current) {
        abortRef.current = null;
        setIsBusy(false);
        setIsConsultationDetailLoading(false);
        setSelectionNotice(null);
        setActivityStatus(null);
      }
    }
  }, [activeConsultation, clientKey, consultationMode, draft, ensureCurrentClientKey, identity, isBusy, knowledge, knowledgeMode, knowledgePoster, knowledgeDestination, messages, operationGuide, pageContext, replaceConsultationInList, resetConversation]);

  const handleScanSuccess = useCallback((value: string) => {
    closeScanner();
    // In knowledge mode a routing-slip barcode only tags the next post with its part number.
    if (knowledgeModeRef.current === 'knowledge') { knowledgePoster.setPartNumber(value.trim().slice(0, 64) || null); return; }
    void sendMessage('バーコードの照合結果を確認してください。', {
      scanValue: value,
      displayContent: 'バーコードを読み取りました。'
    });
  }, [closeScanner, knowledgePoster, sendMessage]);

  const respondToSuggestion = useCallback((answer: string) => {
    if (!activeConsultation || !consultationSuggestion || isBusy) return;
    const prompt = consultationSuggestion.prompt.trim();
    const displayContent = `「${answer}」が選択されました。`;
    void sendMessage(answer, { selection: { prompt, option: answer }, displayContent });
  }, [activeConsultation, consultationSuggestion, isBusy, sendMessage]);

  const closePanel = useCallback(() => {
    setOpen(false);
    closeScanner();
    iconRef.current?.focus();
  }, [closeScanner]);

  const openScanner = useCallback(() => {
    if (isBusy || consultationMode === 'loading' || isConsultationsLoading || isConsultationDetailLoading || isMessageHistoryLoading || isScanOpen) return;
    claimKeyboardWedgeScanOwner(HERMES_BARCODE_SCAN_OWNER);
    setIsScanOpen(true);
  }, [consultationMode, isBusy, isConsultationDetailLoading, isConsultationsLoading, isMessageHistoryLoading, isScanOpen]);

  useKeyboardWedgeScan({
    active: isScanOpen,
    owner: HERMES_BARCODE_SCAN_OWNER,
    onScan: handleScanSuccess,
    minChars: 4
  });

  const togglePanelSize = useCallback(() => {
    setIsPanelExpanded((current) => {
      try { localStorage.setItem(PANEL_EXPANDED_KEY, current ? '0' : '1'); } catch { /* size stays for this session */ }
      return !current;
    });
  }, []);

  const panelExpanded = isPanelExpanded || knowledgeWorkspace.expanded;
  const panelScale = panelExpanded ? 2 : 1;
  const panelWidth = panelExpanded
    ? Math.min(PANEL_STANDARD_WIDTH * panelScale, Math.max(1, viewport.width - VIEWPORT_GUTTER * 2))
    : Math.min(inquiry.active ? PANEL_INQUIRY_WIDTH : PANEL_STANDARD_WIDTH, Math.max(280, viewport.width - VIEWPORT_GUTTER * 2));
  const spaceAboveIcon = Math.max(180, position.top - VIEWPORT_GUTTER * 2);
  const spaceBelowIcon = Math.max(180, viewport.height - position.top - ICON_SIZE - VIEWPORT_GUTTER * 2);
  const opensAbove = position.top > viewport.height / 2 || spaceAboveIcon >= spaceBelowIcon;
  const panelHeight = panelExpanded
    ? Math.min(PANEL_STANDARD_HEIGHT * panelScale, Math.max(1, viewport.height - VIEWPORT_GUTTER * 2))
    : Math.min(
      PANEL_STANDARD_HEIGHT,
      Math.max(180, viewport.height - VIEWPORT_GUTTER * 2),
      opensAbove ? spaceAboveIcon : spaceBelowIcon
    );
  const panelLeft = Math.min(
    Math.max(VIEWPORT_GUTTER, position.left + ICON_SIZE / 2 - panelWidth / 2),
    Math.max(VIEWPORT_GUTTER, viewport.width - panelWidth - VIEWPORT_GUTTER)
  );
  const panelTop = panelExpanded
    ? (() => {
      const preferredPanelTop = opensAbove
        ? position.top - panelHeight - 12
        : position.top + ICON_SIZE + 12;
      return Math.min(
        Math.max(VIEWPORT_GUTTER, preferredPanelTop),
        Math.max(VIEWPORT_GUTTER, viewport.height - panelHeight - VIEWPORT_GUTTER)
      );
    })()
    : opensAbove
      ? Math.max(VIEWPORT_GUTTER, position.top - panelHeight - 12)
      : Math.min(position.top + ICON_SIZE + 12, Math.max(VIEWPORT_GUTTER, viewport.height - panelHeight - VIEWPORT_GUTTER));
  const panelStyle = {
    left: panelLeft,
    top: panelTop,
    width: panelWidth,
    height: panelHeight,
    maxHeight: panelHeight
  };
  const { unavailable } = useLocalLlmAvailability();
  const iconStyle = { left: position.left, top: position.top, '--hermes-voice-scale': 1 + holdVoice.level * 10 / (ICON_SIZE + 4) } as CSSProperties;
  const recordFeedback = async (messageId: string, verdict: 'helpful' | 'unhelpful') => {
    if (!activeConsultation || feedbackBusy) return;
    const consultationId = activeConsultation.id;
    const requestIdentity = identity;
    setFeedbackBusy(true);
    try {
      await recordBusinessHermesFeedback(consultationId, messageId, verdict);
      if (identityRef.current !== requestIdentity) return;
      setMessages((current) => current.map((m) => m.id === messageId ? { ...m, feedback: verdict } : m));
      setActiveConsultation((current) => current?.id === consultationId ? { ...current, messages: current.messages.map((m) => m.id === messageId ? { ...m, feedback: verdict } : m) } : current);
    } catch (error) {
      if (identityRef.current === requestIdentity) setError(getApiErrorMessage(error, '評価を保存できませんでした。もう一度お試しください。'));
    } finally { setFeedbackBusy(false); }
  };
  const showPageContextShortcuts = open && pageContext?.entity.kind === 'partNumber'
    && recordPilotScope.enabled && knowledgeMode !== 'knowledge';
  const showPageContextIndicator = pageContext?.entity.kind === 'partNumber'
    && (!recordPilotScope.loaded || recordPilotScope.enabled);
  const handlePageContextShortcut = (question: string) => {
    if (isBusy) return;
    handleKnowledgeModeChange('record-pilot');
    void sendMessage(question, { knowledgeMode: 'record-pilot' });
  };
  const panelProps: HermesChatPanelProps = {
    knowledgeMode,
    recordPilotAvailable: recordPilotScope.enabled,
    inquiryMode: inquiry.enabled ? { active: inquiry.active, unreadCount: inquiry.unreadCount, onSelect: () => { closeScanner(); operationGuide.clear(); inquiry.select(); } } : undefined,
    onKnowledgeModeChange: mode => { inquiry.leave(); handleKnowledgeModeChange(mode); },
    conversationContent: inquiry.content ?? (knowledgeWorkspace.isOpen ? <KnowledgeWorkspace workspace={knowledgeWorkspace} posterName={knowledgePoster.poster?.name ?? null} /> : undefined),
    conversationExtension: <>
      {showPageContextShortcuts && pageContext ? <HermesPageContextShortcuts partNumber={pageContext.entity.value} disabled={isBusy} onChoose={handlePageContextShortcut} /> : null}
      {knowledgeMode === 'search' && operationGuide.question ? <OperationGuidePrompt question={operationGuide.question} onChoose={operationGuide.choose} /> : knowledgeMode === 'knowledge' && knowledge.enabled ? <>
        <KnowledgePosterBar destinationChip={<KnowledgeDestinationChip destination={knowledgeDestination} />} actions={<KnowledgeWorkspaceChips workspace={knowledgeWorkspace} />} poster={knowledgePoster.poster} verifying={knowledgePoster.verifying} error={knowledgePoster.error}
          partNumber={knowledgePoster.partNumber} pending={knowledgePoster.pending} onClearPartNumber={() => knowledgePoster.setPartNumber(null)}
          onPendingDecided={(intakeId, title) => { knowledgePoster.removePending(intakeId); knowledge.markDecided(intakeId, title); }} />
        {knowledgePoster.poster ? <KnowledgeDestinationPicker key={knowledgePoster.poster.tagUid} destination={knowledgeDestination} partNumber={knowledgePoster.partNumber} onScan={openScanner} /> : null}
        <KnowledgeIntakePanel key={identity} items={knowledge.items} error={knowledge.error} busy={knowledge.busy}
          onChoose={(item, action) => void knowledge.choose(item, action)} onDelegate={text => void sendMessage(text, { skipKnowledge: true })}
          triage={{ tagFor: knowledge.tagFor, decided: knowledge.decided, later: knowledge.later, onDecided: knowledge.markDecided, onLater: knowledge.markLater }} />
      </> : null}
    </>,
    composerVisible: !inquiry.active && (knowledgeMode !== 'knowledge' || !knowledge.enabled || knowledgeDestination.ready),
    attachmentControl: knowledgeMode === 'knowledge' && knowledge.enabled && knowledgeDestination.ready ? <KnowledgeAttachments files={knowledge.files} onChange={knowledge.setFiles} disabled={isBusy || knowledge.busy} onSend={() => void sendMessage()} /> : null,
    mode: knowledgeMode === 'record-pilot' || consultationMode === 'legacy' ? 'legacy' : 'consultations',
    messages: [...messages, ...voiceMessages],
    onVoiceTranscript: onPanelTranscript,
    draft,
    isBusy: isBusy || (knowledgeMode === 'knowledge' && knowledge.busy),
    error,
    authRequired,
    consultations,
    activeConsultation,
    isConsultationsLoading,
    isConsultationDetailLoading,
    isMessageHistoryLoading,
    messageHistoryError,
    consultationError,
    feedbackBusy,
    onFeedback: (id, verdict) => void recordFeedback(id, verdict),
    onDraftChange: handleDraftChange,
    onSend: sendMessage,
    onRefine: knowledgeMode === 'record-pilot' ? (refine, label, planId) => void sendMessage(`${refine.axis === 'cause' ? label ?? refine.value : refine.value}で絞り込む`, { refine: { ...refine, planId } }) : undefined,
    onReset: () => { setVoiceMessages([]); operationGuide.clear(); knowledge.reset(); resetActiveConversation(); },
    onClose: closePanel,
    onStop: knowledgeMode === 'knowledge' && knowledge.busy ? undefined : stopRequest,
    isExpanded: panelExpanded,
    onToggleSize: togglePanelSize,
    onNewConsultation: () => { setVoiceMessages([]); operationGuide.clear(); knowledge.reset(); void createConsultation(); },
    onScan: () => void openScanner(),
    onSelectConsultation: (consultationId) => { setVoiceMessages([]); operationGuide.clear(); void selectConsultation(consultationId); },
    onLoadOlderMessages: () => void loadOlderMessages(),
    suggestion: consultationSuggestion,
    onAnswerSuggestion: respondToSuggestion,
    selectionNotice,
    activityStatus: knowledgeMode === 'knowledge' && knowledge.busy ? '入力を受け付けています…' : activityStatus
  };

  return (
    <div className="hermes-floating-root">
      <AiUnavailableBadge unavailable={unavailable} positioned ringColor="#0b1a12"><button
        ref={iconRef}
        type="button"
        className={`hermes-floating-trigger${inquiry.unreadCount > 0 ? ' hermes-floating-trigger--inquiry-unread' : ''}${isDocumentVisible ? '' : ' hermes-floating-trigger--paused'}`}
        style={iconStyle}
        data-voice-state={holdVoice.state ?? undefined}
        aria-label={holdVoice.state === 'recording' ? '聞き取り中' : holdVoice.state === 'processing' ? '文字にしています' : inquiry.unreadCount > 0 ? `お問い合わせ 未読 ${inquiry.unreadCount} 件` : "業務Hermesチャットを開く。ドラッグで移動できます"}
        aria-expanded={open}
        title={showPageContextIndicator ? 'この品番で検索できます' : '業務Hermesチャット（ドラッグで移動）'}
        onClick={handleButtonClick}
        onKeyDown={handleButtonKeyDown}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={() => { if (dragRef.current) handlePointerCancel(); }}
      >
        <span className="hermes-floating-trigger__surface" aria-hidden="true">
          <span className="hermes-floating-trigger__streams">
            {Array.from({ length: 8 }, (_, index) => (
              <span
                key={index}
                className="hermes-floating-trigger__stream"
                style={{ '--hermes-stream-index': index } as CSSProperties}
              >
                1<br />0<br />1
              </span>
            ))}
          </span>
        </span>
        <span className="hermes-floating-trigger__glyph" aria-hidden="true">{inquiry.unreadCount > 0 ? '✉' : 'H'}</span>
        {inquiry.unreadCount > 0 ? <span className="hermes-floating-trigger__inquiry-count" aria-hidden="true">{inquiry.unreadCount}</span> : null}
        {showPageContextIndicator && inquiry.unreadCount === 0 ? <span className="hermes-floating-trigger__context-dot" aria-hidden="true" /> : null}
      </button></AiUnavailableBadge>

      {open && operationGuide.guide ? <OperationGuideOverlay
        guide={operationGuide.guide} index={operationGuide.index} iconRef={iconRef}
        onBack={operationGuide.back} onNext={operationGuide.next} onChoose={operationGuide.choose}
        onEnd={() => { operationGuide.clear(); setOpen(false); iconRef.current?.focus(); }}
        onQuestion={() => { operationGuide.clear(); setOpen(true); iconRef.current?.focus(); }}
      /> : null}
      {open && !operationGuide.guide ? (
        <Suspense fallback={<div className="hermes-chat-panel" style={panelStyle} role="status">チャットを準備中…</div>}>
          <HermesChatPanel {...panelProps} style={panelStyle} />
        </Suspense>
      ) : null}
      <Dialog
        isOpen={isScanOpen}
        onClose={closeScanner}
        ariaLabel="バーコードをスキャン"
        size="sm"
        overlayZIndex={200}
        initialFocusRef={scanFocusRef}
      >
        <div className="space-y-4">
          <div ref={scanFocusRef} tabIndex={-1} role="status" aria-live="polite">
            バーコードリーダーで移動票または部品番号を読み取ってください。
          </div>
          <button
            type="button"
            className="rounded border border-slate-400 px-4 py-2 text-sm font-medium hover:bg-slate-100"
            onClick={closeScanner}
          >
            キャンセル
          </button>
        </div>
      </Dialog>
    </div>
  );
}

export default HermesFloatingChat;
