import { scryptSync } from 'node:crypto';
import { isErr, isOk } from '@bi/core';
import { describe, expect, it } from 'vitest';
import { type Pin, hashPin, parsePin, verifyPinHash } from './pin.js';

function pin(value: string): Pin {
  const r = parsePin(value);
  if (!isOk(r)) throw new Error(`fixture PIN is invalid: ${r.error.reason}`);
  return r.value;
}

describe('parsePin', () => {
  it.each(['1234', '0000', '12345678', '0007'])('accepts %s', (input) => {
    const r = parsePin(input);
    expect(isOk(r)).toBe(true);
    if (isOk(r)) expect(r.value).toBe(input);
  });

  it.each([
    ['', 'too_short'],
    ['123', 'too_short'],
    ['123456789', 'too_long'],
    ['12a4', 'not_digits'],
    ['12 4', 'not_digits'],
    [' 1234', 'not_digits'],
    ['-123', 'not_digits'],
    ['12.4', 'not_digits'],
  ])('rejects %j as %s', (input, reason) => {
    const r = parsePin(input);
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(r.error).toEqual({ kind: 'InvalidPin', reason });
  });

  it('rejects digits that are not ASCII', () => {
    // Four full-width digits: digits to a person, not to a keypad.
    const fullWidth = String.fromCodePoint(0xff11, 0xff12, 0xff13, 0xff14);
    const r = parsePin(fullWidth);
    expect(isErr(r) && r.error.reason).toBe('not_digits');
  });

  it('never puts what was typed on the error', () => {
    const r = parsePin('98x7');
    expect(isErr(r)).toBe(true);
    if (isErr(r)) expect(JSON.stringify(r.error)).not.toContain('98x7');
  });
});

describe('hashPin / verifyPinHash', () => {
  it('verifies the right PIN and refuses any other', async () => {
    const stored = await hashPin(pin('4821'));
    expect(await verifyPinHash(pin('4821'), stored)).toBe(true);
    expect(await verifyPinHash(pin('4822'), stored)).toBe(false);
    expect(await verifyPinHash(pin('48210'), stored)).toBe(false);
  });

  it('never contains the PIN and salts every hash', async () => {
    const first = await hashPin(pin('4821'));
    const second = await hashPin(pin('4821'));
    expect(first.split(':').slice(0, 4)).toEqual(['scrypt', '16384', '8', '1']);
    expect(first.split(':')).toHaveLength(6);
    expect(first).not.toContain('4821');
    expect(first).not.toBe(second);
    expect(await verifyPinHash(pin('4821'), second)).toBe(true);
  });

  it('honours the parameters recorded in an older hash', async () => {
    // A hash made with weaker parameters, as if the defaults had been raised since.
    const salt = Buffer.from('fixed-salt-16byt');
    const key = scryptSync('4821', salt, 32, { N: 1024, r: 8, p: 1 });
    const stored = ['scrypt', 1024, 8, 1, salt.toString('base64'), key.toString('base64')].join(
      ':',
    );
    expect(await verifyPinHash(pin('4821'), stored)).toBe(true);
    expect(await verifyPinHash(pin('0000'), stored)).toBe(false);
  });

  it('throws for a stored value that is not a PIN hash', async () => {
    for (const stored of ['', 'plaintext', 'bcrypt:10:abc:def', 'scrypt:x:8:1:AAAA:BBBB']) {
      await expect(verifyPinHash(pin('4821'), stored)).rejects.toThrow(/stored PIN hash/);
    }
  });
});
