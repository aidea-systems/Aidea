import {
  type BasisPoints,
  type Currency,
  type Money,
  type StayChargeId,
  type TaxClassId,
  isZero,
  money,
  splitTaxInclusive,
} from '@bi/core';
import { type BillSettings, touristTaxPerPerson } from './bill-settings.js';
import { sumOf } from './money-sum.js';
import type { Reservation } from './reservation.js';
import { CHARGE_DEPARTMENTS, type StayCharge } from './stay-charge.js';
import {
  type ExemptionBasis,
  type TaxPerson,
  type TouristTaxOfNight,
  touristTaxOfNight,
} from './tourist-tax.js';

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
  /**
   * For a tourist tax line: what the night's tax is made of, who pays at
   * which amount and who pays nothing on which basis (ADR 0027, decision
   * 4). `null` for every other line.
   */
  readonly touristTax: Pick<TouristTaxOfNight, 'parts' | 'exempt'> | null;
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
 *     tonight, while tonight is a night they are booked for. From the
 *     booked departure date on, only the nights already slept: on the
 *     morning of departure tonight is not theirs, and a guest who has
 *     overstayed owes last night and not yet tonight (ADR 0025,
 *     "Paying at departure").
 *   - After check-out: every night from the arrival date up to, not
 *     including, the date of the check-out, and at least one. An early
 *     departure pays the nights stayed.
 *   - A cancelled reservation or a no-show: none.
 *
 * A guest who came a day late is charged from the arrival date: the
 * room was kept for them.
 */
export function nightsCharged(
  reservation: Pick<Reservation, 'status' | 'arrival' | 'departure'>,
  today: Date,
  checkedOutOn: Date | null,
): Date[] {
  let until: number;
  if (reservation.status === 'in-house') {
    const tonightIsBooked = today.getTime() < reservation.departure.getTime();
    until = tonightIsBooked ? today.getTime() + DAY_MS : today.getTime();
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

/** What working a bill out needs. */
export type GuestBillInput = {
  reservation: Pick<Reservation, 'status' | 'arrival' | 'departure' | 'adults' | 'rate'>;
  today: Date;
  checkedOutOn: Date | null;
  settings: Pick<BillSettings, 'roomTaxClassId' | 'touristTaxSummer' | 'touristTaxWinter'>;
  /** Every row of the stay, charges and removals. */
  charges: readonly StayCharge[];
  /** The keys of the lines that were moved to bill B. */
  onSecondBill: ReadonlySet<string>;
  /** The guests that stand on the stay: what the tourist tax is worked out from. */
  guests: readonly TaxPerson[];
};

/**
 * A line of a bill with what an invoice needs beside it: the tax class
 * its rates come from (none for the tourist tax, whose amounts per
 * person are on the line itself).
 */
export type PricedBillLine = BillLine & {
  readonly taxClassId: TaxClassId | null;
};

/**
 * The lines of a stay's bill, in order: by date, and within a date the
 * room night, its tourist tax, then what was added by hand in the
 * order it was added. Pure.
 *
 * The settings' currency must be the reservation's; the caller checks,
 * and a tourist tax in another currency throws.
 */
export function pricedBillLines(input: GuestBillInput): PricedBillLine[] {
  const { reservation, settings, charges, onSecondBill } = input;
  const currency = reservation.rate.currency;
  const billOf = (key: string): BillNumber => (onSecondBill.has(key) ? 2 : 1);
  const lines: (PricedBillLine & { readonly order: number })[] = [];

  for (const night of nightsCharged(reservation, input.today, input.checkedOutOn)) {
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
      touristTax: null,
      taxClassId: settings.roomTaxClassId,
      order: 0,
    });
    const perPerson = touristTaxPerPerson(settings, night);
    if (perPerson.currency !== currency) {
      throw new Error(`guest bill: tourist tax in ${perPerson.currency} on a bill in ${currency}`);
    }
    // A venue that charges no tourist tax has no line for it, whoever stays.
    if (isZero(perPerson)) continue;
    const tax = touristTaxOfNight({
      perPerson,
      arrival: reservation.arrival,
      adults: reservation.adults,
      guests: input.guests,
    });
    // A line of zero stands when someone is exempt: the invoice must show the basis.
    if (tax.parts.length > 0 || tax.exempt.length > 0) {
      lines.push({
        ...base,
        key: touristTaxKey(night),
        kind: 'tourist-tax',
        department: 'tourist-tax',
        amount: tax.amount,
        bill: billOf(touristTaxKey(night)),
        touristTax: { parts: tax.parts, exempt: tax.exempt },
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
      touristTax: null,
      chargeId: charge.id,
      removesChargeId: charge.removesChargeId,
      reason: charge.reason,
      removed: removedIds.has(charge.id),
      taxClassId: charge.taxClassId,
      order: 2 + index,
    });
  });
  return lines
    .sort((a, b) => a.date.getTime() - b.date.getTime() || a.order - b.order)
    .map(({ order: _order, ...line }) => line);
}

/**
 * Work a stay's bill out.
 *
 * `rates` are the rates of every tax class the bill touches, as they
 * stand now. A class that is missing is a programming error and
 * throws: foreign keys say each exists.
 *
 * Amounts include VAT. To say how much of a bill is tax, its lines are
 * grouped by their pair of rates and each group is split **once** with
 * `splitTaxInclusive`, as the till does (ADR 0022, decision 3), per
 * bill, because each bill becomes an invoice of its own. The tourist
 * tax is in no group.
 */
export function buildGuestBill(
  input: GuestBillInput & { rates: ReadonlyMap<TaxClassId, BillRates> },
): GuestBill {
  const { rates } = input;
  const currency = input.reservation.rate.currency;
  const lines = pricedBillLines(input);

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
    nights: lines.filter((line) => line.kind === 'night').length,
    lines: lines.map(({ taxClassId: _taxClassId, ...line }) => line),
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

// ---------------------------------------------------------------------------
// From a bill to the lines of its invoice.
// ---------------------------------------------------------------------------

/**
 * The words the system itself writes on an invoice. **Croatian on
 * purpose**: an invoice is a document under Croatian law for a Croatian
 * tax authority, whatever language the screen that asked for it is in
 * (ADR 0025, "Paying at departure"). What a person typed, a charge's
 * description or a room type's name, stands as they typed it.
 */
export const INVOICE_WORDS = {
  roomNight: 'Noćenje',
  accommodation: 'Smještaj',
  touristTax: 'Turistička pristojba',
  // čl. 6 of the Act: "osobe od navršenih 12 do 18 godina" pay it "umanjenu za 50 %".
  touristTaxReduced: 'Turistička pristojba, umanjena 50 % (od 12 do 18 godina)',
  // Followed by a colon and the basis. "Ne plaća se" covers both the
  // exemptions of čl. 5 and someone who lives in the town, who is not a
  // payer at all (čl. 4).
  touristTaxNotPaid: 'Turistička pristojba, ne plaća se',
  exemptions: {
    'child-under-12': 'dijete do 12 godina',
    disability: 'osoba s invaliditetom od 70 % i većim',
    'disability-companion': 'pratitelj osobe s invaliditetom',
    work: 'boravak zbog obavljanja poslova',
    'school-trip': 'školski paket-aranžman',
    'social-care': 'smještaj u okviru socijalne skrbi',
    student: 'učenik ili student',
    'local-resident': 'prebivalište u mjestu boravka',
  },
  departments: {
    minibar: 'Minibar',
    restaurant: 'Restoran',
    bar: 'Bar',
    laundry: 'Praonica rublja',
    other: 'Ostalo',
  },
} as const satisfies {
  departments: Record<(typeof CHARGE_DEPARTMENTS)[number], string>;
  exemptions: Record<ExemptionBasis, string>;
} & Record<string, unknown>;

/**
 * One line of an invoice as accommodation asks the till for it: a
 * taxed line, or the tourist tax, which is neither revenue nor a base
 * for VAT and goes to the account the venue's settings name.
 */
export type InvoiceLine =
  | {
      readonly kind: 'sale';
      readonly description: string;
      readonly groupName: string;
      readonly quantity: number;
      readonly unitPrice: Money;
      readonly taxClassId: TaxClassId;
    }
  | {
      readonly kind: 'tourist-tax';
      readonly description: string;
      /** Person-nights at this amount. */
      readonly quantity: number;
      readonly unitAmount: Money;
    };

/**
 * What one of a stay's bills puts on its invoice (docs/modules/
 * accommodation.md, "Paying a bill"). Pure.
 *
 *   - The room nights on that bill, as one line.
 *   - The tourist tax, one line per amount per person: a stay across
 *     1 April has two.
 *   - Each charge that still stands, under its department.
 *
 * A charge that was taken off, and the line that took it off, are left
 * out: together they come to nothing. So the lines add up to the
 * bill's total.
 */
export function invoiceLinesOf(
  lines: readonly PricedBillLine[],
  bill: BillNumber,
  roomTypeName: string,
): InvoiceLine[] {
  const own = lines.filter((line) => line.bill === bill);
  const invoice: InvoiceLine[] = [];

  const nights = own.filter((line) => line.kind === 'night');
  const night = nights[0];
  if (night !== undefined) {
    if (night.taxClassId === null)
      throw new Error('invoiceLinesOf: a room night without a tax class');
    invoice.push({
      kind: 'sale',
      description: `${INVOICE_WORDS.roomNight}, ${roomTypeName}`,
      groupName: INVOICE_WORDS.accommodation,
      quantity: nights.length,
      unitPrice: night.amount,
      taxClassId: night.taxClassId,
    });
  }

  // The tourist tax of the bill's nights, added up over them: one line
  // per amount (the whole, and the half), then a line of zero per basis
  // on which someone pays nothing, because the invoice must show the
  // basis (Zakon o turističkoj pristojbi, čl. 16 st. 2). Quantities are
  // person-nights.
  const paying = new Map<string, { unitAmount: Money; reduced: boolean; quantity: number }>();
  const exempt = new Map<ExemptionBasis, number>();
  for (const line of own) {
    if (line.kind !== 'tourist-tax') continue;
    if (line.touristTax === null) {
      throw new Error('invoiceLinesOf: a tourist tax line without what it is made of');
    }
    for (const part of line.touristTax.parts) {
      const key = `${part.reduced ? 'half' : 'full'}:${part.unitAmount.amount}`;
      const at = paying.get(key) ?? {
        unitAmount: part.unitAmount,
        reduced: part.reduced,
        quantity: 0,
      };
      paying.set(key, { ...at, quantity: at.quantity + part.persons });
    }
    for (const { basis, persons } of line.touristTax.exempt) {
      exempt.set(basis, (exempt.get(basis) ?? 0) + persons);
    }
  }
  // The whole amounts before the halves; within each, in the order the nights come.
  const byAmount = [...paying.values()].sort((a, b) => Number(a.reduced) - Number(b.reduced));
  for (const { unitAmount, reduced, quantity } of byAmount) {
    invoice.push({
      kind: 'tourist-tax',
      description: reduced ? INVOICE_WORDS.touristTaxReduced : INVOICE_WORDS.touristTax,
      quantity,
      unitAmount,
    });
  }
  const currency = own[0]?.amount.currency;
  for (const [basis, quantity] of exempt) {
    if (currency === undefined) break;
    invoice.push({
      kind: 'tourist-tax',
      description: `${INVOICE_WORDS.touristTaxNotPaid}: ${INVOICE_WORDS.exemptions[basis]}`,
      quantity,
      unitAmount: money(0n, currency),
    });
  }

  for (const line of own) {
    if (line.kind !== 'charge' || line.removed) continue;
    if (
      line.taxClassId === null ||
      line.description === null ||
      line.department === 'room' ||
      line.department === 'tourist-tax'
    ) {
      throw new Error('invoiceLinesOf: a charge without what an invoice needs of it');
    }
    invoice.push({
      kind: 'sale',
      description: line.description,
      groupName: INVOICE_WORDS.departments[line.department],
      quantity: 1,
      unitPrice: line.amount,
      taxClassId: line.taxClassId,
    });
  }
  return invoice;
}
