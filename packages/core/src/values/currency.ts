import { type Result, err, ok } from './result.js';

/**
 * Supported ISO 4217 currency codes mapped to their minor-unit exponent.
 *
 * Single source of truth for both the supported set (via `Currency =
 * keyof typeof CURRENCY_EXPONENTS`) and decimal-place counts used by
 * Money formatters. Adding a currency requires a domain decision on FX
 * handling and a migration to update the relevant DB CHECK constraint.
 */
export const CURRENCY_EXPONENTS = {
  EUR: 2,
  USD: 2,
  GBP: 2,
  CHF: 2,
  HRK: 2,
} as const;

export type Currency = keyof typeof CURRENCY_EXPONENTS;

export type InvalidCurrencyError = { kind: 'InvalidCurrency'; input: string };

function isCurrencyCode(s: string): s is Currency {
  return Object.hasOwn(CURRENCY_EXPONENTS, s);
}

/**
 * Strict parser: only the literal codes in `CURRENCY_EXPONENTS` parse. No
 * case folding, no whitespace stripping. The error carries the raw input
 * unchanged. See CLAUDE.md "Parser strictness" — Currency is a closed
 * enum we control end-to-end, so lenient parsing would mask upstream bugs.
 */
export function parseCurrency(input: string): Result<Currency, InvalidCurrencyError> {
  if (isCurrencyCode(input)) return ok(input);
  return err({ kind: 'InvalidCurrency', input });
}

export function getMinorUnitExponent(currency: Currency): number {
  return CURRENCY_EXPONENTS[currency];
}
