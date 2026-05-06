import { describe, expect, it } from 'vitest';
import { type Iban, parseIban } from './iban.js';
import { isErr, isOk } from './result.js';

// Real IBANs with valid checksums. Used as fixtures for the lenient-parser
// tests; if any of these fail the self-check, the test suite is wrong.
const VALID_HR = 'HR1210010051863000160';
const VALID_DE = 'DE89370400440532013000';
const VALID_GB = 'GB82WEST12345698765432';

// Bad-checksum variant: flip a BBAN digit on the German fixture.
const INVALID_CHECKSUM_DE = 'DE89370400440532013001';

describe('parseIban fixture integrity', () => {
  it.each([
    ['Croatian', VALID_HR],
    ['German', VALID_DE],
    ['UK', VALID_GB],
  ])('%s fixture has a valid MOD-97 checksum (self-check)', (_label, input) => {
    const r = parseIban(input);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.value).toBe(input);
    }
  });
});

describe('parseIban normalization (lenient)', () => {
  it.each([
    ['leading whitespace', `  ${VALID_HR}`, VALID_HR],
    ['trailing whitespace', `${VALID_HR}  `, VALID_HR],
    ['internal spaces (Croatian)', 'HR12 1001 0051 8630 0016 0', VALID_HR],
    ['internal tabs', 'HR12\t1001\t0051\t8630\t0016\t0', VALID_HR],
    ['hyphens', 'HR12-1001-0051-8630-0016-0', VALID_HR],
    ['lowercase Croatian', 'hr1210010051863000160', VALID_HR],
    ['mixed lowercase + spaces (German)', 'de89 3704 0044 0532 0130 00', VALID_DE],
    ['mixed lowercase + hyphens (UK)', 'gb82-west-1234-5698-7654-32', VALID_GB],
  ])('parses ok: %s', (_label, input, expected) => {
    const r = parseIban(input);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.value).toBe(expected);
    }
  });
});

describe('parseIban length errors', () => {
  it('rejects below the 15-char floor', () => {
    const r = parseIban('HR1210010');
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error.kind).toBe('IbanInvalidLength');
      if (r.error.kind === 'IbanInvalidLength') {
        expect(r.error.length).toBe(9);
      }
    }
  });

  it('rejects above the 34-char ceiling', () => {
    // 35 chars after normalization (HR + 33 trailing chars).
    const tooLong = `HR${'0'.repeat(33)}`;
    const r = parseIban(tooLong);
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error.kind).toBe('IbanInvalidLength');
      if (r.error.kind === 'IbanInvalidLength') {
        expect(r.error.length).toBe(35);
      }
    }
  });

  it('rejects empty input with length 0', () => {
    const r = parseIban('');
    expect(isErr(r)).toBe(true);
    if (isErr(r) && r.error.kind === 'IbanInvalidLength') {
      expect(r.error.length).toBe(0);
    }
  });

  it('rejects all-whitespace input as length 0 after normalization', () => {
    const r = parseIban('   \t  ');
    expect(isErr(r)).toBe(true);
    if (isErr(r) && r.error.kind === 'IbanInvalidLength') {
      expect(r.error.length).toBe(0);
    }
  });
});

describe('parseIban structural errors', () => {
  it('rejects non-alphanumeric BBAN char', () => {
    const r = parseIban('HR12100100$1863000160');
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error.kind).toBe('IbanInvalidStructure');
    }
  });

  it('rejects digits in the country prefix', () => {
    // 22 chars, structural regex fails on country prefix.
    const r = parseIban('1212100100518630001600');
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error.kind).toBe('IbanInvalidStructure');
    }
  });

  it('rejects letters in the check-digit positions', () => {
    const r = parseIban('HRZZ10010051863000160');
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error.kind).toBe('IbanInvalidStructure');
    }
  });
});

describe('parseIban checksum errors', () => {
  it('rejects a structurally-valid IBAN with wrong checksum', () => {
    const r = parseIban(INVALID_CHECKSUM_DE);
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error.kind).toBe('IbanInvalidChecksum');
    }
  });
});

describe('parseIban error preservation', () => {
  it('errors carry the original raw input, not the normalized form', () => {
    const raw = 'HR12 1001 0051 8630 0016 0X'; // structurally invalid (X in BBAN, but length 27 after norm — passes length, fails structure regex... actually X is alphanumeric uppercase. Pick something that fails.)
    // Use a clearly bad raw input: spaced + lowercase + bad checksum.
    const rawBad = 'de89 3704 0044 0532 0130 01'; // bad-checksum variant of DE
    const r = parseIban(rawBad);
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error.kind).toBe('IbanInvalidChecksum');
      // Should preserve the original spaced, lowercase form.
      expect(r.error.input).toBe(rawBad);
    }
  });
});

describe('parseIban brand', () => {
  it('returns a value typed as Iban (compile-time check)', () => {
    const r = parseIban(VALID_HR);
    if (isOk(r)) {
      const iban: Iban = r.value;
      // Use the value to keep TS from complaining.
      expect(iban).toBe(VALID_HR);
    }
  });
});
