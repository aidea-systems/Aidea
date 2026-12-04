import { describe, expect, it } from 'vitest';
import { type BasisPoints, parseBasisPoints } from './basis-points.js';
import { type InclusiveTaxRates, splitTaxInclusive } from './included-tax.js';
import { money } from './money.js';
import { isOk } from './result.js';

function bp(value: number): BasisPoints {
  const r = parseBasisPoints(value);
  if (!isOk(r)) throw new Error(`fixture rate ${value} is invalid`);
  return r.value;
}

function rates(vat: number, consumptionTax = 0): InclusiveTaxRates {
  return { vatRateBp: bp(vat), consumptionTaxRateBp: bp(consumptionTax) };
}

/** `[net, vat, consumptionTax]` in minor units, for compact assertions. */
function split(gross: bigint, r: InclusiveTaxRates): [bigint, bigint, bigint] {
  const s = splitTaxInclusive(money(gross, 'EUR'), r);
  return [s.net.amount, s.vat.amount, s.consumptionTax.amount];
}

describe('splitTaxInclusive: worked examples', () => {
  it.each([
    // gross, VAT bp, consumption tax bp, expected [net, vat, consumption tax]
    ['12,50 at 25%', 1250n, 2500, 0, [1000n, 250n, 0n]],
    ['10,00 at 25%', 1000n, 2500, 0, [800n, 200n, 0n]],
    ['1,99 at 25% (39,8 rounds up)', 199n, 2500, 0, [159n, 40n, 0n]],
    ['11,30 at 13%', 1130n, 1300, 0, [1000n, 130n, 0n]],
    ['10,00 at 13% (115,04 rounds down)', 1000n, 1300, 0, [885n, 115n, 0n]],
    ['10,50 at 5%', 1050n, 500, 0, [1000n, 50n, 0n]],
    ['12,80 at 25% + 3%', 1280n, 2500, 300, [1000n, 250n, 30n]],
    // The "recalculated rates" of Croatian tax guidance: 19,53% and 2,34%.
    ['10,00 at 25% + 3%', 1000n, 2500, 300, [782n, 195n, 23n]],
    ['an espresso, 2,50 at 25% + 3%', 250n, 2500, 300, [195n, 49n, 6n]],
    ['12,65 at 25% + 1,5%', 1265n, 2500, 150, [1000n, 250n, 15n]],
  ] as const)('%s', (_label, gross, vat, consumptionTax, expected) => {
    expect(split(gross, rates(vat, consumptionTax))).toEqual(expected);
  });

  it('keeps the currency on every part', () => {
    const s = splitTaxInclusive(money(1280n, 'USD'), rates(2500, 300));
    expect([s.net.currency, s.vat.currency, s.consumptionTax.currency]).toEqual([
      'USD',
      'USD',
      'USD',
    ]);
  });
});

describe('splitTaxInclusive: edges', () => {
  it('returns the whole price as net when no tax is charged', () => {
    expect(split(1250n, rates(0, 0))).toEqual([1250n, 0n, 0n]);
  });

  it('splits zero into zeros', () => {
    expect(split(0n, rates(2500, 300))).toEqual([0n, 0n, 0n]);
  });

  it('charges only consumption tax when VAT is 0 (a business outside the VAT system)', () => {
    expect(split(1030n, rates(0, 300))).toEqual([1000n, 0n, 30n]);
  });

  it('rounds an exact half away from zero', () => {
    // 3 × 2000 / 12000 = 0,5 exactly.
    expect(split(3n, rates(2000))).toEqual([2n, 1n, 0n]);
    expect(split(-3n, rates(2000))).toEqual([-2n, -1n, 0n]);
    // 9 × 2000 / 12000 = 1,5 exactly.
    expect(split(9n, rates(2000))).toEqual([7n, 2n, 0n]);
  });

  it('splits a refund into exactly the negatives of the sale', () => {
    for (const gross of [1n, 199n, 250n, 1000n, 123_457n]) {
      const sale = split(gross, rates(2500, 300));
      const refund = split(-gross, rates(2500, 300));
      expect(refund).toEqual(sale.map((part) => -part));
    }
  });

  it('handles amounts beyond the safe range of a JS number', () => {
    const gross = 12_800_000_000_000_000_000n;
    expect(split(gross, rates(2500, 300))).toEqual([
      10_000_000_000_000_000_000n,
      2_500_000_000_000_000_000n,
      300_000_000_000_000_000n,
    ]);
  });
});

describe('splitTaxInclusive: the parts always add up to the price', () => {
  const rateSets = [
    rates(2500),
    rates(1300),
    rates(500),
    rates(2500, 300),
    rates(2500, 150),
    rates(1300, 300),
    rates(0, 300),
    rates(1, 1),
    rates(10_000, 10_000),
  ];

  it('holds for every amount from -3,00 to 3,00 and a spread of larger ones', () => {
    const amounts: bigint[] = [];
    for (let cents = -300n; cents <= 300n; cents += 1n) amounts.push(cents);
    for (let cents = 301n; cents < 2_000_000n; cents += 7919n) amounts.push(cents, -cents);

    for (const r of rateSets) {
      for (const gross of amounts) {
        const [net, vat, consumptionTax] = split(gross, r);
        if (net + vat + consumptionTax !== gross) {
          throw new Error(`parts of ${gross} do not sum at ${JSON.stringify(r)}`);
        }
      }
    }
  });

  it('never puts a tax more than half a cent from its exact share', () => {
    for (const r of rateSets) {
      const divisor = 10_000n + BigInt(r.vatRateBp) + BigInt(r.consumptionTaxRateBp);
      for (let gross = 0n; gross <= 2000n; gross += 1n) {
        const [, vat, consumptionTax] = split(gross, r);
        // |tax × divisor − gross × rate| ≤ divisor / 2, without fractions.
        for (const [tax, rate] of [
          [vat, BigInt(r.vatRateBp)],
          [consumptionTax, BigInt(r.consumptionTaxRateBp)],
        ] as const) {
          const twiceError = 2n * (tax * divisor - gross * rate);
          const magnitude = twiceError < 0n ? -twiceError : twiceError;
          expect(magnitude <= divisor).toBe(true);
        }
      }
    }
  });
});
