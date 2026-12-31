import { useCallback, useEffect, useRef, useState } from 'react';

import {
  getPartMeasurementVisualTemplateOcrStatus,
  listPartMeasurementDrawingOcrCandidates
} from '../../../api/client';

import { drawingCandidateInput, type DrawingOcrCandidateState } from './drawingOcrCandidateState';

import type { PartMeasurementDrawingOcrStatusDto } from '../types';
import type { InspectionDrawingPoint } from './types';

export function useInspectionDrawingEditorOcr(
  clientKey: string | undefined,
  visualTemplateIdForOcr: string | null
) {
  const [ocrCandidatesByPointId, setOcrCandidatesByPointId] = useState<Record<string, DrawingOcrCandidateState>>({});
  const [visualOcrStatus, setVisualOcrStatus] = useState<PartMeasurementDrawingOcrStatusDto | null>(null);
  const [visualOcrLoading, setVisualOcrLoading] = useState(false);
  const [visualOcrError, setVisualOcrError] = useState<string | null>(null);
  const ocrCandidateRequestSeqRef = useRef(0);

  const visualOcrPending =
    visualOcrLoading || visualOcrStatus?.status === 'pending' || visualOcrStatus?.status === 'processing';
  // 寸法マップがあれば候補はそこから出るので、OCR の準備状況は案内しない。
  const visualDimensionMapReady = visualOcrStatus?.dimensionMap?.status === 'completed';
  const visualOcrNotice =
    !visualTemplateIdForOcr || visualDimensionMapReady
      ? null
      : visualOcrPending
        ? 'OCR準備中'
        : visualOcrStatus?.status === 'failed'
          ? 'OCR準備失敗（手入力は可能です）'
          : visualOcrError
            ? visualOcrError
            : null;

  useEffect(() => {
    setOcrCandidatesByPointId({});
    setVisualOcrStatus(null);
    setVisualOcrError(null);
    if (!visualTemplateIdForOcr) {
      setVisualOcrLoading(false);
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof window.setTimeout> | null = null;
    const load = async () => {
      setVisualOcrLoading(true);
      try {
        const status = await getPartMeasurementVisualTemplateOcrStatus(visualTemplateIdForOcr, clientKey);
        if (cancelled) return;
        setVisualOcrStatus(status);
        setVisualOcrError(null);
        if (status.status === 'pending' || status.status === 'processing') {
          timer = window.setTimeout(load, 5000);
        }
      } catch {
        if (cancelled) return;
        setVisualOcrError('OCR準備状態を確認できません');
      } finally {
        if (!cancelled) setVisualOcrLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [clientKey, visualTemplateIdForOcr]);

  const invalidateOcrCandidatesForPoint = useCallback((pointId: string) => {
    setOcrCandidatesByPointId((prev) => {
      if (!(pointId in prev)) return prev;
      const next = { ...prev };
      delete next[pointId];
      return next;
    });
  }, []);

  // 候補は、夜間に作った寸法マップがあればそこから、無ければ OCR から出す（判断は API 側）。
  const candidateSourceReady =
    visualOcrStatus?.status === 'completed' || visualOcrStatus?.dimensionMap?.status === 'completed';

  // 今の図面の寸法データが端末にあれば、候補は描画中に計算するので問い合わせない。
  const dimensionMap = visualOcrStatus?.dimensionMap;
  const localDimensionMap =
    visualOcrStatus?.visualTemplateId === visualTemplateIdForOcr && dimensionMap?.image && dimensionMap.dimensions?.length
      ? { image: dimensionMap.image, dimensions: dimensionMap.dimensions }
      : null;
  const hasLocalDimensionMap = localDimensionMap !== null;

  const requestOcrCandidatesForPoint = useCallback(
    (point: InspectionDrawingPoint) => {
      const visualId = visualTemplateIdForOcr;
      if (!visualId) return;
      if (!candidateSourceReady || hasLocalDimensionMap) return;
      const requestId = ++ocrCandidateRequestSeqRef.current;
      setOcrCandidatesByPointId((prev) => ({
        ...prev,
        [point.id]: {
          requestId,
          loading: true,
          status: null,
          candidates: [],
          error: null
        }
      }));
      void (async () => {
        try {
          const result = await listPartMeasurementDrawingOcrCandidates(
            visualId,
            { ...drawingCandidateInput(point), markerNo: point.markerNo },
            clientKey
          );
          setOcrCandidatesByPointId((prev) => {
            const current = prev[point.id];
            if (!current || current.requestId !== requestId) return prev;
            return {
              ...prev,
              [point.id]: {
                requestId,
                loading: false,
                status: result.status,
                candidates: result.candidates,
                error: null
              }
            };
          });
        } catch {
          setOcrCandidatesByPointId((prev) => {
            const current = prev[point.id];
            if (!current || current.requestId !== requestId) return prev;
            return {
              ...prev,
              [point.id]: {
                ...current,
                loading: false,
                status: null,
                candidates: [],
                error: 'OCR候補なし'
              }
            };
          });
        }
      })();
    },
    [candidateSourceReady, clientKey, hasLocalDimensionMap, visualTemplateIdForOcr]
  );

  return {
    ocrCandidatesByPointId,
    setOcrCandidatesByPointId,
    visualOcrNotice,
    candidateSourceReady,
    localImage: localDimensionMap?.image,
    localDimensions: localDimensionMap?.dimensions,
    invalidateOcrCandidatesForPoint,
    requestOcrCandidatesForPoint
  };
}
