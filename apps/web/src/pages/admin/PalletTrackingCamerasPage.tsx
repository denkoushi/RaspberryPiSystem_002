import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';

import {
  createPalletTrackingAdminCamera,
  deletePalletTrackingAdminCamera,
  listPalletTrackingAdminCameras,
  readPalletTrackingErrorCode,
  snapshotPalletTrackingAdminCamera,
  updatePalletTrackingAdminCamera
} from '../../api/domains/pallet-tracking-admin';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { useAuth } from '../../contexts/AuthContext';

import type { PalletTrackingAdminCamera, PalletTrackingSourceKind } from '../../api/domains/pallet-tracking-admin';

const QUERY_KEY = ['pallet-tracking', 'admin', 'cameras'] as const;
const SOURCE_LABELS: Record<PalletTrackingSourceKind, string> = { rtsp: 'RTSP', http_jpeg: 'JPEG の URL' };
const FIELD = 'rounded border border-slate-400 bg-white px-3 py-2 text-slate-900';
const NEW_FORM = { name: '', sourceKind: 'rtsp' as PalletTrackingSourceKind, address: '', intervalSec: 5, enabled: true };
const time = (value: string) => new Date(value).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });

function statusText(camera: PalletTrackingAdminCamera): string {
  if (camera.lastErrorCode && (!camera.lastCaptureAt || !camera.lastErrorAt || camera.lastErrorAt >= camera.lastCaptureAt)) return camera.lastErrorCode;
  return camera.lastCaptureAt ? time(camera.lastCaptureAt) : '—';
}

function PalletTrackingCamerasContent() {
  const queryClient = useQueryClient();
  const { data: cameras = [], isError } = useQuery({ queryKey: QUERY_KEY, queryFn: listPalletTrackingAdminCameras });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(NEW_FORM);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [snapshot, setSnapshot] = useState<{ url: string } | { error: string } | null>(null);
  const editing = cameras.find((c) => c.id === editingId) ?? null;

  useEffect(() => () => {
    if (snapshot && 'url' in snapshot) URL.revokeObjectURL(snapshot.url);
  }, [snapshot]);

  const select = (camera: PalletTrackingAdminCamera | null) => {
    setEditingId(camera?.id ?? null);
    setForm(camera ? { name: camera.name, sourceKind: camera.sourceKind, address: '', intervalSec: camera.intervalSec, enabled: camera.enabled } : NEW_FORM);
    setSnapshot(null);
  };
  const refresh = () => queryClient.invalidateQueries({ queryKey: QUERY_KEY });

  const save = useMutation({
    mutationFn: async () => {
      const { address, ...rest } = form;
      if (editingId) await updatePalletTrackingAdminCamera(editingId, address ? { ...rest, address } : rest);
      else await createPalletTrackingAdminCamera({ ...rest, address });
    },
    onSuccess: async () => {
      await refresh();
      if (!editingId) select(null);
      else setForm((f) => ({ ...f, address: '' }));
    }
  });
  const remove = useMutation({
    mutationFn: () => deletePalletTrackingAdminCamera(editingId as string),
    onSuccess: async () => {
      setConfirmDelete(false);
      select(null);
      await refresh();
    }
  });
  const shoot = useMutation({
    mutationFn: () => snapshotPalletTrackingAdminCamera(editingId as string),
    onSuccess: (blob) => setSnapshot({ url: URL.createObjectURL(blob) }),
    onError: async (error) => setSnapshot({ error: await readPalletTrackingErrorCode(error) })
  });

  const canSave = form.name.trim() !== '' && form.intervalSec >= 1 && (editingId !== null || form.address !== '');

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">パレット追跡カメラ</h1>
      {isError && <p role="alert" className="text-red-600">取得できませんでした</p>}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white p-4">
        <table className="w-full min-w-[640px] text-left text-sm text-slate-900">
          <thead>
            <tr className="border-b border-slate-300 text-slate-700">
              {['名前', 'つなぎ方', '状態', '今日の枚数', '有効'].map((label) => (
                <th key={label} className="px-2 pb-3 font-semibold">{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cameras.map((camera) => (
              <tr
                key={camera.id}
                aria-selected={camera.id === editingId}
                className={`cursor-pointer border-b border-slate-200 hover:bg-slate-50 ${camera.id === editingId ? 'bg-slate-100' : ''}`}
                onClick={() => select(camera)}
              >
                <td className="px-2 py-3 font-medium">{camera.name}</td>
                <td className="px-2 py-3">{SOURCE_LABELS[camera.sourceKind]}</td>
                <td className="px-2 py-3">{statusText(camera)}</td>
                <td className="px-2 py-3 tabular-nums">{camera.framesToday}</td>
                <td className="px-2 py-3">{camera.enabled ? '有効' : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <form
        className="flex max-w-xl flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSave) save.mutate();
        }}
      >
        <label className="flex flex-col gap-1 text-sm text-slate-700">名前
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={FIELD} />
        </label>
        <label className="flex flex-col gap-1 text-sm text-slate-700">つなぎ方
          <select value={form.sourceKind} onChange={(e) => setForm({ ...form, sourceKind: e.target.value as PalletTrackingSourceKind })} className={FIELD}>
            {Object.entries(SOURCE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm text-slate-700">住所
          <input
            type="password"
            autoComplete="off"
            value={form.address}
            placeholder={editing?.hasAddress ? '••••••••' : ''}
            onChange={(e) => setForm({ ...form, address: e.target.value })}
            className={FIELD}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-slate-700">間隔(秒)
          <input type="number" min={1} value={form.intervalSec} onChange={(e) => setForm({ ...form, intervalSec: Number(e.target.value) })} className={FIELD} />
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} className="h-5 w-5" />
          有効
        </label>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={!canSave} busy={save.isPending}>保存</Button>
          {editingId && <Button type="button" variant="secondary" busy={shoot.isPending} onClick={() => shoot.mutate()}>1枚撮る</Button>}
          {editingId && <Button type="button" variant="danger" onClick={() => setConfirmDelete(true)}>削除</Button>}
        </div>
        {(save.isError || remove.isError) && <p role="alert" className="text-red-600">失敗しました</p>}
        {snapshot && 'url' in snapshot && <img src={snapshot.url} alt="" className="max-h-[60dvh] w-full rounded object-contain" />}
        {snapshot && 'error' in snapshot && <p role="alert" className="font-mono text-red-600">{snapshot.error}</p>}
      </form>
      <ConfirmDialog
        isOpen={confirmDelete}
        title={`${editing?.name ?? ''} を削除しますか`}
        confirmLabel="削除"
        tone="danger"
        onConfirm={() => remove.mutate()}
        onCancel={() => setConfirmDelete(false)}
      />
    </div>
  );
}

export function PalletTrackingCamerasPage() {
  const { user } = useAuth();
  if (!user) return null;
  if (user.role !== 'ADMIN') return <Navigate to="/admin" replace />;
  return <PalletTrackingCamerasContent />;
}
