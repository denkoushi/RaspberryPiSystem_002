import { useEffect, useState } from 'react';

import { normalisedPoint } from '../pallet-tracking/palletTrackingModel';

import type { JigSlot } from '../../api/domains/jig-placement';
import type { PointerEvent } from 'react';

type Point = [number, number];
type Drag = { id: number; start: Point; end: Point };

export function jigRectangle([x1, y1]: Point, [x2, y2]: Point) {
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
}

type Props = {
  blob: Blob;
  slots: JigSlot[];
  selected?: number;
  onSelect?: (index: number) => void;
  onDraw?: (slot: JigSlot) => void;
};

export function JigImage({ blob, slots, selected, onSelect, onDraw }: Props) {
  const [url, setUrl] = useState('');
  const [ratio, setRatio] = useState(0);
  const [drag, setDrag] = useState<Drag | null>(null);
  useEffect(() => {
    const src = URL.createObjectURL(blob);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [blob]);

  function point(event: PointerEvent<SVGSVGElement>) {
    return normalisedPoint(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect());
  }

  function begin(event: PointerEvent<SVGSVGElement>) {
    if (!onDraw || drag || event.button !== 0) return;
    const start = point(event);
    if (!start) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ id: event.pointerId, start, end: start });
  }

  function move(event: PointerEvent<SVGSVGElement>) {
    if (!drag || drag.id !== event.pointerId) return;
    const end = point(event);
    if (end) setDrag({ ...drag, end });
  }

  function finish(event: PointerEvent<SVGSVGElement>) {
    if (!drag || drag.id !== event.pointerId) return;
    setDrag(null);
    const end = point(event);
    if (!end) return;
    const box = jigRectangle(drag.start, end);
    if (box.width > 0 && box.height > 0) onDraw?.({ ...box, angle: 0, jigType: null });
  }

  // 黒帯は画像とSVGの外。表示倍率に関わらず同じ矩形で描画と入力を扱う。
  const height = 1000 / (ratio || 1);
  const preview = drag && jigRectangle(drag.start, drag.end);
  return (
    <div className="relative" style={{ width: ratio ? `min(100cqw, ${100 * ratio}cqh)` : '100%' }}>
      {url && <img src={url} draggable={false} className="block h-auto w-full select-none"
        alt={onSelect ? '登録用の写真' : 'パレットのカメラ映像'}
        onLoad={({ currentTarget }) => setRatio(currentTarget.naturalWidth / currentTarget.naturalHeight)} />}
      {ratio > 0 && <svg className="absolute inset-0 h-full w-full" viewBox={`0 0 1000 ${height}`}
        style={{ touchAction: onDraw ? 'none' : 'auto' }}
        onPointerDown={begin} onPointerMove={move} onPointerUp={finish} onPointerCancel={() => setDrag(null)}>
        {slots.map((slot, index) => {
          const x = slot.x * 1000;
          const y = slot.y * height;
          const w = slot.width * 1000;
          const h = slot.height * height;
          const assigned = Boolean(onSelect && slot.jigType);
          const color = assigned ? '#10b981' : '#67e8f9';
          const name = slot.jigType?.name ?? '';
          const labelWidth = Math.min(980, name.length * 20 + 20);
          const labelX = Math.min(x + 30, 995 - labelWidth);
          const labelY = y + h + 44 < height ? y + h + 7 : Math.max(0, y - 40);
          return (
            <g key={index} onPointerDown={event => event.stopPropagation()} onClick={() => onSelect?.(index)}
              className={onSelect ? 'cursor-pointer' : ''}>
              <rect x={x} y={y} width={w} height={h} rx={6} stroke={color}
                fill={selected === index ? '#67e8f92e' : assigned ? 'transparent' : '#67e8f921'}
                strokeWidth={selected === index ? 8 : 5} strokeDasharray={assigned ? undefined : '14 10'} />
              <g transform={`translate(${Math.max(22, Math.min(978, x))} ${Math.max(22, Math.min(height - 22, y))})`}>
                <circle r="22" fill={color} />
                <text y="8" fontSize="24" fontWeight="bold" textAnchor="middle" fill="#0b1220">{index + 1}</text>
              </g>
              {slot.jigType && <>
                <path transform={`translate(${x + w / 2} ${y + h / 2}) rotate(${slot.angle})`}
                  d="M-20 0H20M6 -12L20 0L6 12" fill="none" stroke={color} strokeWidth="5" />
                <rect x={labelX} y={labelY} width={labelWidth} height="34" rx="6" fill={color} />
                <text x={labelX + 10} y={labelY + 24} fontSize="20" fontWeight="bold" fill="#0b1220"
                  textLength={name.length > 48 ? 960 : undefined} lengthAdjust="spacingAndGlyphs">{name}</text>
              </>}
            </g>
          );
        })}
        {preview && <rect x={preview.x * 1000} y={preview.y * height} width={preview.width * 1000}
          height={preview.height * height} stroke="#67e8f9" fill="#67e8f921" strokeDasharray="14 10" strokeWidth="5" />}
      </svg>}
    </div>
  );
}
