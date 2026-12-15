import { describe, expect, it } from 'vitest';

import {
  autoCamera,
  availableFrames,
  axisTicks,
  buildLanes,
  eventStarts,
  formatClock,
  formatRangeText,
  frameIndexAt,
  framesByCamera,
  groupSamples,
  loadStepPath,
  mapBounds,
  mapPoint,
  normalisedPoint,
  objectColor,
  resolveRange,
  sampleAt,
  selectedIndex,
  staleThreshold,
  transferAt,
  upcomingFrameIds
} from './palletTrackingModel';

import type { PalletTrackingTimeline } from '../../api/client';

const objects = [
  { id: 'a', label: 'P1', firstSeenAt: '', lastSeenAt: '' },
  { id: 'b', label: 'P2', firstSeenAt: '', lastSeenAt: '' }
];
const samples: PalletTrackingTimeline['samples'] = [
  [1, 0, 20, 0.5, 0.5, 0.7, 0.9, 2, null, null],
  [0, 0, 10, 0.1, 0.2, 0.3, 0.4, 0, null, null],
  [0, 1, 60, 0.2, 0.2, 0.4, 0.6, 4, 1000, 2000],
  [0, 1, 200, 0.2, 0.2, 0.4, 0.6, 1, 3000, 2500]
];
const events: PalletTrackingTimeline['events'] = {
  stops: [{ object: 0, s: 10, e: 100, zone: '検査' }, { object: 1, s: 5, e: 50, zone: null }],
  moves: [{ object: 0, s: 100, e: 130 }],
  placed: [],
  removed: [],
  transfers: [{ from: 0, to: 1, s: 140, e: 190 }]
};

describe('groupSamples / sampleAt', () => {
  const groups = groupSamples({ objects, samples });

  it('groups per object and sorts by time', () => {
    expect(groups[0].map((s) => s.t)).toEqual([10, 60, 200]);
    expect(groups[1]).toHaveLength(1);
  });

  it('returns the latest sample at or before t, null when stale or before the first', () => {
    expect(sampleAt(groups[0], 9)).toBeNull();
    expect(sampleAt(groups[0], 10)?.t).toBe(10);
    expect(sampleAt(groups[0], 30)?.t).toBe(10);
    expect(sampleAt(groups[0], 41)).toBeNull();
    expect(sampleAt(groups[0], 70)?.t).toBe(60);
  });

  it('skips samples of another camera', () => {
    expect(sampleAt(groups[0], 70, 0)).toBeNull();
    expect(sampleAt(groups[0], 70, 1)?.t).toBe(60);
  });

  it('uses the per-camera stale threshold', () => {
    expect(sampleAt(groups[0], 70, 1, [30, 5])).toBeNull();
    expect(sampleAt(groups[0], 100, 1, [30, 60])?.t).toBe(60);
    expect(sampleAt(groups[0], 100, 0, [30, 60])).toBeNull();
  });

  it('chooses the camera of the latest sample, else the first one', () => {
    expect(autoCamera(groups[0], 5)).toBe(0);
    expect(autoCamera(groups[0], 100)).toBe(1);
    expect(autoCamera([], 100)).toBe(0);
  });
});

describe('frames', () => {
  const lists = framesByCamera([[0, 30, 'c', []], [0, 0, 'a', []], [1, 10, 'x', []], [0, 15, 'b', []]], 2);

  it('uses the last masked photo and its skeleton without changing the timeline', () => {
    const people = [{ box: [0, 0, 1, 1] as [number, number, number, number], keypoints: [] }];
    const [all] = framesByCamera([[0, 0, 'a', people], [0, 5, null, []], [0, 10, 'b', []]], 1);
    const list = availableFrames(all);
    expect(all).toHaveLength(3);
    expect(list[frameIndexAt(list, 6)]).toEqual({ id: 'a', t: 0, people });
    expect(upcomingFrameIds(list, 0, 2)).toEqual(['b']);
  });

  it('does not show a future photo when no masked frame is available yet', () => {
    const [all] = framesByCamera([[0, 0, null, []], [0, 5, 'b', []]], 1);
    expect(frameIndexAt(availableFrames(all), 4)).toBe(-1);
  });

  it('groups per camera in time order', () => {
    expect(lists[0].map((f) => f.id)).toEqual(['a', 'b', 'c']);
    expect(lists[1].map((f) => f.id)).toEqual(['x']);
  });

  it('finds the frame at or before the playhead', () => {
    expect(frameIndexAt(lists[0], -1)).toBe(-1);
    expect(frameIndexAt(lists[0], 15)).toBe(1);
    expect(frameIndexAt(lists[0], 100)).toBe(2);
  });

  it('lists the next frames to preload', () => {
    expect(upcomingFrameIds(lists[0], 5, 5)).toEqual(['b', 'c']);
    expect(upcomingFrameIds(lists[0], 100, 5)).toEqual([]);
  });
});

describe('events and lanes', () => {
  it('collects event starts of the object, deduplicated and sorted', () => {
    expect(eventStarts(events, 0)).toEqual([10, 100, 140]);
    expect(eventStarts(events, 1)).toEqual([5, 140]);
  });

  it('jumps to when an object was placed and taken away', () => {
    const withPlaced = { ...events, placed: [{ object: 1, t: 2 }], removed: [{ object: 1, t: 300 }] };
    expect(eventStarts(withPlaced, 1)).toEqual([2, 5, 140, 300]);
  });

  it('finds a transfer in progress for either side', () => {
    expect(transferAt(events, 1, 150)?.from).toBe(0);
    expect(transferAt(events, 0, 191)).toBeNull();
  });

  it('maps events to bars with labels and partners, clipped to the range', () => {
    const lanes = buildLanes({ objects, events }, 0, 120);
    expect(lanes.stops).toEqual([{ s: 10, e: 100, label: '検査 2分', partner: null }]);
    expect(lanes.moves[0]).toMatchObject({ s: 100, e: 120 });
    expect(lanes.transfers[0]).toMatchObject({ label: '→ P2', partner: 1 });
    expect(buildLanes({ objects, events }, 1, 300).transfers[0]).toMatchObject({ label: 'P1 →', partner: 0 });
    expect(buildLanes({ objects, events }, 1, 300).stops[0].label).toBe('45秒');
  });

  it('builds a step path normalised to the max load', () => {
    const groups = groupSamples({ objects, samples });
    const d = loadStepPath(groups[0], 300, 24);
    expect(d.startsWith('M10 24 H10 V23.00')).toBe(true);
    expect(d).toContain('H60 V3.00');
    expect(loadStepPath([], 300, 24)).toBe('');
  });

  it('breaks the step path where observations are further apart than the threshold', () => {
    const groups = groupSamples({ objects, samples });
    const d = loadStepPath(groups[0], 300, 24);
    expect(d.match(/M/g)).toHaveLength(3);
    expect(d).toContain('H40 V24Z');
    expect(d).not.toContain('H300');
    expect(loadStepPath(groups[0], 300, 24, [300, 300]).match(/M/g)).toHaveLength(1);
  });

  it('puts axis ticks on wall-clock multiples', () => {
    expect(axisTicks(100, 3600)).toEqual([500, 1100, 1700, 2300, 2900, 3500]);
  });
});

describe('map', () => {
  const groups = groupSamples({ objects, samples });

  it('uses the box bottom-center scaled by the aspect when not calibrated', () => {
    expect(mapPoint(groups[0][0], false, 2)).toEqual({ x: 0.4, y: 0.4 });
    expect(mapBounds(groups, false, 2)).toEqual({ x: 0, y: 0, w: 2, h: 1 });
  });

  it('uses mm and the bounding box of all samples when calibrated', () => {
    expect(mapPoint(groups[0][0], true, 2)).toBeNull();
    const b = mapBounds(groups, true, 2);
    expect(b.x).toBeLessThan(1000);
    expect(b.x + b.w).toBeGreaterThan(3000);
    expect(b.y + b.h).toBeGreaterThan(2500);
  });
});

describe('time', () => {
  it('shows JST', () => {
    expect(formatClock(Date.parse('2026-12-13T01:02:03Z') / 1000, true)).toBe('10:02:03');
    expect(formatRangeText(Date.parse('2026-12-13T01:00:00Z') / 1000, Date.parse('2026-12-13T01:24:00Z') / 1000)).toBe('12/13 10:00–10:24');
  });

  it('resolves ranges within 12 hours', () => {
    const now = Date.parse('2026-12-13T03:10:20Z');
    expect(resolveRange('hour', now, '')).toEqual({ fromMs: Date.parse('2026-12-13T02:10:00Z'), toMs: Date.parse('2026-12-13T03:10:00Z') });
    expect(resolveRange('today', Date.parse('2026-12-13T02:10:20Z'), '').fromMs).toBe(Date.parse('2026-12-12T15:00:00Z'));
    const late = Date.parse('2026-12-13T14:00:00Z');
    expect(resolveRange('today', late, '').fromMs).toBe(Date.parse('2026-12-13T02:00:00Z'));
    expect(resolveRange('date', now, '2026-12-10')).toEqual({ fromMs: Date.parse('2026-12-09T21:00:00Z'), toMs: Date.parse('2026-12-10T09:00:00Z') });
  });
});

describe('stale threshold', () => {
  it('is 30s at minimum, else 3x the median gap', () => {
    expect(staleThreshold([])).toBe(30);
    expect(staleThreshold([{ t: 0 }, { t: 5 }, { t: 10 }])).toBe(30);
    expect(staleThreshold([{ t: 0 }, { t: 20 }, { t: 40 }, { t: 100 }])).toBe(60);
  });
});

describe('selection and colors by object id', () => {
  const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

  it('keeps the selected object when the list changes order', () => {
    expect(selectedIndex(list, 'b')).toBe(1);
    expect(selectedIndex([list[2], list[1]], 'b')).toBe(1);
    expect(selectedIndex([list[2], list[0], list[1]], 'b')).toBe(2);
    expect(selectedIndex(list, null)).toBe(0);
    expect(selectedIndex(list, 'gone')).toBe(0);
    expect(selectedIndex([], 'a')).toBe(-1);
  });

  it('derives the color from the label number, else the id', () => {
    expect(objectColor({ id: 'x', label: 'P1' })).toBe(objectColor({ id: 'y', label: 'P9' }));
    expect(objectColor({ id: 'x', label: 'P2' })).not.toBe(objectColor({ id: 'x', label: 'P3' }));
    expect(objectColor({ id: 'abc', label: '' })).toBe(objectColor({ id: 'abc', label: '' }));
  });
});

describe('normalisedPoint', () => {
  const rect = { left: 100, top: 50, width: 400, height: 200 };

  it('maps a click to 0-1 within the image and clamps', () => {
    expect(normalisedPoint(300, 100, rect)).toEqual([0.5, 0.25]);
    expect(normalisedPoint(0, 400, rect)).toEqual([0, 1]);
    expect(normalisedPoint(1, 1, { ...rect, width: 0 })).toBeNull();
  });
});
