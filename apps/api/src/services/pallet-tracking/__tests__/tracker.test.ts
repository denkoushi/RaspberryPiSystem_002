import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { trackStep } from '../tracker.js';
import type { Box, TrackDetection, TrackObjectState } from '../tracker.js';

/**
 * desk-trays.json は pallet-track-lab の机上写真(6 トレー × 載せ前・足し・減らし)を
 * OWLv2 で切り出し、DINOv3 vitb16 の CLS+パッチ平均(float16)にしたもの。
 */
type FixtureItem = { tray: string; state: string; box: Box; load: number; score: number; embeddingF16: string };
const fixture = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/desk-trays.json', import.meta.url)), 'utf8')) as { items: FixtureItem[] };

function f16ToF32(base64: string): Float32Array {
  const bytes = Buffer.from(base64, 'base64');
  const out = new Float32Array(bytes.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    const h = bytes.readUInt16LE(i * 2);
    const sign = h & 0x8000 ? -1 : 1;
    const exp = (h >> 10) & 0x1f;
    const frac = h & 0x3ff;
    out[i] = exp === 0 ? sign * 2 ** -14 * (frac / 1024) : exp === 31 ? sign * Infinity : sign * 2 ** (exp - 15) * (1 + frac / 1024);
  }
  return out;
}

const realItems = fixture.items.map((item) => ({ ...item, embedding: f16ToF32(item.embeddingF16) }));
const trays = [...new Set(realItems.map((item) => item.tray))];

class Runner {
  objects = new Map<string, TrackObjectState>();
  seq = 0;
  ids = 0;
  /** 物の id → 最初に作ったときのトレー名 */
  origin = new Map<string, string>();

  step(at: number, detections: (TrackDetection & { tray?: string })[]): string[] {
    const result = trackStep({
      now: new Date(at * 1000),
      detections,
      objects: [...this.objects.values()],
      newId: () => `o${++this.ids}`,
      nextSeq: () => ++this.seq,
    });
    for (const id of result.deletes) this.objects.delete(id);
    for (const object of result.upserts) this.objects.set(object.id, object);
    result.assignments.forEach((id, i) => {
      if (!this.origin.has(id) && detections[i].tray) this.origin.set(id, detections[i].tray as string);
    });
    return result.assignments;
  }
}

function unit(values: number[]): Float32Array {
  const v = new Float32Array(values);
  const n = Math.hypot(...values);
  return v.map((x) => x / n);
}

const det = (box: Box, embedding: Float32Array, load = 0.05): TrackDetection => ({ box, embedding, load, score: 0.5 });

describe('trackStep(作り物)', () => {
  const a = unit([1, 0.1, 0]);
  const b = unit([0, 1, 0.1]);

  it('少しずつ動く2つのパレットに番号を保つ', () => {
    const r = new Runner();
    const first = r.step(0, [det([0.1, 0.1, 0.2, 0.2], a), det([0.6, 0.6, 0.7, 0.7], b)]);
    for (let t = 1; t <= 20; t += 1) {
      const dx = t * 0.01;
      const ids = r.step(t * 5, [det([0.6, 0.6, 0.7, 0.7], b), det([0.1 + dx, 0.1, 0.2 + dx, 0.2], a)]);
      expect(ids).toEqual([first[1], first[0]]);
    }
    expect([...r.objects.values()].every((o) => o.confirmed)).toBe(true);
  });

  it('1回だけの誤検出は確定せずに消える', () => {
    const r = new Runner();
    r.step(0, [det([0.1, 0.1, 0.2, 0.2], a)]);
    r.step(5, [det([0.1, 0.1, 0.2, 0.2], a), det([0.8, 0.8, 0.9, 0.9], b)]);
    r.step(10, [det([0.1, 0.1, 0.2, 0.2], a)]);
    expect([...r.objects.values()].map((o) => o.seq)).toEqual([1]);
  });

  it('人が前を横切って数コマ見えなくても同じ番号に戻る', () => {
    const r = new Runner();
    const [id] = r.step(0, [det([0.4, 0.4, 0.5, 0.5], a)]);
    r.step(5, [det([0.4, 0.4, 0.5, 0.5], a)]);
    for (let t = 10; t < 200; t += 5) r.step(t, []);
    expect(r.step(200, [det([0.41, 0.4, 0.51, 0.5], a)])).toEqual([id]);
  });

  it('見た目の違う物が同じ場所に来たら新しい番号にする', () => {
    const r = new Runner();
    const [id] = r.step(0, [det([0.4, 0.4, 0.5, 0.5], a)]);
    r.step(5, [det([0.4, 0.4, 0.5, 0.5], a)]);
    const [other] = r.step(10, [det([0.4, 0.4, 0.5, 0.5], b)]);
    expect(other).not.toBe(id);
  });
});

describe('trackStep(運ばれるパレット)', () => {
  it('1コマで大きく動いても、見た目がはっきり近ければ同じ番号のまま', () => {
    const a = unit([1, 0.1, 0]);
    const moved = unit([1, 0.1, 0.45]); // a との類似 約 0.91
    const r = new Runner();
    const [id] = r.step(0, [det([0.1, 0.4, 0.2, 0.5], a)]);
    r.step(5, [det([0.1, 0.4, 0.2, 0.5], a)]);
    expect(r.step(10, [det([0.45, 0.4, 0.55, 0.5], moved)])).toEqual([id]);
  });

  it('似た物が2つあって紛れるときは、大きく動いた検出を結ばない', () => {
    const a = unit([1, 0.1, 0]);
    const b = unit([1, 0.12, 0.02]);
    const r = new Runner();
    const [ida, idb] = r.step(0, [det([0.1, 0.4, 0.2, 0.5], a), det([0.8, 0.4, 0.9, 0.5], b)]);
    r.step(5, [det([0.1, 0.4, 0.2, 0.5], a), det([0.8, 0.4, 0.9, 0.5], b)]);
    const [id] = r.step(10, [det([0.45, 0.4, 0.55, 0.5], a), det([0.8, 0.4, 0.9, 0.5], b)].slice(0, 1));
    expect([ida, idb]).not.toContain(id);
  });
});

describe('trackStep(机上の実写)', () => {
  it('置いたまま部品を足し減らししても番号が変わらない', () => {
    for (const tray of trays) {
      const r = new Runner();
      const items = realItems.filter((item) => item.tray === tray);
      const ids = items.map((item, i) => r.step(i * 5, [{ ...det(item.box, item.embedding, item.load), tray }])[0]);
      expect(new Set(ids).size, tray).toBe(1);
    }
  });

  it('同じ場所に別のトレーを順に置いても、別のトレーの番号を使わない', () => {
    const r = new Runner();
    let t = 0;
    // 1周目: 6 トレーを順に置き、10 分空けて次を置く。2周目: もう一度順に置く。
    for (let round = 0; round < 2; round += 1) {
      for (const tray of trays) {
        for (const item of realItems.filter((x) => x.tray === tray)) {
          const [id] = r.step(t, [{ ...det(item.box, item.embedding, item.load), tray }]);
          expect(r.origin.get(id), `${tray} が ${r.origin.get(id)} の番号になった`).toBe(tray);
          t += 5;
        }
        t += 600;
      }
    }
  });
});

describe('trackStep with a reused result', () => {
  const emb = new Float32Array([1, 0, 0]);
  const detection = (box: Box): TrackDetection => ({ box, embedding: emb, load: 0, score: 1 });
  const run = (objects: TrackObjectState[], detections: TrackDetection[], reused?: boolean) =>
    trackStep({ now: new Date(10_000), detections, objects, newId: () => 'new', nextSeq: () => 9, reused });
  const object: TrackObjectState = {
    id: 'a', seq: 1, lastBox: [0.1, 0.1, 0.3, 0.3], lastSeenAt: new Date(0), embedding: emb, hits: 1, confirmed: false, state: 'active',
  };

  it('counts a normal frame as a hit and confirms the object', () => {
    const [updated] = run([object], [detection([0.1, 0.1, 0.3, 0.3])]).upserts;
    expect(updated).toMatchObject({ hits: 2, confirmed: true });
  });
  it('does not confirm, create objects or update the embedding when reused', () => {
    const moved = new Float32Array([0.9, 0.1, 0]);
    const result = run([object], [{ ...detection([0.11, 0.1, 0.31, 0.3]), embedding: moved }, detection([0.6, 0.6, 0.8, 0.8])], true);
    expect(result.upserts).toHaveLength(1);
    expect(result.upserts[0]).toMatchObject({ id: 'a', hits: 1, confirmed: false, lastSeenAt: new Date(10_000) });
    expect(result.upserts[0].lastBox).toEqual([0.11, 0.1, 0.31, 0.3]);
    expect(result.upserts[0].embedding).toBe(emb);
    expect(result.assignments[1]).toBeUndefined();
    expect(result.deletes).toEqual([]);
  });
});
