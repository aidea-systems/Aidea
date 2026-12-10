import {
  type BasisPoints,
  type Currency,
  type Money,
  type StayChargeId,
  type TaxClassId,
  isZero,
  multiply,
  splitTaxInclusive,
} from '@bi/core';
import { type BillSettings, touristTaxPerPerson } from './bill-settings.js';
import { sumOf } from './money-sum.js';
import type { Reservation } from './reservation.js';
import { CHARGE_DEPARTMENTS, type StayCharge } from './stay-charge.js';

/**
 * The guest's bill: what a stay owes (docs/modules/accommodation.md,
 * "The guest's bill"; ADR 0025). Pure. **A bill is not an invoice**: it
 * has no number, is not fiscalized and posts nothing.
 */

/** Every department a line of a bill can be under. The first two are worked out, never added by hand. */
export const BILL_DEPARTMENTS = ['room', 'tourist-tax', ...CHARGE_DEPARTMENTS] as const;
export type BillDepartment = (typeof BILL_DEPARTMENTS)[number];

/** A stay has one bill, or two when it is split: A and B. */
export type BillNumber = 1 | 2;

const DAY_MS = 24 * 60 * 60 * 1000;
const isoDate = (date: Date): string => date.toISOString().slice(0, 10);

/**
 * How a line of a bill is named, since most lines are worked out and
 * have no row to point at. Paired with the DB CHECK
 * `stay_bill_lines_key_check` in migration 0002.
 */
export const BILL_LINE_KEY_PATTERN =
  /^(?:(?:night|tourist-tax):\d{4}-\d{2}-\d{2}|charge:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
export const nightKey = (night: Date): string => `night:${isoDate(night)}`;
export const touristTaxKey = (night: Date): string => `tourist-tax:${isoDate(night)}`;
export const chargeKey = (id: StayChargeId): string => `charge:${id.toLowerCase()}`;

/**
 * One line of a bill.
 *
 *   - `night`: a room night, at the reservation's price.
 *   - `tourist-tax`: the tourist tax of that night; `adults` is how many
 *     people it was charged for.
 *   - `charge`: added by hand; `removed` says whether it was taken off.
 *   - `removal`: the line that took one off, with its `reason`. It has
 *     no place of its own: it is on the bill of its charge and cannot
 *     be moved.
 *
 * `amount` includes VAT and is negative for a removal. `date` is a
 * calendar date of the venue.
 */
export type BillLine = {
  readonly key: string;
  readonly kind: 'night' | 'tourist-tax' | 'charge' | 'removal';
  readonly date: Date;
  readonly department: BillDepartment;
  /** What a person wrote. `null` for a room night and the tourist tax. */
  readonly description: string | null;
  readonly amount: Money;
  readonly bill: BillNumber;
  readonly adults: number | null;
  readonly chargeId: StayChargeId | null;
  readonly removesChargeId: StayChargeId | null;
  readonly reason: string | null;
  readonly removed: boolean;
};

/** May this line be moved to the other bill? Everything but a removal, which follows its charge. */
export const isMovable = (line: Pick<BillLine, 'kind'>): boolean => line.kind !== 'removal';

/** The tax in the lines of one pair of rates: their amount, and how it splits. */
export type BillTax = {
  readonly vatRateBp: BasisPoints;
  readonly consumptionTaxRateBp: BasisPoints;
  readonly gross: Money;
  readonly net: Money;
  readonly vat: Money;
  readonly consumptionTax: Money;
};

/** One of a stay's bills with its own figures: each will have its own invoice. */
export type BillPart = {
  readonly bill: BillNumber;
  /** Everything on it: room nights, charges and the tourist tax. */
  readonly total: Money;
  /** Of that, the tourist tax: no VAT on it, and not the hotel's revenue. */
  readonly touristTax: Money;
  /** The rest, by pair of rates, lowest VAT rate first. */
  readonly taxes: readonly BillTax[];
};

export type GuestBill = {
  readonly currency: Currency;
  /** How many room nights are on the bill. */
  readonly nights: number;
  /** By date, and within a date the room night, its tourist tax, then what was added by hand. */
  readonly lines: readonly BillLine[];
  readonly total: Money;
  readonly touristTax: Money;
  /** One entry while the bill is whole, two once a line is on the second. */
  readonly bills: readonly BillPart[];
  /** What each department comes to, the largest first. Departments that come to nothing are left out. */
  readonly byDepartment: readonly { department: BillDepartment; amount: Money }[];
};

/**
 * The nights a stay is charged for (ADR 0025, decision 4), as calendar
 * dates. `today` and `checkedOutOn` are the venue's own dates.
 *
 *   - Before check-in, none.
 *   - A guest in the house: every night from the arrival date to
 *     tonight, also past the departure date. A guest who stays, pays.
 *   - After check-out: every night from the arrival date up to, not
 *     including, the date of the check-out, and at least one. An early
 *     departure pays the nights stayed.
 *   - A cancelled reservation or a no-show: none.
 *
 * A guest who came a day late is charged from the arrival date: the
 * room was kept for them.
 */
export function nightsCharged(
  reservation: Pick<Reservation, 'status' | 'arrival'>,
  today: Date,
  checkedOutOn: Date | null,
): Date[] {
  let until: number;
  if (reservation.status === 'in-house') {
    until = today.getTime() + DAY_MS;
  } else if (reservation.status === 'checked-out') {
    if (checkedOutOn === null) {
      throw new Error('nightsCharged: a checked-out stay without the date of its check-out');
    }
    until = Math.max(checkedOutOn.getTime(), reservation.arrival.getTime() + DAY_MS);
  } else {
    return [];
  }
  const nights: Date[] = [];
  for (let night = reservation.arrival.getTime(); night < until; night += DAY_MS) {
    nights.push(new Date(night));
  }
  return nights;
}

/** The two rates of a tax class, as `splitTaxInclusive` wants them. */
export type BillRates = {
  readonly vatRateBp: BasisPoints;
  readonly consumptionTaxRateBp: BasisPoints;
};

/**
 * Work a stay's bill out.
 *
 *   - `charges`: every row of the stay, charges and removals.
 *   - `onSecondBill`: the keys of the lines that were moved to bill B.
 *   - `rates`: the rates of every tax class the bill touches, as they
 *     stand now. A class that is missing here is a programming error
 *     and throws: foreign keys say each exists.
 *
 * Amounts include VAT. To say how much of a bill is tax, its lines are
 * grouped by their pair of rates and each group is split **once** with
 * `splitTaxInclusive`, as the till does (ADR 0022, decision 3), per
 * bill, because each bill becomes an invoice of its own. The tourist
 * tax is in no group.
 *
 * The settings' currency must be the reservation's; the caller checks.
 */
export function buildGuestBill(input: {
  reservation: Pick<Reservation, 'status' | 'arrival' | 'adults' | 'rate'>;
  today: Date;
  checkedOutOn: Date | null;
  settings: Pick<BillSettings, 'roomTaxClassId' | 'touristTaxSummer' | 'touristTaxWinter'>;
  charges: readonly StayCharge[];
  onSecondBill: ReadonlySet<string>;
  rates: ReadonlyMap<TaxClassId, BillRates>;
}): GuestBill {
  const { reservation, settings, charges, onSecondBill, rates } = input;
  const currency = reservation.rate.currency;
  const billOf = (key: string): BillNumber => (onSecondBill.has(key) ? 2 : 1);
  type Priced = BillLine & { readonly taxClassId: TaxClassId | null; readonly order: number };
  const lines: Priced[] = [];

  const nights = nightsCharged(reservation, input.today, input.checkedOutOn);
  for (const night of nights) {
    const base = {
      date: night,
      description: null,
      chargeId: null,
      removesChargeId: null,
      reason: null,
      removed: false,
    };
    lines.push({
      ...base,
      key: nightKey(night),
      kind: 'night',
      department: 'room',
      amount: reservation.rate,
      bill: billOf(nightKey(night)),
      adults: null,
      taxClassId: settings.roomTaxClassId,
      order: 0,
    });
    const perPerson = touristTaxPerPerson(settings, night);
    if (perPerson.currency !== currency) {
      throw new Error(
        `buildGuestBill: tourist tax in ${perPerson.currency} on a bill in ${currency}`,
      );
    }
    const tax = multiply(perPerson, BigInt(reservation.adults));
    if (!isZero(tax)) {
      lines.push({
        ...base,
        key: touristTaxKey(night),
        kind: 'tourist-tax',
        department: 'tourist-tax',
        amount: tax,
        bill: billOf(touristTaxKey(night)),
        adults: reservation.adults,
        taxClassId: null,
        order: 1,
      });
    }
  }

  const removedIds = new Set(
    charges.flatMap((c) => (c.removesChargeId ? [c.removesChargeId] : [])),
  );
  const inOrder = [...charges].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
  );
  inOrder.forEach((charge, index) => {
    const removal = charge.removesChargeId !== null;
    lines.push({
      key: chargeKey(charge.id),
      kind: removal ? 'removal' : 'charge',
      date: charge.chargedOn,
      department: charge.department,
      description: charge.description,
      amount: charge.amount,
      // A removal is on the bill of the charge it takes off.
      bill: billOf(chargeKey(charge.removesChargeId ?? charge.id)),
      adults: null,
      chargeId: charge.id,
      removesChargeId: charge.removesChargeId,
      reason: charge.reason,
      removed: removedIds.has(charge.id),
      taxClassId: charge.taxClassId,
      order: 2 + index,
    });
  });
  lines.sort((a, b) => a.date.getTime() - b.date.getTime() || a.order - b.order);

  const partOf = (bill: BillNumber): BillPart => {
    const own = lines.filter((line) => line.bill === bill);
    type Group = BillRates & { amounts: Money[] };
    const groups = new Map<string, Group>();
    for (const line of own) {
      if (line.taxClassId === null) continue;
      const lineRates = rates.get(line.taxClassId);
      if (lineRates === undefined) {
        throw new Error(`buildGuestBill: the rates of tax class ${line.taxClassId} were not given`);
      }
      const key = `${lineRates.vatRateBp}:${lineRates.consumptionTaxRateBp}`;
      const group = groups.get(key) ?? { ...lineRates, amounts: [] };
      group.amounts.push(line.amount);
      groups.set(key, group);
    }
    const taxes = [...groups.values()]
      .sort((a, b) => a.vatRateBp - b.vatRateBp || a.consumptionTaxRateBp - b.consumptionTaxRateBp)
      .map((group): BillTax => {
        const gross = sumOf(currency, group.amounts);
        return {
          vatRateBp: group.vatRateBp,
          consumptionTaxRateBp: group.consumptionTaxRateBp,
          gross,
          ...splitTaxInclusive(gross, group),
        };
      })
      // A charge and the line that took it off leave a group that comes to nothing.
      .filter((tax) => !isZero(tax.gross));
    return {
      bill,
      total: sumOf(
        currency,
        own.map((line) => line.amount),
      ),
      touristTax: sumOf(
        currency,
        own.filter((line) => line.kind === 'tourist-tax').map((line) => line.amount),
      ),
      taxes,
    };
  };
  const bills = lines.some((line) => line.bill === 2) ? [partOf(1), partOf(2)] : [partOf(1)];

  const byDepartment = BILL_DEPARTMENTS.map((department) => ({
    department,
    amount: sumOf(
      currency,
      lines.filter((line) => line.department === department).map((line) => line.amount),
    ),
  }))
    .filter((row) => !isZero(row.amount))
    .sort((a, b) =>
      a.amount.amount < b.amount.amount ? 1 : a.amount.amount > b.amount.amount ? -1 : 0,
    );

  return {
    currency,
    nights: nights.length,
    lines: lines.map(({ taxClassId: _taxClassId, order: _order, ...line }) => line),
    total: sumOf(
      currency,
      bills.map((part) => part.total),
    ),
    touristTax: sumOf(
      currency,
      bills.map((part) => part.touristTax),
    ),
    bills,
    byDepartment,
  };
}
