import { describe, expect, it } from 'vitest';
import { COUNTRIES, EU_MEMBERS, isCountryCode } from './countries.js';
import {
  DOCUMENT_NUMBER_MAX_LENGTH,
  GUEST_CITY_MAX_LENGTH,
  GUEST_NAME_MAX_LENGTH,
  type GuestParticulars,
  ageOn,
  whatIsWrongWith,
} from './stay-guest.js';

const day = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);
const TODAY = day('2026-12-14');

describe('ageOn', () => {
  it('counts the birthdays a person has had, that day included', () => {
    const born = day('2014-12-14');

    expect(ageOn(born, day('2026-12-13'))).toBe(11);
    expect(ageOn(born, day('2026-12-14'))).toBe(12);
    expect(ageOn(born, day('2027-01-01'))).toBe(12);
    expect(ageOn(born, born)).toBe(0);
  });

  it('gives someone born on 29 February their birthday on 1 March in other years', () => {
    const born = day('2008-02-29');

    expect(ageOn(born, day('2026-02-28'))).toBe(17);
    expect(ageOn(born, day('2026-03-01'))).toBe(18);
    expect(ageOn(born, day('2028-02-29'))).toBe(20);
  });
});

describe('the countries', () => {
  it('are the 249 of the standard, each code once, in order', () => {
    const alpha3 = COUNTRIES.map(([code]) => code);
    const alpha2 = COUNTRIES.map(([, code]) => code);

    expect(COUNTRIES).toHaveLength(249);
    expect(new Set(alpha3).size).toBe(249);
    expect(new Set(alpha2).size).toBe(249);
    expect(alpha3).toEqual([...alpha3].sort());
    expect(alpha3.every((code) => /^[A-Z]{3}$/.test(code))).toBe(true);
    expect(alpha2.every((code) => /^[A-Z]{2}$/.test(code))).toBe(true);
  });

  it('pair the codes a reception meets every day', () => {
    const pairs = new Map(COUNTRIES);

    expect(
      ['HRV', 'DEU', 'AUT', 'SVN', 'ITA', 'GBR', 'USA', 'BIH', 'SRB', 'CHE'].map((c) =>
        pairs.get(c),
      ),
    ).toEqual(['HR', 'DE', 'AT', 'SI', 'IT', 'GB', 'US', 'BA', 'RS', 'CH']);
  });

  it('are known by their three capital letters and nothing else', () => {
    expect(isCountryCode('HRV')).toBe(true);
    for (const not of ['hrv', 'HR', 'XXX', 'Croatia', '']) expect(isCountryCode(not)).toBe(false);
  });

  it('hold every member of the European Union, 27 of them', () => {
    expect(EU_MEMBERS.size).toBe(27);
    expect([...EU_MEMBERS].every(isCountryCode)).toBe(true);
    expect(EU_MEMBERS.has('HRV')).toBe(true);
    expect(EU_MEMBERS.has('GBR')).toBe(false);
    expect(EU_MEMBERS.has('CHE')).toBe(false);
  });
});

describe('whatIsWrongWith', () => {
  const ana: GuestParticulars = {
    givenName: 'Ana',
    surname: 'Kovač',
    sex: 'female',
    dateOfBirth: day('1988-05-02'),
    countryOfBirth: 'HRV',
    cityOfBirth: 'Osijek',
    citizenship: 'HRV',
    countryOfResidence: 'DEU',
    cityOfResidence: 'München',
    residenceAddress: null,
    documentType: 'passport',
    documentNumber: 'P1234567',
    taxExemption: null,
  };
  const withField = (fields: Partial<GuestParticulars>) =>
    whatIsWrongWith({ ...ana, ...fields }, TODAY);

  it('finds nothing wrong with a guest as read from a passport', () => {
    expect(whatIsWrongWith(ana, TODAY)).toBeNull();
    expect(withField({ residenceAddress: 'Hauptstraße 5', taxExemption: 'work' })).toBeNull();
  });

  it.each([
    ['givenName', '', 'empty_or_untrimmed'],
    ['givenName', ' Ana', 'empty_or_untrimmed'],
    ['surname', 'x'.repeat(GUEST_NAME_MAX_LENGTH + 1), 'too_long'],
    ['cityOfBirth', 'Osijek ', 'empty_or_untrimmed'],
    ['cityOfResidence', 'x'.repeat(GUEST_CITY_MAX_LENGTH + 1), 'too_long'],
    ['residenceAddress', '', 'empty_or_untrimmed'],
    ['documentNumber', 'x'.repeat(DOCUMENT_NUMBER_MAX_LENGTH + 1), 'too_long'],
    ['countryOfBirth', 'hrv', 'unknown_country'],
    ['citizenship', 'XXX', 'unknown_country'],
    ['countryOfResidence', 'HR', 'unknown_country'],
  ] as const)('refuses %s %j: %s', (field, value, reason) => {
    expect(withField({ [field]: value })).toEqual({ kind: 'InvalidGuest', field, reason });
  });

  it('refuses a date of birth after today, and one too long ago to be true', () => {
    expect(withField({ dateOfBirth: day('2026-12-15') })).toEqual({
      kind: 'InvalidGuest',
      field: 'dateOfBirth',
      reason: 'in_the_future',
    });
    expect(withField({ dateOfBirth: day('1890-01-01') })).toEqual({
      kind: 'InvalidGuest',
      field: 'dateOfBirth',
      reason: 'too_long_ago',
    });
    // Born today: a newborn is a guest.
    expect(withField({ dateOfBirth: TODAY })).toBeNull();
  });

  it('never says what was typed', () => {
    const problem = withField({ documentNumber: ` ${'9'.repeat(12)}` });

    expect(JSON.stringify(problem)).not.toContain('999');
  });

  it('judges a correction on the fields it changes', () => {
    expect(whatIsWrongWith({}, TODAY)).toBeNull();
    expect(whatIsWrongWith({ surname: 'Horvat' }, TODAY)).toBeNull();
    expect(whatIsWrongWith({ citizenship: 'ZZZ' }, TODAY)?.field).toBe('citizenship');
  });
});
