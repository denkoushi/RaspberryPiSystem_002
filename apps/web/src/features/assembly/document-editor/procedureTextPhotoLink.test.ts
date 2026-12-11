import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { overlayDraftReducer } from './assemblyDocumentEditorDraft';
import { nearestProcedurePhoto } from './procedureTextPhotoLink';

const box = { xRatio: 0.1, yRatio: 0.1, widthRatio: 0.2, heightRatio: 0.15 };
const photo = { id: 'top', kind: 'IMAGE' as const, bbox: box, pageIndex: 0, zIndex: 0, assetId: 'asset' };
const bottom = { ...photo, id: 'bottom', bbox: { ...box, yRatio: 0.6 } };
const text = { id: 'text', kind: 'TEXT' as const, bbox: { ...box, xRatio: 0.55 }, pageIndex: 0, zIndex: 0, text: '手順' };

describe('procedure text and photo links', () => {
  it('links to the closest photo box and ignores erasing patches and other pages', () => {
    const patch = { ...photo, id: 'text-erase-1', bbox: text.bbox };
    const otherPage = { ...photo, id: 'other-page', pageIndex: 1 };
    expect(nearestProcedurePhoto(text, [patch, otherPage, bottom, photo])).toBe(photo.id);
    expect(nearestProcedurePhoto(text, [patch, otherPage])).toBeNull();
    expect(nearestProcedurePhoto(text, [photo, { ...photo, id: 'right', bbox: { ...box, xRatio: 0.6 } }])).toBe('right');
    const caption = { ...text, bbox: { xRatio: 0.1, yRatio: 0.27, widthRatio: 0.2, heightRatio: 0.05 } };
    const rightTaller = { ...photo, id: 'right-taller', bbox: { xRatio: 0.6, yRatio: 0.1, widthRatio: 0.2, heightRatio: 0.3 } };
    expect(nearestProcedurePhoto(caption, [rightTaller, photo])).toBe(photo.id);
  });

  it('is independent of input order for equal distances', () => {
    fc.assert(fc.property(fc.uniqueArray(fc.uuid(), { minLength: 2, maxLength: 12 }), ids => {
      const candidates = ids.map(id => ({ ...photo, id }));
      expect(nearestProcedurePhoto(text, candidates)).toBe([...ids].sort()[0]);
      expect(nearestProcedurePhoto(text, candidates.reverse())).toBe([...ids].sort()[0]);
    }));
  });

  it('links on placement or movement and clears the reference when the photo is removed', () => {
    const placed = overlayDraftReducer([photo, bottom], { type: 'add', element: text });
    expect(placed[2]).toMatchObject({ id: text.id, linkedPhotoId: photo.id });
    const moved = overlayDraftReducer(placed, { type: 'nudge', id: text.id, dxRatio: 0, dyRatio: 0.5 });
    expect(moved[2]).toMatchObject({ id: text.id, linkedPhotoId: bottom.id });
    expect(overlayDraftReducer(moved, { type: 'remove', id: bottom.id })[1]).toMatchObject({ id: text.id, linkedPhotoId: null });
  });

  it('links only unlinked same-page text closest to the photo when choosing a badge', () => {
    const existing = { ...text, id: 'already-linked', linkedPhotoId: bottom.id };
    const lower = { ...text, id: 'lower', bbox: { ...text.bbox, yRatio: 0.65 } };
    const otherPage = { ...text, id: 'other-page', pageIndex: 1 };
    const state = [photo, bottom, text, existing, lower, otherPage];
    const action = { type: 'update' as const, element: { ...photo, photoProcessBadge: { badgeId: 'badge', values: [] } } };
    expect(overlayDraftReducer(state, action).slice(2)).toEqual([
      { ...text, linkedPhotoId: photo.id }, existing, lower, otherPage,
    ]);
    expect(overlayDraftReducer(state, action, undefined, false)[2]).toEqual(text);
    expect(overlayDraftReducer([photo], { type: 'add', element: text }, undefined, false)[1]).not.toHaveProperty('linkedPhotoId');
  });

  it('keeps the link when typing only changes the size of the text box', () => {
    const linked = { ...text, linkedPhotoId: bottom.id };
    const edited = { ...linked, text: '加筆した手順', bbox: { ...text.bbox, widthRatio: 0.4, heightRatio: 0.3 } };
    const elements = [photo, bottom, linked];
    expect(overlayDraftReducer(elements, { type: 'update', element: edited })[2]).toEqual(edited);
    expect(overlayDraftReducer(elements, { type: 'nudge', id: text.id, dxRatio: -0.3, dyRatio: 0 })[2])
      .toMatchObject({ linkedPhotoId: photo.id });
  });
});
