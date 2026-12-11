import type { ProcessBadge } from '../../../api/domains/assembly/photo-process-annotations';
import type { ComponentProps } from 'react';


export function PhotoProcessBadgePill({ badge, className = 'photo-process-pill', disabled }: {
  badge?: Pick<ProcessBadge, 'name' | 'color'>;
  className?: string;
  disabled?: boolean;
}) {
  return <span className={className} data-disabled={disabled} style={badge ? { backgroundColor: badge.color } : undefined}>{badge?.name ?? '未'}</span>;
}

export function PhotoProcessBadgeField({ field, input }: {
  field: ProcessBadge['fields'][number];
  input: ComponentProps<'input'> & { id: string };
}) {
  return <>
    <label htmlFor={input.id}>{field.name}</label>
    <input maxLength={500} {...input} />
    <span>{field.unit}</span>
  </>;
}
