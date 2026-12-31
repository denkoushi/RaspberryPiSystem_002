import clsx from 'clsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';

import {
  findOrOpenPartMeasurementSheet,
  getResolvedClientKey,
  listPartMeasurementDrafts,
  resolvePartMeasurementTicket
} from '../../api/client';
import { getApiErrorMessage } from '../../api/errors';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Input } from '../../components/ui/Input';
import {
  BarcodeScanModal,
  BARCODE_FORMAT_PRESET_ONE_DIMENSIONAL_CORE,
  BARCODE_READER_OPTIONS_KIOSK_DEFAULT,
} from '../../features/barcode-scan';
import {
  KIOSK_PART_MEASUREMENT_IN_PROGRESS_CARD_TITLE,
  KIOSK_PART_MEASUREMENT_IN_PROGRESS_EMPTY,
  KIOSK_PART_MEASUREMENT_IN_PROGRESS_REFRESH_LABEL
} from '../../features/part-measurement/kioskPartMeasurementInProgressCopy';
import { KioskPartMeasurementInProgressDraftList } from '../../features/part-measurement/KioskPartMeasurementInProgressDraftList';
import { normalizeManufacturingOrderScanText } from '../../features/part-measurement/manufacturingOrderScan';
import { navigateAfterFindOrOpen } from '../../features/part-measurement/navigateAfterFindOrOpen';
import {
  loadPartMeasurementProcessGroup,
  savePartMeasurementProcessGroup
} from '../../features/part-measurement/processGroupStorage';
import { useMountedRef } from '../../lib/useMountedRef';

import type {
  PartMeasurementProcessGroup,
  PartMeasurementResolvedCandidate,
  PartMeasurementSheetDto,
  ResolveTicketResponse
} from '../../features/part-measurement/types';

type HubLocationState = {
  productNo?: string;
  resourceCdFilter?: string;
  templateCreated?: boolean;
};

export function KioskPartMeasurementPage() {
  const clientKey = getResolvedClientKey();
  const navigate = useNavigate();
  const location = useLocation();

  const [processGroup, setProcessGroup] = useState<PartMeasurementProcessGroup>(() =>
    loadPartMeasurementProcessGroup()
  );
  const [productNoInput, setProductNoInput] = useState('');
  const [resourceCdFilter, setResourceCdFilter] = useState('');
  const [scanOpen, setScanOpen] = useState(false);
  const [resolveResult, setResolveResult] = useState<ResolveTicketResponse | null>(null);
  const [drafts, setDrafts] = useState<PartMeasurementSheetDto[]>([]);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [resolving, setResolving] = useState(false);
  const [opening, setOpening] = useState(false);
  const busy = resolving || opening;

  const lookupVersion = useRef(0);
  const draftVersion = useRef(0);
  const mounted = useMountedRef();
  const invalidateLookup = useCallback(() => {
    lookupVersion.current += 1;
    setResolving(false);
    setResolveResult(null);
    setMessage(null);
  }, []);

  useEffect(() => () => {
    lookupVersion.current += 1;
    draftVersion.current += 1;
  }, []);

  useEffect(() => {
    savePartMeasurementProcessGroup(processGroup);
  }, [processGroup]);

  useEffect(() => {
    const st = location.state as HubLocationState | null;
    if (!st) return;
    invalidateLookup();
    if (typeof st.productNo === 'string' && st.productNo.trim()) {
      setProductNoInput(st.productNo.trim());
    }
    if (typeof st.resourceCdFilter === 'string') {
      setResourceCdFilter(st.resourceCdFilter.trim());
    }
    if (st.templateCreated) {
      setMessage('テンプレートを登録しました。日程を照会して記録表を開始してください。');
    }
    void navigate(location.pathname, { replace: true, state: null });
  }, [invalidateLookup, location.pathname, location.state, navigate]);

  const refreshDrafts = useCallback(async () => {
    const version = ++draftVersion.current;
    try {
      const { sheets } = await listPartMeasurementDrafts({ limit: 50 }, clientKey);
      if (version !== draftVersion.current) return;
      setDrafts(sheets);
      setDraftError(null);
    } catch (e: unknown) {
      if (version !== draftVersion.current) return;
      const failed = (e as { response?: unknown }).response ? e : null;
      setDraftError(getApiErrorMessage(failed, '取得に失敗しました。'));
    }
  }, [clientKey]);

  useEffect(() => {
    void refreshDrafts();
  }, [refreshDrafts]);

  const handleScanSuccess = (text: string) => {
    invalidateLookup();
    setProductNoInput(text.trim());
    setScanOpen(false);
  };

  // 送信済みの記録表作成は取り消せない。応答が戻るまで次の照会を待たせる。
  const openSheetFromResolved = async (
    row: PartMeasurementResolvedCandidate,
    resolvedGroup: PartMeasurementProcessGroup,
    scannedBarcodeRaw: string
  ) => {
    const version = lookupVersion.current;
    const fkojun = row.fkojun == null ? undefined : String(row.fkojun);
    setOpening(true);
    try {
      const res = await findOrOpenPartMeasurementSheet(
        {
          productNo: row.productNo,
          fseiban: row.fseiban,
          fhincd: row.fhincd,
          fhinmei: row.fhinmei,
          machineName: row.machineName,
          resourceCd: row.resourceCd,
          processGroup: resolvedGroup,
          fkojun,
          scannedBarcodeRaw,
          scheduleRowId: row.scheduleRowId
        },
        clientKey
      );
      if (version !== lookupVersion.current) {
        if (mounted.current && res.mode === 'created_draft') void refreshDrafts();
        return;
      }
      if (!navigateAfterFindOrOpen(navigate, res, { fkojun: fkojun ?? null, scheduleRowId: row.scheduleRowId, scannedBarcodeRaw })) {
        setMessage('記録表を開けませんでした。');
      }
    } catch (e: unknown) {
      if (version !== lookupVersion.current) return;
      const err = e as { response?: { data?: { message?: string } } };
      setMessage(err.response?.data?.message ?? '記録表を開けませんでした。');
    } finally {
      setOpening(false);
    }
  };

  const changeProcessGroup = (next: PartMeasurementProcessGroup) => {
    if (next === processGroup) return;
    invalidateLookup();
    setProcessGroup(next);
  };

  const handleResolve = async () => {
    const raw = productNoInput.trim();
    const pn = normalizeManufacturingOrderScanText(raw) ?? raw;
    if (!pn) {
      setMessage('製造order番号を入力するかバーコードをスキャンしてください。');
      return;
    }
    const version = ++lookupVersion.current;
    setResolving(true);
    setMessage(null);
    setResolveResult(null);
    try {
      const res = await resolvePartMeasurementTicket(
        {
          productNo: pn,
          processGroup,
          scannedBarcodeRaw: raw,
          resourceCd: resourceCdFilter.trim() || null
        },
        clientKey
      );
      if (version !== lookupVersion.current) return;
      setResolveResult(res);
      if (res.fhincdMismatch) {
        setMessage('日程データと照合で不一致がありました。候補から行を選んでください。');
      }
      if (!res.selected && res.candidates.length === 0) {
        setMessage('日程データに該当する製造order番号がありません。');
        return;
      }
      if (res.selected) {
        await openSheetFromResolved(res.selected, res.processGroup, raw);
      }
    } catch (e: unknown) {
      if (version !== lookupVersion.current) return;
      const err = e as { response?: { data?: { message?: string } } };
      setMessage(err.response?.data?.message ?? '照会に失敗しました。');
    } finally {
      if (version === lookupVersion.current) setResolving(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 p-4 text-white">
      <BarcodeScanModal
        open={scanOpen}
        formats={BARCODE_FORMAT_PRESET_ONE_DIMENSIONAL_CORE}
        readerOptions={BARCODE_READER_OPTIONS_KIOSK_DEFAULT}
        idleTimeoutMs={30_000}
        onSuccess={handleScanSuccess}
        onAbort={() => setScanOpen(false)}
      />

      <div className="flex flex-wrap items-center gap-3">
        <span className="text-sm font-semibold text-white/80">工程</span>
        <Button
          type="button"
          variant="primary"
          className={clsx(processGroup !== 'cutting' && 'opacity-40 grayscale')}
          onClick={() => changeProcessGroup('cutting')}
        >
          切削
        </Button>
        <Button
          type="button"
          variant="primary"
          className={clsx(processGroup !== 'grinding' && 'opacity-40 grayscale')}
          onClick={() => changeProcessGroup('grinding')}
        >
          研削
        </Button>
      </div>

      <div className="flex flex-wrap gap-2">
        <Link to="/kiosk/part-measurement/finalized">
          <Button type="button" variant="secondary">
            確定記録の閲覧
          </Button>
        </Link>
        <Button type="button" variant="secondary" onClick={() => void refreshDrafts()}>
          {KIOSK_PART_MEASUREMENT_IN_PROGRESS_REFRESH_LABEL}
        </Button>
      </div>

      <Card title={KIOSK_PART_MEASUREMENT_IN_PROGRESS_CARD_TITLE}>
        {draftError ? <p className="mb-2 text-sm font-semibold text-amber-800">{draftError}</p> : null}
        {drafts.length > 0 ? (
          <KioskPartMeasurementInProgressDraftList drafts={drafts} />
        ) : !draftError ? (
          <p className="text-sm text-slate-600">{KIOSK_PART_MEASUREMENT_IN_PROGRESS_EMPTY}</p>
        ) : null}
      </Card>

      <Card title="移動票（製造order番号）">
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex w-[14ch] max-w-full flex-col gap-1 text-sm font-semibold text-slate-700">
            製造order番号
            <Input
              value={productNoInput}
              onChange={(e) => { invalidateLookup(); setProductNoInput(e.target.value); }}
              placeholder="スキャンまたは手入力"
              className="w-full text-slate-900"
            />
          </label>
          <label className="flex w-[12ch] max-w-full flex-col gap-1 text-sm font-semibold text-slate-700">
            資源CD絞込（任意）
            <Input
              value={resourceCdFilter}
              onChange={(e) => { invalidateLookup(); setResourceCdFilter(e.target.value); }}
              className="w-full text-slate-900"
            />
          </label>
          <Button type="button" variant="secondary" onClick={() => { if (busy) invalidateLookup(); setScanOpen(true); }}>
            バーコード
          </Button>
          <Button type="button" variant="primary" onClick={() => void handleResolve()} disabled={busy}>
            日程を照会
          </Button>
        </div>
      </Card>

      {resolveResult && resolveResult.ambiguous ? (
        <Card title="候補を選択">
          <p className="mb-2 text-sm text-amber-200">複数行が該当しました。1つ選んでください。</p>
          <div className="flex flex-col gap-2">
            {resolveResult.candidates.map((c) => (
              <Button
                key={c.scheduleRowId}
                type="button"
                variant="secondary"
                className="justify-start text-left"
                onClick={() => void openSheetFromResolved(c, resolveResult.processGroup, productNoInput.trim())}
                disabled={busy}
              >
                製番 {c.fseiban} / 品番 {c.fhincd} / 資源 {c.resourceCd} / 工順 {c.fkojun ?? '—'} / {c.fhinmei || '—'}
              </Button>
            ))}
          </div>
        </Card>
      ) : null}

      {message ? <p className="text-sm font-semibold text-amber-200">{message}</p> : null}
    </div>
  );
}
