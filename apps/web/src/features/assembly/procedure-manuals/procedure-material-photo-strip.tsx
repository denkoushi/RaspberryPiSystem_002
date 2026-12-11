import { useEffect, useRef, useState } from 'react';

import { getProcedureKnowledgeImage, getProcedureKnowledgeThumbnail, getProcedureMaterialFile, getProcedureMaterialThumbnail, getProcedureWorkInstructionImage, getProcedureWorkInstructionThumbnail } from '../../../api/client';

import type { ProcedureMaterialPhotoCache } from './procedure-material-photo-cache';

export function MaterialPhoto({ id, alt, cache, knowledge = false, workInstruction = false, compact = false, showZoom = !compact, onZoom }: { id: string; alt: string; cache: ProcedureMaterialPhotoCache; knowledge?: boolean; workInstruction?: boolean; compact?: boolean; showZoom?: boolean; onZoom: (load: () => Promise<Blob>, title: string) => void }) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let request: ReturnType<ProcedureMaterialPhotoCache['request']> | undefined;
    let observer: IntersectionObserver | undefined;
    setUrl(null); setFailed(false);
    const load = () => {
      if (request || cancelled) return;
      const next = cache.request(`${workInstruction ? 'work' : knowledge ? 'knowledge' : 'material'}:${id}`,
        () => workInstruction ? getProcedureWorkInstructionThumbnail(id) : knowledge ? getProcedureKnowledgeThumbnail(id) : getProcedureMaterialThumbnail(id));
      request = next;
      void next.promise.then((objectUrl) => {
        if (cancelled || request !== next) return;
        setUrl(objectUrl); observer?.disconnect();
      }).catch(() => { if (!cancelled && request === next) { setFailed(true); observer?.disconnect(); } });
    };
    if (typeof IntersectionObserver === 'undefined') load();
    else {
      observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) load();
        else { request?.release(); request = undefined; }
      });
      if (cardRef.current) observer.observe(cardRef.current);
    }
    return () => { cancelled = true; observer?.disconnect(); request?.release(); };
  }, [cache, id, knowledge, workInstruction]);
  return <div ref={cardRef} className={`relative flex items-center justify-center bg-gradient-to-br from-[#30404f] to-[#1b222a] ${compact ? 'h-full w-full' : 'aspect-[4/3]'}`}>
    {url ? <img src={url} alt={alt} loading="lazy" className="h-full w-full object-contain" /> : <p className={`${compact ? 'text-xs' : 'text-lg'} text-[#9fadb9]`}>{failed ? '写真を取得できません' : '読込中…'}</p>}
    {showZoom ? <button aria-label={`${alt}を原寸表示`} disabled={!url} className="absolute bottom-2.5 right-2.5 grid h-11 w-11 place-items-center rounded-lg border border-white/50 bg-black/45 text-lg text-white disabled:opacity-40" onClick={() => onZoom(() => workInstruction ? getProcedureWorkInstructionImage(id) : knowledge ? getProcedureKnowledgeImage(id) : getProcedureMaterialFile(id), alt)}>⤢</button> : null}
  </div>;
}

export type CardPhoto = Pick<Parameters<typeof MaterialPhoto>[0], 'id' | 'alt' | 'knowledge' | 'workInstruction'>;

export function MaterialPhotoStrip({ photos, cache, onZoom }: { photos: CardPhoto[] } & Pick<Parameters<typeof MaterialPhoto>[0], 'cache' | 'onZoom'>) {
  const strip = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(0);
  const active = Math.min(page, photos.length - 1);
  if (photos.length === 1) return <MaterialPhoto {...photos[0]} cache={cache} onZoom={onZoom} />;
  const move = (by: number) => {
    const next = (active + by + photos.length) % photos.length;
    if (strip.current) strip.current.scrollLeft = next * strip.current.clientWidth;
    setPage(next);
  };
  const arrowClass = 'grid h-9 w-9 place-items-center rounded text-2xl leading-none';
  return <div className="relative aspect-[4/3]">
    <div ref={strip} className="absolute inset-0 flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain [scrollbar-width:none]" onScroll={({ currentTarget }) => {
      if (currentTarget.clientWidth) setPage(Math.round(currentTarget.scrollLeft / currentTarget.clientWidth));
    }}>
      {photos.map((photo, index) => <div className="h-full w-full shrink-0 snap-start snap-always" key={`${photo.id}:${index}`} aria-hidden={index !== active}>
        <MaterialPhoto {...photo} compact showZoom={index === active} cache={cache} onZoom={onZoom} />
      </div>)}
    </div>
    <div className="absolute left-10 top-1 flex items-center rounded-lg bg-black/70 px-0.5 text-white">
      <button type="button" className={arrowClass} aria-label="前の写真" onClick={() => move(-1)}>‹</button>
      <span className="min-w-[30px] text-center text-sm font-bold tabular-nums">{active + 1}/{photos.length}</span>
      <button type="button" className={arrowClass} aria-label="次の写真" onClick={() => move(1)}>›</button>
    </div>
  </div>;
}
