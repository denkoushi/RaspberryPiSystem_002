import { logger } from '../../lib/logger.js';
import type { MeasuringInstrumentLoanEventService } from './measuring-instrument-loan-event.service.js';

/** 計測機器の返却を、サイネージと集計が読むイベントへ写す。返却は成立済みなので、写せなくても失敗にしない */
export async function mirrorInstrumentReturnEvent(
  loanEventService: Pick<MeasuringInstrumentLoanEventService, 'recordNfcEvent'>,
  loan: {
    id: string;
    returnedAt: Date | null;
    clientId: string | null;
    measuringInstrument: { managementNumber: string; name: string } | null;
    employee: { displayName: string; employeeCode: string } | null;
  },
  clientId?: string
): Promise<void> {
  try {
    await loanEventService.recordNfcEvent({
      managementNumber: loan.measuringInstrument?.managementNumber ?? '',
      action: '返却',
      eventAt: loan.returnedAt ?? new Date(),
      borrowerName: loan.employee?.displayName ?? null,
      employeeCode: loan.employee?.employeeCode ?? null,
      instrumentName: loan.measuringInstrument?.name ?? null,
      loanId: loan.id,
      clientId: clientId ?? loan.clientId ?? null,
    });
  } catch (error) {
    logger.warn({ err: error, loanId: loan.id }, 'Failed to mirror NFC return event for analytics');
  }
}
