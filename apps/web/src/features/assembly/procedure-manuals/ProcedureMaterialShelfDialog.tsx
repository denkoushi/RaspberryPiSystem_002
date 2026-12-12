import { isAxiosError } from 'axios';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { semanticSearchProcedureMaterials, createProcedureMaterialDocument, importProcedureWorkInstructions, discardProcedureMaterial, importProcedureKnowledge, ingestProcedureMaterialsGmail, restoreProcedureMaterial, unplaceProcedureMaterial } from '../../../api/client';
import { Button } from '../../../components/ui/Button';
import { Dialog } from '../../../components/ui/Dialog';
import { Input } from '../../../components/ui/Input';
import { matchesViewerSearch, normalizeViewerWords } from '../../kiosk/viewer/viewerSearch';
import { SearchKeyboardPanel } from '../../kiosk/viewer/ViewerSearchOverlay';
import { readAssemblyApiErrorMessage } from '../assemblyUiHelpers';

import { groupMaterials, groupShelfCards, groupWorkInstructionCandidates, materialSource, shelfItemId } from './procedure-material-grouping';
import { ProcedureMaterialPhotoCache } from './procedure-material-photo-cache';
import { MaterialPhoto, MaterialPhotoStrip } from './procedure-material-photo-strip';
import { emptyShelfFilters, emptyShelfWords, prefetchShelfWorkInstructions, filterShelfKnowledge, filterShelfMaterials, filterShelfWorkInstructions, indexShelfItem, ShelfFilterChips, ShelfHighlight, normalizeShelfQuery, shelfAlnumRows, shelfItemBody, shelfKanaFields, shelfMailBodies, shelfMachineNames, shelfPartNumber, shelfSearchFields, shelfTabLabels, shelfTabs, useShelfLists, workHasDates } from './procedure-material-shelf-search';
import { MaterialSplitContents, MaterialSplitLoadingChip, useMaterialSplitSuggestions } from './procedure-material-split-suggestions';

import type { ShelfItem } from './procedure-material-grouping';
import type { CardPhoto } from './procedure-material-photo-strip';
import type { ShelfFilters, ShelfTab, ShelfResources, ShelfSearchTab, ShelfSearchWords } from './procedure-material-shelf-search';
import type { ProcedureWorkInstructionCandidate, ProcedureKnowledgeCandidate, ProcedureKnowledgeImportResult, ProcedureMaterialDto, ProcedureMaterialIngestResult } from './procedure-material-types';
import type { ReactNode } from 'react';
function MaterialCard({ title, label = title, query = '', source, date, checked, disabled, onChange, children, detail, semantic = false, tab, multiPhoto }: {
  title: string; query?: string | string[]; source: string; date?: string; checked: boolean; disabled: boolean;
  onChange: (checked: boolean) => void; children?: ReactNode; detail?: ReactNode; semantic?: boolean;
  label?: string; tab?: string; multiPhoto?: boolean;
}) {
  return <li onClick={(event) => {
    if (!disabled && event.target instanceof Element && !event.target.closest('button,input')) onChange(!checked);
  }} className={`relative overflow-hidden rounded-xl border border-[#344252] bg-[#1b222a] ${disabled ? '' : 'cursor-pointer'} ${checked ? 'outline outline-[3px] -outline-offset-[3px] outline-[#3ba776]' : ''}`}>
    {children}
    {tab || semantic ? <div className="pointer-events-none absolute right-2.5 top-2.5 flex flex-wrap justify-end gap-1">
      {tab ? <span className="rounded-full border border-[#344252] bg-[#161c22]/90 px-2.5 py-0.5 text-sm font-bold">{tab}</span> : null}
      {semantic ? <span className="rounded-full bg-[#e2b44c] px-2.5 py-0.5 text-sm font-bold text-[#1f1703]"><span aria-hidden="true">✦</span> 意味</span> : null}
    </div> : null}
    <input type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} className={`absolute left-2.5 top-2.5 cursor-pointer accent-[#3ba776] disabled:cursor-default ${multiPhoto ? 'h-[22px] w-[22px]' : 'h-11 w-11'}`} />
    <b className={`block px-3 pb-0.5 pt-2.5 text-[19px] text-[#eef3f6] [overflow-wrap:anywhere] ${children ? '' : `min-h-14 pl-16 ${tab || semantic ? 'pr-28' : ''}`}`}><ShelfHighlight text={title} query={query} /></b>
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-3 pb-1 text-[17px] text-[#9fadb9]">
      <span className="shrink-0 rounded-full border border-[#344252] px-2 py-0.5 text-sm">{source}</span>
      {date ? <time className="shrink-0" dateTime={date}>{new Date(date).toLocaleString('ja-JP', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</time> : null}
    </div>
    {detail ? <div className="whitespace-pre-wrap px-3 pb-2 text-sm text-[#9fadb9] [overflow-wrap:anywhere]">{detail}</div> : null}
  </li>;
}
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // The kiosk may be served without a secure context, where the async clipboard API is unavailable.
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try { return document.execCommand('copy'); } catch { return false; } finally { area.remove(); }
  }
}
function CopyNoteButton({ text }: { text: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  useEffect(() => {
    if (copied === null) return undefined;
    const timer = window.setTimeout(() => setCopied(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return <button type="button" title={text} className="relative h-9 rounded-lg border border-[#344252] px-3 text-[15px] font-normal text-[#9fadb9] before:absolute before:-inset-y-1 before:inset-x-0" onClick={(event) => { event.stopPropagation(); void copyText(text).then(setCopied); }}>
    {copied === null ? 'メモをコピー' : copied ? 'コピーしました' : 'コピーできません'}
  </button>;
}
function MaterialBundle({ title, subtitle, count, photoCount, open, onToggle, onSelectAll, disabled, children, judging = false, note }: {
  title: string; subtitle: string; count: number; photoCount?: boolean; open: boolean;
  onToggle: () => void; onSelectAll?: () => void; disabled: boolean; children: ReactNode; judging?: boolean; note?: string | null;
}) {
  return <details open={open} className="rounded-xl border border-[#344252] bg-[#1b222a]">
    <summary role="button" tabIndex={0} onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onToggle(); } }} aria-expanded={open} className="grid min-h-[52px] cursor-pointer list-none grid-cols-[28px_minmax(0,1fr)_auto_auto_auto] items-center gap-3 px-3.5 text-[19px] font-bold [&::-webkit-details-marker]:hidden" onClick={(event) => { event.preventDefault(); onToggle(); }}>
      <span aria-hidden="true" className="text-sm text-[#9fadb9]">{open ? '▼' : '▶'}</span>
      <span className="min-w-0">{title} <span className="text-base font-medium text-[#9fadb9]">{subtitle}</span>{judging ? <MaterialSplitLoadingChip /> : null}</span>
      <span className="rounded-full bg-[#27313b] px-3 py-0.5 text-base font-semibold tabular-nums">{count} {photoCount ? '枚' : '件'}</span>
      {note ? <CopyNoteButton text={note} /> : <span />}
      {onSelectAll ? <button type="button" disabled={disabled} className="relative h-9 rounded-lg border border-[#344252] px-3 text-[15px] font-normal text-[#9fadb9] before:absolute before:-inset-y-1 before:inset-x-0 disabled:opacity-40" onClick={(event) => { event.stopPropagation(); onSelectAll(); }}>束を全部選ぶ</button> : null}
    </summary>
    {open ? children : null}
  </details>;
}
const shelfSizeKey = 'procedure-material-shelf-size';
type ShelfSize = 'small' | 'medium' | 'large';
const shelfColumns = { small: 6, medium: 4, large: 3 };
const emptyMaterials: ProcedureMaterialDto[] = [];
const emptyWork: ProcedureWorkInstructionCandidate[] = [];
const emptyKnowledge: ProcedureKnowledgeCandidate[] = [];
const tabsWithAll = [['all', 'すべて'], ...shelfTabs] as const;
const materialTabs = ['unplaced', 'app', 'placed'] as const;
const MAX_SHOWN_HITS = 100;
const unplacedTab = (material: ProcedureMaterialDto) => material.origin === 'APP' ? 'app' : 'unplaced';
export function ProcedureMaterialShelfDialog({ resources, onClose, onSelect, onCreatedDocument, mode = 'place' }: { resources?: ShelfResources; onCreatedDocument?: (documentId: string) => void; onClose: () => void; onSelect?: (material: ProcedureMaterialDto) => Promise<void>; mode?: 'place' | 'replace' }) {
  const selectionMode = Boolean(onSelect);
  const [size, setSize] = useState<ShelfSize>(() => {
    try { const saved = localStorage.getItem(shelfSizeKey); if (saved === 'small' || saved === 'large') return saved; } catch { /* Storage is optional on kiosks. */ }
    return 'medium';
  });
  const changeSize = (next: ShelfSize) => {
    setSize(next);
    try { localStorage.setItem(shelfSizeKey, next); } catch { /* Keep the in-memory setting. */ }
  };
  const [lightbox, setLightbox] = useState<{ url: string | null; title: string; failed?: boolean } | null>(null);
  const [ownPhotoCache] = useState(() => new ProcedureMaterialPhotoCache());
  const photoCache = resources?.photos ?? ownPhotoCache;
  const zoomSequence = useRef(0);
  useEffect(() => () => { ownPhotoCache.clear(); zoomSequence.current++; }, [ownPhotoCache]);
  useEffect(() => () => { if (resources) prefetchShelfWorkInstructions(resources); }, [resources]);
  useEffect(() => { const url = lightbox?.url; return () => { if (url) URL.revokeObjectURL(url); }; }, [lightbox?.url]);
  const [discardConfirm, setDiscardConfirm] = useState(false);
  const closeLightbox = () => { zoomSequence.current++; setLightbox(null); };
  const zoom = (load: () => Promise<Blob>, title: string) => {
    const sequence = ++zoomSequence.current;
    setLightbox({ url: null, title });
    void load().then((blob) => { if (sequence === zoomSequence.current) setLightbox({ url: URL.createObjectURL(blob), title }); })
      .catch(() => { if (sequence === zoomSequence.current) setLightbox({ url: null, title, failed: true }); });
  };
  const toggleSelected = (ids: string[], checked: boolean, single = mode === 'replace') => {
    setDiscarded([]);
    setSelected((current) => checked ? single ? ids.slice(0, 1) : [...new Set([...current, ...ids])] : current.filter((id) => !ids.includes(id)));
  };
  const [q, setQ] = useState('');
  const [state, setState] = useState<ShelfTab>('unplaced');
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [words, setWords] = useState(emptyShelfWords);
  const keyboardButton = useRef<HTMLButtonElement>(null);
  const [keyboardReset, setKeyboardReset] = useState(0);
  const keyboardLabel = shelfSearchFields.flatMap(([field, label]) => words[field] ? [field === 'all' ? words[field] : `${label} ${words[field]}`] : []).join('・');
  const crossSearch = Boolean(keyboardLabel) && state !== 'discarded';
  const [composing, setComposing] = useState(false);
  const query = q.trim();
  const [shownHits, setShownHits] = useState(MAX_SHOWN_HITS);
  const listRef = useRef<HTMLDivElement>(null);
  const resetHits = () => {
    setShownHits(MAX_SHOWN_HITS);
    if (listRef.current) listRef.current.scrollTop = 0;
  };
  const [filters, setFilters] = useState<ShelfFilters>(emptyShelfFilters);
  const filtered = Boolean(filters.sources.length || filters.kinds.length || filters.days);
  const [openGroups, setOpenGroups] = useState<Map<string, boolean>>(() => new Map());
  useEffect(() => { setOpenGroups(new Map()); }, [state]);
  const [selected, setSelected] = useState<string[]>([]);
  const [discarded, setDiscarded] = useState<string[]>([]);
  useEffect(() => { setDiscarded([]); }, [state, words, filters]);
  const closeShelf = () => { setDiscarded([]); onClose(); };
  const [knowledgeResult, setKnowledgeResult] = useState<ProcedureKnowledgeImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdMessage, setCreatedMessage] = useState<string | null>(null);
  const [result, setResult] = useState<ProcedureMaterialIngestResult | null>(null);
  const lists = useShelfLists(state, resources);
  const [semanticResult, setSemanticResult] = useState<(Awaited<ReturnType<typeof semanticSearchProcedureMaterials>> & { query: string }) | null>(null);
  const [semanticLoading, setSemanticLoading] = useState(false);
  const [semanticError, setSemanticError] = useState<string | null>(null);
  const semanticSequence = useRef(0);
  const resetSemantic = useCallback(() => { semanticSequence.current++; setSemanticResult(null); setSemanticLoading(false); setSemanticError(null); }, []);
  useEffect(() => resetSemantic, [resetSemantic]);
  const refreshLists = (tabs: Iterable<Exclude<ShelfTab, 'all'>>) => {
    resetSemantic();
    lists.refresh(tabs);
  };
  const changeTab = (value: ShelfTab) => {
    resetSemantic();
    if (state !== value && (!crossSearch || value === 'discarded')) {
      setSelected([]); setError(null); retained.current.clear();
    }
    if (value === 'discarded') setKeyboardOpen(false);
    if (state !== value) resetHits();
    lists.retry(value);
    setState(value);
  };
  const changeWords = (next: ShelfSearchWords) => {
    const searching = Object.values(next).some(Boolean);
    resetSemantic();
    setWords(next);
    resetHits();
    if (searching && !crossSearch) setState('all');
    if (!searching && state === 'all') setState('unplaced');
  };
  const semanticActive = Boolean(semanticResult && semanticResult.mode !== 'lexical');
  const semanticScope = state === 'all' ? 'unplaced' : state === 'unplaced' || state === 'placed' ? state : null;
  const materialQuery = semanticResult?.query ?? '';
  const isVisibleMaterial = useCallback((material: ProcedureMaterialDto) => !selectionMode || material.origin !== 'APP' || !material.nameId?.trim(), [selectionMode]);
  const fetchedMaterials = semanticResult?.items ?? lists.data?.materials ?? emptyMaterials;
  const materials = useMemo(() => fetchedMaterials.filter(isVisibleMaterial), [fetchedMaterials, isVisibleMaterial]);
  const materialGroups = groupMaterials(state === 'app' ? filterShelfMaterials(materials, filters) : materials);
  const splitSuggestions = useMaterialSplitSuggestions(materialGroups, openGroups,
    !crossSearch && !filtered && !semanticResult && !semanticLoading && !lists.loading && (state === 'unplaced' || state === 'placed'));
  const knowledge = lists.data?.knowledge;
  const workInstructions = lists.data?.workInstructions;
  const { base } = lists;
  const crossItems = useMemo(() => {
    const materialItems = (tab: typeof materialTabs[number]) => {
      const initial = base.data[tab]?.materials ?? emptyMaterials;
      if (!semanticResult || tab !== semanticScope) return filterShelfMaterials(initial.filter(isVisibleMaterial), filters);
      const byId = new Map(initial.map((material) => [material.id, material]));
      return filterShelfMaterials(materials
        .filter((material) => tab === 'placed' || material.origin !== 'APP')
        .map((material) => byId.get(material.id) ?? material), filters);
    };
    return {
      unplaced: materialItems('unplaced'), app: materialItems('app'), placed: materialItems('placed'),
      knowledge: filterShelfKnowledge(base.data.knowledge?.knowledge?.items ?? emptyKnowledge, filters),
      workInstruction: filterShelfWorkInstructions(base.data.workInstruction?.workInstructions?.items ?? emptyWork, filters),
    };
  }, [base, filters, isVisibleMaterial, materials, semanticResult, semanticScope]);
  const mailBodies = useMemo(() => shelfMailBodies([...materialTabs.flatMap((tab) => base.data[tab]?.materials ?? emptyMaterials), ...materials]), [base, materials]);
  const crossIndex = useMemo(() => shelfTabs.flatMap(([tab]) => crossItems[tab].map((item) =>
    indexShelfItem(item, tab, mode === 'replace', mailBodies))), [crossItems, mode, mailBodies]);
  const crossHits = useMemo(() => {
    const hits = new Map<ShelfSearchTab, Set<string>>();
    if (!crossSearch) return hits;
    const needles = normalizeViewerWords(words, normalizeShelfQuery);
    for (const entry of crossIndex) {
      if (!matchesViewerSearch(entry, needles)) continue;
      const cards = hits.get(entry.tab) ?? new Set();
      cards.add(entry.card);
      hits.set(entry.tab, cards);
    }
    return hits;
  }, [crossIndex, crossSearch, words]);
  const loading = crossSearch ? base.loading : lists.loading;
  const listError = crossSearch ? base.error : lists.error;
  const semanticEnabled = Boolean(semanticScope) && (query.length >= 2 || semanticActive) && !composing && !busy && !semanticLoading;
  const searchSemantic = async () => {
    if (!semanticEnabled || !semanticScope) return;
    if (semanticActive && (query === materialQuery || query.length < 2)) { resetSemantic(); resetHits(); return; }
    const sequence = ++semanticSequence.current;
    resetHits();
    setSemanticLoading(true); setSemanticError(null);
    try {
      const next = await semanticSearchProcedureMaterials({ q: query, state: semanticScope });
      if (sequence !== semanticSequence.current) return;
      if (next.available) setSemanticResult({ ...next, query });
      else { setSemanticResult(null); setSemanticError('意味で探すは今使えません'); }
    } catch (e) {
      if (sequence !== semanticSequence.current) return;
      setSemanticResult(null); setSemanticError(isAxiosError(e) && e.response?.status === 429 ? '少し待ってからもう一度押してください' : '意味で探すは今使えません');
    } finally { if (sequence === semanticSequence.current) setSemanticLoading(false); }
  };
  const visibleMaterials = filterShelfMaterials(materials, filters);
  const visibleKnowledge = filterShelfKnowledge(knowledge?.items ?? [], filters);
  const visibleWork = filterShelfWorkInstructions(workInstructions?.items ?? [], filters);
  const crossVisible = useMemo(() => crossSearch ? shelfTabs.flatMap(([tab]) => (state === 'all' || state === tab)
    ? groupShelfCards<ShelfItem>(crossItems[tab], mode === 'replace', crossHits.get(tab) ?? new Set()).map((card) => ({ card, tab }))
    : []) : [], [crossHits, crossItems, crossSearch, mode, state]);
  const visibleItems = crossSearch ? crossVisible.flatMap(({ card }) => card) : state === 'knowledge' ? visibleKnowledge : state === 'workInstruction' ? visibleWork : visibleMaterials;
  const visibleIds = new Set(visibleItems.map(shelfItemId));
  const visibleSelected = selected.filter((id) => visibleIds.has(id));
  const hiddenSelectedCount = selected.length - visibleSelected.length;
  const discardIds = new Set(visibleItems.flatMap((item) => 'id' in item && !item.documentId && !item.placedAt && !item.discardedAt ? [item.id] : []));
  const discardSelectedIds = visibleSelected.filter((id) => discardIds.has(id));
  const discardReady = !loading && !semanticLoading && discardSelectedIds.length > 0;
  const visibleCount = crossSearch ? crossVisible.length : visibleItems.length;
  const retained = useRef(new Map<string, { material?: ProcedureMaterialDto; knowledge?: ProcedureKnowledgeCandidate; work?: ProcedureWorkInstructionCandidate }>());
  useEffect(() => {
    for (const tab of materialTabs) {
      for (const material of base.data[tab]?.materials ?? []) retained.current.set(material.id, { material });
    }
    for (const candidate of base.data.knowledge?.knowledge?.items ?? []) retained.current.set(candidate.candidateKey, { knowledge: candidate });
    for (const candidate of base.data.workInstruction?.workInstructions?.items ?? []) retained.current.set(candidate.candidateKey, { work: candidate });
    for (const material of materials) retained.current.set(material.id, { material });
    for (const candidate of knowledge?.items ?? []) retained.current.set(candidate.candidateKey, { knowledge: candidate });
    for (const candidate of workInstructions?.items ?? []) retained.current.set(candidate.candidateKey, { work: candidate });
  }, [base, materials, knowledge, workInstructions, state]);
  const importWork = selected.flatMap((id) => {
    const candidate = retained.current.get(id)?.work;
    return candidate ? [{ candidateKey: candidate.candidateKey, partNumber: candidate.partNumber, shootingTarget: candidate.shootingTarget }] : [];
  });
  const importKnowledge = selected.filter((id) => retained.current.get(id)?.knowledge);
  const selectedMaterials = selected.filter((id) => retained.current.get(id)?.material);

  const importSelected = async () => {
    setBusy(true); setError(null); setKnowledgeResult(null);
    const next: ProcedureKnowledgeImportResult = { imported: 0, duplicate: 0, failed: [] };
    let completed = false;
    const changed = new Set<ShelfSearchTab>();
    const importBatch = async (tab: ShelfSearchTab, ids: string[], submit: () => Promise<ProcedureKnowledgeImportResult>) => {
      if (!ids.length) return;
      const result = await submit();
      completed = true;
      if (result.imported || result.duplicate) changed.add(tab);
      if (result.imported) changed.add('unplaced');
      next.imported += result.imported;
      next.duplicate += result.duplicate;
      next.failed.push(...result.failed);
      setSelected((current) => current.filter((id) => !ids.includes(id)));
    };
    try {
      await importBatch('workInstruction', importWork.map(({ candidateKey }) => candidateKey), () => importProcedureWorkInstructions(importWork));
      await importBatch('knowledge', importKnowledge, () => importProcedureKnowledge(importKnowledge));
      if (!crossSearch && !next.failed.length) { setQ(''); changeTab('unplaced'); }
    } catch (e) { setError(isAxiosError(e) && e.response?.status === 403 ? '権限がありません' : readAssemblyApiErrorMessage(e, '取込に失敗しました')); }
    finally {
      if (completed) setKnowledgeResult(next);
      if (changed.size) refreshLists(changed);
      setBusy(false);
    }
  };
  const runNow = async () => {
    setBusy(true); setError(null); setResult(null);
    try {
      const result = await ingestProcedureMaterialsGmail();
      setResult(result);
      if (result.shelfOrigins?.length) refreshLists(result.shelfOrigins.map((origin) => origin === 'APP' ? 'app' : 'unplaced'));
    }
    catch (e) { setError(isAxiosError(e) && e.response?.status === 403 ? '権限がありません' : readAssemblyApiErrorMessage(e, '取込に失敗しました')); }
    finally { setBusy(false); }
  };
  const createDocument = async (material: ProcedureMaterialDto) => {
    if (busy) return;
    setBusy(true); setError(null); setCreatedMessage(null);
    try {
      const document = await createProcedureMaterialDocument(material.id);
      setCreatedMessage(`要領書『${document.name}』を作成しました`);
      setSelected((ids) => ids.filter((id) => id !== material.id));
      refreshLists([unplacedTab(material), 'placed']);
      onCreatedDocument?.(document.id);
    } catch (e) { setError(isAxiosError(e) && e.response?.status === 403 ? '権限がありません' : readAssemblyApiErrorMessage(e, '要領書を作成できません')); }
    finally { setBusy(false); }
  };
  const restoreCards = async (items: ProcedureMaterialDto[]) => {
    setBusy(true); setError(null);
    const changed = new Set<Exclude<ShelfTab, 'all'>>();
    try {
      for (const material of items) {
        const placed = material.documentId || material.placedAt;
        if (placed) await unplaceProcedureMaterial(material.id);
        else await restoreProcedureMaterial(material.id);
        changed.add(unplacedTab(material));
        changed.add(placed ? 'placed' : 'discarded');
      }
    } catch (e) { setError(isAxiosError(e) && e.response?.status === 403 ? '権限がありません' : readAssemblyApiErrorMessage(e, '素材を変更できません')); }
    finally {
      if (changed.size) refreshLists(changed);
      setBusy(false);
    }
  };
  const placeSelected = async () => {
    if (!onSelect || busy) return;
    setBusy(true); setError(null);
    const changed = new Set<ShelfSearchTab>();
    try {
      for (const id of selectedMaterials) {
        const material = retained.current.get(id)?.material;
        if (!material || material.kind === 'PDF') continue;
        await onSelect(material);
        setSelected((ids) => ids.filter((item) => item !== id));
        if (!material.documentId && !material.placedAt) {
          changed.add(unplacedTab(material));
          changed.add('placed');
        }
      }
      if (!importWork.length && !importKnowledge.length) closeShelf();
    } catch (e) { setError(isAxiosError(e) && e.response?.status === 403 ? '権限がありません' : readAssemblyApiErrorMessage(e, '素材を配置できません')); }
    finally {
      if (changed.size) refreshLists(changed);
      setBusy(false);
    }
  };
  const discardSelected = async () => {
    if (busy || !discardReady) { setDiscardConfirm(false); return; }
    setDiscardConfirm(false); setBusy(true); setError(null); setDiscarded([]);
    const completed: string[] = [];
    const changed = new Set<Exclude<ShelfTab, 'all'>>(['discarded']);
    try {
      for (const id of discardSelectedIds) {
        const material = retained.current.get(id)?.material;
        if (!material) continue;
        await discardProcedureMaterial(id);
        completed.push(id);
        changed.add(unplacedTab(material));
        setSelected((ids) => ids.filter((item) => item !== id));
      }
    } catch (e) { setError(readAssemblyApiErrorMessage(e, '素材を変更できません')); }
    finally {
      if (completed.length) { setDiscarded(completed); refreshLists(changed); }
      setBusy(false);
    }
  };
  const undoDiscard = async () => {
    if (busy || !discarded.length) return;
    setBusy(true); setError(null);
    const changed = new Set<Exclude<ShelfTab, 'all'>>();
    try {
      for (const id of discarded) {
        const material = retained.current.get(id)?.material;
        if (!material) continue;
        await restoreProcedureMaterial(id);
        changed.add(unplacedTab(material));
        changed.add('discarded');
        setDiscarded((ids) => ids.filter((item) => item !== id));
      }
    } catch (e) { setError(isAxiosError(e) && e.response?.status === 403 ? '権限がありません' : readAssemblyApiErrorMessage(e, '素材を変更できません')); }
    finally {
      if (changed.size) refreshLists(changed);
      setBusy(false);
    }
  };
  const materialDisabled = (material: ProcedureMaterialDto, tab: ShelfTab) => (selectionMode && material.kind === 'PDF')
    || (tab !== 'unplaced' && tab !== 'app' && !(selectionMode && tab === 'placed')) || (mode === 'replace' && material.kind !== 'PHOTO');
  const candidateDisabled = (candidate: ProcedureKnowledgeCandidate | ProcedureWorkInstructionCandidate) => candidate.alreadyImported
    || (mode === 'replace' && 'kind' in candidate && candidate.kind !== 'PHOTO');
  const workInstructionDisabled = (candidate: ProcedureWorkInstructionCandidate) => busy || candidateDisabled(candidate)
    || (!selected.includes(candidate.candidateKey) && importWork.length >= 50);
  const toggleGroup = (ids: string[], limit = Infinity) => {
    setDiscarded([]);
    setSelected((current) => ids.every((id) => current.includes(id))
      ? current.filter((id) => !ids.includes(id))
      : [...current, ...ids.filter((id) => !current.includes(id)).slice(0, Math.max(0, limit - current.length))]);
  };
  const openColumns = shelfColumns[size] - 1;
  const gridStyle = { gridTemplateColumns: keyboardOpen
    ? `repeat(auto-fill, minmax(max(min(100%, 200px), calc((100% - ${(openColumns - 1) * 14}px) / ${openColumns})), 1fr))`
    : `repeat(${shelfColumns[size]}, minmax(0, 1fr))` };
  const renderCard = (card: ShelfItem[], tab: ShelfTab) => {
    const item = card[0];
    const material = 'id' in item ? item : null;
    const work = 'assetId' in item ? item : null;
    const label = 'id' in item ? item.subjectHint || item.originalFileName || 'ヒントなし'
      : 'assetId' in item ? `${item.partNumber} ${item.shootingTarget} 手順 ${item.step}` : item.title;
    const partTitles = [...new Set(card.map((member) => [shelfPartNumber(member), member.partName].filter(Boolean).join(' ')).filter(Boolean))];
    const title = partTitles.join(' / ') || label;
    const tabLabel = state === 'all' && tab !== 'all' && tab !== 'discarded' ? shelfTabLabels[tab] : undefined;
    const source = material ? materialSource(material) : work ? '加工' : 'ナレッジ';
    const date = 'assetId' in item ? item.sourceModified : item.receivedAt;
    const fieldQuery = (field: keyof ShelfSearchWords) => (crossSearch ? words[field] || words.all : '') || (tab === semanticScope ? materialQuery : '');
    const machines = [...new Set(card.flatMap(shelfMachineNames))].join(' / ');
    const bodies = [...new Set(card.flatMap((member) => shelfItemBody(member, mailBodies)))];
    const notes = [...new Set(card.flatMap((member) => {
      if ('id' in member) {
        const ref = member.workInstructionRef;
        return ref ? [`${ref.partNumber} ${ref.shootingTarget} · 手順 ${ref.step}`] : [];
      }
      const note = 'assetId' in member ? `${member.partNumber} ${member.shootingTarget} · 手順 ${member.step}` : member.sourceLabel;
      return [`${note}${member.alreadyImported ? ' · 取込済み' : ''}`];
    }))];
    const photos = card.flatMap((member): CardPhoto[] => {
      if ('id' in member) return member.kind === 'PHOTO' ? [{ id: member.id, alt: member.originalFileName || '素材の写真' }] : [];
      if ('assetId' in member) return [{ id: member.assetId, alt: `${member.partNumber} ${member.shootingTarget} 手順 ${member.step}`, workInstruction: true }];
      return member.kind === 'PHOTO' && member.imageId ? [{ id: member.imageId, alt: member.title, knowledge: true }] : [];
    });
    const ids = card.flatMap((member) => ('id' in member ? materialDisabled(member, tab) : candidateDisabled(member)) ? [] : [shelfItemId(member)]);
    const checked = ids.length > 0 && ids.every((id) => selected.includes(id));
    const overImportLimit = !material && (work ? importWork.length : importKnowledge.length) + ids.filter((id) => !selected.includes(id)).length > 50;
    const semantic = Boolean(material && tab === semanticScope && semanticActive && ![title, machines, ...bodies, ...notes].some((value) =>
      normalizeShelfQuery(value).includes(normalizeShelfQuery(materialQuery))));
    const canRestore = tab === 'discarded' || (tab === 'placed' && !selectionMode && material?.kind !== 'PDF');
    const titleQuery = crossSearch && (words.part || words.name) ? [words.part, words.name] : fieldQuery('all');
    const paper = 'kind' in item && item.kind === 'TEXT';
    const bodyContent = bodies.map((body) => <p key={body}><ShelfHighlight text={body} query={fieldQuery('body')} /></p>);
    return <MaterialCard key={shelfItemId(item)} title={title} label={label} query={titleQuery} tab={tabLabel}
      source={source} date={date} checked={checked}
      disabled={busy || !ids.length || (!checked && overImportLimit)} multiPhoto={photos.length > 1} semantic={semantic}
      onChange={(next) => toggleSelected(ids, next, !work && mode === 'replace')} detail={<>
        {machines ? <p><ShelfHighlight text={machines} query={fieldQuery('machine')} /></p> : null}
        {notes.map((note) => <p key={note}><ShelfHighlight text={note} query={fieldQuery('all')} /></p>)}
        {paper ? null : bodyContent}
        {material?.kind === 'PDF' ? <Button variant="ghostOnDark" className="min-h-11" disabled={busy || Boolean(material.documentId || material.placedAt || material.discardedAt)} onClick={() => void createDocument(material)}>要領書を作る</Button> : null}
        {material && canRestore ? <Button variant="ghostOnDark" className="min-h-11" disabled={busy} onClick={() => void restoreCards(card.filter((member): member is ProcedureMaterialDto => 'id' in member))}>{tab === 'placed' ? '配置を取り消す' : '戻す'}</Button> : null}
      </>}>
      {photos.length ? <MaterialPhotoStrip photos={photos} cache={photoCache} onZoom={zoom} /> : material?.kind === 'PDF' ? <div className="flex aspect-[4/3] items-center justify-center bg-[#27313b] text-3xl font-bold">PDF</div>
        : paper ? <div className="min-h-32 whitespace-pre-wrap bg-[#fdfcf7] p-4 pt-14 text-[19px] leading-normal text-[#1a1a1a] [overflow-wrap:anywhere] [&_mark]:text-[#78530d]">{bodyContent}</div> : null}
    </MaterialCard>;
  };
  const renderCards = (items: ShelfItem[], tab: ShelfTab) => groupShelfCards(items, mode === 'replace').map((card) => renderCard(card, tab));
  const toolClass = 'h-11 shrink-0 rounded-lg border border-[#344252] px-3.5 text-[19px] font-bold disabled:opacity-40';
  const semanticButton = <button type="button" disabled={!semanticEnabled} aria-pressed={semanticActive} className={`${toolClass} whitespace-nowrap !border-[#e2b44c] ${semanticActive ? 'bg-[#e2b44c] text-[#1f1703]' : 'text-[#e2b44c]'}`} onClick={() => void searchSemantic()}><span aria-hidden="true">✦</span> 意味で探す</button>;
  return (
    <>
    <Dialog isOpen onClose={() => { if (!busy) closeShelf(); }} ariaLabel="素材" size="full" closeOnEsc={!lightbox && !discardConfirm && !busy} closeOnBackdrop={!busy && !lightbox && !discardConfirm} trapFocus={!lightbox && !discardConfirm} className="!mx-auto !my-[calc((100dvh-min(980px,92dvh))/2-1rem)] flex !h-[min(980px,92dvh)] min-h-0 !max-h-[92dvh] !w-[min(1760px,92vw)] flex-col gap-3 !rounded-[14px] !border !border-[#344252] !bg-[#161c22] !px-[26px] !py-6 !text-[#eef3f6]">
      <div className="flex shrink-0 flex-wrap items-center gap-3">
        <h2 className="text-2xl font-black">素材</h2>
        <div className="ml-4 flex items-center gap-1">
          <button ref={keyboardButton} type="button" disabled={busy} aria-expanded={keyboardOpen} aria-pressed={keyboardOpen}
            className={`${toolClass} max-w-[min(360px,30vw)] truncate ${keyboardOpen ? 'border-inv-violet bg-inv-violet/[.12] text-[#c4baff]' : ''}`}
            onClick={() => setKeyboardOpen((open) => !open)}>{keyboardLabel || '検索'}</button>
          {keyboardLabel ? <button type="button" aria-label="横断検索を消す" disabled={busy} className={`${toolClass} w-11 !px-0`}
            onClick={() => { changeWords(emptyShelfWords); setKeyboardReset((value) => value + 1); keyboardButton.current?.focus(); }}>×</button> : null}
        </div>
        <div className="relative w-80 max-w-[40vw]">
          <Input type="search" disabled={busy} aria-label="意味で探す言葉" className="h-11 !w-full pr-11 text-xl [&::-webkit-search-cancel-button]:hidden" maxLength={200} onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)} value={q} onChange={(e) => { setQ(e.target.value); setSemanticError(null); }} />
          {q ? <button aria-label="検索語を消す" disabled={busy} className="absolute right-0 top-0 h-11 w-11 text-[#9fadb9]" onClick={() => { setQ(''); resetSemantic(); resetHits(); }}>✕</button> : null}
        </div>
        {semanticButton}
        <div role="group" aria-label="表示サイズ" className="ml-auto flex items-center gap-1 text-[17px] text-[#9fadb9]">表示 {([['small', '小'], ['medium', '中'], ['large', '大']] as const).map(([value, label]) => <button key={value} aria-pressed={size === value} className={`h-11 w-11 rounded-lg border border-[#344252] text-base font-bold text-[#eef3f6] ${size === value ? 'bg-[#27313b]' : ''}`} onClick={() => changeSize(value)}>{label}</button>)}</div>
        <button className={`${toolClass} border-transparent text-[#9fadb9]`} disabled={busy} onClick={() => void runNow()}>{busy ? '処理中…' : '今すぐ取り込む'}</button>
        <button className={`${toolClass} border-transparent text-[#9fadb9]`} disabled={busy} onClick={closeShelf}>閉じる</button>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-4 overflow-x-auto [scrollbar-width:none]">
          <div role="tablist" aria-label="素材の種類" className="flex shrink-0 items-center gap-1">
            {(crossSearch ? tabsWithAll : shelfTabs).map(([value, label]) => {
              const count = crossSearch ? value === 'all' ? [...crossHits.values()].reduce((sum, hits) => sum + hits.size, 0) : crossHits.get(value)?.size ?? 0 : (() => {
                const data = value === 'all' ? undefined : lists.getData(value);
                if (!data) return undefined;
                if (value === 'knowledge') return filterShelfKnowledge(data.knowledge?.items ?? emptyKnowledge, filters).length;
                if (value === 'workInstruction') return filterShelfWorkInstructions(data.workInstructions?.items ?? emptyWork, filters).length;
                return filterShelfMaterials((data.materials ?? emptyMaterials).filter(isVisibleMaterial), filters).length;
              })();
              return <button key={value} role="tab" aria-selected={state === value} disabled={busy}
                className={`h-11 whitespace-nowrap rounded-lg px-4 text-[19px] font-bold ${state === value ? 'bg-[#27313b] text-[#eef3f6]' : (crossSearch || filtered) && count ? 'text-[#3ba776]' : 'text-[#9fadb9]'}`}
                onClick={() => changeTab(value)}>{label}{(crossSearch || filtered) && count !== undefined ? <span className={`ml-2 rounded-full bg-[#27313b] px-2 text-sm tabular-nums ${count ? 'text-[#3ba776]' : 'text-[#9fadb9]'}`}>{count}</span>
                  : !filtered && (value === 'unplaced' || value === 'app') && state === value && !loading ? ` (${materials.length}${materials.length === 500 ? '+' : ''})` : ''}</button>;
            })}
          </div>
          <ShelfFilterChips tab={state} hasWorkDates={workHasDates(crossSearch ? base.data.workInstruction?.workInstructions?.items ?? emptyWork : workInstructions?.items ?? emptyWork)} filters={filters} disabled={busy} onChange={(next) => { setFilters(next); resetHits(); }} />
        </div>
        {!selectionMode ? <button className={`${toolClass} border-transparent text-[#9fadb9]`} aria-pressed={state === 'discarded'} disabled={busy} onClick={() => changeTab('discarded')}>捨てた素材</button> : null}
      </div>
      {error || listError ? <p role="alert" className="shrink-0 text-sm text-red-400">{error || listError}</p> : null}
      {createdMessage ? <p role="status" className="shrink-0 text-sm text-[#9fadb9]">{createdMessage}</p> : null}
      {knowledgeResult ? <div role="status" className="max-h-24 shrink-0 overflow-auto text-sm text-[#9fadb9]">
        <p>取込 {knowledgeResult.imported}件・取込済み {knowledgeResult.duplicate}件・失敗 {knowledgeResult.failed.length}件</p>
        {knowledgeResult.failed.map((failure) => <p key={failure.candidateKey}>{failure.reason}</p>)}
      </div> : null}
      {result ? <div role="status" className="max-h-24 shrink-0 overflow-auto text-sm text-[#9fadb9]">
        <p>見つけた {result.scanned} 通・取込 {result.saved}件・チェックシート {result.checkSheets}件・保存済み {result.duplicate}件・スキップ {result.skipped}通・再試行 {result.retryable}通・再試行待ち {result.deferred}通・除外添付 {result.skippedAttachments}件</p>
        {result.scanned === 0 ? <p>受信トレイに未読の対象メールがありません</p> : null}
        {result.messages.filter((m) => m.reason || m.warnings.length).map((m) => <div key={m.messageId}>
          {m.reason ? <p>{m.reason}</p> : null}
          {m.warnings.map((warning, index) => <p key={`${index}:${warning}`} className="break-all">{warning}</p>)}
        </div>)}
      </div> : null}
      {semanticError ? <p role="alert" className="shrink-0 text-sm text-[#9fadb9]">{semanticError}</p> : !loading && !semanticLoading && !listError ? <p role="status" aria-label="一致件数" className="shrink-0 text-sm text-[#9fadb9]">{visibleCount || semanticActive ? `${visibleCount} 件` : '見つかりません'}{semanticActive ? <span className="ml-2 text-[#e2b44c]">✦ 近い順</span> : null}</p> : null}
      <div className="flex min-h-0 flex-1 items-start gap-4 max-[1000px]:flex-col">
        <fieldset hidden={!keyboardOpen} disabled={busy} className="max-h-full min-w-0 w-[min(720px,50%)] shrink-0 overflow-y-auto max-[1000px]:max-h-[55%] max-[1000px]:w-full">
          <SearchKeyboardPanel key={keyboardReset} fields={shelfSearchFields} index={crossIndex} words={words} onChange={changeWords}
            onClose={() => { setKeyboardOpen(false); keyboardButton.current?.focus(); }} defaultField="machine" kanaFields={shelfKanaFields}
            normalize={normalizeShelfQuery} alphanumericRows={shelfAlnumRows} closeLabel="キーボードを閉じる"
            className="rounded-xl border border-[#344252]" />
        </fieldset>
        <div ref={listRef} className="h-full min-h-0 min-w-0 flex-1 self-stretch overflow-auto" aria-label="素材一覧" onScroll={({ currentTarget }) => {
          if (state === 'all' && shownHits < crossVisible.length && currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight <= 1) {
            setShownHits((count) => count + MAX_SHOWN_HITS);
          }
        }}>
        {semanticLoading ? <p role="status">✦ 探しています…</p> : loading ? <p role="status">読込中…</p> : state === 'knowledge' && (crossSearch ? base.data.knowledge?.knowledge : knowledge)?.enabled === false ? <p>ナレッジ機能は無効です</p> : null}
        {semanticLoading ? null : crossSearch ? <ul className="grid content-start gap-3.5 pr-1" style={gridStyle}>
          {(state === 'all' ? crossVisible.slice(0, shownHits) : crossVisible).map(({ card, tab }) => renderCard(card, tab))}
        </ul> : (filtered && state !== 'app') || semanticResult ? <ul className="grid content-start gap-3.5 pr-1" style={gridStyle}>
          {state === 'workInstruction' ? renderCards([...visibleWork].sort((a, b) => (Date.parse(b.sourceModified ?? '') || 0) - (Date.parse(a.sourceModified ?? '') || 0)), state)
            : state === 'knowledge' ? renderCards(visibleKnowledge, state)
            : renderCards(semanticResult ? visibleMaterials : [...visibleMaterials].sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt)), state === 'all' ? 'unplaced' : state)}
        </ul> : state === 'workInstruction' ? <div className="grid content-start gap-2.5 pr-1">
          {groupWorkInstructionCandidates(workInstructions?.items ?? []).map(({ key, title, subtitle, items }, index) => {
            const open = openGroups.get(key) ?? index === 0;
            const selectable = items.filter((item) => !workInstructionDisabled(item)).map((item) => item.candidateKey);
            return <MaterialBundle key={key} title={title} subtitle={subtitle} count={items.length} photoCount open={open} onToggle={() => { setOpenGroups((groups) => new Map(groups).set(key, !open)); }} onSelectAll={mode === 'replace' ? undefined : () => toggleGroup(selectable, 50 + selected.length - importWork.length)} disabled={!selectable.length}>
              <ul className="grid content-start gap-3.5 px-3.5 pb-3.5" style={gridStyle}>{renderCards(items, state)}</ul>
            </MaterialBundle>;
          })}
        </div> : state === 'unplaced' || state === 'app' || state === 'placed' ? <div className="grid content-start gap-2.5 pr-1">
          {materialGroups.map(({ key, title, subtitle, items }, index) => {
            const open = openGroups.get(key) ?? index === 0;
            const selectable = items.filter((item) => !busy && !materialDisabled(item, state)).map((item) => item.id);
            const suggestions = splitSuggestions.get(key, items);
            return <MaterialBundle key={key} title={title} subtitle={subtitle} count={items.length} open={open} judging={suggestions?.loading} note={items[0]?.origin === 'APP' ? items[0].note?.trim() : null} onToggle={() => { setOpenGroups((groups) => new Map(groups).set(key, !open)); }} onSelectAll={mode === 'replace' ? undefined : () => toggleGroup(selectable)} disabled={!selectable.length}>
              <ul className="grid content-start gap-3.5 px-3.5 pb-3.5" style={gridStyle}>{suggestions?.boundaries.length ? <MaterialSplitContents items={items} entry={suggestions} choose={(beforeId, choice) => splitSuggestions.choose(key, items, beforeId, choice)} renderMaterials={(pages) => renderCards(pages, state)} disabled={(item) => busy || materialDisabled(item, state)} onSelect={mode === 'replace' ? undefined : (pages) => toggleGroup(pages.map(page => page.id))} /> : renderCards(items, state)}</ul>
            </MaterialBundle>;
          })}
        </div> : <ul className="grid content-start gap-3.5 pr-1" style={gridStyle}>
          {renderCards(state === 'knowledge' ? visibleKnowledge : materials, state)}
        </ul>}
        </div>
      </div>
      <div className={`flex shrink-0 items-center gap-3 text-[19px] text-[#9fadb9] ${selected.length || discarded.length ? 'border-t border-[#344252] pt-3' : 'sr-only'}`}>
        <span role="status" aria-label="選択中の素材" className={selected.length ? 'shrink-0' : 'sr-only'}><b className="font-mono font-medium text-[#eef3f6]">{selected.length}</b> 件を選択中{hiddenSelectedCount ? `(表示外 ${hiddenSelectedCount})` : ''}</span>
        {selected.length ? <>
        <button className={`${toolClass} border-transparent text-[#9fadb9]`} disabled={busy} onClick={() => { setDiscarded([]); setSelected([]); }}>選択を外す</button>
        {state === 'unplaced' || state === 'app' || (state === 'all' && discardSelectedIds.length > 0) ? <button className={toolClass} disabled={busy || !discardReady} onClick={() => setDiscardConfirm(true)}>捨てる</button> : null}
        </> : null}
        {discarded.length ? <><span role="status" className="flex min-h-12 shrink-0 items-center">{discarded.length} 件を捨てました</span><button className={toolClass} disabled={busy} onClick={() => void undoDiscard()}>元に戻す</button></> : null}
        {selected.length ? <>
        <div aria-label="選択した素材のサムネイル" className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto">{selected.map((id) => {
          const item = retained.current.get(id);
          const photoId = item?.work?.assetId ?? item?.knowledge?.imageId ?? (item?.material?.kind === 'PHOTO' ? id : undefined);
          const title = item?.work ? `${item.work.partNumber} ${item.work.shootingTarget} 手順 ${item.work.step}` : item?.knowledge?.title ?? item?.material?.subjectHint ?? item?.material?.originalFileName ?? '素材';
          return <div key={id} title={title} className="h-12 w-16 shrink-0 overflow-hidden rounded-md border border-[#344252] bg-[#27313b]">{photoId ? <MaterialPhoto compact cache={photoCache} id={photoId} alt={title} knowledge={Boolean(item?.knowledge)} workInstruction={Boolean(item?.work)} onZoom={zoom} /> : <span className="grid h-full place-items-center text-sm">{item?.material?.kind === 'PDF' ? 'PDF' : '文章'}</span>}</div>;
        })}</div>
        {importWork.length || importKnowledge.length ? <button className={`${toolClass} bg-[#3ba776] text-[#0b1a12]`} disabled={busy} onClick={() => void importSelected()}>棚に取り込む</button> : null}
        {onSelect && selectedMaterials.length ? <button className={`${toolClass} !h-[52px] !rounded-[10px] bg-[#3ba776] !px-[22px] !text-[21px] text-[#0b1a12]`} disabled={busy} onClick={() => void placeSelected()}>{mode === 'replace' ? 'この素材に差し替え' : '現在ページに配置'}</button> : null}
        </> : null}
      </div>
    </Dialog>
    {lightbox ? <Dialog isOpen title={lightbox.title} ariaLabel="素材の原寸表示" size="full" overlayZIndex={60} className="flex min-h-0 !h-[92dvh] flex-col !bg-[#161c22] !text-[#eef3f6]" onClose={closeLightbox}>
      <button className={`${toolClass} ml-auto mb-3`} onClick={closeLightbox}>閉じる</button>
      <div className="min-h-0 flex-1 overflow-auto">{lightbox.url ? <img src={lightbox.url} alt={lightbox.title} className="mx-auto block max-w-none" /> : <p role={lightbox.failed ? 'alert' : 'status'}>{lightbox.failed ? '写真を取得できません' : '読込中…'}</p>}</div>
    </Dialog> : null}
    {discardConfirm ? <Dialog isOpen title="素材を捨てる" overlayZIndex={60} onClose={() => setDiscardConfirm(false)}>
      <p className="my-3">選択した {discardSelectedIds.length} 件を捨てますか？捨てた素材から戻せます。</p>
      <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setDiscardConfirm(false)}>キャンセル</Button><Button variant="danger" disabled={busy || !discardReady} onClick={() => void discardSelected()}>捨てる</Button></div>
    </Dialog> : null}
    </>
  );
}
