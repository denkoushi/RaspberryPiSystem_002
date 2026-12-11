import { procedurePhotoShootingTargets, type AssemblyProcedureImageOverlayElement, type PhotoProcessBadgeSelection, type ProcedurePhotoShootingTarget } from '@raspi-system/shared-types';
import { useId, useState } from 'react';

import { PhotoProcessBadgeField, PhotoProcessBadgePill } from '../procedure-manuals/PhotoProcessBadgeControls';

import { editorPhotoBadge, type ProcedurePhotoBadges } from './useProcedurePhotoBadges';

const pillClass = 'inline-flex min-h-9 w-full items-center justify-center rounded-full px-1 text-sm font-bold text-slate-900';

export function AssemblyProcedurePhotoBadgeFields({ image, view, disabled, onTarget, onChange }: {
  image: AssemblyProcedureImageOverlayElement;
  view: ProcedurePhotoBadges;
  disabled: boolean;
  onTarget: (target: ProcedurePhotoShootingTarget) => void;
  onChange: (badge: PhotoProcessBadgeSelection | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const fieldsId = useId();
  const selection = editorPhotoBadge(image, view);
  const badge = view.badges.find(item => item.enabled && item.id === selection?.badgeId);
  const fields = badge?.fields.filter(field => !field.retired) ?? [];
  const values = selection?.values.filter(value => fields.some(field =>
    field.id === value.fieldId && field.definitionVersion === value.definitionVersion)) ?? [];
  return (
    <fieldset className="grid gap-2 font-semibold" disabled={disabled} onKeyDown={event => {
      if (open && event.key === 'Escape') { event.preventDefault(); setOpen(false); }
    }}>
      <legend>工程バッジ</legend>
      {open ? <>
        {!view.savedShootingTarget ? <div className="grid grid-cols-2 gap-1">
          {procedurePhotoShootingTargets.map(target => (
            <button type="button" key={target} aria-pressed={target === view.shootingTarget}
              className="min-h-10 rounded border border-[#344252] aria-pressed:bg-[#344252]" onClick={() => onTarget(target)}>{target}</button>
          ))}
        </div> : null}
        <div className="grid grid-cols-3 gap-1">
          {view.badges.filter(item => item.enabled).map(item => (
            <button type="button" key={item.id} aria-pressed={item.id === badge?.id} disabled={!view.shootingTarget}
              style={{ borderColor: item.color }}
              className="min-h-9 min-w-0 rounded-full border px-1 text-sm font-bold disabled:opacity-45"
              onClick={() => {
                if (item.id !== selection?.badgeId) onChange({ badgeId: item.id, values: [] });
                else onChange({ badgeId: item.id, values });
                setOpen(false);
              }}>
              {item.id === badge?.id ? <PhotoProcessBadgePill badge={item} className={pillClass} /> : item.name}
            </button>
          ))}
          {selection && view.shootingTarget ? <button type="button" className="min-h-9 rounded-full border border-[#344252] px-1 text-sm"
            onClick={() => { onChange(null); setOpen(false); }}>外す</button> : null}
        </div>
      </> : <>
        <div className="grid grid-cols-3 gap-1">
          <button type="button" aria-label={badge ? undefined : '工程バッジ'} aria-expanded={false}
            className="min-h-9 min-w-0 rounded-full border border-[#344252]" onClick={() => setOpen(true)}>
            {badge ? <PhotoProcessBadgePill badge={badge} className={pillClass} /> : '＋'}
          </button>
        </div>
        {selection && badge ? <div className="grid grid-cols-[minmax(4.5rem,1fr)_minmax(0,2fr)_minmax(2.5rem,auto)] items-center gap-1 text-sm">
          {fields.map(field => (
            <PhotoProcessBadgeField key={field.id} field={field} input={{
              id: `${fieldsId}-${field.id}`,
              className: 'min-h-9 min-w-0 rounded border border-[#344252] bg-[#0e1318] px-1',
              disabled: !view.shootingTarget,
              value: values.find(value => value.fieldId === field.id)?.value ?? '',
              onChange: event => {
                const value = event.target.value;
                onChange({ badgeId: badge.id, values: [
                  ...values.filter(item => item.fieldId !== field.id),
                  ...(value ? [{ fieldId: field.id, definitionVersion: field.definitionVersion, value, source: null }] : []),
                ] });
              },
            }} />
          ))}
        </div> : null}
      </>}
    </fieldset>
  );
}
