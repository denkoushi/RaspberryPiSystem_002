import { cleanup } from '@testing-library/react';
import { vi } from 'vitest';

import { useFingerInput } from '../features/kiosk/finger-pointer/FingerPointer';

export function EnableFingerInput() {
  const finger = useFingerInput()!;
  return finger.camera && <button onClick={() => finger.setEnabled(true)}>ON</button>;
}

const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');

export function setupFingerPointer() {
  vi.useFakeTimers();
  vi.stubGlobal('navigator', Object.create(navigator, {
    mediaDevices: { value: Object.assign(new EventTarget(), {
      enumerateDevices: vi.fn().mockResolvedValue([{ kind: 'videoinput', deviceId: 'usb' }])
    }) }
  }));
}

export function cleanupFingerPointer() {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  if (original) Object.defineProperty(document, 'elementFromPoint', original);
  else Reflect.deleteProperty(document, 'elementFromPoint');
}
