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
  pendingSave: { current: null }, setMessage: vi.fn(), setBusy: vi.fn(), applySavedTemplate: vi.fn(), onTemplateVersionChange: vi.fn(),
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
    const pendingSave = { current: null };
    for (const name of ['a', 'a', 'b', 'b']) {
      // eslint-disable-next-line no-await-in-loop
      await runInspectionDrawingCreateSave({ ...context(name), pendingSave });
    }
    const ids = send.mock.calls.map(([, body]) => body.placementFeedback?.saveId);
    expect(ids[1]).toBe(ids[0]);
    expect(new Set(ids).size).toBe(3);
    expect(send.mock.calls[0][1].sourceTemplateId).toBe('version-1');
  });

  it('retries an untracked revision only in the same editor and applies the confirmed version', async () => {
    const save = context('manual');
    const other = context('manual');
    Object.assign(save.placement, { tracking: undefined });
    Object.assign(other.placement, { tracking: undefined });
    const saved = { id: 'version-2', resourceCd: 'A' };
    send.mockRejectedValueOnce(new Error('lost')).mockRejectedValueOnce(new Error('conflict'))
      .mockResolvedValue({ templates: [saved] } as never);
    await runInspectionDrawingCreateSave(save);
    await runInspectionDrawingCreateSave(other);
    await runInspectionDrawingCreateSave(save);
    const ids = send.mock.calls.map(([, body]) => body.saveId);
    expect(ids[0]).toBeTruthy();
    expect(ids[1]).not.toBe(ids[0]);
    expect(ids[2]).toBe(ids[0]);
    expect(save.applySavedTemplate).toHaveBeenCalledWith(saved, save.points);
    expect(save.onTemplateVersionChange).toHaveBeenCalledWith(saved.id);
    expect(save.setMessage).toHaveBeenLastCalledWith('保存しました。履歴から旧版を確認できます。');
  });

  it('aborts a silent save after 30 seconds and allows retry with the same ID', async () => {
    vi.useFakeTimers();
    try {
      const save = context('slow');
      send.mockImplementationOnce((_, _body, _key, signal) => new Promise((_, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('timeout')));
      })).mockResolvedValue({ templates: [{ id: 'version-2', resourceCd: 'A' }] } as never);
      const pending = runInspectionDrawingCreateSave(save);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(save.setBusy).toHaveBeenLastCalledWith(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(save.setBusy).toHaveBeenLastCalledWith(false);
      await pending;
      expect(save.setMessage).toHaveBeenLastCalledWith('保存に失敗しました。');
      await runInspectionDrawingCreateSave(save);
      expect(send.mock.calls[1][1].placementFeedback?.saveId).toBe(send.mock.calls[0][1].placementFeedback?.saveId);
      expect(save.onTemplateVersionChange).toHaveBeenCalledWith('version-2');
    } finally {
      vi.useRealTimers();
    }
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
