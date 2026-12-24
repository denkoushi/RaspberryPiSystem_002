import { useEffect, useRef, useState } from 'react';

import { listKioskInspectionDrawingTemplates } from '../../../api/client';

import { buildProcessGroupsByVisualId, buildResourceCdsByVisualId } from './inspectionDrawingResourceCdHelpers';
import { readTabletStoredFirst } from './tabletInspectionDrawingData';

import type { PartMeasurementProcessGroup } from '../types';

export function useInspectionDrawingResourceCdsByVisualId(refreshToken: number, tablet = false) {
  const [maps, setMaps] = useState<{
    resourceCdsByVisualId: Record<string, string[]>;
    processGroupsByVisualId: Record<string, PartMeasurementProcessGroup[]>;
  }>({ resourceCdsByVisualId: {}, processGroupsByVisualId: {} });
  const requestSeqRef = useRef(0);

  useEffect(() => {
    const requestSeq = ++requestSeqRef.current;

    const load = () => listKioskInspectionDrawingTemplates({ includeInactive: false });
    const apply = (templates: Awaited<ReturnType<typeof load>>) => {
      if (requestSeqRef.current !== requestSeq) return;
      const next = {
        resourceCdsByVisualId: buildResourceCdsByVisualId(templates),
        processGroupsByVisualId: buildProcessGroupsByVisualId(templates)
      };
      // タブレットは保存分と返事の印が同じなら、描き直さない。
      setMaps((current) => tablet && JSON.stringify(current) === JSON.stringify(next) ? current : next);
    };
    void (tablet ? readTabletStoredFirst('visual-availability', load, apply) : load())
      .then(apply)
      .catch(() => {
        if (requestSeqRef.current !== requestSeq) return;
        setMaps({ resourceCdsByVisualId: {}, processGroupsByVisualId: {} });
      });
  }, [refreshToken, tablet]);

  return maps;
}
