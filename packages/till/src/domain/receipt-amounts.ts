import {
  type BasisPoints,
  type Currency,
  type Money,
  add,
  isOk,
  money,
  multiply,
  splitTaxInclusive,
} from '@bi/core';
import type { ReceiptTax } from './receipt.js';

/** What the arithmetic needs to know about one line. */
export type PricedLine = {
  /** For one piece, tax included. */
  readonly unitPrice: Money;
  /** A whole number of pieces, at least 1. */
  readonly quantity: number;
  readonly vatRateBp: BasisPoints;
  readonly consumptionTaxRateBp: BasisPoints;
};

export type ReceiptAmounts = {
  /** One per line, in the order given. */
  readonly lineTotals: readonly Money[];
  /** One per pair of rates, lowest VAT rate first, then lowest consumption tax rate. */
  readonly taxes: readonly ReceiptTax[];
  readonly total: Money;
  readonly totalNet: Money;
  readonly totalVat: Money;
  readonly totalConsumptionTax: Money;
};

/** Sum in one currency. A second currency here is a bug in the caller. */
function sumOf(currency: Currency, amounts: readonly Money[]): Money {
  let total = money(0n, currency);
  for (const amount of amounts) {
    const next = add(total, amount);
    if (!isOk(next)) {
      throw new Error(
        `computeReceiptAmounts: expected ${currency}, got an amount in ${amount.currency}`,
      );
    }
    total = next.value;
  }
  return total;
}

/**
 * The amounts of a receipt (ADR 0022, decision 3; ADR 0020).
 *
 *   - A line's total is its price times its quantity. Nothing is rounded.
 *   - Lines are grouped by their pair of rates (VAT, consumption tax).
 *     Two tax classes with the same rates are one group.
 *   - Each group's gross amount is split **once** with
 *     `splitTaxInclusive`. Splitting per line would round once per line,
 *     and the receipt's tax would stop matching its rates.
 *   - The receipt's totals are the sums over the groups, so
 *     `totalNet + totalVat + totalConsumptionTax` is `total` exactly.
 *
 * Pure. The caller has already checked what a user can get wrong: every
 * price is in `currency` and every quantity is a whole number of at
 * least 1. A violation here is a programming error and throws.
 */
export function computeReceiptAmounts(
  currency: Currency,
  lines: readonly PricedLine[],
): ReceiptAmounts {
  const lineTotals = lines.map((line) => {
    if (!Number.isInteger(line.quantity) || line.quantity < 1) {
      throw new Error(
        `computeReceiptAmounts: quantity must be a whole number >= 1, got ${line.quantity}`,
      );
    }
    if (line.unitPrice.currency !== currency) {
      throw new Error(
        `computeReceiptAmounts: expected ${currency}, got a price in ${line.unitPrice.currency}`,
      );
    }
    return multiply(line.unitPrice, BigInt(line.quantity));
  });

  type Group = { vatRateBp: BasisPoints; consumptionTaxRateBp: BasisPoints; totals: Money[] };
  const groups = new Map<string, Group>();
  lines.forEach((line, index) => {
    const lineTotal = lineTotals[index];
    if (lineTotal === undefined) throw new Error('computeReceiptAmounts: line without a total');
    const key = `${line.vatRateBp}:${line.consumptionTaxRateBp}`;
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, {
        vatRateBp: line.vatRateBp,
        consumptionTaxRateBp: line.consumptionTaxRateBp,
        totals: [lineTotal],
      });
    } else {
      group.totals.push(lineTotal);
    }
  });

  const taxes: ReceiptTax[] = [...groups.values()]
    .sort((a, b) => a.vatRateBp - b.vatRateBp || a.consumptionTaxRateBp - b.consumptionTaxRateBp)
    .map((group) => {
      const gross = sumOf(currency, group.totals);
      const parts = splitTaxInclusive(gross, group);
      return {
        vatRateBp: group.vatRateBp,
        consumptionTaxRateBp: group.consumptionTaxRateBp,
        gross,
        net: parts.net,
        vat: parts.vat,
        consumptionTax: parts.consumptionTax,
      };
    });

  return {
    lineTotals,
    taxes,
    total: sumOf(
      currency,
      taxes.map((t) => t.gross),
    ),
    totalNet: sumOf(
      currency,
      taxes.map((t) => t.net),
    ),
    totalVat: sumOf(
      currency,
      taxes.map((t) => t.vat),
    ),
    totalConsumptionTax: sumOf(
      currency,
      taxes.map((t) => t.consumptionTax),
    ),
  };
}
