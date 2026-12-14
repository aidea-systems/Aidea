import type { BusinessUnitId, RoomReservationId, StayGuestId } from '@bi/core';
import type { stayGuests } from '../infrastructure/db/tables/stay-guests.js';
import { isCountryCode } from './countries.js';
import { GUEST_REGISTRATION_MODES, type GuestRegistrationMode } from './guest-registration.js';

/**
 * Lengths of what is typed in about a guest. Paired with the DB CHECKs
 * of `app.stay_guests` (migration 0006).
 */
export const GUEST_NAME_MAX_LENGTH = 80;
export const GUEST_CITY_MAX_LENGTH = 100;
export const GUEST_ADDRESS_MAX_LENGTH = 200;
export const DOCUMENT_NUMBER_MAX_LENGTH = 40;

/** The most standing guests a reservation can have: the largest a room type can sleep. */
export const MAX_GUESTS_PER_STAY = 20;

/** The oldest a guest can be said to be. A date of birth further back is a typing mistake. */
export const MAX_GUEST_AGE_YEARS = 130;

/**
 * The two values a report to eVisitor takes for a person's sex. Paired
 * with the DB CHECK `stay_guests_sex_check`; see the comment there for
 * what adding one involves (ADR 0012).
 */
export const GUEST_SEXES = ['female', 'male'] as const;
export type GuestSex = (typeof GUEST_SEXES)[number];

/**
 * The kinds of identity document a guest's particulars are read from
 * (Pravilnik o sustavu eVisitor, čl. 6 st. 2: an identity card, a
 * travel document, or another identity document). Paired with the DB
 * CHECK `stay_guests_document_type_check`. These are our names;
 * eVisitor's codes are a real client's to map.
 */
export const DOCUMENT_TYPES = ['identity-card', 'passport', 'other'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

/**
 * The bases on which a guest pays no tourist tax, other than being a
 * child (Zakon o turističkoj pristojbi, čl. 5 st. 1 t. 2, 3, 5, 6, 7,
 * and čl. 4 st. 1 t. 1 for someone who lives in the town). Paired with
 * the DB CHECK `stay_guests_tax_exemption_check`.
 *
 * Absent on purpose: professional crew of vessels (t. 4), which a hotel
 * does not have, and the half amount for members of youth organisations
 * (čl. 6), which is for hostels of one network.
 */
export const TAX_EXEMPTIONS = [
  'disability',
  'disability-companion',
  'work',
  'school-trip',
  'social-care',
  'student',
  'local-resident',
] as const;
export type TaxExemption = (typeof TAX_EXEMPTIONS)[number];

/**
 * What is recorded about a person of a stay: the eVisitor rulebook's
 * list (čl. 4 st. 2) less what the stay itself knows. Dates of birth
 * are calendar dates, a `Date` at UTC midnight.
 */
export type GuestParticulars = {
  readonly givenName: string;
  readonly surname: string;
  readonly sex: GuestSex;
  readonly dateOfBirth: Date;
  /** ISO 3166-1 alpha-3, like the two other countries. */
  readonly countryOfBirth: string;
  readonly cityOfBirth: string;
  readonly citizenship: string;
  readonly countryOfResidence: string;
  readonly cityOfResidence: string;
  readonly residenceAddress: string | null;
  readonly documentType: DocumentType;
  /** Null only once it has been erased (ADR 0027, decision 3). */
  readonly documentNumber: string | null;
  readonly taxExemption: TaxExemption | null;
};

/**
 * One person who sleeps in the hotel on a reservation. See "StayGuest"
 * in docs/modules/accommodation.md and ADR 0027.
 *
 * **All of it is personal data.** Never log a guest; an error names one
 * by `id`.
 */
export type StayGuest = GuestParticulars & {
  readonly id: StayGuestId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly reservationId: RoomReservationId;
  readonly documentErasedAt: Date | null;
  /** Which implementation answered the last report; `null` before any. */
  readonly registrationMode: GuestRegistrationMode | null;
  readonly arrivalReportedAt: Date | null;
  readonly arrivalReportAttempts: number;
  readonly arrivalReportError: string | null;
  readonly departureReportedAt: Date | null;
  readonly departureReportAttempts: number;
  readonly departureReportError: string | null;
  readonly removedAt: Date | null;
  readonly removedBy: string | null;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/** Every particular can be corrected (ADR 0013). Whose guest it is cannot. */
export type UpdatableStayGuestFields = {
  -readonly [K in keyof GuestParticulars]: GuestParticulars[K];
};

/** What is wrong with a guest's particulars, by field. The value itself is never carried. */
export type InvalidGuestError = {
  kind: 'InvalidGuest';
  field: keyof GuestParticulars;
  reason: 'empty_or_untrimmed' | 'too_long' | 'unknown_country' | 'in_the_future' | 'too_long_ago';
};

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A person's age in whole years on a calendar date: the number of
 * birthdays they have had by then, that day's included. Someone born on
 * 29 February has their birthday on 1 March in a year without one.
 * Both dates are at UTC midnight.
 */
export function ageOn(dateOfBirth: Date, on: Date): number {
  const years = on.getUTCFullYear() - dateOfBirth.getUTCFullYear();
  const hadBirthday =
    on.getUTCMonth() > dateOfBirth.getUTCMonth() ||
    (on.getUTCMonth() === dateOfBirth.getUTCMonth() && on.getUTCDate() >= dateOfBirth.getUTCDate());
  return hadBirthday ? years : years - 1;
}

const text = (value: string, max: number): InvalidGuestError['reason'] | null =>
  value !== value.trim() || value.length === 0
    ? 'empty_or_untrimmed'
    : value.length > max
      ? 'too_long'
      : null;

/**
 * The first thing wrong with the given particulars, or `null`. It
 * checks what the database checks and three things it cannot: that a
 * country is in the list, that the date of birth is not after `today`
 * (the venue's calendar date), and that it is not absurdly long ago.
 *
 * Only the fields present are looked at, so that a partial correction
 * is judged on what it changes.
 */
export function whatIsWrongWith(
  fields: Partial<GuestParticulars>,
  today: Date,
): InvalidGuestError | null {
  const wrong = (
    field: keyof GuestParticulars,
    reason: InvalidGuestError['reason'] | null,
  ): InvalidGuestError | null => (reason === null ? null : { kind: 'InvalidGuest', field, reason });

  const texts: [keyof GuestParticulars, string | null | undefined, number][] = [
    ['givenName', fields.givenName, GUEST_NAME_MAX_LENGTH],
    ['surname', fields.surname, GUEST_NAME_MAX_LENGTH],
    ['cityOfBirth', fields.cityOfBirth, GUEST_CITY_MAX_LENGTH],
    ['cityOfResidence', fields.cityOfResidence, GUEST_CITY_MAX_LENGTH],
    ['residenceAddress', fields.residenceAddress, GUEST_ADDRESS_MAX_LENGTH],
    ['documentNumber', fields.documentNumber, DOCUMENT_NUMBER_MAX_LENGTH],
  ];
  for (const [field, value, max] of texts) {
    if (value === undefined || value === null) continue;
    const problem = wrong(field, text(value, max));
    if (problem !== null) return problem;
  }
  for (const field of ['countryOfBirth', 'citizenship', 'countryOfResidence'] as const) {
    const value = fields[field];
    if (value !== undefined && !isCountryCode(value)) return wrong(field, 'unknown_country');
  }
  if (fields.dateOfBirth !== undefined) {
    const born = fields.dateOfBirth.getTime();
    if (born > today.getTime()) return wrong('dateOfBirth', 'in_the_future');
    if (ageOn(fields.dateOfBirth, today) > MAX_GUEST_AGE_YEARS) {
      return wrong('dateOfBirth', 'too_long_ago');
    }
    if (born % DAY_MS !== 0) {
      throw new Error('whatIsWrongWith: a date of birth must be a calendar date at UTC midnight');
    }
  }
  return null;
}

function oneOf<T extends string>(list: readonly T[], raw: string, what: string, id: string): T {
  const found = list.find((entry) => entry === raw);
  if (found === undefined) {
    throw new Error(`stay guest ${id} has ${what} "${raw}", which the CHECK should have refused`);
  }
  return found;
}

/** Row to domain. A closed value the CHECKs should have refused is a broken invariant and throws. */
export function rowToStayGuest(row: typeof stayGuests.$inferSelect): StayGuest {
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    reservationId: row.reservationId,
    givenName: row.givenName,
    surname: row.surname,
    sex: oneOf(GUEST_SEXES, row.sex, 'sex', row.id),
    dateOfBirth: row.dateOfBirth,
    countryOfBirth: row.countryOfBirth,
    cityOfBirth: row.cityOfBirth,
    citizenship: row.citizenship,
    countryOfResidence: row.countryOfResidence,
    cityOfResidence: row.cityOfResidence,
    residenceAddress: row.residenceAddress,
    documentType: oneOf(DOCUMENT_TYPES, row.documentType, 'document type', row.id),
    documentNumber: row.documentNumber,
    taxExemption:
      row.taxExemption === null
        ? null
        : oneOf(TAX_EXEMPTIONS, row.taxExemption, 'tax exemption', row.id),
    documentErasedAt: row.documentErasedAt,
    registrationMode:
      row.registrationMode === null
        ? null
        : oneOf(GUEST_REGISTRATION_MODES, row.registrationMode, 'registration mode', row.id),
    arrivalReportedAt: row.arrivalReportedAt,
    arrivalReportAttempts: row.arrivalReportAttempts,
    arrivalReportError: row.arrivalReportError,
    departureReportedAt: row.departureReportedAt,
    departureReportAttempts: row.departureReportAttempts,
    departureReportError: row.departureReportError,
    removedAt: row.removedAt,
    removedBy: row.removedBy,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
