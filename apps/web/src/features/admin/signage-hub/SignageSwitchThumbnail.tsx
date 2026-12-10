import { useEffect, useState } from 'react';

import { useNearViewportOnce } from '../../../hooks/useNearViewportOnce';

import { loadSignageThumbnail, switchContent } from './signageSwitchApi';
import { useSignageClientImage } from './useSignageClientImage';

import type { LibraryItem, LibrarySource } from './hubModel';

function useThumbnail(source: LibrarySource | undefined, visible: boolean, token?: string) {
  const [url, setUrl] = useState<string>();
  const content = source && switchContent(source);
  const kind = content?.type === 'builtin' ? content.kind : content?.type;
  const id = content?.type === 'builtin' ? content.scheduleId ?? 'default' : content?.id;
  useEffect(() => {
    if (!visible || !kind || !id) return;
    setUrl(undefined);
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void loadSignageThumbnail(kind, id, token, controller.signal).then((blob) => {
      if (!blob || controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch(() => undefined);
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [kind, id, visible, token]);
  return url;
}

const marks: Record<LibraryItem['kind'], string> = { pdf: '▤', web_page: '▣', data: '▥', chat: '▧' };
const builtinMarks: Record<Extract<LibrarySource, { type: 'builtin' }>['kind'], string> = {
  loans: '▦',
  kiosk_leader_order_cards: '▥',
  kiosk_progress_overview: '▰',
  mobile_placement_parts_shelf_grid: '⊞',
  self_inspection_machine_board: '▤',
};

export function SignageSwitchThumbnail({ item, name, token }: { item?: LibraryItem; name: string; token?: string }) {
  const { ref, isNear } = useNearViewportOnce<HTMLSpanElement>({ rootMargin: '0px' });
  const image = useThumbnail(item?.source, isNear, token);
  const mark = item?.source.type === 'builtin' ? builtinMarks[item.source.kind] : item ? marks[item.kind] : '▧';
  return <span ref={ref} className="ss-thumb" role="img" aria-label={name} title={name}>
    {image ? <img src={image} loading="lazy" alt="" /> : <span aria-hidden="true">{mark}</span>}
  </span>;
}

export function SignageSwitchClientThumbnail({ id, refreshToken }: { id: string; refreshToken: number }) {
  const { ref, isNear } = useNearViewportOnce<HTMLSpanElement>({ rootMargin: '0px' });
  const { imageUrl } = useSignageClientImage(isNear ? id : null, 30_000, refreshToken);
  return <span ref={ref} className="ss-thumb" aria-hidden="true">
    {imageUrl ? <img src={imageUrl} loading="lazy" alt="" /> : <span>▣</span>}
  </span>;
}
