import {
  type AccountId,
  type BusinessPremisesId,
  type CashRegisterCode,
  type CashRegisterId,
  type Currency,
  type LegalEntityId,
  isOk,
  parseCashRegisterCode,
} from '@bi/core';
import type { cashRegisters } from '../infrastructure/db/tables/cash-registers.js';
import { parseCurrencyFromDb } from './currency.js';

/**
 * Longest allowed cash register name. Paired with the DB CHECK
 * `cash_registers_name_check` in migration 0018 (ADR 0012).
 */
export const CASH_REGISTER_NAME_MAX_LENGTH = 120;

/**
 * Domain shape of a CashRegister row: a till inside a business premises.
 * Its code is the last part of a receipt number, and it is where
 * physical cash sits. See docs/domain-model.md "CashRegister".
 *
 * `code`, `businessPremisesId`, `legalEntityId` and `currency` are
 * create-only. `legalEntityId` is always the premises' legal entity.
 *
 * There is no opening balance: the float belongs to a shift in the till
 * module, and the cash in a register is the balance of its ledger legs.
 */
export type CashRegister = {
  readonly id: CashRegisterId;
  readonly tenantId: string;
  readonly legalEntityId: LegalEntityId;
  readonly businessPremisesId: BusinessPremisesId;
  readonly code: CashRegisterCode;
  readonly name: string;
  readonly currency: Currency;
  readonly linkedAccountId: AccountId | null;
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/**
 * The exact set of fields `updateCashRegister` may change, per ADR 0013.
 *
 * `linkedAccountId` is freely editable, including to `null` and from one
 * account to another. It only decides where postings go from then on;
 * legs already posted keep their account. (BankAccount is stricter about
 * rebinding; a register's link is a posting default, not an identity.)
 */
export type UpdatableCashRegisterFields = {
  name: string;
  linkedAccountId: AccountId | null;
  metadata: Record<string, unknown>;
};

/**
 * Row to domain mapper. `code` and `currency` are text columns guarded
 * by DB CHECKs, so a value their parsers refuse is a broken invariant:
 * throw.
 */
export function rowToCashRegister(row: typeof cashRegisters.$inferSelect): CashRegister {
  const code = parseCashRegisterCode(row.code);
  if (!isOk(code)) {
    throw new Error(`cash_registers.code: invalid code ${row.code} on row ${row.id}`);
  }
  return {
    id: row.id,
    tenantId: row.tenantId,
    legalEntityId: row.legalEntityId,
    businessPremisesId: row.businessPremisesId,
    code: code.value,
    name: row.name,
    currency: parseCurrencyFromDb(row.currency, 'cash_registers.currency', row.id),
    linkedAccountId: row.linkedAccountId,
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
