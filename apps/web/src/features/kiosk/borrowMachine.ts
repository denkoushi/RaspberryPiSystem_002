import { createMachine, assign } from 'xstate';

import type { Loan } from '../../api/types';

interface BorrowContext {
  itemTagUid?: string;
  employeeTagUid?: string;
  error?: string;
  loan?: Loan;
}

type BorrowEvent =
  | { type: 'ITEM_SCANNED'; uid: string }
  | { type: 'EMPLOYEE_SCANNED'; uid: string }
  | { type: 'QUEUED' }
  | { type: 'RESET' }
  | { type: 'SUCCESS'; loan: Loan }
  | { type: 'FAIL'; message: string };

export function createBorrowMachine() {
  return createMachine({
    types: {
      context: {} as BorrowContext,
      events: {} as BorrowEvent
    },
    id: 'borrow',
    initial: 'collecting',
    context: {
      itemTagUid: undefined,
      employeeTagUid: undefined,
      error: undefined,
      loan: undefined
    },
    states: {
      // 任意の順序（アイテム→社員、社員→アイテムの両方）でタグを収集する
      collecting: {
        on: {
          ITEM_SCANNED: [
            {
              target: 'submitting',
              guard: ({ context }) => Boolean(context.employeeTagUid),
              actions: assign(({ event }) => ({
                itemTagUid: event?.type === 'ITEM_SCANNED' ? event.uid : undefined,
                error: undefined,
                loan: undefined
              }))
            },
            {
              target: 'collecting',
              actions: assign(({ event }) => ({
                itemTagUid: event?.type === 'ITEM_SCANNED' ? event.uid : undefined,
                employeeTagUid: undefined,
                error: undefined,
                loan: undefined
              }))
            }
          ],
          EMPLOYEE_SCANNED: [
            {
              target: 'submitting',
              guard: ({ context }) => Boolean(context.itemTagUid),
              actions: assign(({ event }) => ({
                employeeTagUid: event?.type === 'EMPLOYEE_SCANNED' ? event.uid : undefined,
                error: undefined,
                loan: undefined
              }))
            },
            {
              target: 'collecting',
              actions: assign(({ event }) => ({
                employeeTagUid: event?.type === 'EMPLOYEE_SCANNED' ? event.uid : undefined,
                itemTagUid: undefined,
                error: undefined,
                loan: undefined
              }))
            }
          ],
          RESET: {
            target: 'collecting',
            actions: assign(() => ({
              itemTagUid: undefined,
              employeeTagUid: undefined,
              error: undefined,
              loan: undefined
            }))
          }
        }
      },
      submitting: {
        on: {
          QUEUED: {
            target: 'collecting',
            actions: assign({ itemTagUid: () => undefined, employeeTagUid: () => undefined, loan: () => undefined, error: () => undefined })
          },
          SUCCESS: {
            target: 'success',
            actions: assign({
              loan: ({ event }) => event.loan,
              error: () => undefined
            })
          },
          FAIL: {
            target: 'collecting',
            actions: assign({
              error: ({ event }) => event.message,
              itemTagUid: () => undefined,
              employeeTagUid: () => undefined
            })
          }
        }
      },
      success: {
        entry: assign({ itemTagUid: () => undefined, employeeTagUid: () => undefined }),
        on: {
          RESET: {
            target: 'collecting',
            actions: assign(() => ({
              itemTagUid: undefined,
              employeeTagUid: undefined,
              error: undefined,
              loan: undefined
            }))
          }
        },
        after: {
          4000: { target: 'collecting', actions: assign({ loan: () => undefined }) }
        }
      }
    }
  });
}
