import { describe, expect, it } from 'vitest';
import { type Oib, parseOib } from './oib.js';
import { isErr, isOk } from './result.js';

const VALID_OIB = '18683136487';
// Last digit incremented to break the MOD 11,10 checksum.
const INVALID_CHECKSUM_OIB = '18683136488';
// Hyphenated form of the bad-checksum value, for the input-preservation test.
const HYPHENATED_BAD = '186-831-364-88';

describe('parseOib fixture integrity', () => {
  it('VALID_OIB has a valid MOD 11,10 checksum (fixture self-check)', () => {
    const r = parseOib(VALID_OIB);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.value).toBe(VALID_OIB);
    }
  });
});

describe('parseOib normalization (lenient)', () => {
  it.each([
    ['leading whitespace', `  ${VALID_OIB}`],
    ['trailing whitespace', `${VALID_OIB}  `],
    ['internal spaces', '186 8313 6487'],
    ['internal tabs', '186\t8313\t6487'],
    ['hyphens', '186-831-364-87'],
    ['HR prefix', `HR${VALID_OIB}`],
    ['hr prefix (lowercase)', `hr${VALID_OIB}`],
    ['Hr prefix (mixed case)', `Hr${VALID_OIB}`],
    ['HR prefix with space', `HR ${VALID_OIB}`],
    ['combined HR prefix and internal whitespace', 'HR 186 8313 6487'],
  ])('parses ok: %s', (_label, input) => {
    const r = parseOib(input);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) {
      expect(r.value).toBe(VALID_OIB);
    }
  });
});

describe('parseOib length errors', () => {
  it('rejects 10-digit input with length 10', () => {
    const r = parseOib('1868313648');
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error).toEqual({ kind: 'OibInvalidLength', input: '1868313648', length: 10 });
    }
  });

  it('rejects 12-digit input with length 12', () => {
    const r = parseOib('186831364870');
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error).toEqual({
        kind: 'OibInvalidLength',
        input: '186831364870',
        length: 12,
      });
    }
  });

  it('rejects empty string with length 0', () => {
    const r = parseOib('');
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error).toEqual({ kind: 'OibInvalidLength', input: '', length: 0 });
    }
  });

  it('rejects whitespace-only input with length 0', () => {
    const r = parseOib('   ');
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error).toEqual({ kind: 'OibInvalidLength', input: '   ', length: 0 });
    }
  });
});

describe('parseOib non-digit error', () => {
  it('rejects 11 chars containing a letter', () => {
    const r = parseOib('1868313648A');
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error).toEqual({ kind: 'OibNonDigit', input: '1868313648A' });
    }
  });
});

describe('parseOib checksum error', () => {
  it('rejects 11 digits with invalid checksum', () => {
    const r = parseOib(INVALID_CHECKSUM_OIB);
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error).toEqual({
        kind: 'OibInvalidChecksum',
        input: INVALID_CHECKSUM_OIB,
      });
    }
  });
});

describe('parseOib raw-input preservation', () => {
  it('error.input carries the original raw input, not the normalized form', () => {
    const r = parseOib(HYPHENATED_BAD);
    expect(isErr(r)).toBe(true);
    if (isErr(r)) {
      expect(r.error.kind).toBe('OibInvalidChecksum');
      expect(r.error.input).toBe(HYPHENATED_BAD);
      // Sanity check: the raw form had hyphens, the error must too.
      expect(r.error.input).toContain('-');
    }
  });
});

describe('Oib brand', () => {
  function takesOib(_: Oib): void {
    // No-op; the assertion is purely type-level.
  }

  it('rejects bare strings at compile time', () => {
    // @ts-expect-error - bare string is not assignable to Oib
    takesOib('18683136487');
  });
});
