import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Navigate } from 'react-router-dom';

import { getToolsPalletVisualizationBoard } from '../../api/client';
import { getJigCameras, getJigTypes, saveJigCamera, saveJigType, type JigType } from '../../api/domains/jig-placement';
import { listPalletTrackingAdminCameras } from '../../api/domains/pallet-tracking-admin';
import { getApiErrorMessage } from '../../api/errors';
import { palletVisualizationQueryKeys } from '../../api/queryKeys/palletVisualization';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { useAuth } from '../../contexts/AuthContext';
import { normalizeMachineName } from '../../features/kiosk/productionSchedule/machineName';

const empty = { id: '', code: '', name: '', enabled: true };
const field = 'rounded border border-slate-400 bg-white px-3 py-2';
const table = 'mt-4 w-full text-left [&_td]:p-2 [&_th]:p-2 [&_tr]:border-b';

function JigSettings() {
  const client = useQueryClient();
  const types = useQuery({ queryKey: ['jig-types', 'admin'], queryFn: () => getJigTypes(true) });
  const machines = useQuery({ queryKey: palletVisualizationQueryKeys.boardAll, queryFn: getToolsPalletVisualizationBoard });
  const cameras = useQuery({ queryKey: ['pallet-tracking', 'admin', 'cameras'], queryFn: listPalletTrackingAdminCameras });
  const bindings = useQuery({ queryKey: ['jig-cameras'], queryFn: getJigCameras });
  const [form, setForm] = useState<JigType>(empty);
  const [resourceCd, setResourceCd] = useState('');
  const [cameraId, setCameraId] = useState('');
  const save = useMutation({
    mutationFn: saveJigType,
    onSuccess: async (_, submitted) => {
      setForm(current =>
        current.id === submitted.id && current.code === submitted.code &&
        current.name === submitted.name && current.enabled === submitted.enabled ? empty : current
      );
      await client.invalidateQueries({ queryKey: ['jig-types'] });
      await client.invalidateQueries({ queryKey: ['jig-placement'] });
    }
  });
  const assign = useMutation({
    mutationFn: saveJigCamera,
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['jig-cameras'] });
    }
  });

  return (
    <div className="space-y-4">
      <Card title="治具の種類">
        <form className="flex flex-wrap items-end gap-3" onSubmit={e => { e.preventDefault(); save.mutate(form); }}>
          <label className="grid">名前<input required maxLength={120} className={field} value={form.name}
            onChange={e => setForm({ ...form, name: e.target.value })} /></label>
          <label className="grid">コード<input required maxLength={60} className={field} value={form.code}
            onChange={e => setForm({ ...form, code: e.target.value })} /></label>
          <label className="flex items-center gap-2 py-2"><input type="checkbox" checked={form.enabled}
            onChange={e => setForm({ ...form, enabled: e.target.checked })} />有効</label>
          <Button type="submit" disabled={!form.name.trim() || !form.code.trim() || save.isPending}>{form.id ? '保存' : '追加'}</Button>
          {form.id && <Button type="button" variant="ghost" onClick={() => { setForm(empty); if (!save.isPending) save.reset(); }}>キャンセル</Button>}
        </form>
        {save.isError && <p role="alert">{getApiErrorMessage(save.error, '保存できませんでした')}</p>}
        {types.isError && <p role="alert">治具を取得できません</p>}
        <table className={table}>
          <thead><tr><th>名前</th><th>コード</th><th>状態</th><th /></tr></thead>
          <tbody>{types.data?.map(t => <tr key={t.id}>
            <td className="break-all">{t.name}</td><td className="break-all">{t.code}</td><td>{t.enabled ? '有効' : '無効'}</td>
            <td><Button variant="ghost" disabled={save.isPending} onClick={() => { setForm({ id: t.id, code: t.code, name: t.name, enabled: t.enabled }); save.reset(); }}>編集</Button></td>
          </tr>)}</tbody>
        </table>
      </Card>
      <Card title="段取場カメラ">
        <form className="flex flex-wrap items-end gap-3" onSubmit={e => {
          e.preventDefault();
          assign.mutate({ resourceCd, cameraId });
        }}>
          <label className="grid">資源CD<select required className={field} value={resourceCd} onChange={e => {
            setResourceCd(e.target.value);
            setCameraId(bindings.data?.find(b => b.resourceCd === e.target.value)?.cameraId ?? '');
            assign.reset();
          }} disabled={assign.isPending || !bindings.data}>
            <option value="">—</option>
            {machines.data?.machines.map(m => <option key={m.machineCd} value={m.machineCd}>
              {m.machineCd}{'\u3000'}{normalizeMachineName(m.machineName)}
            </option>)}
          </select></label>
          <label className="grid">カメラ<select required className={field} value={cameraId} disabled={assign.isPending}
            onChange={e => setCameraId(e.target.value)}>
            <option value="">—</option>
            {cameras.data?.map(c => <option key={c.id} value={c.id} disabled={!c.enabled}>{c.name}{!c.enabled && '（無効）'}</option>)}
          </select></label>
          <Button type="submit" disabled={!resourceCd || !cameras.data?.some(c => c.id === cameraId && c.enabled) || assign.isPending}>保存</Button>
        </form>
        {assign.isError && <p role="alert">{getApiErrorMessage(assign.error, '保存できませんでした')}</p>}
        {(machines.isError || cameras.isError || bindings.isError) && <p role="alert">加工機・カメラを取得できません</p>}
        <table className={table}>
          <thead><tr><th>資源CD</th><th>加工機</th><th>カメラ</th></tr></thead>
          <tbody>{bindings.data?.map(b => <tr key={b.resourceCd}>
            <td>{b.resourceCd}</td>
            <td>{normalizeMachineName(machines.data?.machines.find(m => m.machineCd === b.resourceCd)?.machineName)}</td>
            <td>{cameras.data?.find(c => c.id === b.cameraId)?.name}</td>
          </tr>)}</tbody>
        </table>
      </Card>
    </div>
  );
}

export function JigPlacementAdminPage() {
  const { user } = useAuth();
  if (!user) return null;
  return user.role === 'ADMIN' ? <JigSettings /> : <Navigate to="/admin" replace />;
}
