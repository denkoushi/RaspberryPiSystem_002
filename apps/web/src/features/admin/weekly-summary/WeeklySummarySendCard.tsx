import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';

import {
  getWeeklySummaryDeliveries, getWeeklySummarySettings, retryWeeklySummaryDelivery,
  saveWeeklySummarySettings, sendWeeklySummaryTest,
  type WeeklySummaryKind, type WeeklySummaryRecipient, type WeeklySummarySettings,
} from '../../../api/domains/weekly-summary';
import { getApiErrorMessage } from '../../../api/errors';
import { Button } from '../../../components/ui/Button';
import { Card } from '../../../components/ui/Card';
import { formatTokyoDateTime } from '../../../lib/tokyo-date-time';
import { DAY_LABELS as weekdays } from '../csv-import/scheduleTimeline';
import { EVERY_DAY } from '../signage-hub/scheduleDraftModel';

const times = Array.from({ length: 16 }, (_, index) => `${5 + Math.floor(index / 2)}:${index % 2 ? '30' : '00'}`);
const titles = {
  default: '週次サマリー(検査点検記録)の送信',
  'procedure-manuals': '週次サマリー(要領書)の送信',
};
const paneClass = 'min-w-0 rounded-[10px] border-2 border-slate-200 p-3.5';
const headingClass = 'mb-2.5 font-bold text-slate-700';
const selectClass = 'h-9 rounded-lg border-2 border-slate-500 bg-white px-2.5 font-bold';
const errorClass = 'text-[13px] font-semibold text-red-600';
const statusLabel = { sent: '送信済み', failed: '失敗', waiting: '送り直し待ち', skipped: '送らず' };
const statusColor = { sent: 'text-emerald-700', failed: 'text-red-600', waiting: 'text-amber-700', skipped: 'text-slate-500' };
const kindLabel = { to: '宛先', cc: 'Cc' };

function shortDate(value: string) {
  return `${Number(value.slice(5, 7))}/${Number(value.slice(8, 10))}`;
}

function dateWithDay(value: string) {
  return `${shortDate(value)}(${weekdays[new Date(value).getUTCDay()]})`;
}

function nextSend({ weekday, time }: WeeklySummarySettings, now = new Date()) {
  const today = formatTokyoDateTime(now).slice(0, 10);
  const todayAtTime = new Date(`${today}T${time.padStart(5, '0')}:00+09:00`);
  let days = (weekday - new Date(today).getUTCDay() + 7) % 7;
  if (days === 0 && todayAtTime <= now) days = 7;
  const date = (daysBefore: number) => {
    const value = new Date(`${today}T00:00:00Z`);
    value.setUTCDate(value.getUTCDate() + days - daysBefore);
    return value.toISOString().slice(0, 10);
  };
  return { date: date(0), start: date(7), end: date(1) };
}

function attachmentSize(bytes: number | null) {
  if (bytes === null) return '—';
  if (bytes < 1_000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1_000).toFixed(1)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

export function WeeklySummarySendCard({ summaryKind }: { summaryKind: WeeklySummaryKind }) {
  const title = titles[summaryKind];
  const settingsKey = ['weekly-summary', 'settings', summaryKind] as const;
  const deliveriesKey = ['weekly-summary', 'deliveries', summaryKind] as const;
  const queryClient = useQueryClient();
  const saved = useQuery({ queryKey: settingsKey, queryFn: () => getWeeklySummarySettings(summaryKind) });
  const history = useQuery({ queryKey: deliveriesKey, queryFn: () => getWeeklySummaryDeliveries(summaryKind), refetchInterval: 30_000 });
  const [draft, setDraft] = useState<WeeklySummarySettings>();
  const [savedNotice, setSavedNotice] = useState(false);
  const [localPart, setLocalPart] = useState('');
  const [kind, setKind] = useState<WeeklySummaryRecipient['kind']>('to');
  const [addError, setAddError] = useState('');
  const [trialAddress, setTrialAddress] = useState('');
  const addInput = useRef<HTMLInputElement>(null);
  const timeId = useId();

  const save = useMutation({
    mutationFn: (settings: WeeklySummarySettings) => saveWeeklySummarySettings(summaryKind, settings),
    onSuccess: (response, submitted) => {
      queryClient.setQueryData(settingsKey, response);
      setDraft((edited) => edited === submitted || JSON.stringify(edited) === JSON.stringify(response.settings) ? undefined : edited);
      setSavedNotice(true);
      return queryClient.invalidateQueries({ queryKey: deliveriesKey });
    },
  });
  const trial = useMutation({ mutationFn: (localPart: string) => sendWeeklySummaryTest(summaryKind, localPart) });
  const retry = useMutation({
    mutationFn: (periodEnd: string) => retryWeeklySummaryDelivery(summaryKind, periodEnd),
    onSettled: () => queryClient.invalidateQueries({ queryKey: deliveriesKey }),
  });

  useEffect(() => {
    if (!savedNotice) return;
    const timer = window.setTimeout(() => setSavedNotice(false), 1500);
    return () => window.clearTimeout(timer);
  }, [savedNotice]);

  if (!saved.data) {
    return (
      <Card title={title}>
        <p className={saved.isError ? errorClass : 'text-sm text-slate-700'}>
          {saved.isError ? getApiErrorMessage(saved.error, '送信設定を読み込めませんでした') : '読み込み中...'}
        </p>
      </Card>
    );
  }

  const savedSettings = saved.data.settings;
  const settings = draft ?? savedSettings;
  const domain = saved.data.domain ? `@${saved.data.domain}` : '';
  const { enabled, recipients, weekday, time } = settings;
  const savedSettingsJson = JSON.stringify(savedSettings);
  const dirty = JSON.stringify(settings) !== savedSettingsJson;
  const toCount = recipients.filter((recipient) => recipient.kind === 'to').length;
  const noToError = enabled && toCount === 0 ? '自動送信には宛先が1件以上要ります' : '';
  const selectedTrial = recipients.some((recipient) => recipient.localPart === trialAddress)
    ? trialAddress : recipients[0]?.localPart ?? '';
  const next = nextSend(settings);

  function editSettings(change: Partial<WeeklySummarySettings>) {
    const edited = { ...settings, ...change };
    setDraft(JSON.stringify(edited) === savedSettingsJson ? undefined : edited);
  }

  function addRecipient(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    let value = localPart.trim().toLowerCase();
    if (domain && value.endsWith(domain)) value = value.slice(0, -domain.length);
    if (value.length > 64 || !/^[a-z0-9][a-z0-9._+-]*$/.test(value) || value.endsWith('.') || value.includes('..')) {
      setAddError('@より前の部分を半角で入れてください');
      return;
    }
    if (recipients.some((recipient) => recipient.localPart === value)) {
      setAddError('もう入っています');
      return;
    }
    editSettings({ recipients: [...recipients, { localPart: value, kind }] });
    setLocalPart('');
    setAddError('');
    addInput.current?.focus();
  }

  return (
    <Card title={title} className="min-w-0 text-sm [container:weekly-summary/inline-size]" action={
      <div className="ml-2 flex shrink-0 items-center gap-2.5">
        <button
          type="button" role="switch" aria-label="自動送信" aria-checked={enabled}
          onClick={() => editSettings({ enabled: !enabled })}
          className={clsx('relative h-[30px] w-[52px] rounded-full after:absolute after:left-[3px] after:top-[3px] after:h-6 after:w-6 after:rounded-full after:bg-white after:shadow',
            enabled ? 'bg-emerald-500 after:translate-x-[22px]' : 'bg-slate-300')}
        />
        <span className="font-bold" aria-hidden="true">自動送信</span>
        <Button type="button" className="whitespace-nowrap" disabled={!dirty || !!noToError || save.isPending} onClick={() => save.mutate(settings)}>
          {savedNotice && !dirty ? '保存しました' : '保存'}
        </Button>
      </div>
    }>
      {save.isError && <p role="alert" className={clsx(errorClass, 'mb-2')}>{getApiErrorMessage(save.error, '送信設定を保存できませんでした')}</p>}
      <div className="grid gap-4 [@container_weekly-summary_(min-width:761px)]:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 content-start gap-4">
          <section className={paneClass}>
            <h3 className={headingClass}>送る日時</h3>
            <div className="grid items-center gap-x-3.5 gap-y-3 [@container_weekly-summary_(min-width:601px)]:grid-cols-[auto_minmax(0,1fr)]">
              <span className="text-[13px] font-bold text-slate-700">曜日</span>
              <div className="flex w-fit max-w-full divide-x divide-slate-200 rounded-lg border-2 border-slate-500" role="group" aria-label="曜日">
                {EVERY_DAY.map((day) => (
                  <button type="button" key={day} aria-pressed={weekday === day}
                    className="h-9 w-10 min-w-0 font-bold first:rounded-l-md last:rounded-r-md aria-pressed:bg-slate-900 aria-pressed:text-white"
                    onClick={() => editSettings({ weekday: day })}>{weekdays[day]}</button>
                ))}
              </div>
              <label htmlFor={timeId} className="text-[13px] font-bold text-slate-700">時刻</label>
              <select id={timeId} className={clsx(selectClass, 'justify-self-start tabular-nums')} value={time}
                onChange={(event) => editSettings({ time: event.target.value })}>
                {times.map((option) => <option key={option}>{option}</option>)}
              </select>
            </div>
            <div aria-live="polite" className="mt-3.5 flex flex-wrap items-center gap-x-3.5 gap-y-1 rounded-lg bg-slate-100 px-3.5 py-3 tabular-nums">
              {enabled ? (
                <>
                  <div className="whitespace-nowrap text-[28px] font-extrabold leading-none">
                    {shortDate(next.date)}<small className="ml-1 text-[15px] font-bold">({weekdays[weekday]}) {time}</small>
                  </div>
                  <div className="text-[13px] text-slate-600">次の送信<br />{dateWithDay(next.start)}〜{dateWithDay(next.end)} 分</div>
                </>
              ) : <div className="text-[28px] font-extrabold leading-none text-slate-400">停止中</div>}
            </div>
          </section>

          <section className={paneClass}>
            <div className="mb-2.5 flex items-baseline justify-between gap-2">
              <h3 className="font-bold text-slate-700">宛先</h3>
              <span className="text-[13px] tabular-nums text-slate-500">{kindLabel.to} {toCount}件 ・ {kindLabel.cc} {recipients.length - toCount}件</span>
            </div>
            <div className="flex max-h-[212px] flex-col gap-1.5 overflow-y-auto pr-0.5">
              {recipients.length === 0 && <p className="rounded-lg border border-dashed border-slate-500 p-4 text-center text-slate-500">宛先がありません</p>}
              {recipients.map((recipient) => (
                <div key={recipient.localPart} className="flex items-center gap-2 rounded-lg border border-slate-200 py-1.5 pl-3 pr-1.5">
                  <span className="min-w-0 flex-1 font-semibold [overflow-wrap:anywhere]">
                    {recipient.localPart}<span className="font-normal text-slate-500">{domain}</span>
                  </span>
                  <div role="group" aria-label={`${recipient.localPart} の送り方`}
                    className="flex shrink-0 divide-x divide-slate-200 rounded-md border border-slate-500">
                    {(['to', 'cc'] as const).map((option) => (
                      <button key={option} type="button" aria-pressed={recipient.kind === option}
                        className="h-[30px] px-2 text-xs font-bold text-slate-600 first:rounded-l last:rounded-r aria-pressed:bg-slate-900 aria-pressed:text-white"
                        onClick={() => editSettings({ recipients: recipients.map((row) => row === recipient ? { ...row, kind: option } : row) })}>
                        {kindLabel[option]}
                      </button>
                    ))}
                  </div>
                  <button type="button" aria-label={`${recipient.localPart}${domain} を外す`}
                    className="h-8 w-8 shrink-0 rounded-md text-lg leading-none text-slate-500 hover:bg-red-100 hover:text-red-600"
                    onClick={() => editSettings({ recipients: recipients.filter((row) => row !== recipient) })}>×</button>
                </div>
              ))}
            </div>
            <form onSubmit={addRecipient} autoComplete="off" className={clsx(
              'mt-2.5 flex items-stretch rounded-lg border-2 bg-white', addError ? 'border-red-600' : 'border-slate-500',
            )}>
              <select aria-label="宛先か Cc か" value={kind} onChange={(event) => setKind(event.target.value === 'cc' ? 'cc' : 'to')}
                className="h-[38px] shrink-0 rounded-l-md border-r border-slate-200 bg-slate-100 px-1 text-sm font-bold">
                {(['to', 'cc'] as const).map((option) => <option key={option} value={option}>{kindLabel[option]}</option>)}
              </select>
              <input ref={addInput} aria-label="追加する宛先" aria-invalid={!!addError} placeholder="アドレスの@より前" inputMode="email" spellCheck={false}
                className="h-[38px] min-w-0 flex-1 px-2 text-base font-semibold"
                value={localPart} onChange={(event) => { setLocalPart(event.target.value); setAddError(''); }} />
              {domain && <span className="flex items-center whitespace-nowrap border-l border-slate-200 bg-slate-100 px-1.5 text-xs text-slate-600 min-[380px]:text-sm">{domain}</span>}
              <Button type="submit" variant="secondary" className="h-[38px] shrink-0 whitespace-nowrap !rounded-l-none !px-2.5 !py-0">追加</Button>
            </form>
            <div aria-live="polite" className={clsx(errorClass, 'mt-1 min-h-5')}>{addError || noToError}</div>
          </section>
        </div>

        <div className="grid min-w-0 content-start gap-4">
          <section className={paneClass}>
            <h3 className={headingClass}>試し送信</h3>
            <div className="flex flex-wrap items-center gap-2">
              <select aria-label="試し送信の宛先" className={clsx(selectClass, 'min-w-[min(180px,100%)] flex-1')} value={selectedTrial}
                onChange={(event) => setTrialAddress(event.target.value)} disabled={!recipients.length || trial.isPending}>
                {recipients.map((recipient) => <option key={recipient.localPart} value={recipient.localPart}>{recipient.localPart}{domain}</option>)}
              </select>
              <Button type="button" variant="secondary" className="shrink-0" disabled={!selectedTrial || !domain || trial.isPending}
                onClick={() => trial.mutate(selectedTrial)}>{trial.isPending ? '送信中…' : '先週分を送る'}</Button>
            </div>
            <div aria-live="polite" className="mt-1 min-h-5 text-[13px] font-semibold">
              {trial.data && <span className="break-all text-emerald-600">{trial.data.recipient} に送りました {formatTokyoDateTime(new Date(trial.data.sentAt)).slice(11)}</span>}
              {trial.isError && <span className={errorClass}>{getApiErrorMessage(trial.error, '試し送信できませんでした')}</span>}
            </div>
          </section>

          <section className={paneClass}>
            <h3 className={headingClass}>送信履歴</h3>
            <table className="w-full border-collapse text-left tabular-nums">
              <thead className="border-b-2 border-slate-200 text-xs text-slate-500">
                <tr><th scope="col" className="px-1.5 pb-1.5">期間</th><th scope="col" className="px-1.5 pb-1.5">結果</th>
                  <th scope="col" className="hidden px-1.5 pb-1.5 text-right [@container_weekly-summary_(min-width:601px)]:table-cell">添付</th><th scope="col" aria-label="操作" /></tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {history.data?.map((delivery) => {
                  const { periodStart, periodEnd, status, canRetry, attemptedAt, reason, attemptCount, attachmentBytes, documentCount } = delivery;
                  const [date, at] = formatTokyoDateTime(new Date(attemptedAt)).split(' ');
                  return (
                    <tr key={periodEnd}>
                      <td className="whitespace-nowrap px-1.5 py-2">{shortDate(periodStart)}〜{shortDate(periodEnd)}</td>
                      <td className="min-w-0 px-1.5 py-2">
                        <span className={clsx('inline-flex items-center gap-1 text-[13px] font-bold before:h-2 before:w-2 before:shrink-0 before:rounded-full before:bg-current', statusColor[status])}>{statusLabel[status]}</span>
                        {reason && <span className="block text-xs text-slate-500">{reason}</span>}
                        {status === 'sent' && attemptCount > 1 && <span className="block text-xs text-slate-500">{attemptCount}回目で届きました</span>}
                        {status !== 'skipped' && (
                          <time dateTime={attemptedAt} className="block text-xs text-slate-500">
                            {status === 'sent' && documentCount != null && `${documentCount}件 ・ `}
                            {dateWithDay(date)} {at.replace(/^0/, '')}
                          </time>
                        )}
                      </td>
                      <td className="hidden whitespace-nowrap px-1.5 py-2 text-right [@container_weekly-summary_(min-width:601px)]:table-cell">{attachmentSize(attachmentBytes)}</td>
                      <td className="py-2 text-right">
                        {canRetry && <Button type="button" variant="secondary" className="h-[30px] whitespace-nowrap !px-2.5 !py-0 text-[13px]"
                          disabled={retry.isPending} onClick={() => retry.mutate(periodEnd)}>送り直す</Button>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {history.isError && <p role="alert" className={errorClass}>{getApiErrorMessage(history.error, '送信履歴を読み込めませんでした')}</p>}
            {retry.isError && <p role="alert" className={errorClass}>{getApiErrorMessage(retry.error, '送り直せませんでした')}</p>}
          </section>
        </div>
      </div>
    </Card>
  );
}
