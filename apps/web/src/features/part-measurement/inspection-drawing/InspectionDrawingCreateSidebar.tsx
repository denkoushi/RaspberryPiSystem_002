import { inspectionDrawingOcrPointPatch } from './inspectionDrawingPointSettings';
import { InspectionDrawingPointSidebar } from './InspectionDrawingPointSidebar';
import { InspectionDrawingProposalPanel } from './InspectionDrawingProposalPanel';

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
        onApplyOcrPointPatch(
          selectedPoint.id,
          inspectionDrawingOcrPointPatch(selectedPoint, valueText, candidate, measurementLabelSettings)
        );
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
