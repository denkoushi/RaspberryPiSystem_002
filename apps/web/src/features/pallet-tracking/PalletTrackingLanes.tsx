import clsx from 'clsx';
import { useRef } from 'react';

import { axisTicks, formatClock, objectColor } from './palletTrackingModel';

import type { Lanes } from './palletTrackingModel';

type Props = {
  lanes: Lanes;
  loadPath: string;
  color: string;
  fromSec: number;
  rangeSec: number;
  t: number;
  onSeek: (t: number) => void;
};

const ROW = 'relative h-7 border-t border-[#3a3f44]';

export function PalletTrackingLanes({ lanes, loadPath, color, fromSec, rangeSec, t, onSeek }: Props) {
  const lanesRef = useRef<HTMLDivElement>(null);
  const drag = useRef({ active: false, moved: false, x: 0 });
  const pct = (s: number) => `${(s / rangeSec) * 100}%`;
  const at = (clientX: number) => {
    const rect = lanesRef.current?.getBoundingClientRect();
    return rect && rect.width > 0 ? ((clientX - rect.left) / rect.width) * rangeSec : 0;
  };
  const bar = (key: string, s: number, e: number, label: string, className: string, bg: string, fg?: string) => (
    <button
      key={key}
      type="button"
      data-s={s}
      aria-label={`${label} ${formatClock(fromSec + s, true)}`}
      title={`${label} ${formatClock(fromSec + s, true)}`}
      className={clsx('absolute top-[3px] h-[21px] min-w-[5px] overflow-hidden text-ellipsis whitespace-nowrap rounded-[3px] px-1.5 text-left text-[13px] leading-[21px] hover:brightness-110', className)}
      style={{ left: pct(s), width: pct(e - s), background: bg, color: fg }}
      onClick={() => {
        if (!drag.current.moved) onSeek(s);
      }}
    >
      {label}
    </button>
  );
  const rows: [string, React.ReactNode][] = [
    ['停止', lanes.stops.map((v, i) => bar(`s${i}`, v.s, v.e, v.label, '', '#596067'))],
    ['移動', lanes.moves.map((v, i) => bar(`m${i}`, v.s, v.e, '', 'px-0', color))],
    [
      '載せ替え',
      lanes.transfers.map((v, i) => bar(`t${i}`, v.s, v.e, v.label, 'font-bold', objectColor(v.partner ?? 0), '#111'))
    ],
    [
      '部品の量',
      loadPath ? (
        <svg viewBox={`0 0 ${rangeSec} 24`} preserveAspectRatio="none" aria-hidden="true" className="absolute inset-x-0 top-0.5 h-6 w-full">
          <path d={loadPath} fill={color} opacity=".75" />
        </svg>
      ) : null
    ]
  ];

  return (
    <div className="grid min-h-[171px] shrink-0 grid-cols-[104px_minmax(0,1fr)] content-start px-3.5 pb-2.5">
      <div className="text-sm text-[#adb3b6]">
        <div className="h-5" />
        {rows.map(([name]) => (
          <div key={name} className="h-7 whitespace-nowrap leading-7">
            {name}
          </div>
        ))}
      </div>
      <div
        ref={lanesRef}
        role="slider"
        tabIndex={0}
        aria-label="時刻"
        aria-valuemin={0}
        aria-valuemax={rangeSec}
        aria-valuenow={Math.round(t)}
        aria-valuetext={formatClock(fromSec + t, true)}
        className="relative cursor-pointer touch-pan-y select-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
        onPointerDown={(e) => {
          drag.current = { active: true, moved: false, x: e.clientX };
          if (!(e.target as HTMLElement).closest('button')) onSeek(at(e.clientX));
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d.active || !(d.moved || Math.abs(e.clientX - d.x) > 4)) return;
          if (!d.moved) {
            d.moved = true;
            e.currentTarget.setPointerCapture(e.pointerId);
          }
          onSeek(at(e.clientX));
        }}
        onPointerUp={() => {
          drag.current.active = false;
        }}
        onPointerCancel={() => {
          drag.current.active = false;
        }}
        onClickCapture={() => {
          if (drag.current.moved) setTimeout(() => (drag.current.moved = false), 0);
        }}
      >
        <div className="relative h-5 text-[13px] text-[#adb3b6]">
          {axisTicks(fromSec, rangeSec).map((s) => (
            <span key={s} className="absolute -translate-x-1/2 leading-[18px]" style={{ left: pct(s) }}>
              {formatClock(fromSec + s, false)}
            </span>
          ))}
        </div>
        {rows.map(([name, content]) => (
          <div key={name} className={ROW}>
            {content}
          </div>
        ))}
        <div className="pointer-events-none absolute bottom-0 top-4 -ml-px w-0.5 bg-white" style={{ left: pct(t) }} />
      </div>
    </div>
  );
}
