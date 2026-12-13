import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

import { useDisconnected, useScheduleSeiban } from '../../../api/hooks/schedule-seibans';
import { haizenShelfName } from '../../kiosk/haizen/haizenShelfName';
import { normalizeMachineName } from '../../kiosk/productionSchedule/machineName';
import { ShelfPhoto } from '../shelfPhoto/ShelfPhoto';
import { haizenSurface, hp } from '../ui/haizenPhoneTokens';
import { useRegisteredShelves } from '../useRegisteredShelves';

import { HaizenConnectionNotice } from './HaizenConnectionNotice';
import { HaizenHeader } from './HaizenHeader';
import { HaizenShelfPhotoViewer } from './HaizenShelfPhotoViewer';
import { formatScheduleDate, scheduleDateColor, scheduleStateColors, scheduleStateLabels, scheduleVerifyPath } from './scheduleDisplay';

import type { SchedulePartState, ScheduleSeibanPart } from '../../../api/domains/schedule-seibans';

export function HaizenScheduleDetail({ embedded = false }: { embedded?: boolean }) {
  const { fseiban } = useParams<{ fseiban: string }>();
  const navigate = useNavigate();
  const query = useScheduleSeiban(fseiban);
  const disconnected = useDisconnected(query);
  const shelves = useRegisteredShelves();
  const [state, setState] = useState<SchedulePartState>('pending');
  const [selectedShelf, setSelectedShelf] = useState<string | null>(null);
  const detail = query.data;
  const parts = detail?.parts.filter(part => part.state === state) ?? [];
  const groups = new Map<string, ScheduleSeibanPart[]>();
  for (const part of detail?.parts ?? []) {
    if (part.state !== 'shelf' || !part.shelfCodeRaw) continue;
    groups.set(part.shelfCodeRaw, [...(groups.get(part.shelfCodeRaw) ?? []), part]);
  }
  const shelfFor = (code: string) => shelves.data?.shelves.find(shelf => shelf.shelfCodeRaw === code) ?? { shelfCodeRaw: code, isStructured: false, displayLabel: groups.get(code)?.[0]?.shelfLabel ?? code };
  const selected = selectedShelf ? shelfFor(selectedShelf) : null;
  const partText = (part: ScheduleSeibanPart) => <><span className="break-all font-mono text-[20px] font-bold">{part.fhincd}</span><span className={`block break-words text-[18px] ${hp.muted}`}>{part.fhinmei}</span></>;
  const surface = haizenSurface(embedded);
  return <section style={surface.style} className={surface.className}>
    <div className={surface.contentClassName}>
      <HaizenHeader title={fseiban ?? '日程'} embedded={embedded} onBack={() => navigate('/kiosk/mobile-placement/schedule-seibans')} />
      {disconnected && <HaizenConnectionNotice readAt={query.dataUpdatedAt} busy={query.isFetching} onRetry={() => void query.refetch()} />}
      {detail && <>
        <div className="px-3.5 pb-3">
          {detail.aliasFseibans.length > 0 && <p className={`break-all font-mono ${hp.muted}`}>{detail.aliasFseibans.join(' / ')}</p>}
          <div className="flex flex-wrap gap-x-3 text-lg font-bold"><time dateTime={detail.partsCompleteDate ?? undefined} style={{ color: scheduleDateColor(detail.partsCompleteDate) }}>{formatScheduleDate(detail.partsCompleteDate)}</time>{detail.sendOutDate && <span>★ {formatScheduleDate(detail.sendOutDate)}</span>}{detail.outsourceMarks.length > 0 && <span>({detail.outsourceMarks.join('')})</span>}</div>
          {detail.machineName && <p className={hp.muted}>{normalizeMachineName(detail.machineName)}</p>}
          {detail.memo && <p className="mt-1 whitespace-pre-wrap break-words">{detail.memo}</p>}
        </div>
        <div role="group" aria-label="部品の状態" className={`gap-2 px-3.5 pb-3 ${embedded ? 'flex' : 'grid grid-cols-4'}`}>
          {(['shelf', 'verified', 'pending', 'done'] as const).map(value => <button type="button" key={value} aria-label={`${scheduleStateLabels[value]} ${detail.counts[value]}`} aria-pressed={state === value} className={`${hp.segment} ${embedded ? '' : '!px-2'}`} onClick={() => setState(value)}><span aria-hidden className="mr-2 inline-block h-2.5 w-2.5 rounded-full" style={{ background: scheduleStateColors[value] }} />{detail.counts[value]}</button>)}
        </div>
      </>}
      {query.isError && !disconnected && <p role="alert" className="px-3.5 text-[var(--hp-ng)]">日程を取得できません</p>}
      <div className={`${hp.list} ${surface.listPadding}`}>
        {state === 'shelf' ? [...groups].sort((a, b) => b[1].length - a[1].length).map(([code, shelfParts]) => {
          const shelf = shelfFor(code);
          return <button type="button" key={code} className="rounded-2xl border border-[var(--hp-line)] bg-[var(--hp-panel)] p-3 text-left" onClick={() => setSelectedShelf(code)}>
            <div className="flex items-center gap-3"><ShelfPhoto shelf={shelf} label={haizenShelfName(shelf)} className="h-20 w-24 shrink-0 rounded-lg" /><strong className="min-w-0 flex-1 break-all text-xl">{haizenShelfName(shelf)}</strong><span className="text-xl font-bold">{shelfParts.length}</span></div>
            <div className="mt-2 space-y-2">{shelfParts.slice(0, 3).map(part => <div key={part.productNo}>{partText(part)}</div>)}{shelfParts.length > 3 && <p className={hp.muted}>+{shelfParts.length - 3}</p>}</div>
          </button>;
        }) : parts.map(part => state === 'done' || embedded
          ? <div key={part.productNo} className={`rounded-xl border border-[var(--hp-line)] p-3.5 ${state === 'done' ? 'opacity-40' : 'bg-[var(--hp-panel)]'}`}>{partText(part)}</div>
          : <button type="button" key={part.productNo} className="flex items-center gap-3 rounded-xl border border-[var(--hp-line)] bg-[var(--hp-panel)] p-3.5 text-left" onClick={() => navigate(scheduleVerifyPath(detail!.fseiban, part.productNo))}><span className="min-w-0 flex-1">{partText(part)}</span><span aria-hidden className={`text-2xl ${hp.muted}`}>›</span></button>)}
        {!query.isError && !disconnected && (state === 'shelf' ? groups.size === 0 : parts.length === 0) && <p className={hp.empty}>{query.isPending ? '読込中…' : '部品はありません'}</p>}
      </div>
    </div>
    {selected && selectedShelf && <HaizenShelfPhotoViewer shelf={selected} onClose={() => setSelectedShelf(null)}><div className="max-h-[40dvh] shrink-0 overflow-y-auto px-3.5">{groups.get(selectedShelf)?.map(part => <div key={part.productNo} className="border-t border-[var(--hp-line)] py-2">{partText(part)}</div>)}</div></HaizenShelfPhotoViewer>}
  </section>;
}
