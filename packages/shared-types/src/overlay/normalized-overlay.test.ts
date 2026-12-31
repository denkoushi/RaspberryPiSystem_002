import { describe, expect, it } from 'vitest';

import {
  overlayElementInputSchema,
  overlayRegionInputSchema,
  overlaySaveInputSchema,
  projectOverlayBBoxFromCrop,
  projectOverlayBBoxToCrop
} from './normalized-overlay.js';
import {
  clipOverlayLineToCrop,
  normalizeOverlayCropRect
} from './overlay-geometry.js';

describe('domain-neutral normalized overlay contract', () => {
  it('parses overlay variants and shared extraction/save inputs', () => {
    const bbox = { xRatio: 0.1, yRatio: 0.2, widthRatio: 0.3, heightRatio: 0.4 };
    expect(
      overlayElementInputSchema.parse({
        kind: 'TEXT',
        pageIndex: 0,
        bbox,
        text: '加工'
      })
    ).toMatchObject({ kind: 'TEXT', zIndex: 0, opacity: 1 });
    expect(overlayRegionInputSchema.parse({ pageIndex: '2', bbox })).toMatchObject({
      pageIndex: 2,
      bbox
    });
    expect(
      overlaySaveInputSchema.parse({
        expectedEditVersion: '4',
        elements: [{ kind: 'TEXT', pageIndex: 0, bbox, text: '改訂' }]
      })
    ).toMatchObject({ expectedEditVersion: 4, accessPassword: '' });
  });

  it('projects bboxes in both directions without mutating source values', () => {
    const crop = { xRatio: 0.2, yRatio: 0.1, widthRatio: 0.5, heightRatio: 0.6 };
    const source = { xRatio: 0.3, yRatio: 0.2, widthRatio: 0.2, heightRatio: 0.3 };
    const local = projectOverlayBBoxToCrop(source, crop);
    expect(local).toMatchObject({ widthRatio: 0.4, heightRatio: 0.5 });
    expect(local?.xRatio).toBeCloseTo(0.2);
    expect(local?.yRatio).toBeCloseTo(1 / 6);
    expect(projectOverlayBBoxFromCrop(local!, crop)).toMatchObject(source);
    expect(projectOverlayBBoxFromCrop(local!, crop).xRatio).toBeCloseTo(source.xRatio);
    expect(projectOverlayBBoxFromCrop(local!, crop).yRatio).toBeCloseTo(source.yRatio);
  });

  it('uses the default minimum when a NaN would invalidate the entire crop', () => {
    const point = { xRatio: 1, yRatio: 1 };
    expect(normalizeOverlayCropRect(point, point, NaN)).toEqual(normalizeOverlayCropRect(point, point));
  });

  it('normalizes and clips crop geometry in normalized coordinates', () => {
    const crop = normalizeOverlayCropRect(
      { xRatio: 0.8, yRatio: 0.8 },
      { xRatio: 0.8, yRatio: 0.8 }
    );
    expect(crop).toEqual({
      xRatio: 0.8,
      yRatio: 0.8,
      widthRatio: 0.02,
      heightRatio: 0.02
    });
    expect(
      clipOverlayLineToCrop(
        {
          start: { xRatio: 0, yRatio: 0.5 },
          end: { xRatio: 1, yRatio: 0.5 }
        },
        { xRatio: 0.25, yRatio: 0.25, widthRatio: 0.5, heightRatio: 0.5 }
      )
    ).toEqual({
      start: { xRatio: 0, yRatio: 0.5 },
      end: { xRatio: 1, yRatio: 0.5 }
    });
  });
});

describe('region image overlays', () => {
  const bbox = { xRatio: 0, yRatio: 0, widthRatio: 1, heightRatio: 1 };
  const overlay = { assetId: 'asset', bbox, zIndex: 2, objectFit: 'cover', opacity: 0.5 };
  it('accepts omitted overlays, unsaved image inputs and up to 20 images', () => {
    expect(overlayRegionInputSchema.parse({ pageIndex: 0, bbox }).overlays).toBeUndefined();
    expect(overlayRegionInputSchema.parse({ pageIndex: 0, bbox, overlays: [overlay] }).overlays).toEqual([overlay]);
    expect(overlayRegionInputSchema.safeParse({ pageIndex: 0, bbox, overlays: Array(20).fill(overlay) }).success).toBe(true);
    expect(overlayRegionInputSchema.safeParse({ pageIndex: 0, bbox, overlays: Array(21).fill(overlay) }).success).toBe(false);
  });
  it.each([
    { assetId: '' }, { zIndex: 0.5 }, { zIndex: Infinity },
    { objectFit: 'stretch' }, { opacity: -0.1 }, { opacity: 1.1 },
    { bbox: { ...bbox, xRatio: 0.5 } }
  ])('rejects invalid image data %j', (invalid) => {
    expect(overlayRegionInputSchema.safeParse({ pageIndex: 0, bbox, overlays: [{ ...overlay, ...invalid }] }).success).toBe(false);
  });
});

describe('image overlay transcript', () => {
  const image = {
    kind: 'IMAGE', pageIndex: 0, assetId: 'asset',
    bbox: { xRatio: 0.1, yRatio: 0.2, widthRatio: 0.3, heightRatio: 0.4 }
  };
  const choice = { label: '選ぶ', color: '#0078d7', row: 1 };
  const transcript = { assetId: 'asset', kind: 'list', title: '見出し', rows: [['一'], ['二']], sel: [1], choices: [choice] };

  it('accepts a confirmed transcript, null, and older images without it', () => {
    expect(overlayElementInputSchema.parse({ ...image, transcript })).toMatchObject({ transcript });
    expect(overlayElementInputSchema.parse({ ...image, transcript: null })).toMatchObject({ transcript: null });
    expect(overlayElementInputSchema.parse(image)).not.toHaveProperty('transcript');
  });

  it.each([
    ['choice row', { choices: [{ ...choice, row: 2 }] }],
    ['selected row', { sel: [2] }],
    ['negative row', { sel: [-1] }],
    ['fractional row', { choices: [{ ...choice, row: 0.5 }] }],
    ['rows', { rows: Array.from({ length: 61 }, () => ['']) }],
    ['columns', { kind: 'table', rows: [Array(9).fill(''), ['']] }],
    ['list columns', { rows: [['a', 'b'], ['']] }],
    ['cell length', { rows: [['a'.repeat(201)], ['']] }],
    ['choices', { choices: Array(9).fill(choice) }],
    ['label length', { choices: [{ ...choice, label: 'a'.repeat(41) }] }],
    ['invalid color', { choices: [{ ...choice, color: '#fff' }] }]
  ])('rejects invalid %s', (_, fields) => {
    expect(overlayElementInputSchema.safeParse({ ...image, transcript: { ...transcript, ...fields } }).success).toBe(false);
  });
});
