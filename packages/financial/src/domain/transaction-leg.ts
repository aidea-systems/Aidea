import type {
  AccountId,
  BankAccountId,
  LegalEntityId,
  PartyId,
  TransactionId,
  TransactionLegId,
} from '@bi/core';
import {
  LEG_DIRECTIONS,
  type LegDirection,
  type transactionLegs,
} from '../infrastructure/db/tables/transaction-legs.js';

export { LEG_DIRECTIONS };
export type { LegDirection };

/**
 * Domain shape of a TransactionLeg row. Posted-immutable per the ADR
 * 0009 carve-out; legs are immutable inside immutable parents.
 *
 * `tenantId` and `legalEntityId` are denormalized onto this table —
 * see migration 0015 inline rationale. The cross-row "leg's tenant /
 * LE matches parent's" invariants are enforced by RLS WITH CHECK
 * (tenant) and the composite parent FK (LE).
 *
 * `amount` is bigint minor units, always positive (DB CHECK
 * `transaction_legs_amount_positive_check`). Sign-via-direction
 * (`'debit'` / `'credit'`). The currency for the amount is the parent
 * Transaction's `currency` (single-currency-per-Transaction in Phase 2);
 * Phase 3 will reintroduce leg-level currency for multi-currency
 * transactions.
 *
 * `partyId`, `bankAccountId`, `cashRegisterId` are nullable; the
 * composite FKs to `parties` / `bank_accounts` use MATCH SIMPLE so the
 * FK skips when the column is null.
 *
 * `cashRegisterId` is `string | null` (un-branded) — the CashRegister
 * entity doesn't exist yet. When it lands, this field becomes
 * `CashRegisterId | null`. See backlog.
 *
 * `tags` is the LOB-module integration point. Module-owned namespaces
 * (e.g., `'coffee_shop.shop_id'`, `'construction.project_id'`) prevent
 * collisions. The financial core treats this as opaque
 * `Record<string, unknown>`; module-side parsers interpret.
 *
 * `description` is per-leg optional free-text annotation per the
 * domain model.
 */
export type TransactionLeg = {
  readonly id: TransactionLegId;
  readonly tenantId: string;
  readonly legalEntityId: LegalEntityId;
  readonly transactionId: TransactionId;
  readonly lineNumber: number;
  readonly accountId: AccountId;
  readonly direction: LegDirection;
  readonly amount: bigint;
  readonly partyId: PartyId | null;
  readonly bankAccountId: BankAccountId | null;
  readonly cashRegisterId: string | null;
  readonly tags: Record<string, unknown>;
  readonly description: string | null;
  readonly createdAt: Date;
};

/**
 * Closed-enum parser for the `direction` column. Used by the row→domain
 * mapper. Failure throws — by ADR 0014, closed-enum violations from the
 * DB are programmer errors (the CHECK should have caught them).
 */
export function parseLegDirection(raw: unknown): LegDirection {
  if (typeof raw !== 'string' || !LEG_DIRECTIONS.includes(raw as LegDirection)) {
    throw new Error(
      `TransactionLeg.direction: expected one of ${LEG_DIRECTIONS.join('|')}, got ${JSON.stringify(raw)}`,
    );
  }
  return raw as LegDirection;
}

/**
 * Row → domain mapper. Drizzle's branded `customType.fromDriver` brands
 * `id`, `legalEntityId`, `transactionId`, `accountId`, `partyId`,
 * `bankAccountId`; we still need to:
 *   - Parse `direction` into the closed-enum union.
 *   - Cast `tags` to `Record<string, unknown>` (no shape parsing — tag
 *     namespaces are LOB-module-owned).
 *
 * `amount` arrives as `bigint` from Drizzle's `bigint(..., { mode:
 * 'bigint' })` driver. Pass through.
 */
export function rowToTransactionLeg(row: typeof transactionLegs.$inferSelect): TransactionLeg {
  return {
    id: row.id,
    tenantId: row.tenantId,
    legalEntityId: row.legalEntityId,
    transactionId: row.transactionId,
    lineNumber: row.lineNumber,
    accountId: row.accountId,
    direction: parseLegDirection(row.direction),
    amount: row.amount,
    partyId: row.partyId,
    bankAccountId: row.bankAccountId,
    cashRegisterId: row.cashRegisterId,
    tags: row.tags as Record<string, unknown>,
    description: row.description,
    createdAt: row.createdAt,
  };
}
