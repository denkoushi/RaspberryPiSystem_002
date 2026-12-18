type Radio = { bssid: string; ssid?: string | null };

const baseName = (ssid: Radio['ssid']) => ssid?.replace(/[_-](5|2|2\.4)G(?=(_EXT)?$)/, '');

// BSSID は報告の検証時に小文字のコロン区切りに統一する。
export function sameMachine(a: Radio, b: Radio): boolean {
  const name = baseName(a.ssid);
  if (!name || name !== baseName(b.ssid) || a.bssid.slice(3, 14) !== b.bssid.slice(3, 14)) return false;
  const first = Math.abs(parseInt(a.bssid.slice(0, 2), 16) - parseInt(b.bssid.slice(0, 2), 16));
  const last = Math.abs(parseInt(a.bssid.slice(-2), 16) - parseInt(b.bssid.slice(-2), 16));
  return (first === 0 || first === 8) && last < 8;
}

export function matchingDeviceId(radio: Radio, candidates: (Radio & { deviceId: string | null })[]) {
  const ids = new Set<string>();
  for (const candidate of candidates) {
    if (candidate.deviceId && sameMachine(radio, candidate)) ids.add(candidate.deviceId);
  }
  return ids.size === 1 ? [...ids][0] : null;
}

export function radioBand(mhz: number | null) {
  if (mhz === null) return null;
  if (mhz >= 2400 && mhz < 2500) return '2.4GHz';
  if (mhz >= 4900 && mhz < 5925) return '5GHz';
  if (mhz >= 5925 && mhz <= 7125) return '6GHz';
  return null;
}
