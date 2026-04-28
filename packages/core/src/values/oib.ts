import { type Result, err, ok } from './result.js';

export type Oib = string & { readonly __brand: 'Oib' };

export type OibError =
  | { kind: 'OibInvalidLength'; input: string; length: number }
  | { kind: 'OibInvalidChecksum'; input: string }
  | { kind: 'OibNonDigit'; input: string };

/**
 * Parses a Croatian OIB (osobni identifikacijski broj). Lenient because
 * OIBs flow through many adapters and human channels; forcing every caller
 * to reimplement strip-and-normalize logic would be unnecessary friction.
 * See CLAUDE.md "Parser strictness" — Oib is the canonical lenient parser.
 *
 * Normalization, in order:
 *   1. Trim leading and trailing whitespace.
 *   2. Strip all internal ASCII whitespace (spaces and tabs).
 *   3. Strip all hyphens (`-`).
 *   4. Strip a leading `HR` or `hr` prefix (case-insensitive, single
 *      occurrence).
 *
 * After normalization, the result must be exactly 11 ASCII digits with a
 * valid MOD 11,10 checksum (the algorithm specified by the Croatian Tax
 * Administration).
 *
 * Errors carry the **original raw input**, not the normalized form. What
 * the user actually typed is more useful for debugging than what we made
 * of it.
 */
export function parseOib(input: string): Result<Oib, OibError> {
  const trimmed = input.trim();
  const noInternalSpace = trimmed.replace(/[ \t]/g, '');
  const noHyphens = noInternalSpace.replace(/-/g, '');
  const normalized = noHyphens.replace(/^[Hh][Rr]/, '');

  if (normalized.length !== 11) {
    return err({ kind: 'OibInvalidLength', input, length: normalized.length });
  }
  if (!/^\d{11}$/.test(normalized)) {
    return err({ kind: 'OibNonDigit', input });
  }
  if (!hasValidChecksum(normalized)) {
    return err({ kind: 'OibInvalidChecksum', input });
  }

  return ok(normalized as Oib);
}

/**
 * MOD 11,10 (Croatian Tax Administration). Caller must ensure `digits` is
 * exactly 11 ASCII digits, otherwise `charCodeAt - 48` yields garbage.
 */
function hasValidChecksum(digits: string): boolean {
  let control = 10;
  for (let i = 0; i < 10; i++) {
    const digit = digits.charCodeAt(i) - 48;
    control = (control + digit) % 10;
    if (control === 0) control = 10;
    control = (control * 2) % 11;
  }
  const expectedCheckDigit = (11 - control) % 10;
  const actualCheckDigit = digits.charCodeAt(10) - 48;
  return expectedCheckDigit === actualCheckDigit;
}
