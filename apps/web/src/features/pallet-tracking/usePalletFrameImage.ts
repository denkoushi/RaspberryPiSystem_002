import { useEffect, useRef, useState } from 'react';

import { getPalletTrackingFrame } from '../../api/client';

const DECODED_LIMIT = 24;
const MAX_AHEAD = 2;
const MAX_PARALLEL = 2;

function decode(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('frame decode failed'));
    };
    image.src = url;
  });
}

/**
 * コマの JPEG を端末の鍵つきで取る。今のコマの画像が読み込めているときだけ返す(前のコマの画像は返さない)。
 * 取りにいくのは今のコマと、先読みの最大 2 枚だけ。再生で飛ばしたコマは取らない。
 */
export function usePalletFrameImage(frameId: string | null, preloadIds: readonly string[]) {
  const decoded = useRef(new Map<string, HTMLImageElement>());
  const wanted = useRef(new Set<string>());
  const queue = useRef<string[]>([]);
  const running = useRef(new Set<string>());
  const [, setVersion] = useState(0);

  const pump = () => {
    while (running.current.size < MAX_PARALLEL && queue.current.length > 0) {
      const id = queue.current.shift() as string;
      if (!wanted.current.has(id) || decoded.current.has(id) || running.current.has(id)) continue;
      running.current.add(id);
      getPalletTrackingFrame(id)
        .then(decode)
        .then((image) => {
          decoded.current.set(id, image);
          while (decoded.current.size > DECODED_LIMIT) decoded.current.delete(decoded.current.keys().next().value as string);
        })
        .catch(() => undefined)
        .finally(() => {
          running.current.delete(id);
          setVersion((v) => v + 1);
          pump();
        });
    }
  };

  const preloadKey = preloadIds.slice(0, MAX_AHEAD).join(',');
  useEffect(() => {
    const ids = [...(frameId ? [frameId] : []), ...(preloadKey ? preloadKey.split(',') : [])];
    wanted.current = new Set(ids);
    queue.current = ids.filter((id) => !decoded.current.has(id) && !running.current.has(id));
    pump();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameId, preloadKey]);

  const image = frameId ? decoded.current.get(frameId) ?? null : null;
  if (frameId && image) {
    decoded.current.delete(frameId);
    decoded.current.set(frameId, image);
  }
  return image;
}
