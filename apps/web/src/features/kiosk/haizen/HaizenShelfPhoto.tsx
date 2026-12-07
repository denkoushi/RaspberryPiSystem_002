import { useState } from 'react';

import { useNearViewportOnce } from '../../../hooks/useNearViewportOnce';
import { useShelfPhoto } from '../../mobile-placement/shelfPhoto/useShelfPhoto';

import type { MobilePlacementRegisteredShelfEntry } from '../../../api/domains/mobile-placement';

export function HaizenShelfPhoto({ shelf, dimmed = false, fill = false }: { shelf: MobilePlacementRegisteredShelfEntry; dimmed?: boolean; fill?: boolean }) {
  const { ref, isNear: visible } = useNearViewportOnce<HTMLDivElement>({ rootMargin: '200px' });
  const photo = useShelfPhoto(shelf.shelfCodeRaw, visible ? shelf.photoUpdatedAt : null);
  const [failedUrl, setFailedUrl] = useState<string>();
  return <div ref={ref} className={`${fill ? 'h-full' : 'aspect-[4/3]'} w-full bg-inv-s3 ${dimmed ? 'grayscale brightness-[.55]' : ''}`}>
    {photo.url && failedUrl !== photo.url ? <img loading="lazy" decoding="async" src={photo.url} alt={`棚 ${shelf.shelfCodeRaw} の外観写真`} className="h-full w-full object-cover" onError={() => setFailedUrl(photo.url)} />
      : <span className="grid h-full place-items-center text-base text-inv-muted">{shelf.photoUpdatedAt ? (photo.isError || failedUrl ? '写真を表示できません' : '写真を読み込み中…') : '写真なし'}</span>}
  </div>;
}
