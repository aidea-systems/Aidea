import type { BasisPoints } from './basis-points.js';
import { type Money, money } from './money.js';

/**
 * The two taxes that can sit inside one selling price, each as a rate
 * on the same base: the price without either tax. A rate of 0 means the
 * tax is not charged.
 *
 * The field names match a TaxClass, so one can be passed as it is.
 */
export type InclusiveTaxRates = {
  readonly vatRateBp: BasisPoints;
  readonly consumptionTaxRateBp: BasisPoints;
};

/** The parts of a tax-inclusive price. They always add up to it. */
export type TaxBreakdown = {
  readonly net: Money;
  readonly vat: Money;
  readonly consumptionTax: Money;
};

/**
 * Split a price that includes tax into the net amount and the taxes
 * inside it. The rule is ADR 0020:
 *
 *   d              = 10000 + vatRateBp + consumptionTaxRateBp
 *   vat            = round(gross × vatRateBp / d)
 *   consumptionTax = round(gross × consumptionTaxRateBp / d)
 *   net            = gross − vat − consumptionTax
 *
 * Each tax is the correctly rounded value of its exact share; the net
 * amount takes what is left. So `net + vat + consumptionTax` equals
 * `gross` exactly, for every input.
 *
 * Rounding is half away from zero, so a negative price (a refund)
 * splits into exactly the negatives of the positive one.
 *
 * Total: never fails. All arithmetic is on `bigint` minor units.
 */
export function splitTaxInclusive(gross: Money, rates: InclusiveTaxRates): TaxBreakdown {
  const divisor = 10_000n + BigInt(rates.vatRateBp) + BigInt(rates.consumptionTaxRateBp);
  const vat = roundedShare(gross.amount, BigInt(rates.vatRateBp), divisor);
  const consumptionTax = roundedShare(gross.amount, BigInt(rates.consumptionTaxRateBp), divisor);
  return {
    net: money(gross.amount - vat - consumptionTax, gross.currency),
    vat: money(vat, gross.currency),
    consumptionTax: money(consumptionTax, gross.currency),
  };
}

/**
 * `amount × numerator / divisor`, rounded half away from zero.
 * `numerator` is not negative and `divisor` is positive; only `amount`
 * carries a sign.
 */
function roundedShare(amount: bigint, numerator: bigint, divisor: bigint): bigint {
  const negative = amount < 0n;
  const magnitude = (negative ? -amount : amount) * numerator;
  // Integer division truncates, so adding half the divisor first rounds
  // half up on the magnitude. Doubling avoids halving an odd divisor.
  const rounded = (magnitude * 2n + divisor) / (divisor * 2n);
  return negative ? -rounded : rounded;
}
