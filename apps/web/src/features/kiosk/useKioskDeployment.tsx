import { useEffect, useRef, useState } from 'react';

import { acknowledgeDeployStatus, type DeployStatus } from '../../api/domains/system';
import { KioskDeployPreNotice } from '../../components/kiosk/KioskDeployPreNotice';
import { readProductionBuildConfig } from '../../config/productionBuildConfig';
import { isMobileAppShellPath, isOfflineMobileAppShell, isOfflinePlanningBoardAppShell, isPlanningBoardPath } from '../mobile-app-shell/registerMobileAppShell';

import { resolveKioskReadyChallenge } from './kioskReleaseIdentity';
import { advanceKioskWebActivation, kioskWebNavigation } from './kioskWebActivation';
import { isKioskLocalOperationTerminal } from './offlineShell/registerKioskOfflineShell';
import { useKioskSeamlessWebUpdate } from './useKioskSeamlessWebUpdate';

export function useKioskDeployment(
  pathname: string,
  { data: deployStatus, isError: deployStatusError }: { data?: DeployStatus; isError: boolean },
  { proveReady, preload = true }: { proveReady?: (signal: AbortSignal) => Promise<boolean>; preload?: boolean }
) {
  const deployRunId = deployStatus?.runId;
  const deployIsMaintenance = deployStatus?.isMaintenance === true;
  const deployPhase = deployStatus?.phase;
  const deployDesiredReleaseSha = deployStatus?.desiredReleaseSha;
  const deployVerificationId = deployStatus?.verificationId;
  useKioskSeamlessWebUpdate(pathname, deployStatus === undefined || deployIsMaintenance, preload);
  const acknowledgedRunIdRef = useRef<Record<'notice' | 'maintenance', string | null>>({
    notice: null,
    maintenance: null
  });
  const acknowledgedReadyRef = useRef<string | null>(null);
  const [noticeScheduledAt, setNoticeScheduledAt] = useState<{ runId: string; scheduledAt: string } | null>(null);

  useEffect(() => {
    const runId = deployStatus?.isMaintenance ? deployStatus.runId : undefined;
    if (!runId || acknowledgedRunIdRef.current.maintenance === runId) return;
    acknowledgedRunIdRef.current.maintenance = runId;
    void acknowledgeDeployStatus(runId, 'maintenance').catch(() => {
      acknowledgedRunIdRef.current.maintenance = null;
    });
  }, [deployStatus?.isMaintenance, deployStatus?.runId]);

  useEffect(() => {
    const runId = deployStatus?.preNotice ? deployStatus.runId : undefined;
    if (!runId || acknowledgedRunIdRef.current.notice === runId) return;
    acknowledgedRunIdRef.current.notice = runId;
    void acknowledgeDeployStatus(runId, 'notice')
      .then((acknowledgement) => {
        if (acknowledgement.scheduledAt) {
          setNoticeScheduledAt({ runId, scheduledAt: acknowledgement.scheduledAt });
        }
      })
      .catch(() => {
        acknowledgedRunIdRef.current.notice = null;
      });
  }, [deployStatus?.preNotice, deployStatus?.runId]);

  useEffect(() => {
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const advance = () => {
      if (cancelled) return;
      let storage: Storage;
      try {
        storage = window.sessionStorage;
      } catch {
        // A stale bundle without bounded retry storage must not navigate or
        // manufacture evidence. The exact-SHA ready check remains separate.
        return;
      }
      const decision = advanceKioskWebActivation({
        status: {
          isMaintenance: deployIsMaintenance,
          phase: deployPhase,
          desiredReleaseSha: deployDesiredReleaseSha,
          verificationId: deployVerificationId
        },
        runId: deployRunId,
        compiledReleaseSha: readProductionBuildConfig().releaseSha,
        currentHref: window.location.href,
        storage
      });
      if (decision.kind === 'reload') {
        kioskWebNavigation.replace(decision.href);
      } else if (decision.kind === 'wait') {
        retryTimer = setTimeout(advance, decision.retryAfterMs);
      }
    };
    advance();
    return () => {
      cancelled = true;
      if (retryTimer !== undefined) clearTimeout(retryTimer);
    };
  }, [
    deployDesiredReleaseSha,
    deployIsMaintenance,
    deployPhase,
    deployRunId,
    deployVerificationId
  ]);

  useEffect(() => {
    const challenge = resolveKioskReadyChallenge({
      isMaintenance: deployIsMaintenance,
      phase: deployPhase,
      desiredReleaseSha: deployDesiredReleaseSha,
      verificationId: deployVerificationId
    });
    const runId = deployRunId;
    if (!runId || !challenge) {
      acknowledgedReadyRef.current = null;
      return;
    }
    const { releaseSha, verificationId } = challenge;
    const acknowledgementKey = `${runId}:${verificationId}:${releaseSha}`;
    if (acknowledgedReadyRef.current === acknowledgementKey) return;
    let cancelled = false;
    const abortController = new AbortController();
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retryAttempt = 0;
    const acknowledge = async () => {
      if (cancelled) return;
      const ready = !proveReady || await proveReady(abortController.signal);
      if (cancelled || !ready) {
        if (!cancelled) retryTimer = setTimeout(() => void acknowledge(), 1000);
        return;
      }
      acknowledgedReadyRef.current = acknowledgementKey;
      void acknowledgeDeployStatus(runId, 'ready', releaseSha, verificationId)
        .catch(() => {
          if (cancelled || acknowledgedReadyRef.current !== acknowledgementKey) return;
          acknowledgedReadyRef.current = null;
          const delay = Math.min(1000 * (2 ** retryAttempt), 10_000);
          retryAttempt += 1;
          retryTimer = setTimeout(() => void acknowledge(), delay);
        });
    };
    void acknowledge();
    return () => {
      cancelled = true;
      abortController.abort();
      if (retryTimer !== undefined) clearTimeout(retryTimer);
    };
  }, [
    deployDesiredReleaseSha,
    deployIsMaintenance,
    deployPhase,
    deployRunId,
    deployVerificationId,
    proveReady
  ]);

  // A fresh document has no query cache yet. Mounting the routed page before
  // the first deploy-status response can let a synchronous browser dialog in
  // that page (for example window.prompt) block the event loop before this
  // layout can observe a verifying release and acknowledge it. Keep the
  // application route fail-closed until the deployment authority is known.
  // Only mobile routes and the enabled planning board can start without status.
  const mobileShellWithoutStatus = isOfflineMobileAppShell(pathname) ||
    (isMobileAppShellPath(pathname) && deployStatusError);
  const boardShellWithoutStatus = isPlanningBoardPath(pathname) && isKioskLocalOperationTerminal() &&
    (isOfflinePlanningBoardAppShell(pathname) || deployStatusError);
  const showMaintenance = deployIsMaintenance || (deployStatus === undefined && !mobileShellWithoutStatus && !boardShellWithoutStatus);

  const preNoticeRunId = deployStatus?.preNotice ? deployStatus.runId : undefined;
  const locallyAcknowledgedScheduledAt = noticeScheduledAt && noticeScheduledAt.runId === preNoticeRunId
    ? noticeScheduledAt.scheduledAt
    : undefined;
  const preNoticeScheduledAt = deployStatus?.preNotice?.scheduledAt
    ?? locallyAcknowledgedScheduledAt;

  return {
    showMaintenance,
    preNotice: deployStatus?.preNotice
      ? <KioskDeployPreNotice runId={preNoticeRunId} scheduledAt={preNoticeScheduledAt} />
      : null
  };
}
