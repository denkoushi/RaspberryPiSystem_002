import clsx from 'clsx';

import type { SelfInspectionLotEntryDto } from './types';
import type { SelfInspectionNfcRegistrationView } from './useSelfInspectionNfcRegistration';

type Props = {
  registration: SelfInspectionNfcRegistrationView;
  requireMeasuringInstrumentTag: boolean;
  instrumentUsages?: SelfInspectionLotEntryDto['instrumentUsages'];
  messagePlacement?: 'inline' | 'external';
  compact?: boolean;
};

function registrationValueClass(registered: boolean, compact: boolean): string {
  return clsx(
    'min-w-0 truncate rounded border',
    compact ? 'px-1 py-0.5 text-xs' : 'px-2 py-1 text-sm',
    registered ? 'border-emerald-400/40 bg-emerald-500/10 text-emerald-100' : 'border-white/15 bg-white/5 text-white/55'
  );
}

export function SelfInspectionNfcRegistrationPanel({
  registration,
  requireMeasuringInstrumentTag,
  instrumentUsages = [],
  messagePlacement = 'inline',
  compact = false
}: Props) {
  const instrumentRegistered = instrumentUsages.length > 0 || Boolean(registration.measuringInstrumentDisplayName);
  const instrumentDisplayName =
    registration.measuringInstrumentDisplayName ?? (requireMeasuringInstrumentTag ? '未点検' : '未点検（任意）');
  const employeeDisplayName = registration.employeeDisplayName ?? '未登録';
  const fieldClassName = clsx('min-w-0', compact && 'flex items-start gap-1');
  const labelClassName = clsx('text-xs text-white/55', compact && 'shrink-0 py-0.5');
  return (
    <div
      className={clsx('shrink-0 rounded border border-white/15 bg-slate-800/70', compact ? 'p-1.5' : 'p-2')}
      data-testid="self-inspection-nfc-registration-panel"
    >
      {!compact ? <p className="text-sm font-semibold text-white/80">使用前点検（この入力件）</p> : null}
      <div className={clsx('grid', compact ? 'grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] gap-1.5' : 'mt-2 grid-cols-2 gap-2')}>
        <div className={fieldClassName}>
          <p className={labelClassName}>計測機器{requireMeasuringInstrumentTag ? '' : '（任意）'}</p>
          {instrumentUsages.length > 0 ? (
            <div className="grid min-w-0 gap-1">
              {instrumentUsages.map((usage) => {
                const name = `${usage.measuringInstrumentManagementNumberSnapshot} ${usage.measuringInstrumentNameSnapshot}`;
                return (
                  <p key={usage.id} className={registrationValueClass(true, compact)} title={compact ? name : undefined}>
                    {name}
                  </p>
                );
              })}
            </div>
          ) : (
            <p className={registrationValueClass(instrumentRegistered, compact)} title={compact ? instrumentDisplayName : undefined}>
              {instrumentDisplayName}
            </p>
          )}
        </div>
        <div className={fieldClassName}>
          <p className={labelClassName}>測定者</p>
          <p
            className={registrationValueClass(Boolean(registration.employeeDisplayName), compact)}
            title={compact ? employeeDisplayName : undefined}
          >
            {employeeDisplayName}
          </p>
        </div>
      </div>
      {instrumentUsages.length > 0 ? <p className={compact ? 'sr-only' : 'mt-2 text-xs text-emerald-100'}>使用前点検済</p> : null}
      {messagePlacement === 'inline' && registration.message ? (
        <p className="mt-2 rounded border border-amber-400/40 bg-amber-500/15 px-2 py-1 text-xs text-amber-100">
          {registration.message}
        </p>
      ) : null}
    </div>
  );
}
