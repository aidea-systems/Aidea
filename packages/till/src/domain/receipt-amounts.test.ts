import { type BasisPoints, isOk, money, parseBasisPoints } from '@bi/core';
import { describe, expect, it } from 'vitest';
import { type PricedLine, computeReceiptAmounts } from './receipt-amounts.js';

function bp(value: number): BasisPoints {
  const parsed = parseBasisPoints(value);
  if (!isOk(parsed)) throw new Error('bad rate');
  return parsed.value;
}

function line(cents: bigint, quantity: number, vat: number, consumptionTax = 0): PricedLine {
  return {
    unitPrice: money(cents, 'EUR'),
    quantity,
    vatRateBp: bp(vat),
    consumptionTaxRateBp: bp(consumptionTax),
  };
}

const eur = (cents: bigint) => money(cents, 'EUR');

describe('computeReceiptAmounts', () => {
  it('multiplies price by quantity for each line, in order', () => {
    const amounts = computeReceiptAmounts('EUR', [line(180n, 2, 2500), line(420n, 3, 1300)]);
    expect(amounts.lineTotals).toEqual([eur(360n), eur(1260n)]);
    expect(amounts.total).toEqual(eur(1620n));
  });

  it('groups lines by their pair of rates and splits each group once', () => {
    // Two drinks at 25 % + 3 %, one food line at 13 %.
    const amounts = computeReceiptAmounts('EUR', [
      line(180n, 2, 2500, 300),
      line(420n, 1, 1300),
      line(350n, 1, 2500, 300),
    ]);

    // Lowest VAT rate first.
    expect(amounts.taxes).toEqual([
      {
        vatRateBp: 1300,
        consumptionTaxRateBp: 0,
        gross: eur(420n),
        // 420 × 1300 / 11300 = 48.32 → 48
        net: eur(372n),
        vat: eur(48n),
        consumptionTax: eur(0n),
      },
      {
        vatRateBp: 2500,
        consumptionTaxRateBp: 300,
        gross: eur(710n),
        // 710 × 2500 / 12800 = 138.67 → 139; 710 × 300 / 12800 = 16.64 → 17
        net: eur(554n),
        vat: eur(139n),
        consumptionTax: eur(17n),
      },
    ]);
    expect(amounts.total).toEqual(eur(1130n));
    expect(amounts.totalNet).toEqual(eur(926n));
    expect(amounts.totalVat).toEqual(eur(187n));
    expect(amounts.totalConsumptionTax).toEqual(eur(17n));
  });

  it('rounds once per group, not once per line', () => {
    // Three lines of 0.99 at 25 %. Per line the VAT would be
    // round(19.8) = 20, three times: 60. The group's VAT is
    // round(297 × 0.2) = round(59.4) = 59, which is what the rate says.
    const amounts = computeReceiptAmounts('EUR', [
      line(99n, 1, 2500),
      line(99n, 1, 2500),
      line(99n, 1, 2500),
    ]);
    expect(amounts.taxes).toHaveLength(1);
    expect(amounts.totalVat).toEqual(eur(59n));
    expect(amounts.totalNet).toEqual(eur(238n));
  });

  it('keeps apart groups that share a VAT rate but not a consumption tax rate', () => {
    const amounts = computeReceiptAmounts('EUR', [line(1000n, 1, 2500, 300), line(1000n, 1, 2500)]);
    expect(amounts.taxes.map((t) => [t.vatRateBp, t.consumptionTaxRateBp])).toEqual([
      [2500, 0],
      [2500, 300],
    ]);
  });

  it('always adds up: parts to gross per group, groups to the totals', () => {
    const lines = [
      line(1n, 1, 2500, 300),
      line(333n, 7, 2500, 300),
      line(199n, 3, 1300),
      line(5n, 9999, 500),
      line(0n, 4, 0),
      line(1234567n, 2, 2500, 150),
    ];
    const amounts = computeReceiptAmounts('EUR', lines);

    for (const tax of amounts.taxes) {
      expect(tax.net.amount + tax.vat.amount + tax.consumptionTax.amount).toBe(tax.gross.amount);
    }
    const sum = (pick: (t: (typeof amounts.taxes)[number]) => bigint) =>
      amounts.taxes.reduce((acc, t) => acc + pick(t), 0n);
    expect(amounts.total.amount).toBe(sum((t) => t.gross.amount));
    expect(amounts.total.amount).toBe(amounts.lineTotals.reduce((acc, m) => acc + m.amount, 0n));
    expect(
      amounts.totalNet.amount + amounts.totalVat.amount + amounts.totalConsumptionTax.amount,
    ).toBe(amounts.total.amount);
  });

  it('gives a zero-priced line a zero total and leaves the rest alone', () => {
    const amounts = computeReceiptAmounts('EUR', [line(0n, 3, 2500), line(250n, 1, 2500)]);
    expect(amounts.lineTotals).toEqual([eur(0n), eur(250n)]);
    expect(amounts.total).toEqual(eur(250n));
  });

  it('returns zeros in the given currency for no lines', () => {
    const amounts = computeReceiptAmounts('USD', []);
    expect(amounts.lineTotals).toEqual([]);
    expect(amounts.taxes).toEqual([]);
    expect(amounts.total).toEqual(money(0n, 'USD'));
    expect(amounts.totalNet).toEqual(money(0n, 'USD'));
  });

  it('throws on what the caller should have checked', () => {
    expect(() => computeReceiptAmounts('EUR', [line(100n, 0, 2500)])).toThrow(/quantity/);
    expect(() => computeReceiptAmounts('EUR', [line(100n, 1.5, 2500)])).toThrow(/quantity/);
    expect(() =>
      computeReceiptAmounts('EUR', [{ ...line(100n, 1, 2500), unitPrice: money(100n, 'USD') }]),
    ).toThrow(/expected EUR/);
  });
});
