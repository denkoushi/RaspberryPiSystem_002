import clsx from 'clsx';
import { useState } from 'react';

import { useNetworkDevices } from '../../api/hooks';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';

import type { NetworkDevice, NetworkEdit } from '../../api/client';

export function Switch({
  label,
  ariaLabel,
  checked,
  onChange,
  disabled = false
}: {
  label: string;
  ariaLabel: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label className={clsx('flex items-center justify-between gap-3 border-t border-slate-300 py-2 first:border-t-0', disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer')}>
      <span className="text-sm font-semibold text-slate-900">{label}</span>
      <input
        type="checkbox"
        role="switch"
        aria-label={ariaLabel}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="peer sr-only"
      />
      <span
        aria-hidden="true"
        className="relative h-6 w-10 shrink-0 rounded-full bg-slate-400 transition-colors after:absolute after:left-0.5 after:top-0.5 after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-transform peer-checked:bg-emerald-600 peer-checked:after:translate-x-4 peer-focus-visible:ring-2 peer-focus-visible:ring-emerald-500 peer-focus-visible:ring-offset-2"
      />
    </label>
  );
}

const networkColumns = [
  ['role', '役割'],
  ['maker', 'メーカー'],
  ['model', '型番'],
  ['spec', '規格']
] as const;

const newNetworkDevice: NetworkDevice = {
  id: '',
  role: null,
  maker: null,
  model: null,
  spec: null,
  radios: [],
  included: true,
  auto: { maker: null, model: null, spec: null },
  clients: []
};

// 役割も型番も無い機械(「新しい機械」で作った直後など)は電波の名前で見分ける。
function deviceLabel(device: NetworkDevice) {
  const model = device.model || device.auto.model;
  const name = device.role || model || device.radios[0]?.ssid || '新しい機械';
  return device.role && model ? `${device.role} (${model})` : name;
}

export function NetworkDevicesTab({ tabList }: { tabList: React.ReactNode }) {
  const { query, save, remove, assign, removeRadio } = useNetworkDevices();
  const [selectedId, setSelectedId] = useState<string>();
  const { devices = [], unassignedRadios = [] } = query.data ?? {};
  const rows = selectedId === '' ? [...devices, newNetworkDevice] : devices;
  const selected = rows.find(row => row.id === selectedId) ?? rows[0];
  const pending = save.isPending || remove.isPending || assign.isPending || removeRadio.isPending;

  const radioSelect = (bssid: string, ssid: string | null, deviceId?: string) => (
    <div>
      <select
        aria-label={`${ssid || bssid} の機械`}
        className="max-w-60 rounded-md border border-slate-500 bg-white px-1 py-1 text-xs text-slate-900"
        value={deviceId ?? ''}
        disabled={pending}
        onChange={event => {
          const value = event.target.value;
          if (value === 'delete') {
            if (window.confirm(`${ssid ? `${ssid}（${bssid}）` : bssid} の電波を消しますか？`)) {
              assign.reset();
              removeRadio.mutate(bssid);
            }
            return;
          }
          removeRadio.reset();
          const payload = value === 'new' ? { newDevice: true as const } : { deviceId: value || null };
          assign.mutate({ bssid, payload }, { onSuccess: id => { if (id) setSelectedId(id); } });
        }}
      >
        {!deviceId && <option value="" disabled>–</option>}
        {devices.map(device => (
          <option key={device.id} value={device.id}>
            {deviceLabel(device)}
          </option>
        ))}
        <option value="new">新しい機械</option>
        {deviceId && <option value="">決まっていない</option>}
        <option value="delete">消す</option>
      </select>
      {assign.isError && assign.variables?.bssid === bssid && (
        <p role="alert" className="text-sm text-red-700">割り当てに失敗しました。</p>
      )}
      {removeRadio.isError && removeRadio.variables === bssid && (
        <p role="alert" className="text-sm text-red-700">削除に失敗しました。</p>
      )}
    </div>
  );

  return (
    <div className="flex flex-col gap-3 lg:h-[calc(100dvh-5.5rem)]">
      <h1 className="text-xl font-bold text-white">クライアント端末</h1>
      <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[minmax(0,1fr)_25rem]">
        <section className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl bg-white text-slate-900 shadow-lg">
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-300 px-3 pt-2">
            {tabList}
            <button
              type="button"
              className="mb-2 ml-auto rounded-lg bg-slate-900 px-3.5 py-1.5 text-sm font-bold text-white"
              disabled={pending || selectedId === ''}
              onClick={() => setSelectedId('')}
            >
              追加
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            {query.isError ? <p className="p-4 text-sm text-red-700">一覧の取得に失敗しました。</p> : null}
            <table className="w-full border-collapse whitespace-nowrap text-left text-sm">
              <thead className="sticky top-0 bg-white text-xs text-slate-700">
                <tr>
                  {[...networkColumns.map(([, label]) => label), 'つないでいる端末'].map(label => (
                    <th key={label} className="border-b border-slate-300 px-3 py-2">{label}</th>
                  ))}
                </tr>
              </thead>
              {rows.map(row => (
                <tbody key={row.id}>
                  <tr
                    aria-selected={selected === row}
                    onClick={() => { if (!pending) setSelectedId(row.id); }}
                    className={clsx(
                      'relative cursor-pointer border-b border-slate-200 focus-within:outline focus-within:-outline-offset-2 focus-within:outline-emerald-500',
                      selected === row ? 'bg-emerald-50' : 'hover:bg-slate-50',
                      !row.included && 'text-slate-400'
                    )}
                  >
                    {networkColumns.map(([key]) => (
                      <td key={key} className="px-3 py-2">
                        {key === 'role' ? (
                          <button
                            type="button"
                            disabled={pending}
                            aria-label={row.role || row.model || row.auto.model || row.radios[0]?.ssid || '新しい機器'}
                            className="absolute inset-0 w-full focus:outline-none"
                          />
                        ) : null}
                        {row[key] || (key !== 'role' && row.auto[key]) || <span className="rounded bg-red-100 px-2 py-0.5 text-xs font-bold text-red-700">未入力</span>}
                      </td>
                    ))}
                    <td className="px-3 py-2">{row.clients.length ? `${row.clients.length}台` : '-'}</td>
                  </tr>
                  {row.radios.map(radio => (
                    <tr key={radio.bssid} className="border-b border-slate-200 text-xs text-slate-600">
                      <td className="py-1.5 pl-8 pr-3 font-mono">{radio.ssid || (radio.band ? radio.bssid : '-')}</td>
                      <td colSpan={3} className="px-3">{radio.band ?? radio.bssid}</td>
                      <td className="px-3 py-1">
                        <div className="flex items-center justify-between gap-2">
                          {radio.clients.length ? `${radio.clients.length}台` : '-'}
                          {radioSelect(radio.bssid, radio.ssid, row.id)}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
            {unassignedRadios.length > 0 && (
              <>
                <h2 className="px-3 pb-1 pt-5 text-sm font-bold">どの機械か決まっていない電波</h2>
                <table className="w-full border-collapse whitespace-nowrap text-left text-sm">
                  <thead className="text-xs text-slate-700">
                    <tr>
                      {['電波の名前', '帯', '見えた日', '機械'].map(label => (
                        <th key={label} className="border-b border-slate-300 px-3 py-2">{label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {unassignedRadios.map(({ bssid, ssid, band, lastSeenAt }) => (
                      <tr key={bssid} className="border-b border-slate-200">
                        <td className="px-3 py-2 font-mono text-xs">{ssid || (band ? bssid : '-')}</td>
                        <td className="px-3">{band ?? bssid}</td>
                        <td className="px-3">{lastSeenAt ? new Date(lastSeenAt).toLocaleDateString('ja-JP') : '-'}</td>
                        <td className="px-3 py-2">{radioSelect(bssid, ssid)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </div>
        </section>
        <aside className="min-h-0 min-w-0 overflow-auto rounded-xl bg-white p-4 text-slate-900 shadow-lg">
          {selected ? (
            <NetworkEditor
              key={selected.id}
              device={selected}
              pending={pending}
              onSave={async payload => setSelectedId(await save.mutateAsync({ id: selected.id || undefined, payload }))}
              onDelete={async () => {
                if (selected.id) await remove.mutateAsync(selected.id);
                setSelectedId(undefined);
              }}
            />
          ) : (
            <p className="text-sm text-slate-600">{query.isLoading ? '読み込み中...' : '機器を選んでください'}</p>
          )}
        </aside>
      </div>
    </div>
  );
}

function NetworkEditor({ device, pending, onSave, onDelete }: {
  device: NetworkDevice;
  pending: boolean;
  onSave: (payload: NetworkEdit) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<NetworkEdit>({});
  const [error, setError] = useState('');
  const submit = async (deleting: boolean) => {
    if (deleting && device.id && !window.confirm('この機器を削除しますか？')) return;
    setError('');
    try {
      if (deleting) await onDelete();
      else await onSave(draft);
      setDraft({});
    } catch {
      setError(deleting ? '削除に失敗しました。' : '保存に失敗しました。');
    }
  };

  return (
    <form
      className="flex flex-col gap-3.5 break-words"
      onSubmit={event => { event.preventDefault(); void submit(false); }}
    >
      <h2 className="font-bold">{device.role || device.model || device.auto.model || device.radios[0]?.ssid || '新しい機器'}</h2>
      {networkColumns.map(([key, label]) => (
        <label key={key} className="flex flex-col gap-1 text-[13px] font-bold text-slate-700">
          {label}
          <Input
            type="text"
            autoFocus={!device.id && key === 'role'}
            maxLength={255}
            className="text-base font-normal"
            disabled={pending}
            placeholder={key === 'role' ? undefined : device.auto[key] ?? undefined}
            value={draft[key] ?? device[key] ?? ''}
            onChange={event => setDraft({ ...draft, [key]: event.target.value })}
          />
        </label>
      ))}
      {device.clients.length ? (
        <div className="text-[13px] font-bold text-slate-700">
          つないでいる端末
          <div className="mt-1 flex flex-wrap gap-1.5">
            {device.clients.map((name, i) => (
              <span key={i} className="rounded bg-slate-100 px-2 py-0.5 text-xs">{name}</span>
            ))}
          </div>
        </div>
      ) : null}
      <Switch
        label="台帳に載せる"
        ariaLabel="台帳に載せる"
        checked={draft.included ?? device.included}
        onChange={included => setDraft({ ...draft, included })}
        disabled={pending}
      />
      {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
      <div className="flex gap-2">
        <Button type="submit" disabled={pending || (!!device.id && !Object.keys(draft).length)} className="min-h-11 flex-1">保存</Button>
        <Button
          type="button"
          variant="ghost"
          disabled={pending}
          className="min-h-11 flex-1 border border-red-300 text-red-700"
          onClick={() => void submit(true)}
        >
          削除
        </Button>
      </div>
    </form>
  );
}
