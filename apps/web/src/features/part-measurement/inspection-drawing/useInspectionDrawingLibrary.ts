import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { getResolvedClientKey, retirePartMeasurementTemplate } from '../../../api/client';
import { getApiErrorMessage } from '../../../api/errors';
import { useKioskProductionScheduleResources } from '../../../api/hooks';

import { inspectionDrawingLineageGroupKey } from './inspectionDrawingLineageGroupKey';
import {
  INSPECTION_DRAWING_VISUAL_LIBRARY_LIMIT,
  INSPECTION_DRAWING_VISUAL_SEARCH_DEBOUNCE_MS
} from './inspectionDrawingVisualLibraryConstants';
import { listInspectionDrawingLineageVersions, selectInspectionDrawingHistory } from './listInspectionDrawingLineageVersions';
import { useInspectionDrawingResourceCdsByVisualId } from './useInspectionDrawingResourceCdsByVisualId';
import { useInspectionDrawingTemplateLibrary } from './useInspectionDrawingTemplateLibrary';

import type { TemplateLibraryInitialFilters } from './useInspectionDrawingTemplateLibrary';
import type { KioskInspectionDrawingTemplateSummaryDto } from '../types';

/** 一覧行は有効版を代表表示。無効版のみの系譜は最新版を表示 */
function pickLineageCardRepresentative(
  group: KioskInspectionDrawingTemplateSummaryDto[]
): KioskInspectionDrawingTemplateSummaryDto | undefined {
  if (group.length === 0) return undefined;
  const active = group.find((row) => row.isActive);
  return active ?? group[0];
}

function compareLineageRows(a: KioskInspectionDrawingTemplateSummaryDto, b: KioskInspectionDrawingTemplateSummaryDto) {
  if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
  return b.version - a.version || a.resourceCd.localeCompare(b.resourceCd, 'ja');
}

export function useInspectionDrawingLibrary({
  digitQuery = '',
  visualLibraryRefreshToken = 0,
  tablet = false,
  initialFilters
}: {
  digitQuery?: string;
  visualLibraryRefreshToken?: number;
  tablet?: boolean;
  initialFilters?: TemplateLibraryInitialFilters;
} = {}) {
  const resourcesQuery = useKioskProductionScheduleResources();
  const [templateMessage, setTemplateMessage] = useState<string | null>(null);
  const [historyGroupKey, setHistoryGroupKey] = useState<string | null>(null);
  const [resourceCdsMapRefreshToken, setResourceCdsMapRefreshToken] = useState(0);
  const [debouncedDigitQuery, setDebouncedDigitQuery] = useState(digitQuery);
  const [retireBusy, setRetireBusy] = useState(false);
  const retireBusyRef = useRef(false);
  const [showInactiveTemplates, setShowInactiveTemplates] = useState(false);
  const templateLibrary = useInspectionDrawingTemplateLibrary({
    digitQuery: debouncedDigitQuery,
    showInactiveTemplates,
    tablet,
    initialFilters
  });
  const { resourceCdsByVisualId, processGroupsByVisualId } = useInspectionDrawingResourceCdsByVisualId(
    visualLibraryRefreshToken + resourceCdsMapRefreshToken, tablet
  );
  const { filters, reload, templates } = templateLibrary;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedDigitQuery(digitQuery);
    }, INSPECTION_DRAWING_VISUAL_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [digitQuery]);

  const resourceNameMap = useMemo(
    () => resourcesQuery.data?.resourceNameMap ?? {},
    [resourcesQuery.data?.resourceNameMap]
  );
  const resourceOptions = useMemo(() => {
    const unique = new Set(resourcesQuery.data?.resources ?? []);
    for (const template of templates) {
      unique.add(template.resourceCd);
      for (const cd of template.siblingGroup?.activeResourceCds ?? []) {
        unique.add(cd);
      }
    }
    return [...unique].sort((a, b) => a.localeCompare(b, 'ja'));
  }, [resourcesQuery.data?.resources, templates]);

  const groupedTemplates = useMemo(() => {
    const map = new Map<string, KioskInspectionDrawingTemplateSummaryDto[]>();
    for (const template of templates) {
      const key = inspectionDrawingLineageGroupKey(template);
      const list = map.get(key) ?? [];
      list.push(template);
      list.sort(compareLineageRows);
      map.set(key, list);
    }
    return map;
  }, [templates]);
  const allVisibleTemplateRows = useMemo(
    () =>
      [...groupedTemplates.values()]
        .map((group) => pickLineageCardRepresentative(group))
        .filter(
          (row): row is KioskInspectionDrawingTemplateSummaryDto =>
            row != null && (showInactiveTemplates || row.isActive)
        ),
    [groupedTemplates, showInactiveTemplates]
  );
  const templateDigitSearchHasMore =
    debouncedDigitQuery.length > 0 && allVisibleTemplateRows.length > INSPECTION_DRAWING_VISUAL_LIBRARY_LIMIT;
  const visibleTemplateRows = useMemo(
    () =>
      debouncedDigitQuery.length > 0
        ? allVisibleTemplateRows.slice(0, INSPECTION_DRAWING_VISUAL_LIBRARY_LIMIT)
        : allVisibleTemplateRows,
    [allVisibleTemplateRows, debouncedDigitQuery]
  );
  // 「履歴」を押したら、一覧が読んでいない古い版も含めて系列の全部の版を出す。届くまでは一覧にある版を出す。
  const groupedTemplatesRef = useRef(groupedTemplates);
  groupedTemplatesRef.current = groupedTemplates;
  const [fetchedHistory, setFetchedHistory] = useState<{
    key: string;
    rows: KioskInspectionDrawingTemplateSummaryDto[];
  } | null>(null);
  useEffect(() => {
    if (!historyGroupKey) return undefined;
    const current = groupedTemplatesRef.current.get(historyGroupKey)?.[0];
    if (!current) return undefined;
    let cancelled = false;
    setFetchedHistory(null);
    setTemplateMessage(null);
    void listInspectionDrawingLineageVersions(current, getResolvedClientKey())
      .then((rows) => {
        if (!cancelled && rows.length > 0) setFetchedHistory({ key: historyGroupKey, rows: rows.sort(compareLineageRows) });
      })
      .catch((error: unknown) => {
        if (!cancelled) setTemplateMessage(getApiErrorMessage(error, '履歴の取得に失敗しました。', { responseOnly: true }));
      });
    return () => {
      cancelled = true;
    };
  }, [historyGroupKey]);
  // 開いた後に届いた版は、一覧より新しい。同じ版が両方にあっても、届いた方だけを使う。
  const representative = historyGroupKey && groupedTemplates.get(historyGroupKey)?.[0];
  const listedHistory = representative ? selectInspectionDrawingHistory(templates, representative).sort(compareLineageRows) : [];
  const activeHistoryTemplates = fetchedHistory?.key === historyGroupKey ? fetchedHistory.rows : listedHistory;
  const activeHistoryTitle =
    activeHistoryTemplates[0]?.siblingGroup?.displayName ??
    activeHistoryTemplates[0]?.name ??
    '履歴';

  const reloadTemplatesAndVisualAvailability = useCallback(() => {
    reload();
    setResourceCdsMapRefreshToken((token) => token + 1);
  }, [reload]);

  const handleRetireTemplate = useCallback(
    async (template: KioskInspectionDrawingTemplateSummaryDto) => {
      if (retireBusyRef.current) return;
      if (
        !window.confirm(
          `品番「${template.fhincd}」資源「${template.resourceCd}」の有効版（v${template.version}）を無効化します。この資源の有効版のみ対象です。よろしいですか。`
        )
      ) {
        return;
      }
      retireBusyRef.current = true;
      setRetireBusy(true);
      setTemplateMessage(null);
      try {
        await retirePartMeasurementTemplate(template.id);
        setTemplateMessage(`テンプレートを無効化しました: ${template.fhincd} / ${template.resourceCd}`);
        reloadTemplatesAndVisualAvailability();
      } catch (error: unknown) {
        setTemplateMessage(getApiErrorMessage(error, 'テンプレートの無効化に失敗しました。', {
          responseMessageOnly: true
        }));
      } finally {
        retireBusyRef.current = false;
        setRetireBusy(false);
      }
    },
    [reloadTemplatesAndVisualAvailability]
  );

  return {
    templateLibrary,
    filters,
    debouncedDigitQuery,
    templateMessage,
    setTemplateMessage,
    historyGroupKey,
    setHistoryGroupKey,
    retireBusy,
    showInactiveTemplates,
    setShowInactiveTemplates,
    resourceCdsByVisualId,
    processGroupsByVisualId,
    resourceNameMap,
    resourceOptions,
    visibleTemplateRows,
    templateDigitSearchHasMore,
    activeHistoryTemplates,
    activeHistoryTitle,
    reloadTemplatesAndVisualAvailability,
    handleRetireTemplate
  };
}
