import {
  type BusinessUnitId,
  type Money,
  type RoomReservationId,
  type StayChargeId,
  type TaxClassId,
  money,
} from '@bi/core';
import { CHARGE_DEPARTMENTS, type stayCharges } from '../infrastructure/db/tables/stay-charges.js';
import { parseCurrencyFromDb } from './currency.js';

export { CHARGE_DEPARTMENTS };
/** A department a charge can be added under by hand. */
export type ChargeDepartment = (typeof CHARGE_DEPARTMENTS)[number];

/** Closed-enum parser. Throws on a value the DB CHECK should have refused. */
export function parseChargeDepartment(raw: string): ChargeDepartment {
  const found = CHARGE_DEPARTMENTS.find((d) => d === raw);
  if (found === undefined) throw new Error(`parseChargeDepartment: unknown department "${raw}"`);
  return found;
}

/**
 * Paired with the DB CHECKs `stay_charges_description_check` and
 * `stay_charges_kind_consistency_check` in migration 0002 (ADR 0012).
 */
export const STAY_CHARGE_DESCRIPTION_MIN_LENGTH = 2;
export const STAY_CHARGE_DESCRIPTION_MAX_LENGTH = 80;
export const STAY_CHARGE_REASON_MAX_LENGTH = 200;

/**
 * Domain shape of a StayCharge row: something a person added to a
 * stay's bill, or the line that takes one off (docs/modules/
 * accommodation.md, "StayCharge").
 *
 * `taxClassId` is the department's tax class at the venue when the
 * charge was added; its rates are read when the bill is.
 *
 * `amount` includes VAT. It is more than zero for a charge; a removal
 * has the charge's amount negated, names the charge in
 * `removesChargeId` and says why in `reason`. A row is never changed.
 *
 * `chargedOn` is a calendar date: a `Date` at UTC midnight.
 */
export type StayCharge = {
  readonly id: StayChargeId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly reservationId: RoomReservationId;
  readonly department: ChargeDepartment;
  readonly description: string;
  readonly taxClassId: TaxClassId;
  readonly amount: Money;
  readonly chargedOn: Date;
  readonly removesChargeId: StayChargeId | null;
  readonly reason: string | null;
  readonly clientRequestId: string | null;
  readonly createdBy: string;
  readonly createdAt: Date;
};

export function rowToStayCharge(row: typeof stayCharges.$inferSelect): StayCharge {
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    reservationId: row.reservationId,
    department: parseChargeDepartment(row.department),
    description: row.description,
    taxClassId: row.taxClassId,
    amount: money(row.amount, parseCurrencyFromDb(row.currency, 'stay_charges.currency')),
    chargedOn: row.chargedOn,
    removesChargeId: row.removesChargeId,
    reason: row.reason,
    clientRequestId: row.clientRequestId,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  };
}
