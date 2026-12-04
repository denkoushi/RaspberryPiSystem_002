import { useId } from 'react';

import { Button } from '../../../components/ui/Button';
import { Input } from '../../../components/ui/Input';

import { InspectionDrawingCreateMetaChip } from './InspectionDrawingCreateMetaChip';
import { InspectionDrawingFhincdSuggestInput } from './InspectionDrawingFhincdSuggestInput';
import {
  inspectionDrawingCreateFlatMetaRowClassName,
  inspectionDrawingCreateMetaChipInputClassName,
  inspectionDrawingCreateMetaChipReadonlyValueClassName,
  inspectionDrawingCreateMetaChipWideInputClassName,
  inspectionDrawingCreateMetaChipSelectClassName,
  inspectionDrawingKioskToggleInactiveClass
} from './inspectionDrawingKioskUi';
import { inspectionDrawingSopTargetProps } from './inspectionDrawingSopAnnotations';

import type { InspectionDrawingCreateMetadataRowProps } from './InspectionDrawingCreateMetadataRow';
import type { PartMeasurementProcessGroup, SelfInspectionMode } from '../types';

/** 作成/改版ヘッダー — meta-chip 列（dl のみ・CompactHeader / MetadataRow から利用） */
export function InspectionDrawingCreateMetaChipList({
  lineageLocked,
  fhincd,
  onFhincdChange,
  fkojun,
  onFkojunChange,
  processGroup,
  onProcessGroupChange,
  templateProcessGroup,
  onLineageLockedProcessGroupChange,
  processGroupChangeDisabled,
  templateName,
  onTemplateNameChange,
  selfInspectionMode,
  onSelfInspectionModeChange,
  selfInspectionFixedCount,
  onSelfInspectionFixedCountChange,
  contentReadOnly
}: Omit<
  InspectionDrawingCreateMetadataRowProps,
  'onDrawingFileChange' | 'templateVersion' | 'templateIsActive'
>) {
  const baseId = useId();
  const fhincdFieldId = `${baseId}-fhincd`;
  const fkojunFieldId = `${baseId}-fkojun`;
  const templateNameFieldId = `${baseId}-template-name`;
  const selfInspectionModeFieldId = `${baseId}-self-inspection-mode`;
  const selfInspectionFixedCountFieldId = `${baseId}-self-inspection-fixed-count`;
  const processGroupFieldId = `${baseId}-process-group`;
  const lockedProcessGroup = templateProcessGroup ?? processGroup;

  return (
    <dl
      {...inspectionDrawingSopTargetProps('template-metadata')}
      data-testid="inspection-drawing-create-meta-row"
      className={inspectionDrawingCreateFlatMetaRowClassName}
    >
      {lineageLocked ? (
        <>
          <InspectionDrawingCreateMetaChip term="品番">
            <span className={inspectionDrawingCreateMetaChipReadonlyValueClassName}>{fhincd}</span>
          </InspectionDrawingCreateMetaChip>
          <InspectionDrawingCreateMetaChip term="工順">
            <span className={inspectionDrawingCreateMetaChipReadonlyValueClassName}>{fkojun || '—'}</span>
          </InspectionDrawingCreateMetaChip>
          <InspectionDrawingCreateMetaChip term="工程" controlId={processGroupFieldId}>
            <select
              id={processGroupFieldId}
              className={inspectionDrawingCreateMetaChipSelectClassName}
              value={lockedProcessGroup}
              disabled={contentReadOnly || processGroupChangeDisabled || !onLineageLockedProcessGroupChange}
              onChange={(e) => {
                const next = e.target.value as PartMeasurementProcessGroup;
                if (next !== lockedProcessGroup) {
                  onLineageLockedProcessGroupChange?.(next);
                }
              }}
            >
              <option value="cutting">切削</option>
              <option value="grinding">研削</option>
            </select>
          </InspectionDrawingCreateMetaChip>
        </>
      ) : (
        <>
          <InspectionDrawingCreateMetaChip term="品番" controlId={fhincdFieldId}>
            <InspectionDrawingFhincdSuggestInput
              id={fhincdFieldId}
              value={fhincd}
              onChange={onFhincdChange}
              disabled={contentReadOnly}
            />
          </InspectionDrawingCreateMetaChip>
          <InspectionDrawingCreateMetaChip term="工順" controlId={fkojunFieldId}>
            <Input
              id={fkojunFieldId}
              value={fkojun}
              onChange={(e) => onFkojunChange(e.target.value)}
              className={`!w-20 ${inspectionDrawingCreateMetaChipInputClassName}`}
              disabled={contentReadOnly}
            />
          </InspectionDrawingCreateMetaChip>
          <InspectionDrawingCreateMetaChip term="工程">
            <div className="flex gap-1.5">
              {(['cutting', 'grinding'] as const).map((group) => (
                <Button
                  key={group}
                  type="button"
                  variant="secondary"
                  aria-pressed={processGroup === group}
                  disabled={contentReadOnly || !onProcessGroupChange}
                  className={`min-h-10 px-3 text-[0.95rem] ${inspectionDrawingKioskToggleInactiveClass(processGroup === group)}`}
                  onClick={() => onProcessGroupChange?.(group)}
                >
                  {group === 'cutting' ? '切削' : '研削'}
                </Button>
              ))}
            </div>
          </InspectionDrawingCreateMetaChip>
        </>
      )}
      <InspectionDrawingCreateMetaChip term="テンプレ" controlId={templateNameFieldId}>
        <Input
          id={templateNameFieldId}
          value={templateName}
          onChange={(e) => onTemplateNameChange(e.target.value)}
          className={inspectionDrawingCreateMetaChipWideInputClassName}
          disabled={contentReadOnly}
        />
      </InspectionDrawingCreateMetaChip>
      <InspectionDrawingCreateMetaChip
        term="検査数"
        controlId={selfInspectionModeFieldId}
        annotationProps={inspectionDrawingSopTargetProps('self-inspection-setting')}
      >
        <select
          id={selfInspectionModeFieldId}
          className={inspectionDrawingCreateMetaChipSelectClassName}
          value={selfInspectionMode}
          disabled={contentReadOnly}
          onChange={(e) => onSelfInspectionModeChange(e.target.value as SelfInspectionMode)}
        >
          <option value="full">全数</option>
          <option value="single">抜き取り1個</option>
          <option value="first_last">最初と最後</option>
          <option value="fixed_count">指定数</option>
        </select>
      </InspectionDrawingCreateMetaChip>
      {selfInspectionMode === 'fixed_count' ? (
        <InspectionDrawingCreateMetaChip term="指定数" controlId={selfInspectionFixedCountFieldId}>
          <Input
            id={selfInspectionFixedCountFieldId}
            type="number"
            min={1}
            step={1}
            value={selfInspectionFixedCount}
            disabled={contentReadOnly}
            onChange={(e) => onSelfInspectionFixedCountChange(e.target.value)}
            className={`!w-[4.5rem] ${inspectionDrawingCreateMetaChipInputClassName}`}
          />
        </InspectionDrawingCreateMetaChip>
      ) : null}
    </dl>
  );
}
