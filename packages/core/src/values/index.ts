export { andThen, err, isErr, isOk, map, mapErr, match, ok } from './result.js';
export type { Err, Ok, Result } from './result.js';

export { CURRENCY_EXPONENTS, getMinorUnitExponent, parseCurrency } from './currency.js';
export type { Currency, InvalidCurrencyError } from './currency.js';

export {
  add,
  equals,
  isNegative,
  isPositive,
  isZero,
  money,
  negate,
  sub,
  toDebugString,
} from './money.js';
export type { CurrencyMismatchError, Money } from './money.js';

export { parseOib } from './oib.js';
export type { Oib, OibError } from './oib.js';
