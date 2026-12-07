import { type Result, err, ok } from './result.js';

/**
 * The code under which a business premises is registered with the
 * Croatian tax authority (oznaka poslovnog prostora). It is the middle
 * part of a receipt number: `1234/POSL1/2`.
 *
 * Format per Pravilnik o fiskalizaciji računa u krajnjoj potrošnji
 * (NN 153/2025), Privitak 1: only the characters `0-9`, `a-z`, `A-Z`,
 * at most 20 of them.
 */
export type BusinessPremisesCode = string & { readonly __brand: 'BusinessPremisesCode' };

/** Longest allowed code. Paired with the DB CHECK `business_premises_code_format_check`. */
export const BUSINESS_PREMISES_CODE_MAX_LENGTH = 20;

export type InvalidBusinessPremisesCodeError = {
  kind: 'InvalidBusinessPremisesCode';
  input: string;
};

const PATTERN = /^[0-9A-Za-z]{1,20}$/u;

/**
 * Lenient in one respect only: surrounding whitespace is removed,
 * because the code is typed in by a person copying it from the tax
 * authority's portal. Nothing else is normalized. In particular the
 * letter case is kept: the code is sent to the tax authority exactly as
 * registered.
 *
 * The error carries the raw input.
 */
export function parseBusinessPremisesCode(
  input: string,
): Result<BusinessPremisesCode, InvalidBusinessPremisesCodeError> {
  const trimmed = input.trim();
  if (!PATTERN.test(trimmed)) {
    return err({ kind: 'InvalidBusinessPremisesCode', input });
  }
  return ok(trimmed as BusinessPremisesCode);
}
