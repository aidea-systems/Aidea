import {
  type BasisPoints,
  type Money,
  type RoomReservationId,
  type StayChargeId,
  type TaxClassId,
  money,
} from '@bi/core';
import { describe, expect, it } from 'vitest';
import { touristTaxPerPerson } from './bill-settings.js';
import {
  BILL_LINE_KEY_PATTERN,
  type BillRates,
  type GuestBillInput,
  INVOICE_WORDS,
  buildGuestBill,
  chargeKey,
  invoiceLinesOf,
  isMovable,
  nightKey,
  nightsCharged,
  pricedBillLines,
  touristTaxKey,
} from './guest-bill.js';
import type { Reservation } from './reservation.js';
import type { ChargeDepartment, StayCharge } from './stay-charge.js';
import { type TaxPerson, halfOf, taxOfGuest } from './tourist-tax.js';

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const eur = (cents: bigint): Money => money(cents, 'EUR');
const bp = (n: number) => n as BasisPoints;

const ROOM = 'tax-room' as TaxClassId;
const DRINKS = 'tax-drinks' as TaxClassId;
const SERVICES = 'tax-services' as TaxClassId;
const RATES = new Map<TaxClassId, BillRates>([
  // Accommodation 13 %; drinks 25 % with 3 % consumption tax; laundry 25 %.
  [ROOM, { vatRateBp: bp(1300), consumptionTaxRateBp: bp(0) }],
  [DRINKS, { vatRateBp: bp(2500), consumptionTaxRateBp: bp(300) }],
  [SERVICES, { vatRateBp: bp(2500), consumptionTaxRateBp: bp(0) }],
]);
const settings = {
  roomTaxClassId: ROOM,
  touristTaxSummer: eur(200n),
  touristTaxWinter: eur(133n),
};

/** Two adults in a double at 118.00 a night, from 10 to 13 December. */
const stay = (status: Reservation['status'], overrides: Partial<Reservation> = {}) =>
  ({
    status,
    arrival: day('2026-12-10'),
    departure: day('2026-12-13'),
    adults: 2,
    rate: eur(11800n),
    ...overrides,
  }) as Pick<Reservation, 'status' | 'arrival' | 'departure' | 'adults' | 'rate'>;

let sequence = 0;
const uuid = (n: number) =>
  `00000000-0000-0000-0000-${String(n).padStart(12, '0')}` as StayChargeId;
function charge(
  department: ChargeDepartment,
  cents: bigint,
  taxClassId: TaxClassId,
  on = '2026-12-11',
): StayCharge {
  sequence += 1;
  return {
    id: uuid(sequence),
    reservationId: 'reservation' as RoomReservationId,
    department,
    description: `A ${department} charge`,
    taxClassId,
    amount: eur(cents),
    chargedOn: day(on),
    removesChargeId: null,
    reason: null,
    createdAt: new Date(Date.UTC(2026, 11, 11, 10, 0, sequence)),
  } as StayCharge;
}
const removalOf = (original: StayCharge, reason = 'Entered twice'): StayCharge => {
  sequence += 1;
  return {
    ...original,
    id: uuid(sequence),
    amount: eur(-original.amount.amount),
    removesChargeId: original.id,
    reason,
    createdAt: new Date(Date.UTC(2026, 11, 11, 10, 0, sequence)),
  };
};

const bill = (overrides: Partial<Parameters<typeof buildGuestBill>[0]> = {}) =>
  buildGuestBill({
    reservation: stay('in-house'),
    today: day('2026-12-11'),
    checkedOutOn: null,
    settings,
    charges: [],
    onSecondBill: new Set(),
    guests: [],
    rates: RATES,
    ...overrides,
  });
const cents = (amount: Money) => amount.amount;

describe('the nights a stay is charged for', () => {
  const nights = (status: Reservation['status'], today: string, checkedOutOn: string | null) =>
    nightsCharged(stay(status), day(today), checkedOutOn === null ? null : day(checkedOutOn)).map(
      (night) => night.toISOString().slice(0, 10),
    );

  it('are none before the guest has come, and none for a stay that never was', () => {
    for (const status of ['booked', 'confirmed', 'cancelled', 'no-show'] as const) {
      expect(nights(status, '2026-12-12', null)).toEqual([]);
    }
  });

  it('are every booked night to tonight for a guest in the house', () => {
    expect(nights('in-house', '2026-12-10', null)).toEqual(['2026-12-10']);
    const threeNights = ['2026-12-10', '2026-12-11', '2026-12-12'];
    // The last evening: tonight is booked, and counts.
    expect(nights('in-house', '2026-12-12', null)).toEqual(threeNights);
    // The morning of departure: still in the house, and tonight is not theirs.
    expect(nights('in-house', '2026-12-13', null)).toEqual(threeNights);
  });

  it('are the nights already slept for a guest who has stayed past the departure date', () => {
    // Booked to the 13th, still there on the 15th: the 13th and the 14th were slept.
    expect(nights('in-house', '2026-12-15', null)).toEqual([
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
      '2026-12-14',
    ]);
  });

  it('are the nights stayed once the guest has left, and at least one', () => {
    expect(nights('checked-out', '2026-12-20', '2026-12-13')).toEqual([
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
    ]);
    // An early departure pays what was stayed, whatever was booked.
    expect(nights('checked-out', '2026-12-20', '2026-12-11')).toEqual(['2026-12-10']);
    // In and out on the same day is one night.
    expect(nights('checked-out', '2026-12-20', '2026-12-10')).toEqual(['2026-12-10']);
    expect(() => nightsCharged(stay('checked-out'), day('2026-12-20'), null)).toThrow(
      /date of its check-out/,
    );
  });
});

describe('the tourist tax of a night', () => {
  it('is the summer amount from 1 April to 30 September and the winter amount otherwise', () => {
    const of = (iso: string) => touristTaxPerPerson(settings, day(iso)).amount;
    expect(of('2026-03-31')).toBe(133n);
    expect(of('2026-04-01')).toBe(200n);
    expect(of('2026-09-30')).toBe(200n);
    expect(of('2026-10-01')).toBe(133n);
    expect(of('2026-12-31')).toBe(133n);
  });
});

describe('a guest’s bill', () => {
  it('has a room night and its tourist tax for every night charged, per booked adult while no guest is entered', () => {
    const b = bill();
    const payers = (l: (typeof b.lines)[number]) =>
      l.touristTax === null
        ? null
        : l.touristTax.parts.map((p) => [cents(p.unitAmount), p.persons]);
    expect(b.nights).toBe(2);
    expect(b.lines.map((l) => [l.key, l.kind, l.department, cents(l.amount), payers(l)])).toEqual([
      ['night:2026-12-10', 'night', 'room', 11800n, null],
      ['tourist-tax:2026-12-10', 'tourist-tax', 'tourist-tax', 266n, [[133n, 2]]],
      ['night:2026-12-11', 'night', 'room', 11800n, null],
      ['tourist-tax:2026-12-11', 'tourist-tax', 'tourist-tax', 266n, [[133n, 2]]],
    ]);
    expect(cents(b.total)).toBe(24132n);
    expect(cents(b.touristTax)).toBe(532n);
  });

  it('is empty before check-in, and has no tourist tax where none is charged', () => {
    const before = bill({ reservation: stay('confirmed') });
    expect(before.lines).toEqual([]);
    expect(cents(before.total)).toBe(0n);
    expect(before.bills).toEqual([{ bill: 1, total: eur(0n), touristTax: eur(0n), taxes: [] }]);

    const untaxed = bill({ settings: { ...settings, touristTaxWinter: eur(0n) } });
    expect(untaxed.lines.map((l) => l.kind)).toEqual(['night', 'night']);
    expect(cents(untaxed.touristTax)).toBe(0n);
  });

  it('splits what is tax out of each group of rates once, and leaves the tourist tax out', () => {
    const b = bill({
      charges: [
        charge('minibar', 1000n, DRINKS),
        charge('bar', 450n, DRINKS),
        charge('laundry', 1500n, SERVICES),
      ],
    });
    const [only] = b.bills;
    expect(b.bills).toHaveLength(1);
    expect(only?.taxes.map((t) => [t.vatRateBp, t.consumptionTaxRateBp, cents(t.gross)])).toEqual([
      // Two nights at 118.00.
      [1300, 0, 23600n],
      [2500, 0, 1500n],
      // The minibar and the bar are one group: the same pair of rates.
      [2500, 300, 1450n],
    ]);
    for (const tax of only?.taxes ?? []) {
      // The parts of each group add up to its amount exactly.
      expect(cents(tax.net) + cents(tax.vat) + cents(tax.consumptionTax)).toBe(cents(tax.gross));
    }
    // 236.00 at 13 %: 27.15 of it is VAT.
    expect(cents(only?.taxes[0]?.vat ?? eur(0n))).toBe(2715n);
    // 14.50 at 25 % and 3 %: 2.83 VAT and 0.34 consumption tax.
    expect([
      cents(only?.taxes[2]?.vat ?? eur(0n)),
      cents(only?.taxes[2]?.consumptionTax ?? eur(0n)),
    ]).toEqual([283n, 34n]);
    // The total is everything; the taxed groups and the tourist tax make it up.
    const taxed = (only?.taxes ?? []).reduce((sum, t) => sum + cents(t.gross), 0n);
    expect(taxed + cents(b.touristTax)).toBe(cents(b.total));
  });

  it('says what each department comes to, the largest first', () => {
    const b = bill({
      charges: [charge('minibar', 1000n, DRINKS), charge('laundry', 1500n, SERVICES)],
    });
    expect(b.byDepartment.map((row) => [row.department, cents(row.amount)])).toEqual([
      ['room', 23600n],
      ['laundry', 1500n],
      ['minibar', 1000n],
      ['tourist-tax', 532n],
    ]);
  });

  it('keeps a charge that was taken off and the line that took it off, and counts neither', () => {
    const wrong = charge('minibar', 1000n, DRINKS);
    const kept = charge('minibar', 600n, DRINKS);
    const b = bill({ charges: [wrong, kept, removalOf(wrong)] });

    const byHand = b.lines.filter((l) => l.kind === 'charge' || l.kind === 'removal');
    expect(byHand.map((l) => [l.kind, cents(l.amount), l.removed, l.reason])).toEqual([
      ['charge', 1000n, true, null],
      ['charge', 600n, false, null],
      ['removal', -1000n, false, 'Entered twice'],
    ]);
    expect(b.byDepartment.find((row) => row.department === 'minibar')?.amount).toEqual(eur(600n));
    expect(cents(b.total)).toBe(24132n + 600n);

    // A department whose only charge was taken off is not listed, and leaves no tax group.
    const none = bill({ charges: [wrong, removalOf(wrong)] });
    expect(none.byDepartment.map((row) => row.department)).toEqual(['room', 'tourist-tax']);
    expect(none.bills[0]?.taxes).toHaveLength(1);
  });

  it('has two bills once a line is on the second, each with its own figures', () => {
    const minibar = charge('minibar', 1000n, DRINKS);
    const removed = charge('bar', 450n, DRINKS);
    const b = bill({
      charges: [minibar, removed, removalOf(removed)],
      onSecondBill: new Set([
        chargeKey(minibar.id),
        chargeKey(removed.id),
        touristTaxKey(day('2026-12-10')),
      ]),
    });
    expect(b.bills.map((part) => [part.bill, cents(part.total), cents(part.touristTax)])).toEqual([
      [1, 23600n + 266n, 266n],
      [2, 1000n + 266n, 266n],
    ]);
    expect(b.bills[1]?.taxes.map((t) => cents(t.gross))).toEqual([1000n]);
    // The removal went with its charge, though only the charge was moved.
    expect(b.lines.filter((l) => l.bill === 2).map((l) => l.kind)).toEqual([
      'tourist-tax',
      'charge',
      'charge',
      'removal',
    ]);
    expect(cents(b.total)).toBe(23600n + 532n + 1000n);
  });

  it('charges a guest who has left for the nights stayed', () => {
    const b = bill({
      reservation: stay('checked-out'),
      today: day('2026-12-20'),
      checkedOutOn: day('2026-12-11'),
    });
    expect(b.nights).toBe(1);
    expect(cents(b.total)).toBe(11800n + 266n);
  });

  it('throws on what a caller must never hand it', () => {
    expect(() => bill({ rates: new Map() })).toThrow(/rates of tax class/);
    expect(() => bill({ settings: { ...settings, touristTaxWinter: money(133n, 'USD') } })).toThrow(
      /tourist tax in USD/,
    );
  });
});

describe('the lines of an invoice', () => {
  const inputOf = (overrides: Partial<GuestBillInput> = {}): GuestBillInput => ({
    reservation: stay('checked-out'),
    today: day('2026-12-20'),
    checkedOutOn: day('2026-12-13'),
    settings,
    charges: [],
    onSecondBill: new Set(),
    guests: [],
    ...overrides,
  });
  const invoice = (input: GuestBillInput, billNumber: 1 | 2 = 1) =>
    invoiceLinesOf(pricedBillLines(input), billNumber, 'Standard Double');

  it('are the room nights as one line, the tourist tax per person-night, and each charge', () => {
    const minibar = charge('minibar', 1000n, DRINKS);
    const laundry = charge('laundry', 1500n, SERVICES, '2026-12-12');
    expect(invoice(inputOf({ charges: [minibar, laundry] }))).toEqual([
      {
        kind: 'sale',
        description: 'Noćenje, Standard Double',
        groupName: 'Smještaj',
        quantity: 3,
        unitPrice: eur(11800n),
        taxClassId: ROOM,
      },
      // Two adults for three nights at 1.33.
      {
        kind: 'tourist-tax',
        description: 'Turistička pristojba',
        quantity: 6,
        unitAmount: eur(133n),
      },
      {
        kind: 'sale',
        description: 'A minibar charge',
        groupName: 'Minibar',
        quantity: 1,
        unitPrice: eur(1000n),
        taxClassId: DRINKS,
      },
      {
        kind: 'sale',
        description: 'A laundry charge',
        groupName: 'Praonica rublja',
        quantity: 1,
        unitPrice: eur(1500n),
        taxClassId: SERVICES,
      },
    ]);
  });

  it('leave out a charge that was taken off, and add up to the bill', () => {
    const wrong = charge('minibar', 1000n, DRINKS);
    const kept = charge('bar', 450n, DRINKS);
    const input = inputOf({ charges: [wrong, kept, removalOf(wrong)] });
    const lines = invoice(input);
    expect(lines.map((l) => l.description)).toEqual([
      'Noćenje, Standard Double',
      'Turistička pristojba',
      'A bar charge',
    ]);
    const total = lines.reduce(
      (sum, l) =>
        sum + BigInt(l.quantity) * (l.kind === 'sale' ? l.unitPrice : l.unitAmount).amount,
      0n,
    );
    expect(total).toBe(cents(buildGuestBill({ ...input, rates: RATES }).total));
  });

  it('have one tourist tax line per amount, and only the lines of the bill asked for', () => {
    // Two nights either side of 1 April: 1.33 a person, then 2.00.
    const acrossTheSeasons = inputOf({
      reservation: stay('checked-out', {
        arrival: day('2027-03-31'),
        departure: day('2027-04-02'),
      }),
      today: day('2027-04-10'),
      checkedOutOn: day('2027-04-02'),
    });
    expect(invoice(acrossTheSeasons).filter((l) => l.kind === 'tourist-tax')).toEqual([
      {
        kind: 'tourist-tax',
        description: 'Turistička pristojba',
        quantity: 2,
        unitAmount: eur(133n),
      },
      {
        kind: 'tourist-tax',
        description: 'Turistička pristojba',
        quantity: 2,
        unitAmount: eur(200n),
      },
    ]);

    // The company pays the room; the guest's bill has the tourist tax and the minibar.
    const minibar = charge('minibar', 1000n, DRINKS);
    const split = inputOf({
      charges: [minibar],
      onSecondBill: new Set(['night:2026-12-10', 'night:2026-12-11', 'night:2026-12-12']),
    });
    expect(invoice(split, 2).map((l) => [l.description, l.quantity])).toEqual([
      ['Noćenje, Standard Double', 3],
    ]);
    expect(invoice(split, 1).map((l) => [l.description, l.quantity])).toEqual([
      ['Turistička pristojba', 6],
      ['A minibar charge', 1],
    ]);
    // A bill with nothing on it has nothing to invoice.
    expect(invoice(inputOf({ reservation: stay('cancelled') }))).toEqual([]);
  });
});

describe('the name of a line', () => {
  it('is its kind and its night, or its charge', () => {
    expect(nightKey(day('2026-12-10'))).toBe('night:2026-12-10');
    expect(touristTaxKey(day('2026-12-10'))).toBe('tourist-tax:2026-12-10');
    expect(chargeKey('550E8400-E29B-41D4-A716-446655440000' as StayChargeId)).toBe(
      'charge:550e8400-e29b-41d4-a716-446655440000',
    );
    for (const key of [
      'night:2026-12-10',
      'tourist-tax:2026-12-10',
      'charge:550e8400-e29b-41d4-a716-446655440000',
    ]) {
      expect(BILL_LINE_KEY_PATTERN.test(key)).toBe(true);
    }
    for (const key of ['night:10-12-2026', 'room:2026-12-10', 'charge:1', 'night:2026-12-10 ']) {
      expect(BILL_LINE_KEY_PATTERN.test(key)).toBe(false);
    }
  });

  it('can be moved to the other bill unless it is a removal', () => {
    expect(isMovable({ kind: 'night' })).toBe(true);
    expect(isMovable({ kind: 'charge' })).toBe(true);
    expect(isMovable({ kind: 'removal' })).toBe(false);
  });
});

describe('tourist tax per person, on a bill and on its invoice', () => {
  // The stay arrives on 10 December 2026: ages are counted on that day.
  const born = (iso: string, taxExemption: TaxPerson['taxExemption'] = null): TaxPerson => ({
    dateOfBirth: day(iso),
    taxExemption,
  });
  const adult = born('1988-05-02');
  const teenager = born('2012-06-01'); // 14
  const child = born('2018-03-03'); // 8
  const taxLines = (guests: TaxPerson[], overrides: Partial<Reservation> = {}) =>
    bill({ reservation: stay('in-house', overrides), guests }).lines.filter(
      (line) => line.kind === 'tourist-tax',
    );

  it('charges each guest by age: whole, half from 12 to 17, nothing under 12', () => {
    const [first] = taxLines([adult, adult, teenager, child], { adults: 2 });

    // 1.33 twice, and half of 1.33 with the half cent rounded up: 0.67.
    expect(cents(first?.amount ?? eur(0n))).toBe(133n + 133n + 67n);
    expect(first?.touristTax).toEqual({
      parts: [
        { unitAmount: eur(133n), persons: 2, reduced: false },
        { unitAmount: eur(67n), persons: 1, reduced: true },
      ],
      exempt: [{ basis: 'child-under-12', persons: 1 }],
    });
  });

  it('counts age on the day of arrival, for the whole stay', () => {
    // Twelve on the day of arrival pays half; twelve the day after pays nothing, on every night.
    const twelveToday = born('2014-12-10');
    const twelveTomorrow = born('2014-12-11');
    const eighteenToday = born('2008-12-10');

    expect(taxOfGuest(twelveToday, day('2026-12-10'))).toEqual({ pays: 'half' });
    expect(taxOfGuest(twelveTomorrow, day('2026-12-10'))).toEqual({
      pays: 'nothing',
      basis: 'child-under-12',
    });
    expect(taxOfGuest(eighteenToday, day('2026-12-10'))).toEqual({ pays: 'full' });
    const nights = taxLines([twelveTomorrow], { adults: 0 });
    expect(nights.map((line) => cents(line.amount))).toEqual([0n, 0n]);
  });

  it('charges nothing to a guest with a basis of exemption, and says which', () => {
    const [first] = taxLines(
      [adult, born('1970-01-01', 'disability'), born('1972-01-01', 'disability-companion')],
      { adults: 3 },
    );

    expect(cents(first?.amount ?? eur(0n))).toBe(133n);
    expect(first?.touristTax?.exempt).toEqual([
      { basis: 'disability', persons: 1 },
      { basis: 'disability-companion', persons: 1 },
    ]);
  });

  it('charges the booked adults nobody has entered yet, so that a bill is never too low', () => {
    const amounts = (guests: TaxPerson[], adults: number) =>
      cents(taxLines(guests, { adults })[0]?.amount ?? eur(0n));

    // Two adults booked. Nobody entered: both pay. One entered: the other still pays.
    expect(amounts([], 2)).toBe(266n);
    expect(amounts([adult], 2)).toBe(266n);
    // The child is entered and the adults are not: the child takes no adult's place.
    expect(amounts([child], 2)).toBe(266n);
    // A booked adult turns out to be 14: half, and no whole amount beside it.
    expect(amounts([adult, teenager], 2)).toBe(200n);
    // An exempt adult accounts for an adult.
    expect(amounts([born('1970-01-01', 'work')], 1)).toBe(0n);
    // More people than were booked: each pays for themselves.
    expect(amounts([adult, adult, adult], 2)).toBe(399n);
  });

  it('keeps a line of zero when everyone is exempt, and none where the venue charges no tax', () => {
    const exemptOnly = taxLines([born('1970-01-01', 'work')], { adults: 1 });
    const noTax = bill({
      reservation: stay('in-house'),
      guests: [adult, child],
      settings: { ...settings, touristTaxWinter: eur(0n) },
    }).lines.filter((line) => line.kind === 'tourist-tax');

    expect(exemptOnly.map((line) => [cents(line.amount), line.touristTax?.exempt])).toEqual([
      [0n, [{ basis: 'work', persons: 1 }]],
      [0n, [{ basis: 'work', persons: 1 }]],
    ]);
    expect(noTax).toEqual([]);
  });

  it('rounds half of an odd amount up, and halves an even one exactly', () => {
    expect([133n, 134n, 1n, 0n].map((amount) => cents(halfOf(eur(amount))))).toEqual([
      67n,
      67n,
      1n,
      0n,
    ]);
    expect(() => halfOf(eur(-1n))).toThrow(/negative/);
  });

  it('puts on the invoice a line per amount, in person-nights, and a line of zero per basis', () => {
    const lines = invoiceLinesOf(
      pricedBillLines({
        reservation: stay('checked-out', { adults: 2 }),
        today: day('2026-12-20'),
        checkedOutOn: day('2026-12-13'),
        settings,
        charges: [],
        onSecondBill: new Set(),
        guests: [adult, born('1975-01-01', 'disability'), teenager, child],
      }),
      1,
      'Family',
    ).filter((line) => line.kind === 'tourist-tax');

    // Three nights. One adult whole, one teenager half, one exempt adult, one child.
    expect(lines).toEqual([
      {
        kind: 'tourist-tax',
        description: 'Turistička pristojba',
        quantity: 3,
        unitAmount: eur(133n),
      },
      {
        kind: 'tourist-tax',
        description: 'Turistička pristojba, umanjena 50 % (od 12 do 18 godina)',
        quantity: 3,
        unitAmount: eur(67n),
      },
      {
        kind: 'tourist-tax',
        description: 'Turistička pristojba, ne plaća se: osoba s invaliditetom od 70 % i većim',
        quantity: 3,
        unitAmount: eur(0n),
      },
      {
        kind: 'tourist-tax',
        description: 'Turistička pristojba, ne plaća se: dijete do 12 godina',
        quantity: 3,
        unitAmount: eur(0n),
      },
    ]);
    // Every description fits a line of a receipt.
    expect(Object.values(INVOICE_WORDS.exemptions).every((words) => words.length <= 60)).toBe(true);
  });

  it('puts the tax of a night that was moved to bill B on the invoice of bill B', () => {
    const input: GuestBillInput = {
      reservation: stay('checked-out', { adults: 1 }),
      today: day('2026-12-20'),
      checkedOutOn: day('2026-12-13'),
      settings,
      charges: [],
      onSecondBill: new Set(['tourist-tax:2026-12-11']),
      guests: [adult, child],
    };
    const tax = (billNumber: 1 | 2) =>
      invoiceLinesOf(pricedBillLines(input), billNumber, 'Family')
        .filter((line) => line.kind === 'tourist-tax')
        .map((line) => [line.quantity, cents(line.unitAmount)]);

    expect(tax(1)).toEqual([
      [2, 133n],
      [2, 0n],
    ]);
    expect(tax(2)).toEqual([
      [1, 133n],
      [1, 0n],
    ]);
  });
});
