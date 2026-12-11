import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type RefObject } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';

import { resolveAssemblyOperatorNfc } from '../../../api/client';
import {
  confirmDraftPhoto, createPhotoProcessProcedureDraft, getPhotoDraft, getPhotoDraftImage, listPhotoDraftParts, listPhotoProcessBadges,
  requestPhotoProcessSuggestions,
  type DraftPhoto, type PhotoDraft, type PhotoFieldValue, type ProcessBadge,
} from '../../../api/domains/assembly/photo-process-annotations';
import { useNearViewportOnce } from '../../../hooks/useNearViewportOnce';
import { useArmedNfcRead } from '../../kiosk/inventory/setup/useArmedNfcRead';
import { normalizeFullMachineName, normalizeMachineName, uniqueFullMachineNames } from '../../kiosk/productionSchedule/machineName';
import { normalizeViewerValue } from '../../kiosk/viewer/viewerSearch';
import { SearchKeyboardOverlay } from '../../kiosk/viewer/ViewerSearchOverlay';
import { WorkInstructionEditorIcon } from '../../work-instructions/WorkInstructionEditorControls';
import { kioskAssemblyManualsWorkshopPath, kioskAssemblyProcedureDocumentEditPath } from '../assemblyRoutes';
import { readAssemblyApiErrorMessage } from '../assemblyUiHelpers';

import { PhotoProcessBadgeDialog, photoProcessBadgesKey } from './PhotoProcessBadgeDialog';
import { PhotoProcessMetricsDialog } from './PhotoProcessMetricsDialog';
import { ProcedureMaterialPhotoCache } from './procedure-material-photo-cache';

import './photo-process-draft.css';

const photosPerPage = 4;
const aiValueClass = '!bg-amber-400 !text-slate-950';
const partSearchWords = { all: '', machine: '', number: '', name: '' };
/** Ten 52px keys, their gaps and the panel's padding (ViewerSearchKeyboard compact). */
const partSearchPanelWidth = 604;
const partSearchFields: [keyof typeof partSearchWords, string][] = [['all', 'すべて'], ['machine', '機種名'], ['number', '品番'], ['name', '品名']];
const sources = [
  { id: '', label: '' },
  { id: 'DRAWING', label: '図面' },
  { id: 'PROCEDURE', label: '手順書' },
  { id: 'MEASURED', label: '実測' },
] as const;

const photoKey = ({ rowId, publishedVersionId, step, assetId }: DraftPhoto) => JSON.stringify([rowId, publishedVersionId, step, assetId]);
const draftKey = (part: string, shootingTarget: string) => ['assembly', 'photo-process-draft', part, shootingTarget] as const;

type Selection = Pick<DraftPhoto, 'partNumber' | 'shootingTarget'> & {
  key: string; openedAt: number; sequence: number; photo?: DraftPhoto;
};
type ConfirmInput = Parameters<typeof confirmDraftPhoto>[0];

function ShootingTargetBadge({ target }: { target: string }) {
  const colors = target === '研削' ? 'bg-[#1f3b5c] text-[#9fd0ff]'
    : target === '切削' ? 'bg-[#4a3413] text-[#ffd08a]' : 'bg-[#353c48] text-[#e0e5ec]';
  return <span className={`max-w-[40%] shrink-0 break-words rounded-lg px-3 py-1 text-lg font-extrabold ${colors}`}>{target}</span>;
}

export function PhotoProcessDraftPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedPart = searchParams.get('part') ?? '';
  const shootingTarget = searchParams.get('target') ?? '';
  const part = shootingTarget ? requestedPart : '';
  const [searchingParts, setSearchingParts] = useState(false);
  const [partSearchAnchor, setPartSearchAnchor] = useState({ left: 0, top: 0 });
  const screen = useRef<HTMLElement>(null);
  const partButton = useRef<HTMLButtonElement>(null);
  const [editorSelection, setSelection] = useState<Selection>();
  const selection = editorSelection?.partNumber === part && editorSelection.shootingTarget === shootingTarget
    ? editorSelection : undefined;
  const [showBadges, setShowBadges] = useState(false);
  const [showMetrics, setShowMetrics] = useState(false);
  const [cache] = useState(() => new ProcedureMaterialPhotoCache());
  const side = useRef<HTMLElement>(null);
  const selectedRow = useRef<HTMLButtonElement>(null);
  const scrollOnOpen = useRef(false);
  const sequence = useRef(0);
  const badges = useQuery({ queryKey: photoProcessBadgesKey, queryFn: listPhotoProcessBadges });
  const parts = useQuery({
    queryKey: ['assembly', 'photo-process-parts'],
    queryFn: ({ signal }) => listPhotoDraftParts(signal),
  });
  const partIndex = useMemo(() => (parts.data?.parts ?? []).map((row) => {
    const number = normalizeViewerValue(row.partNumber);
    const name = normalizeViewerValue(row.partName ?? '');
    const machine = row.machineNames.map((value) => normalizeViewerValue(normalizeFullMachineName(value))).join('\n');
    const machineLabel = row.machineNames.map((value) => normalizeMachineName(value)).filter(Boolean).join('、');
    return { row, number, name, machine, machineLabel, all: [machine, number, name].join('\n') };
  }), [parts.data]);
  const draft = useQuery({
    queryKey: draftKey(part, shootingTarget),
    queryFn: ({ signal }) => getPhotoDraft(part, shootingTarget, signal)
      .then((data) => ({ ...data, machineNames: uniqueFullMachineNames(data.machineNames) })),
    enabled: Boolean(part && shootingTarget),
  });
  const photos = draft.data?.photos ?? [];
  const confirmedCount = photos.filter((photo) => photo.confirmation).length;
  const { refetch } = draft;
  const workshop = kioskAssemblyManualsWorkshopPath() + (typeof location.state?.workshopSearch === 'string' ? location.state.workshopSearch : '');

  useEffect(() => () => cache.clear(), [cache]);
  useEffect(() => {
    if (part) void requestPhotoProcessSuggestions(part).catch(() => undefined);
  }, [part]);
  useEffect(() => {
    if (!selection || !scrollOnOpen.current) return;
    scrollOnOpen.current = false;
    const narrow = window.matchMedia?.('(max-width: 1000px)').matches;
    (narrow ? side.current : selectedRow.current)?.scrollIntoView?.({ block: 'nearest' });
  }, [selection]);
  const open = useCallback((photo: DraftPhoto, scroll = true) => {
    const key = photoKey(photo);
    const current = ++sequence.current;
    scrollOnOpen.current = scroll;
    setSelection({ key, partNumber: part, shootingTarget, openedAt: performance.now(), sequence: current });
    void refetch().then(({ data }) => {
      const freshPhoto = data?.photos.find((item) => photoKey(item) === key);
      setSelection((previous) => previous?.sequence === current ? { ...previous, photo: freshPhoto } : previous);
    });
  }, [part, refetch, shootingTarget]);
  useEffect(() => {
    // Opening a part starts on its first unconfirmed photo, as in the agreed mock.
    if (selection || !draft.data || draft.isFetching) return;
    const first = draft.data.photos.find((photo) => !photo.confirmation) ?? draft.data.photos[0];
    if (first) open(first, false);
  }, [draft.data, draft.isFetching, open, selection]);

  const confirmation = useMutation({
    mutationFn: confirmDraftPhoto,
    onMutate: async () => {
      const key = draftKey(part, shootingTarget);
      await queryClient.cancelQueries({ queryKey: key });
      return key;
    },
    onSuccess: (saved, { photo }, key) => {
      if (!key) return;
      const previous = queryClient.getQueryData<PhotoDraft>(key);
      if (!previous) return;
      const updated = previous.photos.map((item) => item.sha256 === photo.sha256 && item.shootingTarget === photo.shootingTarget
        ? { ...item, confirmation: saved } : item);
      queryClient.setQueryData(key, { ...previous, photos: updated });
      if (key[2] !== part || key[3] !== shootingTarget) return;
      const index = updated.findIndex((item) => photoKey(item) === photoKey(photo));
      const next = [...updated.slice(index + 1), ...updated.slice(0, index)].find((item) => !item.confirmation);
      if (next) open(next);
      else setSelection((previous) => previous?.key === photoKey(photo)
        ? { ...previous, photo: { ...photo, confirmation: saved } } : previous);
    },
  });
  const procedure = useMutation({
    mutationFn: createPhotoProcessProcedureDraft,
    onSuccess: ({ documentId }) => {
      // The editor's back button returns to the procedure list, as for any other document.
      navigate(kioskAssemblyProcedureDocumentEditPath(documentId));
    },
  });
  const busy = confirmation.isPending || procedure.isPending;
  const badgeList = badges.data ?? [];
  const openPartSearch = useCallback(() => {
    // The search opens as a panel right under the 品番 button, so the pointer stays near it.
    const box = screen.current?.getBoundingClientRect();
    const button = partButton.current?.getBoundingClientRect();
    if (box && button) {
      const left = Math.max(8, Math.min(button.left - box.left, box.width - partSearchPanelWidth - 8));
      setPartSearchAnchor({ left, top: button.bottom - box.top + (screen.current?.scrollTop ?? 0) + 6 });
    }
    setSearchingParts(true);
  }, []);
  const selectPart = useCallback((partNumber: string, target: string) => {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.set('part', partNumber);
      next.set('target', target);
      return next;
    }, { replace: true, state: location.state });
  }, [location.state, setSearchParams]);
  const legacyMatches = useMemo(() => requestedPart && !shootingTarget
    ? parts.data?.parts.filter((row) => normalizeViewerValue(row.partNumber) === normalizeViewerValue(requestedPart)) : undefined,
  [parts.data, requestedPart, shootingTarget]);
  const legacyTarget = legacyMatches?.length === 1 ? legacyMatches[0].shootingTarget : undefined;
  const ambiguousPart = (legacyMatches?.length ?? 0) > 1 ? requestedPart : undefined;
  useEffect(() => {
    if (legacyTarget && legacyMatches) selectPart(legacyMatches[0].partNumber, legacyTarget);
    if (ambiguousPart) openPartSearch();
  }, [ambiguousPart, legacyMatches, legacyTarget, openPartSearch, selectPart]);

  return (
    <section ref={screen} className="photo-process photo-process-screen" aria-label="写真の工程バッジ">
      <header className="photo-process-top" inert={searchingParts}>
        <Link to={workshop}>戻る</Link>
        <button ref={partButton} type="button" disabled={busy} onClick={() => {
          procedure.reset();
          openPartSearch();
        }}>{part || '品番'}</button>
        {part && <ShootingTargetBadge target={draft.data?.shootingTarget ?? shootingTarget} />}
        {draft.data?.machineNames.map((name) => <span className="photo-process-model" key={name}>{name}</span>)}
        <output className="photo-process-count" aria-label="確定数">{confirmedCount} / {photos.length}</output>
        <button type="button" disabled={!confirmedCount || busy}
          onClick={() => procedure.mutate({ partNumber: part, shootingTarget })}>要領書の下書きを作る</button>
        {procedure.isError && <span role="alert">{readAssemblyApiErrorMessage(procedure.error, '要領書の下書きを作成できませんでした')}</span>}
        <button type="button" disabled={!badges.data || busy} onClick={() => setShowBadges(true)}>バッジ候補</button>
        <button type="button" disabled={busy} onClick={() => setShowMetrics(true)}>集計</button>
        {badges.isError && <span role="alert">{readAssemblyApiErrorMessage(badges.error, 'バッジを取得できませんでした')}</span>}
      </header>
      <div className="photo-process-main" inert={searchingParts}>
        <div className="photo-process-desk">
          {draft.isError && <p role="alert">{readAssemblyApiErrorMessage(draft.error, '下書きを取得できませんでした')}</p>}
          {draft.isLoading && <p role="status">読込中…</p>}
          {draft.data && (photos.length > 0
            ? <DraftPapers draft={draft.data} badges={badgeList} selection={selection?.key}
                selectedRow={selectedRow} cache={cache} disabled={busy} onOpen={(photo) => {
                  confirmation.reset();
                  open(photo);
                }} />
            : <p role="status">写真がありません</p>)}
        </div>
        <aside className="photo-process-side" ref={side} aria-label="写真の確定">
          {selection?.photo && (
            <PhotoEditor key={`${selection.sequence}:${selection.photo.confirmation?.id ?? ''}`} photo={selection.photo} openedAt={selection.openedAt} badges={badgeList} cache={cache}
              busy={busy} error={confirmation.error} onConfirm={(input) => confirmation.mutate(input)} />
          )}
        </aside>
      </div>
      {showBadges && <PhotoProcessBadgeDialog badges={badgeList} onClose={() => setShowBadges(false)} />}
      {showMetrics && <PhotoProcessMetricsDialog onClose={() => setShowMetrics(false)} />}
      {searchingParts && <div className="photo-process-part-search">
        <button type="button" tabIndex={-1} aria-label="閉じる" className="photo-process-part-search-backdrop"
          style={{ top: partSearchAnchor.top - 6 }} onClick={() => setSearchingParts(false)} />
        <div role="dialog" aria-label="品番を探す" className="photo-process-part-search-panel"
          style={{ left: partSearchAnchor.left, top: partSearchAnchor.top, maxHeight: `calc(100% - ${partSearchAnchor.top + 8}px)` }}>
        <SearchKeyboardOverlay compact fields={partSearchFields} index={partIndex} initialWords={ambiguousPart ? { ...partSearchWords, number: ambiguousPart } : partSearchWords}
          onClose={() => setSearchingParts(false)}
          renderHit={({ row, machineLabel }) => (
            <button key={JSON.stringify([row.partNumber, row.shootingTarget])} type="button" disabled={busy}
              className="flex w-full items-center justify-between gap-3 border-b border-inv-line px-3.5 py-2 text-left text-inv-text"
              onClick={() => {
                selectPart(row.partNumber, row.shootingTarget);
                setSelection(undefined);
                confirmation.reset();
                setSearchingParts(false);
              }}>
              <span className="min-w-0">
                <span className="block truncate text-xl font-black">{row.partName || '—'}</span>
                <span className="text-[15px] text-inv-muted">
                  <b className="font-mono text-inv-text">{row.partNumber}</b>{machineLabel && `\u3000${machineLabel}`}
                </span>
              </span>
              <ShootingTargetBadge target={row.shootingTarget} />
            </button>
          )} />
        {parts.isPending && <p className="absolute left-4 top-3 z-20" role="status">読込中…</p>}
        {parts.isLoadingError && <p className="absolute left-4 top-3 z-20" role="alert">
          {readAssemblyApiErrorMessage(parts.error, '品番を取得できませんでした')}
        </p>}
        </div>
      </div>}
    </section>
  );
}

function DraftPapers({ draft, badges, selection, selectedRow, cache, disabled, onOpen }: {
  draft: PhotoDraft;
  badges: ProcessBadge[];
  selection?: string;
  selectedRow: RefObject<HTMLButtonElement | null>;
  cache: ProcedureMaterialPhotoCache;
  disabled: boolean;
  onOpen: (photo: DraftPhoto) => void;
}) {
  const pages = Math.ceil(draft.photos.length / photosPerPage);
  const byId = new Map(badges.map((badge) => [badge.id, badge]));
  return Array.from({ length: pages }, (_, page) => {
    const start = page * photosPerPage;
    const photos = draft.photos.slice(start, start + photosPerPage);
    return (
      <section key={page} className="photo-process-paper" aria-label={`下書き ${page + 1}/${pages}`}>
        <header className="photo-process-paper-header">
          <b>{draft.partNumber}{draft.partName && `\u3000${draft.partName}`}{`\u3000${draft.shootingTarget}`}</b>
          <span>{draft.machineNames.join('・')}</span>
          <span>{page + 1}/{pages}</span>
        </header>
        {photos.map((photo) => {
          const key = photoKey(photo);
          const active = selection === key;
          const saved = photo.confirmation;
          const badge = saved ? byId.get(saved.badgeId) : undefined;
          const values = badge?.fields.flatMap((field) => {
            const value = saved?.values.find((item) => item.fieldId === field.id)?.value;
            return value ? [`${field.name} ${value}${field.unit}`] : [];
          }) ?? [];
          return (
            <div className="photo-process-paper-step" key={key}>
              <button ref={active ? selectedRow : undefined} type="button" className="photo-process-row"
                aria-label={`${photo.shootingTarget} 手順${photo.step}`} aria-current={active} disabled={disabled} onClick={() => onOpen(photo)}>
                <DraftImage assetId={photo.assetId} cache={cache} />
                <span className="photo-process-paper-text">
                  <span className="photo-process-paper-badge">
                    <b>{photo.step}</b>
                    <span className="photo-process-pill" style={badge ? { backgroundColor: badge.color } : undefined}>{badge?.name ?? '未'}</span>
                    {saved && <span className="photo-process-check" aria-label="確定済み">✓</span>}
                  </span>
                  <span className={saved?.text ? undefined : 'photo-process-memo'}>{saved?.text || photo.memo}</span>
                  {values.length > 0 && <span className="photo-process-values">{values.join('\u3000')}</span>}
                </span>
              </button>
            </div>
          );
        })}
      </section>
    );
  });
}

function DraftImage({ assetId, cache, expanded = false }: { assetId: string; cache: ProcedureMaterialPhotoCache; expanded?: boolean }) {
  const { ref, isNear } = useNearViewportOnce<HTMLSpanElement>({ rootMargin: '0px', enabled: !expanded });
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!isNear) return;
    let active = true;
    const size = expanded ? 'large' : 'card';
    const request = cache.request(`${size}:${assetId}`, () => getPhotoDraftImage(assetId, size));
    void request.promise.then((objectUrl) => { if (active) setUrl(objectUrl); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; request.release(); };
  }, [assetId, cache, expanded, isNear]);

  return <span className="photo-process-image" ref={ref}>
    {url ? <img src={url} alt={expanded ? '作業指示の写真' : ''} /> : failed ? '写真を取得できません' : null}
  </span>;
}

function PhotoEditor({ photo, openedAt, badges, cache, busy, error, onConfirm }: {
  photo: DraftPhoto;
  openedAt: number;
  badges: ProcessBadge[];
  cache: ProcedureMaterialPhotoCache;
  busy: boolean;
  error: unknown;
  onConfirm: (input: ConfirmInput) => void;
}) {
  const formId = useId();
  const [suggestion] = useState(() => {
    const proposed = photo.confirmation ? null : photo.suggestion;
    return proposed?.badgeId === null && proposed.values.length === 0 ? null : proposed;
  });
  const initial = photo.confirmation ?? suggestion;
  const [badgeId, setBadgeId] = useState(initial?.badgeId ?? undefined);
  const [text, setText] = useState(initial?.text || photo.memo);
  const [values, setValues] = useState<Record<string, PhotoFieldValue>>(
    () => Object.fromEntries(initial?.values.map(({ fieldId, definitionVersion, value, source }) =>
      [fieldId, { fieldId, definitionVersion, value, source }]) ?? []),
  );
  const [editedFields, setEditedFields] = useState(() => new Set<string>());
  const [editedText, setEditedText] = useState(false);
  const [reselectedBadge, setReselectedBadge] = useState(false);
  const [armed, setArmed] = useState(false);
  const [scannedEmployee, setScannedEmployee] = useState<{ uid: string; name: string }>();
  const [employeeError, setEmployeeError] = useState<string>();
  const tag = useArmedNfcRead(armed);
  useEffect(() => {
    if (!tag) return;
    let active = true;
    void resolveAssemblyOperatorNfc(tag.uid).then((employee) => {
      if (active) setScannedEmployee({ uid: tag.uid, name: employee.displayName });
    }).catch(() => {
      if (active) setEmployeeError('社員タグを確認できませんでした');
    }).finally(() => { if (active) setArmed(false); });
    return () => { active = false; };
  }, [tag]);

  const badge = badges.find((item) => item.id === badgeId);
  const fields = badge?.fields.filter((field) => !field.retired) ?? [];
  const visibleChecks = reselectedBadge ? [] : suggestion?.checks ?? [];
  const fieldValue = (field: (typeof fields)[number]): PhotoFieldValue => values[field.id] ?? {
    fieldId: field.id, definitionVersion: field.definitionVersion, value: '', source: null,
  };

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!badge?.enabled || busy) return;
    onConfirm({
      photo, badgeId: badge.id, text,
      values: fields.map((field) => ({ ...fieldValue(field), definitionVersion: field.definitionVersion })),
      elapsedSeconds: Math.max(0, Math.floor((performance.now() - openedAt) / 1000)),
      ...(scannedEmployee && { employeeTagUid: scannedEmployee.uid }),
      ...(suggestion && { aiSuggestion: {
        badgeId: suggestion.badgeId, text: suggestion.text, generator: suggestion.generator,
        values: suggestion.values.map(({ fieldId, definitionVersion, value, source }) =>
          ({ fieldId, definitionVersion, value, source })),
      } }),
    });
  }

  return (
    <form onSubmit={submit}>
      <DraftImage assetId={photo.assetId} cache={cache} expanded />
      <p className="photo-process-step-label">{photo.shootingTarget}・手順{photo.step}{'\u3000'}{photo.memo}</p>
      <div className="photo-process-pick">
        {badges.filter((item) => item.enabled).map((item) => (
          <button type="button" key={item.id} disabled={busy} aria-pressed={item.id === badgeId}
            style={item.id === badgeId ? { backgroundColor: item.color } : undefined}
            onClick={() => {
              setBadgeId(item.id);
              setReselectedBadge(true);
            }}>{item.name}</button>
        ))}
      </div>
      {visibleChecks.filter(({ fieldId }) => fieldId === null).map(({ reason }) =>
        <p className="text-sm text-red-400" key={reason}>{reason}</p>)}
      {fields.map((field) => {
        const value = fieldValue(field);
        const id = `${formId}-${field.id}`;
        const filledByAi = !editedFields.has(field.id) && suggestion?.values.some(({ fieldId }) => fieldId === field.id);
        const checks = editedFields.has(field.id) ? [] : visibleChecks.filter(({ fieldId }) => fieldId === field.id);
        return (
          <div className="photo-process-field" key={field.id}>
            <label htmlFor={id}>{field.name}</label>
            <input id={id} value={value.value} maxLength={500} disabled={busy || !badge?.enabled}
              className={filledByAi ? aiValueClass : undefined}
              aria-describedby={checks.length ? `${id}-checks` : undefined}
              onChange={(event) => {
                setEditedFields((previous) => new Set(previous).add(field.id));
                setValues({ ...values, [field.id]: { ...value, value: event.target.value } });
              }} />
            <span>{field.unit}</span>
            <select aria-label={`${field.name}の出どころ`} value={value.source ?? ''} disabled={busy || !badge?.enabled}
              onChange={(event) => {
                const source = sources.find((item) => item.id === event.target.value)?.id || null;
                setEditedFields((previous) => new Set(previous).add(field.id));
                setValues({ ...values, [field.id]: { ...value, source } });
              }}>
              {sources.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
            {checks.length > 0 && <div id={`${id}-checks`} className="col-span-full text-sm text-red-400">
              {checks.map(({ reason }) => <p key={reason}>{reason}</p>)}
            </div>}
          </div>
        );
      })}
      {badge && <textarea aria-label="文章" value={text} maxLength={5000} disabled={busy}
        className={suggestion?.text && !editedText ? aiValueClass : undefined}
        onChange={(event) => {
          setEditedText(true);
          setText(event.target.value);
        }} />}
      {employeeError && <p role="status">{employeeError}</p>}
      {Boolean(error) && <p role="alert">{readAssemblyApiErrorMessage(error, '確定できませんでした')}</p>}
      <div className="photo-process-actions">
        <button type="button" aria-label="社員タグ" title="社員タグ" aria-pressed={armed || Boolean(scannedEmployee)} disabled={busy}
          onClick={() => {
            setEmployeeError(undefined);
            setScannedEmployee(undefined);
            setArmed(!armed && !scannedEmployee);
          }}>
          <WorkInstructionEditorIcon name="nfc" className="h-6 w-6" />
          {scannedEmployee?.name}
        </button>
        <button type="submit" disabled={busy || !badge?.enabled}>確定</button>
      </div>
    </form>
  );
}
