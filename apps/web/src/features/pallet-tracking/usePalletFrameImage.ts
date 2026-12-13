import { useEffect, useRef, useState } from 'react';

import { getPalletTrackingFrame } from '../../api/client';

const CACHE_LIMIT = 60;

/** コマの JPEG を端末の鍵つきで取り、読み込めたものだけを返す。次のコマを先読みする。 */
export function usePalletFrameImage(frameId: string | null, preloadIds: readonly string[]) {
  const cache = useRef(new Map<string, Promise<HTMLImageElement>>());
  const [shown, setShown] = useState<{ id: string; image: HTMLImageElement } | null>(null);

  const load = (id: string) => {
    const hit = cache.current.get(id);
    if (hit) return hit;
    const promise = getPalletTrackingFrame(id).then(
      (blob) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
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
        })
    );
    promise.catch(() => cache.current.delete(id));
    cache.current.set(id, promise);
    while (cache.current.size > CACHE_LIMIT) cache.current.delete(cache.current.keys().next().value as string);
    return promise;
  };

  const preloadKey = preloadIds.join(',');
  useEffect(() => {
    if (!frameId) return;
    let active = true;
    load(frameId).then(
      (image) => active && setShown({ id: frameId, image }),
      () => undefined
    );
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameId]);

  useEffect(() => {
    for (const id of preloadKey ? preloadKey.split(',') : []) load(id).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preloadKey]);

  return frameId ? shown?.image ?? null : null;
}
