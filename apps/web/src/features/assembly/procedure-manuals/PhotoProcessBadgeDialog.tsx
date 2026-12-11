import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import {
  addPhotoProcessBadge,
  changePhotoProcessBadge,
  photoProcessBadgeColors,
  type ProcessBadge,
} from '../../../api/domains/assembly/photo-process-annotations';
import { Dialog } from '../../../components/ui/Dialog';
import { readAssemblyApiErrorMessage } from '../assemblyUiHelpers';

import { PhotoProcessBadgePill } from './PhotoProcessBadgeControls';

export const photoProcessBadgesKey = ['assembly', 'photo-process-badges'] as const;

type BadgeChange = Parameters<typeof changePhotoProcessBadge>[1];

export function PhotoProcessBadgeDialog({ badges, onClose }: {
  badges: ProcessBadge[];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState(badges[0]?.id);
  const [draftName, setDraftName] = useState<string>();
  const index = badges.findIndex(({ id }) => id === selectedId);
  const current = badges[index];
  const change = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: BadgeChange }) => changePhotoProcessBadge(id, patch),
    onSuccess: (result) => {
      queryClient.setQueryData(photoProcessBadgesKey, result);
      setDraftName(undefined);
    },
  });
  const add = useMutation({
    mutationFn: () => addPhotoProcessBadge({
      name: '新しいバッジ', color: photoProcessBadgeColors[badges.length % photoProcessBadgeColors.length],
    }),
    onSuccess: (badge) => {
      queryClient.setQueryData<ProcessBadge[]>(photoProcessBadgesKey, (previous = []) => [...previous, badge]);
      setSelectedId(badge.id);
    },
  });
  const busy = change.isPending || add.isPending;
  const error = change.error ?? add.error;

  async function update(patch: BadgeChange = {}) {
    if (!current || busy) return false;
    const name = draftName?.trim();
    const changes = { ...patch, ...(name && name !== current.name ? { name } : {}) };
    if (!Object.keys(changes).length) {
      setDraftName(undefined);
      return true;
    }
    add.reset();
    try {
      await change.mutateAsync({ id: current.id, patch: changes });
      return true;
    } catch {
      return false;
    }
  }

  async function afterSaving(action: () => void) {
    if ((!current && !busy) || await update()) action();
  }

  return (
    <Dialog isOpen onClose={() => void afterSaving(onClose)} ariaLabel="バッジ候補" size="full" className="photo-process photo-process-dialog" overlayClassName="!items-center">
      <header className="photo-process-dialog-header">
        <h2>バッジ候補</h2>
        <button type="button" disabled={busy} onClick={() => void afterSaving(() => { change.reset(); add.mutate(); })}>追加</button>
        <button type="button" disabled={busy} onClick={() => void afterSaving(onClose)}>閉じる</button>
      </header>
      <div className="photo-process-dialog-body">
        <div className="photo-process-badge-list">
          {badges.map((badge) => (
            <button type="button" key={badge.id} aria-current={badge === current} disabled={busy}
              onClick={() => void afterSaving(() => { change.reset(); add.reset(); setSelectedId(badge.id); })}>
              <PhotoProcessBadgePill badge={badge} disabled={!badge.enabled} />
            </button>
          ))}
        </div>
        <div className="photo-process-badge-editor">
          {current && (
            <BadgeEditor badge={current} name={draftName ?? current.name} setName={setDraftName} busy={busy}
              update={(patch) => void update(patch)} canMoveUp={index > 0} canMoveDown={index < badges.length - 1} />
          )}
          {error && <p role="alert">{readAssemblyApiErrorMessage(error, 'バッジを保存できませんでした')}</p>}
        </div>
      </div>
    </Dialog>
  );
}

function BadgeEditor({ badge, name, setName, busy, update, canMoveUp, canMoveDown }: {
  badge: ProcessBadge;
  name: string;
  setName: (name: string) => void;
  busy: boolean;
  update: (patch?: BadgeChange) => void;
  canMoveUp: boolean;
  canMoveDown: boolean;
}) {
  return (
    <>
      <div className="photo-process-badge-name">
        <input aria-label="名前" maxLength={80} value={name} readOnly={busy}
          onChange={(event) => setName(event.target.value)}
          onBlur={(event) => {
            // The focused dialog button will save the name together with its action.
            if (!event.relatedTarget?.closest('[role="dialog"] button')) update();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur();
          }} />
        <button type="button" disabled={busy} aria-pressed={badge.enabled} onClick={() => update({ enabled: !badge.enabled })}>
          {badge.enabled ? '使う' : '使わない'}
        </button>
      </div>
      <div className="photo-process-swatches">
        {photoProcessBadgeColors.map((color) => (
          <button type="button" key={color} aria-label={`色 ${color}`} aria-pressed={color === badge.color}
            disabled={busy} style={{ backgroundColor: color }} onClick={() => update({ color })} />
        ))}
      </div>
      <div className="photo-process-badge-order">
        <button type="button" disabled={busy || !canMoveUp} onClick={() => update({ move: 'up' })}>上へ</button>
        <button type="button" disabled={busy || !canMoveDown} onClick={() => update({ move: 'down' })}>下へ</button>
      </div>
    </>
  );
}
