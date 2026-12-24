import { beforeEach, describe, expect, it, vi } from 'vitest';

import { reviseKioskInspectionDrawingTemplateGroup } from '../../../api/client';

import { runInspectionDrawingCreateSave } from './inspectionDrawingCreateSave';

import type { InspectionDrawingCreateSaveContext } from './inspectionDrawingCreateSave';

vi.mock('../../../api/client', () => ({ reviseKioskInspectionDrawingTemplateGroup: vi.fn() }));
vi.mock('./markerNumbering', async (importOriginal) => ({
  ...await importOriginal<object>(),
  resolveInspectionDrawingPointSaveError: () => null,
  drawingPointToTemplateItemInput: (point: { name: string }) => ({ measurementLabel: point.name })
}));

const context = (name: string) => ({
  setMessage: vi.fn(), setBusy: vi.fn(), applySavedTemplate: vi.fn(), onTemplateVersionChange: vi.fn(),
  hasUnsavedChanges: true, fhincd: 'TEST', selectedResourceCds: ['A'], effectiveTemplateName: 'Test', measurementLabelSettings: [],
  points: [{ id: 'point', markerNo: 1, name }], selfInspectionMode: 'full', selfInspectionFixedCount: '',
  isEditing: true, visualSource: 'existing', templateId: 'version-1', groupSaveMode: 'group', processGroup: 'cutting', fkojun: '',
  template: { visualTemplateId: 'visual', siblingGroupId: 'group', resourceCd: 'A', runId: 'run' },
  placement: { tracking: { visualTemplateId: 'visual', runId: 'run' }, flushApprovals: vi.fn() }
}) as unknown as InspectionDrawingCreateSaveContext;

describe('runInspectionDrawingCreateSave', () => {
  const send = vi.mocked(reviseKioskInspectionDrawingTemplateGroup);
  beforeEach(() => vi.clearAllMocks());

  it('replays an unconfirmed save under the same ID, and uses a new ID for other content or after success', async () => {
    send.mockRejectedValueOnce(new Error('timeout')).mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue({ templates: [{ id: 'version-2', resourceCd: 'A' }] } as never);
    for (const name of ['a', 'a', 'b', 'b']) {
      // eslint-disable-next-line no-await-in-loop
      await runInspectionDrawingCreateSave(context(name));
    }
    const ids = send.mock.calls.map(([, body]) => body.placementFeedback?.saveId);
    expect(ids[1]).toBe(ids[0]);
    expect(new Set(ids).size).toBe(3);
    expect(send.mock.calls[0][1].sourceTemplateId).toBe('version-1');
  });

  it('hands over approvals from another run after a tracked save succeeds, and never after a failed one', async () => {
    const save = context('approved');
    send.mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue({ templates: [{ id: 'version-2', resourceCd: 'A' }] } as never);
    await runInspectionDrawingCreateSave(save);
    expect(save.placement.flushApprovals).not.toHaveBeenCalled();
    await runInspectionDrawingCreateSave(save);
    expect(save.placement.flushApprovals).toHaveBeenCalledExactlyOnceWith(save.points);
  });
});
