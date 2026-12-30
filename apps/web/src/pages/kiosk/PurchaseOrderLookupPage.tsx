import {
  BarcodeScanModal,
  BARCODE_FORMAT_PRESET_PURCHASE_ORDER,
  KIOSK_STANDARD_BARCODE_SCAN_SESSION,
} from '../../features/barcode-scan';
import { useIsPhoneViewport } from '../../features/mobile-placement/ui/useIsPhoneViewport';
import {
  PurchaseOrderLookupBackBar,
  PurchaseOrderLookupResultList,
  purchaseOrderLookupKioskTheme,
  usePurchaseOrderLookup
} from '../../features/purchase-order-lookup';
import { PurchaseOrderLookupPhoneView } from '../../features/purchase-order-lookup/components/PurchaseOrderLookupPhoneView';

export function PurchaseOrderLookupPage({ embedded = false }: { embedded?: boolean }) {
  const mp = usePurchaseOrderLookup();
  const isPhone = useIsPhoneViewport();
  const scanModal = (
    <BarcodeScanModal
      open={mp.scanOpen}
      formats={BARCODE_FORMAT_PRESET_PURCHASE_ORDER}
      engine="auto-native"
      {...KIOSK_STANDARD_BARCODE_SCAN_SESSION}
      onSuccess={mp.onScanSuccess}
      onAbort={() => mp.setScanOpen(false)}
    />
  );

  if (isPhone || embedded) {
    return <>
      <PurchaseOrderLookupPhoneView lookup={mp} embedded={embedded} />
      {scanModal}
    </>;
  }

  const statusText = mp.loading
    ? '照会中…'
    : mp.error != null
      ? mp.error
      : mp.currentResult != null
        ? `照会完了 — ${mp.currentResult.purchaseOrderNo}`
        : '';

  const statusClass = mp.loading
    ? purchaseOrderLookupKioskTheme.statusLoading
    : mp.error != null
      ? purchaseOrderLookupKioskTheme.statusErr
      : mp.currentResult != null
        ? purchaseOrderLookupKioskTheme.statusOk
        : 'min-h-[1.25rem]';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PurchaseOrderLookupBackBar />

      <div className={purchaseOrderLookupKioskTheme.panelRoot}>
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            inputMode="none"
            readOnly
            className={purchaseOrderLookupKioskTheme.orderInput}
            placeholder="0000000000"
            value={mp.orderNo}
            maxLength={10}
            autoComplete="off"
            aria-label="注文番号10桁（スキャンで入力）"
          />
          <button
            type="button"
            className={purchaseOrderLookupKioskTheme.primaryButton}
            onClick={() => mp.setScanOpen(true)}
          >
            スキャン
          </button>
        </div>

        <div className={statusClass} aria-live="polite">
          {statusText}
        </div>

        {mp.currentResult != null ? (
          <div className={purchaseOrderLookupKioskTheme.resultShell}>
            <PurchaseOrderLookupResultList data={mp.currentResult} />
          </div>
        ) : null}
      </div>

      {scanModal}
    </div>
  );
}
