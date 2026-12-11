import { IconActionTooltip } from '../../../components/ui/IconActionTooltip';

import { procedureManualSymbolAction } from './procedure-manual-button-styles';

type MailDeliveryItem = { kind: string; status: string; mailDeliveryEnabled?: boolean };

export function canToggleProcedureManualMailDelivery(item: MailDeliveryItem) {
  return item.kind === 'assembly_procedure_document' && item.status === 'published';
}

export function ProcedureManualMailDeliveryButton({ item, busy, onToggle }: { item: MailDeliveryItem; busy: boolean; onToggle: () => void }) {
  const enabled = Boolean(item.mailDeliveryEnabled);
  return <IconActionTooltip label={enabled ? 'メール配信 オン' : 'メール配信 オフ'} disabled={busy}>
    <button type="button" aria-label="メール配信" aria-pressed={enabled}
      className={`${procedureManualSymbolAction} ${enabled ? '!border-[#7cc4ff] bg-[#7cc4ff] !text-[#0f1317]' : '!border-[#344252] !text-[#5d6b78]'}`}
      disabled={busy} onClick={onToggle}>
      <svg aria-hidden="true" className="h-[22px] w-[22px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
        <rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" />
      </svg>
    </button>
  </IconActionTooltip>;
}
