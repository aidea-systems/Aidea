import type { BusinessUnitId, CashRegisterId, LegalEntityId, TillRegisterId } from '@bi/core';
import type { tillRegisters } from '../infrastructure/db/tables/till-registers.js';

/**
 * The largest number a register's year may be set to start from. Paired
 * with the DB CHECK `till_register_years_first_number_check` in
 * migration 0000 (ADR 0012).
 */
export const RECEIPT_FIRST_NUMBER_MAX = 1_000_000_000;

/** The years a first number can be set for. Paired with the DB CHECKs on `number_year`. */
export const NUMBER_YEAR_MIN = 2000;
export const NUMBER_YEAR_MAX = 9999;

/**
 * Domain shape of a TillRegister row: a cash register a business unit
 * sells from. See docs/modules/till.md.
 *
 * Everything but the lifecycle and `metadata` is create-only. The cash
 * register itself, with its code, premises and linked account, belongs
 * to the financial core.
 */
export type TillRegister = {
  readonly id: TillRegisterId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly legalEntityId: LegalEntityId;
  readonly cashRegisterId: CashRegisterId;
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/** The first receipt number of a register in a calendar year, where one was set. */
export type RegisterYear = {
  readonly tillRegisterId: TillRegisterId;
  readonly year: number;
  readonly firstNumber: number;
};

export function rowToTillRegister(row: typeof tillRegisters.$inferSelect): TillRegister {
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    legalEntityId: row.legalEntityId,
    cashRegisterId: row.cashRegisterId,
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
