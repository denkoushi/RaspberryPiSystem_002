import { useState } from 'react';

import { HAIZEN_NATIVE_ROOT } from '../../../api/haizenNativeLocal';
import { useNearViewportOnce } from '../../../hooks/useNearViewportOnce';
import { isHaizenNativeAvailable } from '../../mobile-placement/haizenNative';
import { useShelfPhoto } from '../../mobile-placement/shelfPhoto/useShelfPhoto';

import type { MobilePlacementRegisteredShelfEntry } from '../../../api/domains/mobile-placement';

export function HaizenShelfPhoto({ shelf, dimmed = false, fill = false }: { shelf: MobilePlacementRegisteredShelfEntry; dimmed?: boolean; fill?: boolean }) {
  const { ref, isNear: visible } = useNearViewportOnce<HTMLDivElement>({ rootMargin: '200px' });
  // The app keeps shelf photos on the device; the server copy is fetched only when the device cannot show one.
  const [nativeFailed, setNativeFailed] = useState<string | null>();
  const native = Boolean(shelf.photoUpdatedAt) && nativeFailed !== shelf.photoUpdatedAt && isHaizenNativeAvailable();
  const photo = useShelfPhoto(shelf.shelfCodeRaw, visible && !native ? shelf.photoUpdatedAt : null);
  const [failedUrl, setFailedUrl] = useState<string>();
  const url = native
    ? `${HAIZEN_NATIVE_ROOT}/shelf-photo/${encodeURIComponent(shelf.shelfCodeRaw)}?v=${encodeURIComponent(shelf.photoUpdatedAt!)}`
    : photo.url;
  const onError = () => native ? setNativeFailed(shelf.photoUpdatedAt) : setFailedUrl(url);
  return <div ref={ref} className={`${fill ? 'h-full' : 'aspect-[4/3]'} w-full bg-inv-s3 ${dimmed ? 'grayscale brightness-[.55]' : ''}`}>
    {url && failedUrl !== url ? <img loading="lazy" decoding="async" src={url} alt={`棚 ${shelf.shelfCodeRaw} の外観写真`} className="h-full w-full object-cover" onError={onError} />
      : <span className="grid h-full place-items-center text-base text-inv-muted">{shelf.photoUpdatedAt ? (photo.isError || failedUrl ? '写真を表示できません' : '写真を読み込み中…') : '写真なし'}</span>}
  </div>;
}
