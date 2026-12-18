import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { radioBand, sameMachine } from '../network-radio.js';

it('本番の8本のうち同じ機械の電波は3組だけ', () => {
  const radios = [
    ['18:c2:bf:ab:28:49', 'TP-Link_D2EC_2F'],
    ['18:c2:bf:ab:28:4c', 'TP-Link_D2EC_2F'],
    ['50:41:b9:7b:20:4c', 'IODATA-7b204c-2G'],
    ['6c:5a:b0:cb:d2:ea', 'TP-Link_D2EC_5G'],
    ['6c:5a:b0:cb:d2:eb', 'TP-Link_D2EC'],
    ['72:75:0c:b4:6b:f3', 'TP-Link_D2EC_5G_EXT'],
    ['7a:75:0c:b4:6b:f4', 'TP-Link_D2EC_EXT'],
    ['a4:9b:4f:01:e5:25', 'SPWN_H36_01E525']
  ].map(([bssid, ssid]) => ({ bssid, ssid }));
  const pairs = radios.flatMap((a, i) => radios.flatMap((b, j) => i < j && sameMachine(a, b) ? [[i, j]] : []));
  expect(pairs).toEqual([[0, 1], [3, 4], [5, 6]]);
});

it.each(['_5G', '-5G', '_2G', '-2G', '_2.4G', '-2.4G'])('帯の印 %s を末尾から外す', suffix => {
  const a = { bssid: '72:01:02:03:04:00', ssid: 'WiFi' };
  const b = { bssid: '7a:01:02:03:04:07', ssid: a.ssid + suffix };
  expect(sameMachine(a, b)).toBe(true);
  expect(sameMachine(a, { ...b, bssid: '7a:01:02:03:04:08' })).toBe(false);
  expect(sameMachine(a, { ...b, bssid: '79:01:02:03:04:07' })).toBe(false);
  expect(sameMachine(a, { ...b, bssid: '7a:01:02:03:05:07' })).toBe(false);
  expect(sameMachine(a, { ...b, ssid: b.ssid + '_2F' })).toBe(false);
  expect(sameMachine({ ...a, ssid: null }, { ...b, ssid: null })).toBe(false);
});

it('電波の比較は順番によらず末尾バイトの差が8未満のときだけ一致する', () => {
  const byte = fc.integer({ min: 0, max: 255 });
  const radio = (n: number) => ({ bssid: '72:01:02:03:04:' + n.toString(16).padStart(2, '0'), ssid: 'A' });
  fc.assert(fc.property(byte, byte, (a, b) => {
    expect(sameMachine(radio(a), radio(b))).toBe(Math.abs(a - b) < 8);
    expect(sameMachine(radio(a), radio(b))).toBe(sameMachine(radio(b), radio(a)));
  }));
});

it('周波数を帯に変換し、不明な値は空にする', () => {
  expect([2412, 5180, 5955, 8000, null].map(radioBand)).toEqual(['2.4GHz', '5GHz', '6GHz', null, null]);
});
