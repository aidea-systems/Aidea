import { type Result, err, ok } from './result.js';

export type Iban = string & { readonly __brand: 'Iban' };

export type IbanError =
  | { kind: 'IbanInvalidLength'; input: string; length: number }
  | { kind: 'IbanInvalidStructure'; input: string }
  | { kind: 'IbanInvalidChecksum'; input: string };

/**
 * Parses an IBAN per ISO 13616. Lenient because IBANs flow through many
 * adapters and human channels (printed statements, copy-pastes from bank
 * portals); forcing every caller to reimplement strip-and-normalize logic
 * would be unnecessary friction. See CLAUDE.md "Parser strictness" — Iban
 * follows the same lenient pattern as Oib.
 *
 * Normalization, in order:
 *   1. Trim leading and trailing whitespace.
 *   2. Strip all internal ASCII whitespace (spaces and tabs).
 *   3. Strip all hyphens (`-`).
 *   4. Uppercase. (IBANs are conventionally written in uppercase but
 *      lowercase appears in the wild; case-insensitive matching at this
 *      boundary is friendly to humans.)
 *
 * After normalization, the result must:
 *   - Be 15–34 characters long (the ISO 13616 absolute bounds; we do
 *     NOT do per-country length lookups in this parser, that's a more
 *     opinionated choice better made by the calling adapter when one
 *     exists).
 *   - Match `/^[A-Z]{2}\d{2}[A-Z0-9]+$/` — two-letter country prefix,
 *     two check digits, alphanumeric BBAN.
 *   - Pass the ISO 7064 MOD-97 check (rearrange to BBAN + country +
 *     check_digits, map letters A–Z → 10–35, BigInt mod 97 must equal 1).
 *
 * Errors carry the **original raw input**, not the normalized form.
 */
export function parseIban(input: string): Result<Iban, IbanError> {
  const trimmed = input.trim();
  const noInternalSpace = trimmed.replace(/[ \t]/g, '');
  const noHyphens = noInternalSpace.replace(/-/g, '');
  const normalized = noHyphens.toUpperCase();

  if (normalized.length < 15 || normalized.length > 34) {
    return err({ kind: 'IbanInvalidLength', input, length: normalized.length });
  }
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(normalized)) {
    return err({ kind: 'IbanInvalidStructure', input });
  }
  if (!hasValidIso13616Mod97(normalized)) {
    return err({ kind: 'IbanInvalidChecksum', input });
  }

  return ok(normalized as Iban);
}

/**
 * ISO 7064 MOD-97 over the rearranged IBAN (BBAN + country code + check
 * digits, with letters mapped to 10–35 and concatenated as a long
 * decimal numeral). BigInt is the simplest correct implementation; the
 * worst-case input is 34 characters → up to 68 decimal digits, well
 * outside the safe-integer range, so using `Number` would lose precision.
 *
 * Caller must ensure `canonical` matches the structural regex above.
 */
function hasValidIso13616Mod97(canonical: string): boolean {
  const rearranged = canonical.slice(4) + canonical.slice(0, 4);
  let numeric = '';
  for (let i = 0; i < rearranged.length; i++) {
    const code = rearranged.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      // ASCII '0'..'9'
      numeric += rearranged[i];
    } else {
      // ASCII 'A'..'Z' → 10..35
      numeric += String(code - 55);
    }
  }
  return BigInt(numeric) % 97n === 1n;
}
