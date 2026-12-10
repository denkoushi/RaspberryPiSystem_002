import { useId, useState } from 'react';

import { getApiErrorMessage } from '../../../api/errors';
import { Dialog } from '../../../components/ui/Dialog';
import { formatTokyoDateTime } from '../../../lib/tokyo-date-time';

import { scheduleMatchesSource, type LibraryItem, type SignageLibrarySchedule } from './hubModel';
import { DEFAULT_QUICK_WHEN, validateQuickWhen } from './playlistModel';
import { DISPLAY_SECONDS, switchContent, type DisplaySeconds, type SignageSwitchClient, type SignageSwitchInput } from './signageSwitchApi';
import { SignageSwitchClientThumbnail, SignageSwitchThumbnail } from './SignageSwitchThumbnail';
import { WhenEditor } from './WhenEditor';

import './signageSwitch.css';

interface Props {
  items: LibraryItem[];
  schedules: SignageLibrarySchedule[];
  clients: SignageSwitchClient[];
  onReplace: (input: SignageSwitchInput) => Promise<void>;
  onBack?: () => void;
  token?: string;
  emergencyActive?: boolean;
  refreshToken?: number;
  ready?: boolean;
}

const dateInJst = (date: Date) => formatTokyoDateTime(date).slice(0, 10);

function canSwitch({ source, warning }: LibraryItem) {
  if (warning === '無効') return false;
  return source.type !== 'builtin' || !['kiosk_progress_overview', 'kiosk_leader_order_cards'].includes(source.kind) || Boolean(source.scheduleId);
}
const toggle = (values: string[], value: string) => values.includes(value) ? values.filter((entry) => entry !== value) : [...values, value];

export function SignageSwitchForm({ items, schedules, clients, onReplace, onBack, token, emergencyActive, refreshToken = 0, ready = true }: Props) {
  const tablet = Boolean(onBack);
  const formId = useId();
  const [selectedItems, setSelectedItems] = useState<string[]>([]);
  const [selectedClients, setSelectedClients] = useState<string[] | null>(null);
  const [when, setWhen] = useState({ ...DEFAULT_QUICK_WHEN, startTime: '08:00' });
  const [startsOn, setStartsOn] = useState(() => dateInJst(new Date()));
  const [endsOn, setEndsOn] = useState('');
  const [displaySeconds, setDisplaySeconds] = useState<DisplaySeconds>(30);
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const itemByKey = new Map(items.map((item) => [item.key, item]));
  const chosen = selectedItems.flatMap((key) => {
    const item = itemByKey.get(key);
    return item && canSwitch(item) ? [item] : [];
  });
  const scheduleById = new Map(schedules.map((schedule) => [schedule.id, schedule]));
  const devices = clients.map((client) => ({
    ...client,
    current: emergencyActive ? [] : (client.rotation?.scheduleIds ?? []).flatMap((id) => {
      const schedule = scheduleById.get(id);
      return schedule ? [schedule] : [];
    }),
  }));
  const first = devices[0]?.id;
  const clientIds = selectedClients ?? (first ? [first] : []);
  const targets = devices.filter((device) => clientIds.includes(device.id));
  const invalid = validateQuickWhen(when) ?? (startsOn && endsOn && endsOn < startsOn ? '終わりの日は、始まりの日以降にしてください' : null);

  const apply = async () => {
    setSaving(true);
    setError('');
    try {
      await onReplace({
        contents: chosen.map(({ source }) => switchContent(source)),
        clientDeviceIds: targets.map(({ id }) => id),
        startsOn: startsOn || null,
        endsOn: endsOn || null,
        when,
        displaySeconds,
      });
      setSelectedItems([]);
      setConfirm(false);
      setNotice('切り替えました');
    } catch (err) {
      setError(getApiErrorMessage(err, '切り替えられませんでした'));
    } finally {
      setSaving(false);
    }
  };

  return <div className={`ss-switch ${tablet ? 'ss-tablet' : ''}`}>
    {onBack && <header className="ss-header">
      <button type="button" className="ss-button" onClick={onBack}>‹ 戻る</button>
      <h1>サイネージ</h1>
    </header>}
    <div className="ss-library" role="group" aria-label="映すもの">
      {items.map((item) => {
        const on = tablet ? [] : devices.filter(({ current }) => current.some((schedule) => scheduleMatchesSource(schedule, item.source)));
        return <label className="ss-card" key={item.key}>
          <input type="checkbox" aria-label={item.name} checked={selectedItems.includes(item.key)} disabled={!canSwitch(item)}
            onChange={() => { setSelectedItems(toggle(selectedItems, item.key)); setNotice(''); }} />
          <SignageSwitchThumbnail item={item} name={item.name} token={token} />
          <span className="ss-name" title={item.name}>{item.name}</span>
          {!tablet && <span className="ss-on" title={on.map(({ name }) => name).join('・')}>
            {on.length > 0 && <><b>●</b> {on.map(({ name }) => name).join('・')}</>}
          </span>}
        </label>;
      })}
    </div>
    <div className="ss-side">
      <section className="ss-panel" aria-label="いつ">
        {!tablet && <h2>いつ</h2>}
        <WhenEditor value={when} onChange={setWhen} idPrefix={formId} showDayPresets={false} />
      </section>
      <section className="ss-panel" aria-label="期間・表示間隔">
        {!tablet && <h2>期間</h2>}
        <div className="ss-dates">
          <input className="sh-input" type="date" aria-label="始まりの日" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />
          <span aria-hidden="true">→</span>
          <input className="sh-input" type="date" aria-label="終わりの日" value={endsOn} onChange={(e) => setEndsOn(e.target.value)} />
        </div>
        {!tablet && <h2>表示間隔</h2>}
        <div className="sh-filter" role="group" aria-label="表示間隔">
          {DISPLAY_SECONDS.map((seconds) => <button key={seconds} type="button" className="sh-pill"
            aria-pressed={seconds === displaySeconds} onClick={() => setDisplaySeconds(seconds)}>{seconds}秒</button>)}
        </div>
      </section>
      <section className="ss-panel" aria-label="端末">
        {!tablet && <h2>端末</h2>}
        <div className="ss-clients">
          {devices.map((client) => {
            const currentName = emergencyActive ? '緊急表示' : client.current.map(({ name }) => name).join('・') || '—';
            return <label className="ss-client" key={client.id}>
              <input type="checkbox" aria-label={client.name} checked={clientIds.includes(client.id)}
                onChange={() => { setSelectedClients(toggle(clientIds, client.id)); setNotice(''); }} />
              {!tablet && <SignageSwitchClientThumbnail id={client.id} refreshToken={refreshToken} />}
              <span className="ss-client-info"><strong>{client.name}</strong>
                {!tablet && <span title={currentName}>{currentName}</span>}
              </span>
            </label>;
          })}
        </div>
      </section>
      {invalid && <p className="ss-error" role="alert">{invalid}</p>}
      <button type="button" className="ss-go" disabled={!ready || !chosen.length || !targets.length || Boolean(invalid) || saving}
        onClick={() => { setError(''); setConfirm(true); }}>切り替える</button>
      {!tablet && <div className="ss-summary">{chosen.length > 0 && targets.length > 0 && `${chosen.length}件 → ${targets.length}台 · ${displaySeconds}秒ごと`}</div>}
      <div role="status" className="ss-notice">{notice}</div>
    </div>
    <Dialog isOpen={confirm} onClose={() => setConfirm(false)} closeOnEsc={!saving} closeOnBackdrop={!saving}
      title="切り替えますか" size="lg" overlayClassName="ss-overlay" className={`ss-dialog ${tablet ? 'ss-tablet' : ''}`}>
      {targets.map((client) => <div className="ss-compare" key={client.id}>
        <strong>{client.name}</strong>
        <div className="ss-strip ss-before" aria-label="切り替え前">
          {emergencyActive ? <SignageSwitchThumbnail name="緊急表示" /> : client.current.length > 0 ? client.current.map((schedule) =>
            <SignageSwitchThumbnail key={schedule.id} name={schedule.name} item={items.find(({ source }) => scheduleMatchesSource(schedule, source))} token={token} />
          ) : '—'}
        </div>
        <span aria-hidden="true">→</span>
        <div className="ss-strip" aria-label="切り替え後">
          {chosen.map((item) => <SignageSwitchThumbnail key={item.key} item={item} name={item.name} token={token} />)}
        </div>
      </div>)}
      {error && <p role="alert" className="ss-error">{error}</p>}
      <div className="ss-actions">
        <button type="button" className="ss-button" disabled={saving} onClick={() => setConfirm(false)}>やめる</button>
        <button type="button" className="ss-go" disabled={saving || !ready || !chosen.length || !targets.length}
          onClick={() => void apply()}>{saving ? '切り替え中…' : '切り替える'}</button>
      </div>
    </Dialog>
  </div>;
}
