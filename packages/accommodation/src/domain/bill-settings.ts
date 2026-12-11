import {
  type AccountId,
  type BusinessUnitId,
  type LegalEntityId,
  type Money,
  type TaxClassId,
  money,
} from '@bi/core';
import type { accommodationBillSettings } from '../infrastructure/db/tables/bill-settings.js';
import { parseCurrencyFromDb } from './currency.js';
import type { ChargeDepartment } from './stay-charge.js';

/**
 * Domain shape of a BillSettings row: what a venue's bills need to
 * know (docs/modules/accommodation.md, "BillSettings"; ADR 0025).
 *
 * `departmentTaxClasses` has an entry for every department a charge
 * can be added under; `null` means the department cannot be charged at
 * this venue. The two tourist-tax amounts are per person per night and
 * may be zero, which means the tax is not charged.
 */
export type BillSettings = {
  readonly businessUnitId: BusinessUnitId;
  readonly tenantId: string;
  readonly legalEntityId: LegalEntityId;
  readonly roomTaxClassId: TaxClassId;
  readonly departmentTaxClasses: Readonly<Record<ChargeDepartment, TaxClassId | null>>;
  /** For nights from 1 April to 30 September. */
  readonly touristTaxSummer: Money;
  /** For the rest of the year. */
  readonly touristTaxWinter: Money;
  /**
   * The liability account the tourist tax is owed to, or `null`. A bill
   * with tourist tax on it cannot be invoiced without it.
   */
  readonly touristTaxAccountId: AccountId | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export function rowToBillSettings(
  row: typeof accommodationBillSettings.$inferSelect,
): BillSettings {
  const currency = parseCurrencyFromDb(row.currency, 'accommodation_bill_settings.currency');
  return {
    businessUnitId: row.businessUnitId,
    tenantId: row.tenantId,
    legalEntityId: row.legalEntityId,
    roomTaxClassId: row.roomTaxClassId,
    departmentTaxClasses: {
      minibar: row.minibarTaxClassId,
      restaurant: row.restaurantTaxClassId,
      bar: row.barTaxClassId,
      laundry: row.laundryTaxClassId,
      other: row.otherTaxClassId,
    },
    touristTaxSummer: money(row.touristTaxSummerAmount, currency),
    touristTaxWinter: money(row.touristTaxWinterAmount, currency),
    touristTaxAccountId: row.touristTaxAccountId,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * The first and last month, counted from 1, of the tourist tax's
 * higher season: 1 April to 30 September. The regulation that bounds
 * the amounts sets them for exactly this period and for the rest of
 * the year (Pravilnik o najnižem i najvišem iznosu turističke
 * pristojbe, NN 71/19). A county cannot choose other dates, so they
 * are not a setting.
 */
export const TOURIST_TAX_SUMMER_FIRST_MONTH = 4;
export const TOURIST_TAX_SUMMER_LAST_MONTH = 9;

/** The tourist tax per person for one night. `night` is a calendar date, a `Date` at UTC midnight. */
export function touristTaxPerPerson(
  settings: Pick<BillSettings, 'touristTaxSummer' | 'touristTaxWinter'>,
  night: Date,
): Money {
  const month = night.getUTCMonth() + 1;
  const summer = month >= TOURIST_TAX_SUMMER_FIRST_MONTH && month <= TOURIST_TAX_SUMMER_LAST_MONTH;
  return summer ? settings.touristTaxSummer : settings.touristTaxWinter;
}
