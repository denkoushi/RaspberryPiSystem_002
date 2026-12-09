import { useCallback, useEffect, useRef, useState } from 'react';

import { listPartMeasurementVisualTemplates } from '../../../api/client';
import { getApiErrorMessage } from '../../../api/errors';

import {
  INSPECTION_DRAWING_VISUAL_LIBRARY_LIMIT,
  INSPECTION_DRAWING_VISUAL_LIBRARY_FETCH_LIMIT,
  INSPECTION_DRAWING_VISUAL_LIBRARY_SORT,
  INSPECTION_DRAWING_VISUAL_SEARCH_DEBOUNCE_MS
} from './inspectionDrawingVisualLibraryConstants';
import { loadTabletDrawingVisuals } from './tabletInspectionDrawingData';

import type { PartMeasurementVisualTemplateDto } from '../types';

type UseInspectionDrawingVisualLibraryOptions = {
  clientKey?: string;
  /** 親から再読込を促すトークン（登録成功後に increment） */
  refreshToken?: number;
  /** false のとき一覧 API を呼ばない（開発プレビュー等） */
  enabled?: boolean;
  /** 上部数字テンキーの debounce 済み検索値 */
  digitQuery?: string;
  tablet?: boolean;
};

export function useInspectionDrawingVisualLibrary(options: UseInspectionDrawingVisualLibraryOptions) {
  const { clientKey, refreshToken = 0, enabled = true, digitQuery = '', tablet = false } = options;
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [visuals, setVisuals] = useState<PartMeasurementVisualTemplateDto[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const searchRequestSeqRef = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchQuery.trim());
    }, INSPECTION_DRAWING_VISUAL_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  const reload = useCallback(async () => {
    if (!enabled) return;
    const requestSeq = ++searchRequestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const list = await (tablet ? loadTabletDrawingVisuals : listPartMeasurementVisualTemplates)(
        {
          q: debouncedQuery || undefined,
          digitQuery: digitQuery || undefined,
          limit: INSPECTION_DRAWING_VISUAL_LIBRARY_FETCH_LIMIT,
          sort: INSPECTION_DRAWING_VISUAL_LIBRARY_SORT
        },
        clientKey
      );
      if (searchRequestSeqRef.current !== requestSeq) return;
      setVisuals(list.slice(0, INSPECTION_DRAWING_VISUAL_LIBRARY_LIMIT));
      setHasMore(list.length > INSPECTION_DRAWING_VISUAL_LIBRARY_LIMIT);
    } catch (e: unknown) {
      if (searchRequestSeqRef.current !== requestSeq) return;
      setError(getApiErrorMessage(e, '図面ライブラリの取得に失敗しました。', { responseMessageOnly: true }));
      setVisuals([]);
      setHasMore(false);
    } finally {
      if (searchRequestSeqRef.current === requestSeq) {
        setLoading(false);
      }
    }
  }, [clientKey, debouncedQuery, digitQuery, enabled, tablet]);

  useEffect(() => {
    if (!enabled) return;
    void reload();
  }, [enabled, reload, refreshToken]);

  return {
    searchQuery,
    setSearchQuery,
    debouncedQuery,
    visuals,
    hasMore,
    loading,
    error,
    reload
  };
}
