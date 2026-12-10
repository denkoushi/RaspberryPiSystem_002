import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import { getApiErrorMessage } from '../../api/errors';
import { useSignageEmergency, useSignageManagementOverview } from '../../api/hooks';
import { Dialog } from '../../components/ui/Dialog';
import { DEFAULT_SCHEDULE_FORM_DATA } from '../../features/admin/signage/signageScheduleDisplay';
import { useSignageScheduleEditor } from '../../features/admin/signage/useSignageScheduleEditor';
import { ContentLibrary } from '../../features/admin/signage-hub/ContentLibrary';
import { EmergencyPanel } from '../../features/admin/signage-hub/EmergencyPanel';
import { buildContentLibrary, type LibraryItem } from '../../features/admin/signage-hub/hubModel';
import { HubStage } from '../../features/admin/signage-hub/HubStage';
import { PdfPanel } from '../../features/admin/signage-hub/PdfPanel';
import { buildPlaylist } from '../../features/admin/signage-hub/playlistModel';
import { PlaylistPanel } from '../../features/admin/signage-hub/PlaylistPanel';
import { QuickAddDialog } from '../../features/admin/signage-hub/QuickAddDialog';
import { SchedulePanel } from '../../features/admin/signage-hub/SchedulePanel';
import { replaceSignage } from '../../features/admin/signage-hub/signageSwitchApi';
import { SignageSwitchForm } from '../../features/admin/signage-hub/SignageSwitchForm';
import { useWebCaptureEditor } from '../../features/admin/signage-hub/useWebCaptureEditor';
import { WebCapturePanel } from '../../features/admin/signage-hub/WebCapturePanel';
import { buildWeekTimelineBlocks, listOffTimelineSchedules } from '../../features/admin/signage-hub/weekTimelineModel';
import { WeekTimelineView } from '../../features/admin/signage-hub/WeekTimelineView';
import { listSignageDisplayClientDevicesSorted } from '../../lib/signageTargetClientDevices';

import '../../features/admin/signage-hub/theme';

/** ふだんは閉じている、2 番手の機能 */
type Sheet = 'none' | 'playlist' | 'quick' | 'week' | 'emergency' | 'library' | 'web-capture' | 'pdf';

function sheetFromQuery(value: string | null): Sheet {
  if (value === 'emergency') return 'emergency';
  if (value === 'pdf-upload') return 'pdf';
  return 'none';
}

function formatClock(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function SignageHubPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const editor = useSignageScheduleEditor();
  const webEditor = useWebCaptureEditor();
  const overviewQuery = useSignageManagementOverview();
  const emergencyQuery = useSignageEmergency();
  const [sheet, setSheet] = useState<Sheet>(() => sheetFromQuery(searchParams.get('panel')));
  const [selectedClientDeviceId, setSelectedClientDeviceId] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [imageRefreshToken, setImageRefreshToken] = useState(0);
  const [justAddedId, setJustAddedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  const clients = useMemo(
    () => listSignageDisplayClientDevicesSorted(editor.clientsForSignageQuery.data ?? []),
    [editor.clientsForSignageQuery.data],
  );
  useEffect(() => {
    if (clients.length === 0) return;
    if (!selectedClientDeviceId || !clients.some((client) => client.id === selectedClientDeviceId)) {
      setSelectedClientDeviceId(clients[0].id);
    }
  }, [clients, selectedClientDeviceId]);
  const selectedClient = clients.find((client) => client.id === selectedClientDeviceId) ?? null;

  const schedules = useMemo(() => editor.schedulesQuery.data ?? [], [editor.schedulesQuery.data]);
  const overview = overviewQuery.data;
  const overviewEntry = overview?.clients.find((entry) => entry.clientDeviceId === selectedClientDeviceId);
  const switchSeconds = overview?.scheduleSwitchIntervalSeconds ?? 30;
  const playlist = useMemo(
    () => buildPlaylist(schedules, selectedClientDeviceId, overviewEntry?.rotation),
    [schedules, selectedClientDeviceId, overviewEntry?.rotation],
  );
  const emergencyActive = emergencyQuery.data?.enabled ?? false;
  const isAdvancedEditing = editor.isCreating || editor.editingId !== null;

  const timeline = useMemo(() => buildWeekTimelineBlocks(schedules, selectedClientDeviceId, now), [schedules, selectedClientDeviceId, now]);
  const offTimeline = useMemo(() => listOffTimelineSchedules(schedules, selectedClientDeviceId), [schedules, selectedClientDeviceId]);
  const libraryItems = useMemo(
    () =>
      buildContentLibrary({
        schedules,
        webCaptures: editor.webCapturesQuery.data ?? [],
        pdfs: editor.pdfsQuery.data ?? [],
        csvDashboards: editor.csvDashboardsQuery.data ?? [],
        visualizationDashboards: editor.visualizationDashboardsQuery.data ?? [],
      }),
    [schedules, editor.webCapturesQuery.data, editor.pdfsQuery.data, editor.csvDashboardsQuery.data, editor.visualizationDashboardsQuery.data],
  );

  const openSheet = (nextSheet: Sheet) => {
    setSheet(nextSheet);
    if (searchParams.has('panel')) {
      const params = new URLSearchParams(searchParams);
      params.delete('panel');
      setSearchParams(params, { replace: true });
    }
  };

  /** 細かい設定つきの新規作成（左右分割や、追加の設定が要る種類） */
  const startAdvancedCreate = (item?: LibraryItem) => {
    setSheet('none');
    editor.handleCreate();
    editor.setUseNewLayout(true);
    editor.setLayoutType('FULL');
    if (!item || item.source.type === 'chat') return;
    const source = item.source;
    editor.setFormData({ ...DEFAULT_SCHEDULE_FORM_DATA, name: item.name });
    if (source.type === 'web_page') {
      editor.setFullSlotKind('web_page');
      editor.setFullWebCaptureId(source.webCaptureId);
    } else if (source.type === 'pdf') {
      editor.setFullSlotKind('pdf');
      editor.setFullPdfId(source.pdfId);
    } else if (source.type === 'csv_dashboard') {
      editor.setFullSlotKind('csv_dashboard');
      editor.setFullCsvDashboardId(source.csvDashboardId);
    } else if (source.type === 'visualization') {
      editor.setFullSlotKind('visualization');
      editor.setFullVisualizationDashboardId(source.visualizationDashboardId);
    } else {
      editor.setFullSlotKind(source.kind);
    }
  };

  const handleEditItem = (item: LibraryItem) => {
    const source = item.source;
    if (source.type === 'web_page') {
      webEditor.start(editor.webCapturesQuery.data?.find((entry) => entry.id === source.webCaptureId) ?? null);
      setSheet('web-capture');
    } else if (source.type === 'pdf') {
      setSheet('pdf');
    } else if (source.type === 'chat') {
      const schedule = schedules.find((entry) => entry.id === source.scheduleId);
      if (schedule) {
        setSheet('none');
        editor.handleEdit(schedule);
      }
    }
  };

  const handleRender = async () => {
    setNotice(null);
    try {
      await editor.renderMutation.mutateAsync();
      setImageRefreshToken((value) => value + 1);
      void overviewQuery.refetch();
      setNotice('映し直しました');
    } catch (err) {
      setNotice(getApiErrorMessage(err, '映し直せませんでした'));
    }
  };

  const captureStage =
    sheet === 'web-capture' && webEditor.preview
      ? { preview: webEditor.preview, viewportWidth: webEditor.draft.viewportWidth, viewportHeight: webEditor.draft.viewportHeight }
      : null;

  return (
    <div className="signage-hub sh-quick-hub">
      {emergencyActive && (
        <div className="sh-emergency-band" role="status">
          <span>緊急表示中</span>
          <span>全端末</span>
          {emergencyQuery.data?.expiresAt && <span className="sh-mono">{formatClock(emergencyQuery.data.expiresAt)} に自動解除</span>}
        </div>
      )}

      <div className="sh-head sh-switch-head">
        <h1>サイネージ</h1>
        <button type="button" className={emergencyActive ? 'sh-btn sh-btn-danger' : 'sh-btn sh-btn-danger-outline'} onClick={() => openSheet('emergency')}>
          {emergencyActive ? '緊急表示中' : '緊急表示'}
        </button>
      </div>

      <SignageSwitchForm
        items={libraryItems}
        schedules={schedules}
        clients={clients.map((client) => ({ ...client, rotation: overview?.clients.find((entry) => entry.clientDeviceId === client.id)?.rotation }))}
        emergencyActive={emergencyActive}
        refreshToken={imageRefreshToken}
        ready={Boolean(overview && editor.schedulesQuery.data)}
        onReplace={async (input) => {
          await replaceSignage(input);
          await Promise.all([editor.schedulesQuery.refetch(), overviewQuery.refetch()]);
          setImageRefreshToken((value) => value + 1);
        }}
      />
      {editor.schedulesQuery.isError || overviewQuery.isError ? <p role="alert">予定を読み込めませんでした</p> : null}
      <div className="sh-quiet-row">
        <button type="button" className="sh-quiet" onClick={() => openSheet('week')}>週間の見え方</button>
        <button type="button" className="sh-quiet" onClick={() => openSheet('library')}>素材を整理</button>
        <button type="button" className="sh-quiet" onClick={() => openSheet('playlist')}>予定</button>
        <button type="button" className="sh-quiet" onClick={() => startAdvancedCreate()}>細かい設定で作る</button>
        <Link to="/admin/data-boards" className="sh-quiet">データボード</Link>
        <button type="button" className="sh-quiet" onClick={() => void handleRender()} disabled={editor.renderMutation.isPending}>
          {editor.renderMutation.isPending ? '映し直し中…' : '今すぐ映し直す'}
        </button>
        {notice && <span className="sh-hint" role="status">{notice}</span>}
      </div>

      <Dialog isOpen={sheet === 'week' || sheet === 'playlist'} onClose={() => setSheet('none')}
        title={sheet === 'week' ? '週間の見え方' : '予定'} size={sheet === 'week' ? 'full' : 'lg'} className="signage-hub sh-dialog">
        <div role="group" aria-label="画面" className="sh-filter">
          {clients.map((client) => <button key={client.id} type="button" className="sh-pill"
            aria-pressed={client.id === selectedClientDeviceId} onClick={() => setSelectedClientDeviceId(client.id)}>{client.name}</button>)}
        </div>
        {sheet === 'week' ? <WeekTimelineView
          timeline={timeline}
          clientName={selectedClient?.name ?? null}
          selectedScheduleId={null}
          onSelectSchedule={(scheduleId) => {
            const schedule = schedules.find((entry) => entry.id === scheduleId);
            if (schedule) {
              setSheet('none');
              editor.handleEdit(schedule);
            }
          }}
          offTimeline={offTimeline}
        /> : <PlaylistPanel
          items={playlist}
          schedules={schedules}
          clientDeviceId={selectedClientDeviceId}
          clientName={selectedClient?.name ?? null}
          switchSeconds={switchSeconds}
          justAddedId={justAddedId}
          onAdd={() => openSheet('quick')}
          onAdvanced={(schedule) => { setSheet('none'); editor.handleEdit(schedule); }}
        />}
      </Dialog>

      <QuickAddDialog
        isOpen={sheet === 'quick'}
        onClose={() => setSheet('none')}
        onDone={(scheduleId) => {
          setSheet('none');
          setJustAddedId(scheduleId);
          void overviewQuery.refetch();
        }}
        onAdvanced={() => startAdvancedCreate()}
        clients={clients}
        defaultClientDeviceId={selectedClientDeviceId}
        visualizationDashboards={editor.visualizationDashboardsQuery.data ?? []}
        csvDashboards={editor.csvDashboardsQuery.data ?? []}
      />

      <Dialog isOpen={isAdvancedEditing} onClose={editor.handleCancel} ariaLabel="予定の詳しい設定" size="md" className="signage-hub sh-dialog sh-dialog-panel">
        {isAdvancedEditing && <SchedulePanel editor={editor} />}
      </Dialog>

      <Dialog isOpen={sheet === 'emergency'} onClose={() => setSheet('none')} ariaLabel="緊急表示" size="md" className="signage-hub sh-dialog sh-dialog-panel">
        {sheet === 'emergency' && <EmergencyPanel onBack={() => setSheet('none')} />}
      </Dialog>

      <Dialog isOpen={sheet === 'library'} onClose={() => setSheet('none')} ariaLabel="素材を整理" size="md" className="signage-hub sh-dialog sh-dialog-panel">
        {sheet === 'library' && (
          <ContentLibrary
            items={libraryItems}
            onAddWebCapture={() => {
              webEditor.start(null);
              setSheet('web-capture');
            }}
            onAddPdf={() => setSheet('pdf')}
            onOpenChat={() => {
              setSheet('none');
              document.querySelector<HTMLButtonElement>('.hermes-floating-trigger')?.click();
            }}
            onPlace={(item) => startAdvancedCreate(item)}
            onEditItem={handleEditItem}
          />
        )}
      </Dialog>

      <Dialog isOpen={sheet === 'web-capture'} onClose={() => setSheet('library')} ariaLabel="ページ撮影の設定" size="full" className="signage-hub sh-dialog">
        {sheet === 'web-capture' && (
          <div className="sh-capture-sheet">
            <HubStage
              imageUrl={null}
              alt="撮影したページ"
              emptyText={webEditor.isPreviewing ? '撮影中…' : '「試し撮り」を押すと、ここにページが表示されます。'}
              capture={captureStage}
              onToggleRegion={webEditor.toggleHideSelector}
            />
            <WebCapturePanel
              editor={webEditor}
              onBack={() => setSheet('library')}
              onSaved={(webCaptureId, name, place) => {
                if (place) {
                  startAdvancedCreate({ key: `web_page:${webCaptureId}`, kind: 'web_page', name, meta: '', usedCount: 0, warning: null, source: { type: 'web_page', webCaptureId } });
                } else {
                  setSheet('library');
                }
              }}
            />
          </div>
        )}
      </Dialog>

      <Dialog isOpen={sheet === 'pdf'} onClose={() => setSheet('library')} ariaLabel="ファイルの管理" size="md" className="signage-hub sh-dialog sh-dialog-panel">
        {sheet === 'pdf' && <PdfPanel onBack={() => setSheet('library')} />}
      </Dialog>
    </div>
  );
}
