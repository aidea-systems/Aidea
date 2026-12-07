import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { type Result, err, ok } from '@bi/core';

/**
 * A staff member's PIN, as typed on the keypad: 4 to 8 digits. See
 * docs/modules/org.md "StaffMember".
 *
 * A `Pin` is a secret. It exists only between the request and the hash:
 * it is never stored, logged, put on an error or returned.
 */
export type Pin = string & { readonly __brand: 'Pin' };

export const PIN_MIN_LENGTH = 4;
export const PIN_MAX_LENGTH = 8;

/** Wrong PINs in a row that start a lockout. */
export const MAX_FAILED_PIN_ATTEMPTS = 5;

/** How long a lockout lasts. */
export const PIN_LOCKOUT_MS = 5 * 60 * 1000;

/**
 * Unlike every other parser's error, this one does not carry the input:
 * the input is somebody's PIN, or their attempt at one, and an error
 * object can end up in a log or a response.
 */
export type InvalidPinError = {
  kind: 'InvalidPin';
  reason: 'too_short' | 'too_long' | 'not_digits';
};

/**
 * Strict: exactly what was typed must be 4 to 8 ASCII digits. Nothing
 * is trimmed or normalized; a secret is compared as given.
 */
export function parsePin(input: string): Result<Pin, InvalidPinError> {
  if (input.length < PIN_MIN_LENGTH) {
    return err({ kind: 'InvalidPin', reason: 'too_short' });
  }
  if (input.length > PIN_MAX_LENGTH) {
    return err({ kind: 'InvalidPin', reason: 'too_long' });
  }
  if (!/^[0-9]+$/u.test(input)) {
    return err({ kind: 'InvalidPin', reason: 'not_digits' });
  }
  return ok(input as Pin);
}

// scrypt parameters for new hashes. Stored with each hash, so they can
// be raised later without invalidating the PINs already set.
const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_BYTES = 32;
const SALT_BYTES = 16;
const FIELD_SEPARATOR = ':';

function deriveKey(
  pin: string,
  salt: Buffer,
  params: { N: number; r: number; p: number },
  keyBytes: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(pin, salt, keyBytes, params, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

/**
 * Hash a PIN for storage: scrypt with a fresh random salt, written as
 * `scrypt:N:r:p:<salt base64>:<key base64>`.
 *
 * A PIN has very little entropy, so a hash does not make it safe to
 * leak the table: all 10,000 four-digit PINs can be tried against a
 * stolen hash in minutes. The hash keeps PINs from being read off the
 * database at a glance; what protects a PIN in use is the lockout.
 */
export async function hashPin(pin: Pin): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await deriveKey(pin, salt, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P }, KEY_BYTES);
  return [
    'scrypt',
    SCRYPT_N,
    SCRYPT_R,
    SCRYPT_P,
    salt.toString('base64'),
    key.toString('base64'),
  ].join(FIELD_SEPARATOR);
}

/**
 * Whether `pin` is the PIN that `stored` was made from. Uses the
 * parameters recorded in the hash and compares in constant time.
 *
 * Throws if `stored` is not in the form `hashPin` writes: that is a
 * corrupted row, not a wrong PIN.
 */
export async function verifyPinHash(pin: Pin, stored: string): Promise<boolean> {
  const fields = stored.split(FIELD_SEPARATOR);
  const [scheme, n, r, p, saltB64, keyB64] = fields;
  if (
    fields.length !== 6 ||
    scheme !== 'scrypt' ||
    n === undefined ||
    r === undefined ||
    p === undefined ||
    saltB64 === undefined ||
    keyB64 === undefined
  ) {
    throw new Error('verifyPinHash: stored PIN hash is not in the expected format');
  }
  const params = { N: Number(n), r: Number(r), p: Number(p) };
  if (![params.N, params.r, params.p].every((v) => Number.isInteger(v) && v > 0)) {
    throw new Error('verifyPinHash: stored PIN hash has invalid parameters');
  }
  const expected = Buffer.from(keyB64, 'base64');
  const actual = await deriveKey(pin, Buffer.from(saltB64, 'base64'), params, expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
