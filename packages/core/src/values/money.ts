import { type Currency, getMinorUnitExponent } from './currency.js';
import { type Result, err, ok } from './result.js';

/**
 * Monetary amount as integer minor units paired with an explicit currency.
 *
 * `amount` is `bigint` (never `number`) and is stored as the smallest unit
 * of the currency — cents for EUR, USD, GBP, CHF; lipa for HRK. `money(100n,
 * 'EUR')` represents €1.00. Arithmetic across different currencies is
 * undefined without FX, so `add` and `sub` return `Result`.
 *
 * See CLAUDE.md "Monetary amounts" — Money is the only sanctioned type for
 * holding monetary values across the platform.
 */
export type Money = {
  readonly amount: bigint;
  readonly currency: Currency;
};

export type CurrencyMismatchError = {
  kind: 'CurrencyMismatch';
  left: Currency;
  right: Currency;
};

export function money(amount: bigint, currency: Currency): Money {
  return { amount, currency };
}

export function add(a: Money, b: Money): Result<Money, CurrencyMismatchError> {
  if (a.currency !== b.currency) {
    return err({ kind: 'CurrencyMismatch', left: a.currency, right: b.currency });
  }
  return ok(money(a.amount + b.amount, a.currency));
}

export function sub(a: Money, b: Money): Result<Money, CurrencyMismatchError> {
  if (a.currency !== b.currency) {
    return err({ kind: 'CurrencyMismatch', left: a.currency, right: b.currency });
  }
  return ok(money(a.amount - b.amount, a.currency));
}

export function negate(m: Money): Money {
  return money(-m.amount, m.currency);
}

/**
 * An amount times a whole number: a price times the quantity sold.
 *
 * `factor` is a `bigint`, so it is a whole number by construction and
 * nothing is rounded. It may be zero or negative. A caller that holds a
 * quantity as a `number` validates it as an integer at its own boundary
 * and converts it.
 *
 * Multiplying by a rate or a fraction is deliberately not offered here:
 * that needs a rounding rule, and each has its own function (see
 * `splitTaxInclusive`).
 */
export function multiply(m: Money, factor: bigint): Money {
  return money(m.amount * factor, m.currency);
}

export function equals(a: Money, b: Money): boolean {
  return a.currency === b.currency && a.amount === b.amount;
}

export function isZero(m: Money): boolean {
  return m.amount === 0n;
}

export function isPositive(m: Money): boolean {
  return m.amount > 0n;
}

export function isNegative(m: Money): boolean {
  return m.amount < 0n;
}

/**
 * Debug-only formatter: `<major>.<minor> <CURRENCY>`, e.g. `"1.00 EUR"`,
 * `"-0.50 USD"`, `"0.00 EUR"`. Currencies with exponent 0 emit no decimal
 * point at all (e.g. `"100 JPY"` if JPY were ever added).
 *
 * NOT user-facing — no locale, no symbol, no thousands separator. For UI,
 * use a locale-aware `Intl.NumberFormat` at the boundary.
 */
export function toDebugString(m: Money): string {
  const exponent = getMinorUnitExponent(m.currency);
  if (exponent === 0) return `${m.amount} ${m.currency}`;
  const negative = m.amount < 0n;
  const abs = negative ? -m.amount : m.amount;
  const divisor = 10n ** BigInt(exponent);
  const major = abs / divisor;
  const minor = abs % divisor;
  const minorStr = minor.toString().padStart(exponent, '0');
  return `${negative ? '-' : ''}${major}.${minorStr} ${m.currency}`;
}
