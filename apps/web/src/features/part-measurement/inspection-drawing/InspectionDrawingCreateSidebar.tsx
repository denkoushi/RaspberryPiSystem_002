import { resolveInspectionDrawingCandidateTolerance } from './inspectionDrawingCandidateTolerance';
import { InspectionDrawingPointSidebar } from './InspectionDrawingPointSidebar';
import { InspectionDrawingProposalPanel } from './InspectionDrawingProposalPanel';
import { buildGeometricTolerancePointPatch, pointUsesGeometricTolerance } from './markerNumbering';

import type { InspectionDrawingPoint } from './types';
import type { InspectionDrawingPlacementProposals } from './useInspectionDrawingPlacementProposals';
import type { ComponentProps } from 'react';

type Props = Omit<ComponentProps<typeof InspectionDrawingPointSidebar>, 'onApplyOcrCandidate'> & {
  placement: InspectionDrawingPlacementProposals;
  busy: boolean;
  onApplyOcrPointPatch: (pointId: string, patch: Partial<InspectionDrawingPoint>) => void;
};

export function InspectionDrawingCreateSidebar({ placement, busy, onApplyOcrPointPatch, ...props }: Props) {
  const { selectedPoint, measurementLabelSettings } = props;
  const sidebar = (
    <InspectionDrawingPointSidebar
      {...props}
      onApplyOcrCandidate={(valueText, candidate) => {
        if (!selectedPoint) return;
        if (pointUsesGeometricTolerance(selectedPoint, { measurementLabelSettings })) {
          onApplyOcrPointPatch(selectedPoint.id, buildGeometricTolerancePointPatch(valueText));
          return;
        }
        if (selectedPoint.legacyAbsoluteBounds) {
          onApplyOcrPointPatch(selectedPoint.id, { nominalRaw: valueText });
          return;
        }
        const patch: Partial<InspectionDrawingPoint> = { nominalRaw: valueText };
        // 公差欄が両方空のときだけ案を入れる。深さの下限公差 0 は基準値と同じ下限を表す。
        const toleranceEmpty =
          selectedPoint.upperToleranceRaw.trim() === '' && selectedPoint.lowerToleranceRaw.trim() === '';
        if (toleranceEmpty) {
          const tolerance = resolveInspectionDrawingCandidateTolerance(candidate, Number(valueText), selectedPoint.name);
          if (tolerance.upperTolerance !== null) patch.upperToleranceRaw = tolerance.upperTolerance;
          if (tolerance.lowerTolerance !== null) patch.lowerToleranceRaw = tolerance.lowerTolerance;
        }
        onApplyOcrPointPatch(selectedPoint.id, patch);
      }}
    />
  );
  if (props.contentReadOnly || props.mode === 'guidedTrial' || props.mode === 'test') return sidebar;
  return (
    <InspectionDrawingProposalPanel placement={placement} confirmedCount={props.points.length} disabled={busy}>
      {sidebar}
    </InspectionDrawingProposalPanel>
  );
}
