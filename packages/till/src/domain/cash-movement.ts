import {
  type BusinessUnitId,
  type LegalEntityId,
  type Money,
  type TillCashMovementId,
  type TillRegisterId,
  type TillShiftId,
  type TransactionId,
  isOk,
  money,
  parseCurrency,
} from '@bi/core';
import type { tillCashMovements } from '../infrastructure/db/tables/till-cash-movements.js';
import type { TillShiftActor } from './till-shift.js';

/**
 * What can happen to the cash in a drawer without a sale. Paired with
 * the DB CHECK `till_cash_movements_kind_check` in migration 0003
 * (ADR 0012).
 *
 *   - `to_safe`: taken out of the drawer to the safe or the bank. Also
 *     what the owner taking cash for himself is.
 *   - `from_safe`: brought into the drawer from the safe, such as change.
 *   - `paid_out`: paid out of the drawer for something. Shows in the
 *     owner's overview as an expense of the venue.
 */
export const CASH_MOVEMENT_KINDS = ['to_safe', 'from_safe', 'paid_out'] as const;
export type CashMovementKind = (typeof CASH_MOVEMENT_KINDS)[number];

/**
 * Whether a kind puts cash into the drawer (+1) or takes it out (-1):
 * the sign with which a movement's amount counts in the cash a shift
 * expects at closing.
 */
export const CASH_MOVEMENT_DRAWER_SIGN: Readonly<Record<CashMovementKind, 1n | -1n>> = {
  to_safe: -1n,
  from_safe: 1n,
  paid_out: -1n,
};

/**
 * Longest description of a movement and longest reason for a reversal.
 * Paired with the DB CHECKs `till_cash_movements_description_check`
 * and `till_cash_movements_reversal_reason_check` in migration 0003.
 */
export const CASH_MOVEMENT_TEXT_MAX_LENGTH = 500;

export function parseCashMovementKind(raw: unknown): CashMovementKind | null {
  return CASH_MOVEMENT_KINDS.find((k) => k === raw) ?? null;
}

/**
 * Domain shape of a CashMovement row. Written once and never edited.
 * See docs/modules/till.md, "CashMovement".
 *
 * `amount` is positive on a movement. A record that reverses one
 * (`reversesMovementId` set, with `reversalReason`) has the same kind
 * and the amount with a negative sign, so that sums over a shift come
 * out as what actually moved.
 *
 * `reversedByMovementId` is not a column. It is looked up when the
 * movement is read: the reversal that names this movement, if there is
 * one.
 */
export type CashMovement = {
  readonly id: TillCashMovementId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly legalEntityId: LegalEntityId;
  readonly tillRegisterId: TillRegisterId;
  readonly shiftId: TillShiftId;
  readonly kind: CashMovementKind;
  readonly amount: Money;
  readonly description: string | null;
  readonly occurredAt: Date;
  readonly by: TillShiftActor;
  readonly clientRequestId: string;
  readonly transactionId: TransactionId;
  readonly reversesMovementId: TillCashMovementId | null;
  readonly reversalReason: string | null;
  readonly reversedByMovementId: TillCashMovementId | null;
  readonly createdAt: Date;
};

/**
 * Row to domain mapper. `kind` and `currency` are guarded by DB CHECKs,
 * so a value their parsers refuse is a broken invariant: throw.
 */
export function rowToCashMovement(
  row: typeof tillCashMovements.$inferSelect,
  reversedByMovementId: TillCashMovementId | null,
): CashMovement {
  const currency = parseCurrency(row.currency);
  if (!isOk(currency)) {
    throw new Error(`till_cash_movements.currency: invalid currency ${row.currency} on ${row.id}`);
  }
  const kind = parseCashMovementKind(row.kind);
  if (kind === null) {
    throw new Error(`till_cash_movements.kind: unexpected value ${row.kind} on ${row.id}`);
  }
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    legalEntityId: row.legalEntityId,
    tillRegisterId: row.tillRegisterId,
    shiftId: row.shiftId,
    kind,
    amount: money(row.amount, currency.value),
    description: row.description,
    occurredAt: row.occurredAt,
    by: { staffMemberId: row.staffMemberId, name: row.staffName },
    clientRequestId: row.clientRequestId,
    transactionId: row.transactionId,
    reversesMovementId: row.reversesMovementId,
    reversalReason: row.reversalReason,
    reversedByMovementId,
    createdAt: row.createdAt,
  };
}
