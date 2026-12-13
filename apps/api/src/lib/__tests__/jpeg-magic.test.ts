import { describe, expect, it } from 'vitest';

import { hasJpegMagic } from '../jpeg-magic.js';

describe('hasJpegMagic', () => {
  it('detects ff d8 ff only', () => {
    expect(hasJpegMagic(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(hasJpegMagic(Buffer.from([0x89, 0x50, 0x4e]))).toBe(false);
    expect(hasJpegMagic(Buffer.from([0xff, 0xd8]))).toBe(false);
  });
});
