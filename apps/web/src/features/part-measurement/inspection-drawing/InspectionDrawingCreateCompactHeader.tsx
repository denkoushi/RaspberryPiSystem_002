import { InspectionDrawingCreateMetaChipList } from './InspectionDrawingCreateMetaChipList';
import { InspectionDrawingCreateVersionBadge } from './InspectionDrawingCreateVersionBadge';
import {
  inspectionDrawingCreateFlatBandClassName
} from './inspectionDrawingKioskUi';

import type { InspectionDrawingCreateMetadataRowProps } from './InspectionDrawingCreateMetadataRow';
import type { ReactNode } from 'react';

type Props = {
  metadata: InspectionDrawingCreateMetadataRowProps;
  drawingSourceControl: ReactNode;
  centerSlot?: ReactNode;
  toolbar: ReactNode;
};

export function InspectionDrawingCreateCompactHeader({
  metadata,
  drawingSourceControl,
  centerSlot,
  toolbar
}: Props) {
  const showVersionBadge = metadata.templateVersion != null && metadata.templateIsActive != null;

  return (
    <div
      data-testid="inspection-drawing-create-header-band"
      className={inspectionDrawingCreateFlatBandClassName}
    >
      <div
        data-testid="inspection-drawing-create-header-first-row"
        className="flex min-h-11 flex-wrap items-center gap-x-[18px] gap-y-1"
      >
        <InspectionDrawingCreateMetaChipList {...metadata} />
        {drawingSourceControl}
        {showVersionBadge ? (
          <InspectionDrawingCreateVersionBadge
            version={metadata.templateVersion!}
            isActive={metadata.templateIsActive!}
          />
        ) : null}
        {centerSlot ? (
          <div data-testid="inspection-drawing-create-zoom-slot" className="ml-auto shrink-0">
            {centerSlot}
          </div>
        ) : null}
      </div>
      <div data-testid="inspection-drawing-create-toolbar-slot">
        {toolbar}
      </div>
    </div>
  );
}
