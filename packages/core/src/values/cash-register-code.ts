import { type Result, err, ok } from './result.js';

/**
 * The number of a cash register within its business premises (oznaka
 * naplatnog uređaja). It is the last part of a receipt number:
 * `1234/POSL1/2`.
 *
 * Format per Pravilnik o fiskalizaciji računa u krajnjoj potrošnji
 * (NN 153/2025), Privitak 1: digits only, no leading zeros, at most 20
 * digits. Kept as a string, not a number: 20 digits do not fit a JS
 * number, and it is an identifier, not a quantity.
 */
export type CashRegisterCode = string & { readonly __brand: 'CashRegisterCode' };

export type InvalidCashRegisterCodeError = {
  kind: 'InvalidCashRegisterCode';
  input: string;
};

/**
 * A positive whole number without leading zeros, 1 to 20 digits. The
 * single digit `0` is refused too: the regulation forbids leading zeros
 * and does not say whether a bare zero counts, and no register is
 * numbered zero in practice. Paired with the DB CHECK
 * `cash_registers_code_format_check`.
 */
const PATTERN = /^[1-9][0-9]{0,19}$/u;

/**
 * Lenient in one respect only: surrounding whitespace is removed.
 * Leading zeros are not stripped: `01` is refused, not read as `1`,
 * because silently changing an identifier that goes to the tax
 * authority would hide a mistake. The error carries the raw input.
 */
export function parseCashRegisterCode(
  input: string,
): Result<CashRegisterCode, InvalidCashRegisterCodeError> {
  const trimmed = input.trim();
  if (!PATTERN.test(trimmed)) {
    return err({ kind: 'InvalidCashRegisterCode', input });
  }
  return ok(trimmed as CashRegisterCode);
}
