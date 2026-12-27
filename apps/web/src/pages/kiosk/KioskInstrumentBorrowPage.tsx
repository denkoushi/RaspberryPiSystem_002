import clsx from 'clsx';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useMatch, useNavigate, useSearchParams } from 'react-router-dom';

import {
  getResolvedClientKey,
  getMeasuringInstrumentInspectionProfile,
  getMeasuringInstrumentByTagUid,
  getMeasuringInstrumentTags,
  postClientLogs,
  recordSelfInspectionInspectorInstrumentPreUseInspection,
  recordSelfInspectionInstrumentPreUseInspection
} from '../../api/client';
import { useKioskConfig, useMeasuringInstruments } from '../../api/hooks';
import { INSTRUMENT_BORROW_FIELD_WIDTH_CLASS } from '../../components/kiosk/instrumentBorrow/formFieldClass';
import { InstrumentBorrowGenreImagesPanel } from '../../components/kiosk/instrumentBorrow/InstrumentBorrowGenreImagesPanel';
import { InstrumentBorrowHeaderRow } from '../../components/kiosk/instrumentBorrow/InstrumentBorrowHeaderRow';
import { InstrumentBorrowInspectionItemCard } from '../../components/kiosk/instrumentBorrow/InstrumentBorrowInspectionItemCard';
import { InstrumentBorrowInspectionItemsGrid } from '../../components/kiosk/instrumentBorrow/InstrumentBorrowInspectionItemsGrid';
import { InstrumentBorrowPageLayout } from '../../components/kiosk/instrumentBorrow/InstrumentBorrowPageLayout';
import { InstrumentBorrowTagUidFields } from '../../components/kiosk/instrumentBorrow/InstrumentBorrowTagUidFields';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { isRetryableLoanError } from '../../features/kiosk/loan/offline/loanOutboxRunner';
import { useLoanOfflineQueue } from '../../features/kiosk/loan/offline/useLoanOfflineQueue';
import { returnSelfInspectionActorHandoffState } from '../../features/part-measurement/selfInspectionActorHandoff';
import {
  kioskSelfInspectionInspectorSessionPath,
  kioskSelfInspectionSessionPath
} from '../../features/part-measurement/selfInspectionRoutes';
import { useNfcStream } from '../../hooks/useNfcStream';

import type { InspectionItem, MeasuringInstrumentBorrowPayload } from '../../api/types';
import type { AxiosError } from 'axios';

type InstrumentSource = 'select' | 'tag' | null;

export function KioskInstrumentBorrowPage() {
  const { message: outboxMessage, submit } = useLoanOfflineQueue();
  const scanReadAtRef = useRef<string | undefined>(undefined);
  // 社員証を実際にかざして入った番号。手入力では入らない。点検項目の読み込みを待って送るときも残る。
  const scannedEmployeeTagUidRef = useRef<string | null>(null);
  const { data: instruments, isLoading: isLoadingInstruments } = useMeasuringInstruments();
  const { data: kioskConfig } = useKioskConfig();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const resolvedClientKey = getResolvedClientKey();
  const resolvedClientId = undefined;
  const selfInspectionSessionId = searchParams.get('selfInspectionSessionId')?.trim() ?? '';
  const selfInspectionEntryIndexRaw = searchParams.get('selfInspectionEntryIndex')?.trim() ?? '';
  const selfInspectionMode = searchParams.get('selfInspectionMode')?.trim() === 'inspector' ? 'inspector' : 'operator';
  const measurementActorAuthenticationId =
    searchParams.get('measurementActorAuthenticationId')?.trim() ?? '';
  const selfInspectionEntryIndex = Number(selfInspectionEntryIndexRaw);
  const isSelfInspectionPreUseMode =
    Boolean(selfInspectionSessionId) && Number.isFinite(selfInspectionEntryIndex) && selfInspectionEntryIndex >= 0;

  // defaultModeに基づいて戻り先を決定
  const returnPath = isSelfInspectionPreUseMode
    ? `${
        selfInspectionMode === 'inspector'
          ? kioskSelfInspectionInspectorSessionPath(selfInspectionSessionId)
          : kioskSelfInspectionSessionPath(selfInspectionSessionId)
      }?entryIndex=${Math.floor(selfInspectionEntryIndex)}`
    : kioskConfig?.defaultMode === 'PHOTO'
      ? '/kiosk/photo'
      : '/kiosk/tag';

  const [selectedInstrumentId, setSelectedInstrumentId] = useState('');
  const [instrumentSource, setInstrumentSource] = useState<InstrumentSource>(null);
  const [inspectionItems, setInspectionItems] = useState<InspectionItem[]>([]);
  const [inspectionLoading, setInspectionLoading] = useState(false);
  const [genreImageUrls, setGenreImageUrls] = useState<string[]>([]);
  const [readyInspectionInstrumentId, setReadyInspectionInstrumentId] = useState<string | null>(null);
  const [profileUnavailable, setProfileUnavailable] = useState(false);
  const canSubmitInspection = readyInspectionInstrumentId === selectedInstrumentId ||
    (!selfInspectionSessionId && profileUnavailable);

  const [instrumentTagUid, setInstrumentTagUid] = useState('');
  const [resolvedInstrumentTagUid, setResolvedInstrumentTagUid] = useState('');
  const [employeeTagUid, setEmployeeTagUid] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isNg, setIsNg] = useState(false);
  const employeeTagInputRef = useRef<HTMLInputElement>(null);
  // スコープ分離: このページがアクティブな場合のみNFCを有効にする
  const isActiveRoute = useMatch('/kiosk/instruments/borrow');
  const nfcEvent = useNfcStream(Boolean(isActiveRoute));
  const lastNfcEventKeyRef = useRef<string | null>(null);

  const hasInstrument = selectedInstrumentId || instrumentTagUid.trim();

  const toShortMessage = (msg?: string) => {
    if (!msg) return '送信に失敗しました。再スキャンしてください。';
    const lower = msg.toLowerCase();
    if (
      msg.includes('計測機器') &&
      (msg.includes('登録されていません') || lower.includes('instrument not found'))
    ) {
      return 'タグ未登録（計測機器）';
    }
    if (
      msg.includes('従業員') &&
      (msg.includes('登録されていません') || lower.includes('employee not found'))
    ) {
      return 'タグ未登録（社員）';
    }
    if (msg.includes('貸出中') || lower.includes('already borrowed')) {
      return '既に貸出中です';
    }
    return msg.length > 40 ? '送信に失敗しました。再スキャンしてください。' : msg;
  };

  // タグUID入力時に計測機器を自動選択
  useEffect(() => {
    // URLクエリに tagUid があれば初期セット（持出タブからの誘導用）
    const initialTag = searchParams.get('tagUid');
    if (initialTag) {
      setInstrumentTagUid(initialTag);
    }
    // 一度だけ評価
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 計測機器タグ未登録で誘導された場合は明示的にエラーメッセージを表示
  useEffect(() => {
    if (searchParams.get('notFound') === '1') {
      setMessage('タグ未登録（計測機器）');
    }
  }, [searchParams]);

  useEffect(() => {
    const searchInstrumentByTag = async () => {
      if (!instrumentTagUid || instrumentTagUid.trim().length === 0) {
        setResolvedInstrumentTagUid('');
        if (instrumentSource !== 'select') {
          setSelectedInstrumentId('');
        }
        return;
      }
      try {
        setResolvedInstrumentTagUid(instrumentTagUid.trim());
        const instrument = await getMeasuringInstrumentByTagUid(instrumentTagUid.trim());
        if (instrument && instrument.id !== selectedInstrumentId) {
          setSelectedInstrumentId(instrument.id);
          if (!instrumentSource) {
            setInstrumentSource('tag');
          }
        }
      } catch (error) {
        // タグUIDが見つからない場合はエラーを表示しない（手動選択も可能なため）
        console.debug('Tag UID not found:', instrumentTagUid);
        setProfileUnavailable(isRetryableLoanError(error));
        if (instrumentSource !== 'select') {
          setSelectedInstrumentId('');
        }
      }
    };

    // デバウンス: 500ms後に検索
    const timeoutId = setTimeout(searchInstrumentByTag, 500);
    return () => clearTimeout(timeoutId);
  }, [instrumentTagUid, selectedInstrumentId, instrumentSource]);

  // ドロップダウン選択時、最初のタグを自動解決する
  useEffect(() => {
    const resolveTagFromSelection = async () => {
      if (!selectedInstrumentId || instrumentSource !== 'select') {
        return;
      }
      try {
        const { tags } = await getMeasuringInstrumentTags(selectedInstrumentId);
        const firstTag = tags?.[0]?.rfidTagUid ?? '';
        setResolvedInstrumentTagUid(firstTag);
        setInstrumentTagUid(firstTag);
        // タグ未登録でもドロップダウン選択で進めるため、メッセージのみ表示
        if (!firstTag) {
          setMessage('計測機器のタグが未登録です。タグを紐付けるか、このまま氏名タグをスキャンしてください。');
        } else {
          setMessage(null);
        }
      } catch (error) {
        console.error(error);
        // タグ取得失敗時も計測機器IDで進める
        setMessage('計測機器タグの取得に失敗しました。氏名タグをスキャンして続行できます。');
      }
    };
    resolveTagFromSelection();
  }, [selectedInstrumentId, instrumentSource]);

  // 選択された計測機器に紐づく点検項目を取得
  useEffect(() => {
    let cancelled = false;
    const fetchInspectionItems = async () => {
      setReadyInspectionInstrumentId(null);
      if (!selectedInstrumentId) {
        setInspectionItems([]);
        setGenreImageUrls([]);
        setInspectionLoading(false);
        setIsNg(false);
        return;
      }
      setProfileUnavailable(false);
      setInspectionLoading(true);
      setInspectionItems([]);
      setGenreImageUrls([]);
      setIsNg(false);
      try {
        const profile = await getMeasuringInstrumentInspectionProfile(selectedInstrumentId);
        if (cancelled) return;
        setInspectionItems(profile.inspectionItems);
        const images = [profile.genre?.imageUrlPrimary, profile.genre?.imageUrlSecondary].filter(
          (image): image is string => typeof image === 'string' && image.length > 0
        );
        setGenreImageUrls(images);
        setReadyInspectionInstrumentId(profile.genre && images.length > 0 ? selectedInstrumentId : null);
        if (!profile.genre) {
          setMessage('計測機器ジャンルが未設定のため、持出できません。管理コンソールで設定してください。');
        } else if (images.length === 0) {
          setMessage('計測機器ジャンル画像が未設定のため、持出できません。管理コンソールで設定してください。');
        } else {
          setMessage(null);
        }
        setIsNg(false); // 計測機器変更時にNGフラグをリセット
      } catch (error) {
        if (cancelled) return;
        console.error(error);
        setProfileUnavailable(isRetryableLoanError(error));
        setMessage('点検項目/ジャンル設定の取得に失敗しました。計測機器を確認してください。');
      } finally {
        if (!cancelled) setInspectionLoading(false);
      }
    };
    fetchInspectionItems();
    return () => { cancelled = true; };
  }, [selectedInstrumentId]);

  // 計測機器選択後、氏名タグ入力欄にフォーカス（タグ解決後も再度フォーカス）
  useEffect(() => {
    if (selectedInstrumentId && !isNg) {
      setTimeout(() => {
        employeeTagInputRef.current?.focus();
      }, 0);
    }
  }, [selectedInstrumentId, resolvedInstrumentTagUid, instrumentSource, isNg]);

  const handleNg = async () => {
    if (!hasInstrument) {
      setMessage('計測機器を選択するかタグUIDを入力してください。');
      return;
    }
    if (!resolvedInstrumentTagUid.trim()) {
      setMessage('計測機器のタグが未登録です。タグを紐付けてください。');
      return;
    }
    if (!employeeTagUid.trim()) {
      setMessage('氏名タグUIDを入力してください。');
      return;
    }
    if (!canSubmitInspection) {
      setMessage('計測機器ジャンルまたは点検画像が未設定のため、持出できません。管理コンソールで設定してください。');
      return;
    }
    if (isSelfInspectionPreUseMode) {
      setMessage('使用前点検NGのため、自主検査の使用機器には追加しません。');
      navigate(returnPath, { replace: true });
      return;
    }
    setIsNg(true);
    setIsSubmitting(true);
    setMessage(null);
    try {
      const loan = await submit({ route: 'instrumentBorrow', body: {
        instrumentTagUid: resolvedInstrumentTagUid.trim(),
        employeeTagUid
      } }, scanReadAtRef.current);
      // NGの場合は点検記録を作成しない（個別項目の記録は不要）
      setMessage(loan ? `持出登録完了（NG）: Loan ID = ${loan.id}` : null);
      resetForm();
      // defaultModeに応じた画面へ戻す
      navigate(returnPath, { replace: true });
    } catch (error) {
      console.error(error);
      const apiErr = error as Partial<AxiosError<{ message?: string }>>;
      const apiMessage: string | undefined = apiErr.response?.data?.message;
      const errorMessage = apiMessage || apiErr?.message || 'エラーが発生しました。入力値を確認してください。';
      setMessage(errorMessage);
      setIsNg(false);
      
      // エラーログをサーバーに送信
      postClientLogs(
        {
          clientId: resolvedClientId || 'raspberrypi4-kiosk1',
          logs: [
            {
              level: 'ERROR',
              message: `instrument-borrow NG failed: ${errorMessage}`,
              context: {
                selectedInstrumentId,
                employeeTagUid,
                isNg: true,
                error: {
                  message: apiErr?.message,
                  status: apiErr?.response?.status,
                  apiMessage
                }
              }
            }
          ]
        },
        resolvedClientKey
      ).catch(() => {
        /* noop - ログ送信失敗は無視 */
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSubmit = useCallback(async (e?: FormEvent, employeeTagUidOverride?: string) => {
    if (e) {
      scanReadAtRef.current = undefined;
      e.preventDefault();
    }
    const effectiveEmployeeUid = (employeeTagUidOverride ?? employeeTagUid).trim();
    const scannedEmployeeTagUid = scannedEmployeeTagUidRef.current;
    if (!hasInstrument) {
      setMessage('計測機器を選択するかタグUIDを入力してください。');
      return;
    }
    if (!effectiveEmployeeUid) {
      setMessage('氏名タグUIDを入力してください。');
      return;
    }
    if (!canSubmitInspection) {
      setMessage('計測機器ジャンルまたは点検画像が未設定のため、持出できません。管理コンソールで設定してください。');
      return;
    }
    if (isNg) {
      // NGの場合はhandleNgで処理済み
      return;
    }
    // タグ未登録でも計測機器IDで進める
    setIsSubmitting(true);
    setMessage(null);
    try {
      // undefinedを明示的に渡さず、存在するものだけを送る
      const payload: {
        employeeTagUid: string;
        instrumentTagUid?: string;
        instrumentId?: string;
      } = {
        employeeTagUid: effectiveEmployeeUid
      };
      const tagUid = resolvedInstrumentTagUid.trim();
      if (tagUid) {
        payload.instrumentTagUid = tagUid;
      } else if (selectedInstrumentId) {
        payload.instrumentId = selectedInstrumentId;
      }

      if (isSelfInspectionPreUseMode) {
        if (!tagUid) {
          setMessage('自主検査の使用前点検には計測機器タグが必要です。');
          setIsSubmitting(false);
          return;
        }
        if (!measurementActorAuthenticationId) {
          setMessage('作業者NFC認証がありません。自主検査画面で社員タグを再度スキャンしてください。');
          setIsSubmitting(false);
          return;
        }
        const recordPreUseInspection =
          selfInspectionMode === 'inspector'
            ? recordSelfInspectionInspectorInstrumentPreUseInspection
            : recordSelfInspectionInstrumentPreUseInspection;
        const preUsePayload = {
          instrumentTagUid: tagUid,
          employeeTagUid: effectiveEmployeeUid,
          measurementActorAuthenticationId,
          inspectionItemIds: inspectionItems.map(item => item.id)
        };
        await recordPreUseInspection(
          selfInspectionSessionId,
          Math.floor(selfInspectionEntryIndex),
          preUsePayload,
          resolvedClientKey
        );
        setMessage('使用前点検済');
        resetForm();
        navigate(returnPath, {
          replace: true,
          state: returnSelfInspectionActorHandoffState(location.state, {
            sessionId: selfInspectionSessionId,
            mode: selfInspectionMode,
            authenticationId: measurementActorAuthenticationId
          }, { scannedTagUid: scannedEmployeeTagUid, submittedTagUid: effectiveEmployeeUid })
        });
        return;
      }

      const loan = await submit({ route: 'instrumentBorrow', body: {
        ...payload as MeasuringInstrumentBorrowPayload,
        inspectionItemIds: inspectionItems.map(item => item.id),
      } }, scanReadAtRef.current);
      setMessage(loan ? `持出登録完了: Loan ID = ${loan.id}` : null);
      resetForm();
      // defaultModeに応じた画面へ戻す
      navigate(returnPath, { replace: true });
    } catch (error) {
      console.error(error);
      const apiErr = error as Partial<AxiosError<{ message?: string }>>;
      const apiMessage: string | undefined = apiErr.response?.data?.message;
      const rawMessage =
        typeof apiMessage === 'string' && apiMessage.length > 0 ? apiMessage : apiErr?.message;
      setMessage(toShortMessage(rawMessage));
      
      // エラーログをサーバーに送信
      postClientLogs(
        {
          clientId: resolvedClientId || 'raspberrypi4-kiosk1',
          logs: [
            {
              level: 'ERROR',
              message: `instrument-borrow failed: ${rawMessage || 'Unknown error'}`,
              context: {
                selectedInstrumentId,
                employeeTagUid: effectiveEmployeeUid,
                resolvedInstrumentTagUid,
                payload: {
                  employeeTagUid: effectiveEmployeeUid,
                  instrumentTagUid: resolvedInstrumentTagUid.trim() || undefined,
                  instrumentId: selectedInstrumentId || undefined
                },
                error: {
                  message: apiErr?.message,
                  status: apiErr?.response?.status,
                  statusText: apiErr?.response?.statusText,
                  apiMessage
                }
              }
            }
          ]
        },
        resolvedClientKey
      ).catch(() => {
        /* noop - ログ送信失敗は無視 */
      });
      
      // エラー時は自動再送を防ぐため、氏名タグをクリアして再スキャンを促す
      setEmployeeTagUid('');
    } finally {
      setIsSubmitting(false);
    }
  }, [
    selectedInstrumentId,
    employeeTagUid,
    isNg,
    inspectionItems,
    canSubmitInspection,
    submit,
    hasInstrument,
    resolvedInstrumentTagUid,
    navigate,
    returnPath,
    resolvedClientId,
    resolvedClientKey,
    isSelfInspectionPreUseMode,
    location.state,
    measurementActorAuthenticationId,
    selfInspectionMode,
    selfInspectionEntryIndex,
    selfInspectionSessionId
  ]);

  // NFCエージェントのイベントを処理（計測機器→氏名タグの順で自動送信）
  useEffect(() => {
    if (!nfcEvent) return;

    const eventKey = `${nfcEvent.uid}:${nfcEvent.timestamp}`;
    if (lastNfcEventKeyRef.current === eventKey) {
      return;
    }
    lastNfcEventKeyRef.current = eventKey;

    // デバッグログをサーバーに送信
    const isFirstScan = !instrumentTagUid && (!instrumentSource || instrumentSource === 'tag');
    postClientLogs(
      {
        clientId: resolvedClientId || 'raspberrypi4-kiosk1',
        logs: [
          {
            level: 'DEBUG',
            message: 'instrument-page nfc event',
            context: { uid: nfcEvent.uid, isFirstScan, hasInstrument }
          }
        ]
      },
      resolvedClientKey
    ).catch(() => {});

    // 1枚目のスキャンは計測機器タグとみなす（ただし最初に選択したソースを尊重）
    if (isFirstScan) {
      setInstrumentTagUid(nfcEvent.uid);
      setResolvedInstrumentTagUid(nfcEvent.uid);
      setInstrumentSource('tag');
      setMessage('計測機器タグを読み取りました。氏名タグをスキャンしてください。');
      return;
    }

    // 2枚目のスキャンは氏名タグとみなす（setStateは次描画まで反映されないため、APIは nfcEvent.uid を明示渡しする）
    if (!employeeTagUid) {
      setEmployeeTagUid(nfcEvent.uid);
      scannedEmployeeTagUidRef.current = nfcEvent.uid.trim();
      if (isNg || isSubmitting) {
        return;
      }
      if (!hasInstrument) {
        setMessage('計測機器を選択中です。少し待ってから再スキャンしてください。');
        return;
      }
      scanReadAtRef.current = nfcEvent.timestamp;
      if (!canSubmitInspection) return;
      void handleSubmit(undefined, nfcEvent.uid);
    }
  }, [nfcEvent, instrumentTagUid, employeeTagUid, isNg, isSubmitting, hasInstrument, canSubmitInspection, handleSubmit, instrumentSource, resolvedClientId, resolvedClientKey]);

  const resetForm = () => {
    setSelectedInstrumentId('');
    setInstrumentSource(null);
    setInstrumentTagUid('');
    setResolvedInstrumentTagUid('');
    setEmployeeTagUid('');
    setInspectionItems([]);
    setIsNg(false);
  };

  // 氏名タグUID入力時に自動送信（OKの場合のみ）
  useEffect(() => {
    if (
      !employeeTagUid.trim() ||
      !hasInstrument ||
      !canSubmitInspection ||
      isNg ||
      isSubmitting
    ) {
      return;
    }
    // デバウンス: 500ms後に自動送信
    const timeoutId = setTimeout(() => {
      handleSubmit();
    }, 500);
    return () => clearTimeout(timeoutId);
  }, [employeeTagUid, hasInstrument, canSubmitInspection, isNg, isSubmitting, handleSubmit, resolvedInstrumentTagUid]);

  return (
    <div className="flex h-dvh min-h-0 flex-col gap-6 p-6">
      <Card className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <InstrumentBorrowPageLayout
          header={
            <InstrumentBorrowHeaderRow
              title={isSelfInspectionPreUseMode ? '計測機器 使用前点検' : '計測機器 持出'}
              statusMessage={message || outboxMessage}
              trailing={
                inspectionItems.length > 0 && !isSelfInspectionPreUseMode ? (
                  <Button
                    type="button"
                    variant="secondary"
                    className={clsx('rounded-lg px-[18px] py-2 text-sm', isNg && 'bg-red-500 text-white hover:bg-red-600')}
                    onClick={handleNg}
                    disabled={isSubmitting || !hasInstrument || !employeeTagUid.trim() || !canSubmitInspection}
                  >
                    NGにする
                  </Button>
                ) : undefined
              }
            />
          }
          leftColumn={
            <form onSubmit={handleSubmit} className="flex flex-col gap-3">
              <label className={clsx('block text-sm font-semibold text-slate-700', INSTRUMENT_BORROW_FIELD_WIDTH_CLASS)}>
                計測機器を選択
                <div className="mt-1">
                  <select
                    className="w-full rounded-md border-2 border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900"
                    value={selectedInstrumentId}
                    onChange={(e) => {
                      if (instrumentSource && instrumentSource !== 'select') return;
                      setSelectedInstrumentId(e.target.value);
                      setInstrumentSource('select');
                    }}
                    required={instrumentTagUid.trim().length === 0}
                    disabled={isLoadingInstruments || instrumentSource === 'tag'}
                  >
                    <option value="">選択してください</option>
                    {instruments?.map((instrument) => (
                      <option key={instrument.id} value={instrument.id}>
                        {instrument.name}（{instrument.managementNumber}）
                      </option>
                    ))}
                  </select>
                </div>
              </label>

              <InstrumentBorrowTagUidFields
                instrumentTagUid={instrumentTagUid}
                onInstrumentTagUidChange={(value) => {
                  if (instrumentSource && instrumentSource !== 'tag' && resolvedInstrumentTagUid) return;
                  setInstrumentTagUid(value);
                  if (!instrumentSource || instrumentSource === 'select') {
                    setInstrumentSource('tag');
                  }
                }}
                instrumentInputDisabled={instrumentSource === 'select' && Boolean(resolvedInstrumentTagUid)}
                instrumentRequired={selectedInstrumentId.trim().length === 0}
                employeeTagUid={employeeTagUid}
                onEmployeeTagUidChange={(value) => {
                  scannedEmployeeTagUidRef.current = null;
                  setEmployeeTagUid(value);
                }}
                onEmployeeKeyDown={(e) => {
                  if (e.key === 'Enter' && !isNg && !isSubmitting && employeeTagUid.trim() && hasInstrument) {
                    e.preventDefault();
                    handleSubmit();
                  }
                }}
                employeeInputRef={employeeTagInputRef}
                employeeInputDisabled={isSubmitting || isNg}
              />

              <p className="mt-2 w-full text-sm font-semibold text-slate-700">点検項目</p>

              <div className="mt-1 flex w-full flex-col gap-2">
                {inspectionLoading ? (
                  <p className="text-sm text-slate-700">点検項目を読み込み中…</p>
                ) : inspectionItems.length === 0 ? (
                  <p className="text-sm text-slate-700">計測機器を選択すると点検項目が表示されます。</p>
                ) : (
                  <InstrumentBorrowInspectionItemsGrid>
                    {inspectionItems.map((item) => (
                      <InstrumentBorrowInspectionItemCard key={item.id} item={item} isNg={isNg} />
                    ))}
                  </InstrumentBorrowInspectionItemsGrid>
                )}
              </div>

              {inspectionItems.length === 0 && (
                <div>
                  <Button type="submit" disabled={isSubmitting || !canSubmitInspection} onClick={handleSubmit}>
                    {isSubmitting ? '送信中…' : '持出登録'}
                  </Button>
                </div>
              )}
            </form>
          }
          rightColumn={<InstrumentBorrowGenreImagesPanel imageUrls={genreImageUrls} />}
        />
      </Card>
    </div>
  );
}
