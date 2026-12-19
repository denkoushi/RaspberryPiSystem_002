import { PROCEDURE_TEXT_MAX_LENGTH } from './assemblyDocumentEditorDraft';

import type { ProcedureDocumentReviewItem } from '@raspi-system/shared-types';

// HTTP のキオスクでも同じ UTF-8 バイト列を照合する。SHA-256 の初期値とラウンド定数。
const initial = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
const constants = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];
const rotate = (x: number, n: number) => (x >>> n) | (x << (32 - n));

export function reviewTextHash(text: string) {
  const bytes = new TextEncoder().encode(text);
  const padded = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 4, bytes.length * 8);
  const hash = new Uint32Array(initial);
  const words = new Uint32Array(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i++) {
      if (i < 16) words[i] = view.getUint32(offset + i * 4);
      else {
        const x = words[i - 15], y = words[i - 2];
        words[i] = words[i - 16] + (rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3))
          + words[i - 7] + (rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10));
      }
      const t1 = h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + constants[i] + words[i];
      const t2 = (rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
      [a, b, c, d, e, f, g, h] = [(t1 + t2) >>> 0, a, b, c, (d + t1) >>> 0, e, f, g];
    }
    [a, b, c, d, e, f, g, h].forEach((word, i) => { hash[i] += word; });
  }
  return Array.from(hash, word => word.toString(16).padStart(8, '0')).join('');
}

function quotedLine(text: string, target: string) {
  const start = text.indexOf(target);
  if (start < 0 || start !== text.lastIndexOf(target)) return null;
  const end = text.indexOf('\n', start);
  return text.slice(text.lastIndexOf('\n', start) + 1, end < 0 ? text.length : end);
}

function occurrences(text: string, part: string) {
  return text.split(part).length - 1;
}

export const DECISION_PREFIX = '→決定: ';

export function decisionLine(decision: string) {
  return DECISION_PREFIX + decision;
}

function hasLines(text: string, addition: string) {
  return ('\n' + text + '\n').includes('\n' + addition + '\n');
}

export function containsReviewChange(text: string, item: ProcedureDocumentReviewItem, decision?: string | null, before?: string) {
  if (item.kind === 'DECIDE') return !!decision && hasLines(text, decisionLine(decision));
  if (item.kind === 'ADD') return hasLines(text, item.after);
  if (item.kind !== 'REWRITE' || reviewTextHash(text) === item.elementTextHash) return false;
  // 再読込後は採用時の原文がないため、保存済みの記録は置換語が消えたときだけ外す。
  if (before === undefined) return text.includes(item.after);
  // 置き換えた語が採用前の原文より多く残っていれば採用済み(同じ行の別の箇所を直しても外さない)。
  if (item.after && occurrences(text, item.after) > occurrences(before, item.after)) return true;
  // 置き換えた語が増えていないときは、採用した箇所の行ごと照合する。
  const at = before.indexOf(item.before);
  if (at < 0) return false;
  const left = before.slice(0, at);
  const right = before.slice(at + item.before.length);
  const line = left.slice(left.lastIndexOf('\n') + 1) + item.after + right.split('\n')[0];
  if (!hasLines(text, line)) return false;
  const expected = '\n' + left + item.after + right + '\n';
  const match = '\n' + line + '\n';
  if (expected.indexOf(match) === expected.lastIndexOf(match)) return true;
  const current = '\n' + text + '\n';
  const start = left.lastIndexOf('\n') + 1;
  return current.startsWith(expected.slice(0, start + match.length)) || current.endsWith(expected.slice(start));
}

export function reviewedText(text: string, item: ProcedureDocumentReviewItem, decision?: string, original = text) {
  if (item.kind === 'QUESTION') return null;
  if (item.kind === 'DECIDE' && ('\n' + text).includes('\n' + DECISION_PREFIX)) return null;
  const target = item.before ?? item.anchor;
  const start = text.indexOf(target);
  if (start < 0 || start !== text.lastIndexOf(target)) return null;
  if (original !== text && quotedLine(original, target) !== quotedLine(text, target)) return null;
  const end = start + target.length;
  let result: string;
  if (item.kind === 'REWRITE') {
    result = text.slice(0, start) + item.after + text.slice(end);
  } else {
    const lineEnd = text.indexOf('\n', end);
    const at = lineEnd === -1 ? text.length : lineEnd;
    const addition = item.kind === 'ADD' ? item.after : decisionLine(decision ?? '');
    if (hasLines(text, addition)) return null;
    result = text.slice(0, at) + '\n' + addition + text.slice(at);
  }
  return result.length <= PROCEDURE_TEXT_MAX_LENGTH && result !== text ? result : null;
}
