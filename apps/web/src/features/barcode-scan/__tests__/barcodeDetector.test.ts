import { BarcodeFormat } from '@zxing/library';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createNativeBarcodeDetector } from '../barcodeDetector';

const ctor = vi.fn();
function stubDetector(supported: string[]) {
  class Detector {
    static getSupportedFormats = vi.fn().mockResolvedValue(supported);
    constructor(options: { formats: string[] }) { ctor(options); }
  }
  vi.stubGlobal('BarcodeDetector', Detector);
}

afterEach(() => { vi.unstubAllGlobals(); ctor.mockClear(); });

describe('createNativeBarcodeDetector', () => {
  it('ignores formats without a native name', async () => {
    stubDetector(['qr_code', 'code_128']);
    const detector = await createNativeBarcodeDetector([BarcodeFormat.MAXICODE, BarcodeFormat.QR_CODE, BarcodeFormat.CODE_128]);
    expect(detector).not.toBeNull();
    expect(ctor).toHaveBeenCalledWith({ formats: ['qr_code', 'code_128'] });
  });

  it('returns null when the device cannot read a mapped format', async () => {
    stubDetector(['code_128']);
    expect(await createNativeBarcodeDetector([BarcodeFormat.MAXICODE, BarcodeFormat.QR_CODE])).toBeNull();
    expect(ctor).not.toHaveBeenCalled();
  });
});
