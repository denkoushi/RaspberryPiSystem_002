import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { InspectionDrawingCreateCompactHeader } from '../InspectionDrawingCreateCompactHeader';
import { InspectionDrawingCreateHeaderBand } from '../InspectionDrawingCreateHeaderBand';
import { InspectionDrawingCreateMetadataRow } from '../InspectionDrawingCreateMetadataRow';
import {
  inspectionDrawingCreateMetadataSlotClassName,
  inspectionDrawingMetadataGridClassName
} from '../inspectionDrawingKioskUi';

const drawingSourceControl = (
  <span data-testid="inspection-drawing-create-visual-source">図面</span>
);

const metadataProps = {
  lineageLocked: true,
  fhincd: 'SD000107240',
  onFhincdChange: vi.fn(),
  fkojun: '10',
  onFkojunChange: vi.fn(),
  processGroup: 'cutting' as const,
  templateProcessGroup: 'cutting' as const,
  templateName: 'test01',
  onTemplateNameChange: vi.fn(),
  selfInspectionMode: 'single' as const,
  onSelfInspectionModeChange: vi.fn(),
  selfInspectionFixedCount: '',
  onSelfInspectionFixedCountChange: vi.fn(),
  contentReadOnly: true,
  onDrawingFileChange: vi.fn(),
  templateVersion: 2,
  templateIsActive: true
};

describe('InspectionDrawingCreateCompactHeader', () => {
  it('renders metadata, drawing, version and zoom in the first row', () => {
    render(
      <InspectionDrawingCreateCompactHeader
        metadata={metadataProps}
        drawingSourceControl={drawingSourceControl}
        centerSlot={<span data-testid="zoom-controls">zoom</span>}
        toolbar={<div data-testid="toolbar-root">toolbar</div>}
      />
    );

    const row = screen.getByTestId('inspection-drawing-create-header-first-row');
    const directChildTestIds = Array.from(row.children).map((child) =>
      child.getAttribute('data-testid')
    );

    expect(directChildTestIds).toEqual([
      'inspection-drawing-create-meta-row',
      'inspection-drawing-create-visual-source',
      'inspection-drawing-create-version-badge',
      'inspection-drawing-create-zoom-slot'
    ]);
  });

  it('nests toolbar inside toolbar-slot wrapper', () => {
    render(
      <InspectionDrawingCreateCompactHeader
        metadata={metadataProps}
        drawingSourceControl={drawingSourceControl}
        toolbar={<div data-testid="toolbar-root">toolbar</div>}
      />
    );

    const toolbarSlot = screen.getByTestId('inspection-drawing-create-toolbar-slot');
    expect(toolbarSlot.querySelector('[data-testid="toolbar-root"]')).toBeTruthy();
  });

  it('applies shrink-0 to version badge as a flat band item', () => {
    render(
      <InspectionDrawingCreateCompactHeader
        metadata={metadataProps}
        drawingSourceControl={drawingSourceControl}
        toolbar={<div>tools</div>}
      />
    );

    expect(screen.getByTestId('inspection-drawing-create-version-badge').className).toContain('shrink-0');
  });


});

describe('InspectionDrawingCreateHeaderBand', () => {
  it('uses compact metadata slot when metadataLayout is createCompact', () => {
    render(
      <InspectionDrawingCreateHeaderBand
        metadataLayout="createCompact"
        metadata={<span data-testid="metadata-node">meta</span>}
        toolbar={<span>tools</span>}
      />
    );

    expect(screen.getByTestId('metadata-node').parentElement).toHaveClass(
      ...inspectionDrawingCreateMetadataSlotClassName.split(' ')
    );
  });

  it('uses grid metadata slot by default', () => {
    render(
      <InspectionDrawingCreateHeaderBand
        metadata={<span data-testid="metadata-node">meta</span>}
        toolbar={<span>tools</span>}
      />
    );

    expect(screen.getByTestId('metadata-node').parentElement).toHaveClass(
      ...inspectionDrawingMetadataGridClassName.split(' ')
    );
  });
});

describe('InspectionDrawingCreateMetadataRow', () => {
  it('associates compact controls with accessible labels', () => {
    render(
      <InspectionDrawingCreateMetadataRow
        lineageLocked={false}
        fhincd="MD100469601"
        onFhincdChange={vi.fn()}
        fkojun="10"
        onFkojunChange={vi.fn()}
        processGroup="cutting"
        templateName="7161サドル"
        onTemplateNameChange={vi.fn()}
        selfInspectionMode="fixed_count"
        onSelfInspectionModeChange={vi.fn()}
        selfInspectionFixedCount="3"
        onSelfInspectionFixedCountChange={vi.fn()}
        contentReadOnly={false}
        onDrawingFileChange={vi.fn()}
        templateVersion={2}
        templateIsActive
      />
    );

    expect(screen.getByLabelText('品番')).toHaveValue('MD100469601');
    expect(screen.getByLabelText('工順')).toHaveValue('10');
    expect(screen.getByLabelText('テンプレ')).toHaveValue('7161サドル');
    expect(screen.getByLabelText('検査数')).toHaveValue('fixed_count');
    expect(screen.getByLabelText('指定数')).toHaveValue(3);
  });

  it('renders meta chip text inputs with black-on-white classes', () => {
    render(
      <InspectionDrawingCreateMetadataRow
        lineageLocked={false}
        fhincd="MD100469601"
        onFhincdChange={vi.fn()}
        fkojun="10"
        onFkojunChange={vi.fn()}
        processGroup="cutting"
        templateName="7161サドル"
        onTemplateNameChange={vi.fn()}
        selfInspectionMode="fixed_count"
        onSelfInspectionModeChange={vi.fn()}
        selfInspectionFixedCount="3"
        onSelfInspectionFixedCountChange={vi.fn()}
        contentReadOnly={false}
        onDrawingFileChange={vi.fn()}
        templateVersion={2}
        templateIsActive
      />
    );

    for (const label of ['品番', 'テンプレ', '指定数'] as const) {
      const input = screen.getByLabelText(label);
      expect(input.className).toContain('!bg-white');
      expect(input.className).toContain('!text-black');
    }

    const inspectionModeSelect = screen.getByLabelText('検査数');
    expect(inspectionModeSelect.className).toContain('text-white');
    expect(inspectionModeSelect.className).not.toContain('!text-black');
  });

  it('renders editable process group select when lineage is locked', () => {
    render(
      <InspectionDrawingCreateMetadataRow
        lineageLocked
        fhincd="SD000107240"
        onFhincdChange={vi.fn()}
        fkojun="10"
        onFkojunChange={vi.fn()}
        processGroup="cutting"
        templateProcessGroup="cutting"
        onLineageLockedProcessGroupChange={vi.fn()}
        templateName="7161サドル"
        onTemplateNameChange={vi.fn()}
        selfInspectionMode="fixed_count"
        onSelfInspectionModeChange={vi.fn()}
        selfInspectionFixedCount="3"
        onSelfInspectionFixedCountChange={vi.fn()}
        contentReadOnly={false}
        onDrawingFileChange={vi.fn()}
        templateVersion={2}
        templateIsActive
      />
    );

    expect(screen.getByLabelText('工程')).toHaveValue('cutting');
  });
});
