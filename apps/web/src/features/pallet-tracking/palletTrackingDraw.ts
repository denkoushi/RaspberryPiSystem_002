import type { PalletPartLink, PalletTrackingPerson } from '../../api/client';

type PalletMark = { index: number; label: string; color: string; selected: boolean; hovered?: boolean; parts?: PalletPartLink[] };
export type CameraBox = PalletMark & { currentFrame: boolean; x1: number; y1: number; x2: number; y2: number };
export type CameraInset = { color: string; label: string; x1: number; y1: number; x2: number; y2: number };
export type MapMarker = PalletMark & { x: number; y: number };
export type Hit = [index: number, x: number, y: number, width?: number, height?: number, currentFrame?: boolean];

export function partsByObject(links: readonly PalletPartLink[], atMs?: number) {
  const groups = new Map<string, PalletPartLink[]>();
  for (const link of links) {
    if (atMs !== undefined && Date.parse(link.createdAt) > atMs) continue;
    const parts = groups.get(link.objectId) ?? [];
    parts.push(link);
    groups.set(link.objectId, parts);
  }
  return groups;
}

export function partCaption(part: PalletPartLink, siblings: readonly PalletPartLink[]) {
  const duplicate = siblings.some(other => other.id !== part.id && other.objectId === part.objectId &&
    other.seiban === part.seiban && other.partName === part.partName);
  return duplicate ? `${part.partKey.split('\0')[1]} ${part.partName}` : part.partName;
}

const FONT = '"Hiragino Sans","Noto Sans JP",sans-serif';

/** canvas の実寸に合わせ、描画座標を CSS ピクセルにそろえる。 */
export function prepareCanvas(canvas: HTMLCanvasElement) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx ? { ctx, w, h } : null;
}

function tag(ctx: CanvasRenderingContext2D, text: string, color: string, x: number, y: number) {
  const width = ctx.measureText(text).width + 12;
  ctx.fillStyle = color;
  ctx.fillRect(x, y, width, 22);
  ctx.fillStyle = '#111';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + 6, y + 12);
  return width;
}

const PART_TAG_MAX_TEXT = 220;

function fitText(ctx: CanvasRenderingContext2D, text: string, max: number) {
  if (ctx.measureText(text).width <= max) return text;
  let end = text.length;
  while (end > 0 && ctx.measureText(`${text.slice(0, end)}…`).width > max) end--;
  return `${text.slice(0, end)}…`;
}

function partTags(ctx: CanvasRenderingContext2D, mark: PalletMark, w: number, h: number, left: number, right: number, top: number) {
  if (!mark.parts?.length) return;
  let y = Math.max(0, Math.min(top, h - mark.parts.length * 24));
  for (const part of mark.parts) {
    const max = Math.min(PART_TAG_MAX_TEXT, Math.max(left, w - right) - 12);
    if (max < ctx.measureText('…').width) return;
    const text = fitText(ctx, `${part.seiban} ${partCaption(part, mark.parts)}`, max);
    const width = ctx.measureText(text).width + 12;
    const x = right + width <= w ? right : Math.max(0, left - width);
    tag(ctx, text, part.color, x, y);
    y += 24;
  }
}

const BONES = [
  [5, 7], [7, 9], [6, 8], [8, 10], [5, 6], [5, 11], [6, 12],
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [0, 5], [0, 6]
];
const PERSON_COLOR = '#d9ff3f';

export function drawCamera(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  frame: { image: HTMLImageElement | null; caption: string; boxes: CameraBox[]; inset: CameraInset | null; people?: PalletTrackingPerson[] }
): Hit[] {
  const hits: Hit[] = [];
  ctx.fillStyle = '#2b2e30';
  ctx.fillRect(0, 0, w, h);
  const { image } = frame;
  if (!image) return hits;
  const scale = Math.min(w / image.naturalWidth, h / image.naturalHeight);
  const iw = image.naturalWidth * scale;
  const ih = image.naturalHeight * scale;
  const ox = (w - iw) / 2;
  const oy = (h - ih) / 2;
  ctx.drawImage(image, ox, oy, iw, ih);
  ctx.font = `700 14px ${FONT}`;
  const boxes = [...frame.boxes].sort((a, b) => Number(a.selected) - Number(b.selected));
  const tags: { box: CameraBox; left: number; right: number; top: number }[] = [];
  for (const b of boxes) {
    const x = ox + b.x1 * iw;
    const y = oy + b.y1 * ih;
    const bw = (b.x2 - b.x1) * iw;
    const bh = (b.y2 - b.y1) * ih;
    if (b.selected || b.hovered) {
      ctx.lineWidth = 7;
      ctx.strokeStyle = '#000a';
      ctx.strokeRect(x, y, bw, bh);
    }
    ctx.lineWidth = b.hovered ? 5 : b.selected ? 4 : 2;
    ctx.strokeStyle = b.hovered ? '#fff' : b.color;
    ctx.strokeRect(x, y, bw, bh);
    const top = Math.max(0, y - 22);
    const width = tag(ctx, b.label, b.color, x, top);
    if (b.parts?.length) tags.push({ box: b, left: x - 2, right: x + Math.max(bw, width) + 2, top });
    hits.push([b.index, x + bw / 2, y + bh / 2, bw, bh, b.currentFrame]);
  }
  for (const { box: [x1, y1, x2, y2], keypoints } of frame.people ?? []) {
    // 余白は pallet-tracking-analysis.ts と同じ値（横 8%、縦 5%）。
    const dx = (x2 - x1) * 0.08;
    const dy = (y2 - y1) * 0.05;
    const left = ox + Math.max(0, x1 - dx) * iw;
    const top = oy + Math.max(0, y1 - dy) * ih;
    const right = ox + Math.min(1, x2 + dx) * iw;
    const bottom = oy + Math.min(1, y2 + dy) * ih;
    ctx.save();
    ctx.strokeStyle = PERSON_COLOR;
    ctx.lineWidth = 2;
    ctx.strokeRect(left, top, right - left, bottom - top);
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    const points = keypoints.map(([x, y, score]) => score >= 0.3 ? { x: ox + x * iw, y: oy + y * ih } : null);
    ctx.beginPath();
    for (const [a, b] of BONES) {
      const start = points[a];
      const end = points[b];
      if (!start || !end) continue;
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
    }
    ctx.stroke();
    ctx.fillStyle = '#fff';
    points.forEach((p, i) => {
      if (!p || (i > 0 && i < 5)) return;
      ctx.beginPath();
      ctx.arc(p.x, p.y, i === 0 ? 4.5 : 3, 0, Math.PI * 2);
      ctx.fill();
    });
    tag(ctx, '人', PERSON_COLOR, left, Math.max(0, top - 22));
    ctx.restore();
  }
  const inset = frame.inset;
  if (inset) {
    const bx = ox + ((inset.x1 + inset.x2) / 2) * iw;
    const by = oy + ((inset.y1 + inset.y2) / 2) * ih;
    const cw = Math.min(image.naturalWidth, Math.max((inset.x2 - inset.x1) * 1.7 * image.naturalWidth, image.naturalWidth * 0.08));
    const ch = Math.min(image.naturalHeight, cw * 0.75);
    const cx = Math.min(Math.max(((inset.x1 + inset.x2) / 2) * image.naturalWidth - cw / 2, 0), image.naturalWidth - cw);
    const cy = Math.min(Math.max(((inset.y1 + inset.y2) / 2) * image.naturalHeight - ch / 2, 0), image.naturalHeight - ch);
    const pw = Math.min(w * 0.36, h * 0.62);
    const ph = (pw * ch) / cw;
    const px = bx > w * 0.52 ? 12 : w - pw - 12;
    const py = 44;
    ctx.drawImage(image, cx, cy, cw, ch, px, py, pw, ph);
    ctx.strokeStyle = inset.color;
    ctx.lineWidth = 2.5;
    ctx.strokeRect(px, py, pw, ph);
    ctx.beginPath();
    ctx.moveTo(px < bx ? px + pw : px, py + ph / 2);
    ctx.lineTo(bx, by);
    ctx.stroke();
    tag(ctx, inset.label, inset.color, px, py);
  }
  ctx.font = `600 14px ${FONT}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#000b';
  ctx.fillRect(0, 0, ctx.measureText(frame.caption).width + 16, 28);
  ctx.fillStyle = '#fff';
  ctx.fillText(frame.caption, 8, 15);
  ctx.font = `700 14px ${FONT}`;
  for (const { box, left, right, top } of tags) partTags(ctx, box, w, h, left, right, top);
  return hits;
}

export function drawMap(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  map: { bounds: { x: number; y: number; w: number; h: number }; markers: MapMarker[]; trail: { x: number; y: number }[]; trailColor: string }
): Hit[] {
  ctx.clearRect(0, 0, w, h);
  const k = Math.min(w / map.bounds.w, h / map.bounds.h);
  const ox = (w - map.bounds.w * k) / 2;
  const oy = (h - map.bounds.h * k) / 2;
  const X = (x: number) => ox + (x - map.bounds.x) * k;
  const Y = (y: number) => oy + (y - map.bounds.y) * k;
  ctx.fillStyle = '#2b2f32';
  ctx.fillRect(ox, oy, map.bounds.w * k, map.bounds.h * k);
  if (map.trail.length > 1) {
    ctx.strokeStyle = map.trailColor;
    ctx.lineWidth = 2.5;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    map.trail.forEach((p, i) => (i ? ctx.lineTo(X(p.x), Y(p.y)) : ctx.moveTo(X(p.x), Y(p.y))));
    ctx.stroke();
  }
  const m = Math.max(0.72, Math.min(1, w / 430));
  ctx.font = `700 ${Math.round(13 * m)}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const hits: Hit[] = [];
  for (const mk of [...map.markers].sort((a, b) => Number(a.selected) - Number(b.selected))) {
    const x = X(mk.x);
    const y = Y(mk.y);
    ctx.fillStyle = mk.color;
    ctx.fillRect(x - 13 * m, y - 11 * m, 26 * m, 22 * m);
    ctx.lineWidth = mk.hovered ? 4 : mk.selected ? 3 : 1;
    ctx.strokeStyle = mk.hovered || mk.selected ? '#fff' : '#111';
    ctx.strokeRect(x - 13 * m, y - 11 * m, 26 * m, 22 * m);
    ctx.fillStyle = '#111';
    ctx.textAlign = 'center';
    ctx.fillText(mk.label, x, y + 1);
    partTags(ctx, mk, w, h, x - 16 * m, x + 16 * m, y - 11 * m);
    hits.push([mk.index, x, y]);
  }
  return hits;
}

/** 大きなカメラ枠は中心から離れた端も対象。重なれば手前の枠を優先する。 */
export function dropHit(hits: readonly Hit[], x: number, y: number): number | null {
  for (let i = hits.length - 1; i >= 0; i--) {
    const [index, cx, cy, width, height, currentFrame] = hits[i]!;
    if (currentFrame !== false && width !== undefined && height !== undefined &&
      Math.abs(cx - x) <= width / 2 && Math.abs(cy - y) <= height / 2) return index;
  }
  return nearestHit(hits.filter(hit => hit[3] === undefined), x, y);
}

export function nearestHit(hits: readonly Hit[], x: number, y: number, radius = 45): number | null {
  let best: Hit | null = null;
  let bestD = radius;
  for (const hit of hits) {
    const d = Math.hypot(hit[1] - x, hit[2] - y);
    if (d < bestD) {
      best = hit;
      bestD = d;
    }
  }
  return best ? best[0] : null;
}
