import {
  type BusinessUnitId,
  type Result,
  type RoomReservationId,
  type StayGuestId,
  err,
  getCurrentTenantContext,
  isOk,
  localCalendarDateOf,
  ok,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import type { ReservationStatus } from '../domain/reservation.js';
import {
  type GuestParticulars,
  type InvalidGuestError,
  MAX_GUESTS_PER_STAY,
  type StayGuest,
  type UpdatableStayGuestFields,
  whatIsWrongWith,
} from '../domain/stay-guest.js';
import {
  type ReservationDetails,
  findReservationDetails,
  listStaysSince,
  lockReservationById,
} from '../infrastructure/repositories/reservation-repository.js';
import {
  countStandingGuests,
  findStayGuest,
  insertStayGuest,
  isStayGuestDocumentViolation,
  listStandingGuests,
  markStayGuestRemoved,
  updateStayGuestRow,
} from '../infrastructure/repositories/stay-guest-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import type { ReservationNotFoundError } from './change-reservation.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

/**
 * The guests of a stay (docs/modules/accommodation.md, "The guests of a
 * stay"; ADR 0027): the people who sleep in the hotel on a reservation,
 * entered at the reception from their identity documents.
 *
 * Every write takes the reservation's row first, like a write to its
 * bill: the tourist tax on the bill is worked out from these rows.
 *
 * **A guest is personal data.** Nothing here logs one, and no error
 * carries a name, a date of birth or a document: a guest is named by id.
 */

/** How long after check-out a stay is still listed as needing its guests. */
const TO_REGISTER_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The guests of a stay with how many people it expects. */
export type GuestsOfStay = {
  readonly guests: readonly StayGuest[];
  /** The people the reservation was made for: its adults and its children. */
  readonly expected: number;
  /** How many of them have not been entered. Never less than zero. */
  readonly missing: number;
};

const expectedOf = (details: ReservationDetails): number =>
  details.reservation.adults + details.reservation.children;

function guestsOfStay(details: ReservationDetails, guests: readonly StayGuest[]): GuestsOfStay {
  const expected = expectedOf(details);
  return { guests, expected, missing: Math.max(0, expected - guests.length) };
}

/**
 * The guests that stand on a stay, in the order they were entered, or
 * `null` when the venue has no such reservation.
 */
export async function listStayGuests(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  reservationId: RoomReservationId,
): Promise<GuestsOfStay | null> {
  const details = await findReservationDetails(tx, businessUnitId, reservationId);
  if (details === null) return null;
  return guestsOfStay(details, await listStandingGuests(tx, reservationId));
}

/**
 * Why a guest was not written.
 *
 *   - `GuestsNotAllowed`: the reservation was cancelled or its guest
 *     never came. Nobody sleeps on it.
 *   - `StayIsFull`: it already has as many standing guests as a room
 *     can sleep at most.
 *   - `GuestAlreadyOnStay`: a standing guest of the stay has the same
 *     document; `guestId` is theirs.
 *   - `InvalidGuest`: which field, and why. Never the value.
 */
export type WriteStayGuestError =
  | BusinessUnitGateError
  | ReservationNotFoundError
  | { kind: 'GuestsNotAllowed'; id: RoomReservationId; status: ReservationStatus }
  | { kind: 'StayIsFull'; id: RoomReservationId; limit: number }
  | { kind: 'GuestAlreadyOnStay'; guestId: StayGuestId }
  | InvalidGuestError;

export type StayGuestNotFoundError = { kind: 'StayGuestNotFound'; id: StayGuestId };

type Opened = {
  details: ReservationDetails;
  today: Date;
  standing: StayGuest[];
};

/** The gate every write passes: an open venue, the reservation's row, and a stay somebody sleeps on. */
async function openStay(
  tx: TenantTx,
  deps: Pick<AccommodationDeps, 'clock' | 'businessUnits'>,
  businessUnitId: BusinessUnitId,
  reservationId: RoomReservationId,
): Promise<Result<Opened, WriteStayGuestError>> {
  const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
  if (!isOk(gate)) return err(gate.error);
  const locked = await lockReservationById(tx, businessUnitId, reservationId);
  if (locked === null) return err({ kind: 'ReservationNotFound', id: reservationId });
  if (locked.status === 'cancelled' || locked.status === 'no-show') {
    return err({ kind: 'GuestsNotAllowed', id: reservationId, status: locked.status });
  }
  const details = await findReservationDetails(tx, businessUnitId, reservationId);
  if (details === null) throw new Error(`reservation ${reservationId} disappeared mid-transaction`);
  return ok({
    details,
    today: localCalendarDateOf(deps.clock(), gate.value.timeZone),
    standing: await listStandingGuests(tx, reservationId),
  });
}

/** The standing guest of the stay who has this document, if any. An erased number matches nobody. */
function holderOfDocument(
  standing: readonly StayGuest[],
  guest: Pick<GuestParticulars, 'documentType' | 'documentNumber' | 'countryOfResidence'>,
  except: StayGuestId | null,
): StayGuest | undefined {
  if (guest.documentNumber === null) return undefined;
  return standing.find(
    (other) =>
      other.id !== except &&
      other.documentType === guest.documentType &&
      other.documentNumber === guest.documentNumber &&
      other.countryOfResidence === guest.countryOfResidence,
  );
}

/**
 * Enter a person on a stay. `particulars` are as read from their
 * identity document; text must be trimmed. A guest is entered with a
 * document number: only erasing leaves one without.
 *
 * Tenant context required.
 */
export async function addStayGuest(
  db: Database,
  deps: Pick<AccommodationDeps, 'clock' | 'businessUnits'>,
  input: {
    businessUnitId: BusinessUnitId;
    reservationId: RoomReservationId;
    particulars: GuestParticulars & { documentNumber: string };
  },
): Promise<Result<{ guest: StayGuest } & GuestsOfStay, WriteStayGuestError>> {
  const { businessUnitId, reservationId, particulars } = input;
  type Outcome = Result<{ guest: StayGuest } & GuestsOfStay, WriteStayGuestError>;
  const inTx = async (tx: TenantTx): Promise<Outcome> => {
    const ctx = getCurrentTenantContext();
    const opened = await openStay(tx, deps, businessUnitId, reservationId);
    if (!isOk(opened)) return err(opened.error);
    const { details, today, standing } = opened.value;

    const wrong = whatIsWrongWith(particulars, today);
    if (wrong !== null) return err(wrong);
    if (standing.length >= MAX_GUESTS_PER_STAY) {
      return err({ kind: 'StayIsFull', id: reservationId, limit: MAX_GUESTS_PER_STAY });
    }
    const holder = holderOfDocument(standing, particulars, null);
    if (holder !== undefined) return err({ kind: 'GuestAlreadyOnStay', guestId: holder.id });

    const guest = await insertStayGuest(tx, {
      ...particulars,
      tenantId: ctx.tenantId,
      businessUnitId,
      reservationId,
      createdBy: ctx.userId,
    });
    return ok({ guest, ...guestsOfStay(details, [...standing, guest]) });
  };
  try {
    return await withTenantTx(db, inTx);
  } catch (e) {
    // Every write to a stay's guests holds the reservation's row, so the
    // check above sees what the index sees. Should the index ever refuse
    // first, the second pass finds the guest who is there and says so.
    if (isStayGuestDocumentViolation(e)) return withTenantTx(db, inTx);
    throw e;
  }
}

/**
 * Correct a guest's particulars (ADR 0013: a partial update over
 * `UpdatableStayGuestFields`; an empty change returns the guest as they
 * are). A removed guest is not found.
 *
 * The document number cannot be cleared here, and cannot be written
 * again once it has been erased: erasing is the reporting step's
 * (`DocumentNumberErased`).
 */
export async function updateStayGuest(
  db: Database,
  deps: Pick<AccommodationDeps, 'clock' | 'businessUnits'>,
  input: {
    businessUnitId: BusinessUnitId;
    reservationId: RoomReservationId;
    guestId: StayGuestId;
    fields: Partial<UpdatableStayGuestFields>;
  },
): Promise<
  Result<
    { guest: StayGuest } & GuestsOfStay,
    WriteStayGuestError | StayGuestNotFoundError | { kind: 'DocumentNumberErased'; id: StayGuestId }
  >
> {
  const { businessUnitId, reservationId, guestId, fields } = input;
  type Outcome = Result<
    { guest: StayGuest } & GuestsOfStay,
    WriteStayGuestError | StayGuestNotFoundError | { kind: 'DocumentNumberErased'; id: StayGuestId }
  >;
  const inTx = async (tx: TenantTx): Promise<Outcome> => {
    const opened = await openStay(tx, deps, businessUnitId, reservationId);
    if (!isOk(opened)) return err(opened.error);
    const { details, today, standing } = opened.value;
    const current = standing.find((guest) => guest.id === guestId);
    if (current === undefined) return err({ kind: 'StayGuestNotFound', id: guestId });

    if (fields.documentNumber !== undefined) {
      if (fields.documentNumber === null) {
        return err({ kind: 'InvalidGuest', field: 'documentNumber', reason: 'empty_or_untrimmed' });
      }
      if (current.documentErasedAt !== null) {
        return err({ kind: 'DocumentNumberErased', id: guestId });
      }
    }
    const wrong = whatIsWrongWith(fields, today);
    if (wrong !== null) return err(wrong);
    const holder = holderOfDocument(standing, { ...current, ...fields }, guestId);
    if (holder !== undefined) return err({ kind: 'GuestAlreadyOnStay', guestId: holder.id });

    const guest = await updateStayGuestRow(tx, guestId, fields);
    return ok({
      guest,
      ...guestsOfStay(
        details,
        standing.map((other) => (other.id === guestId ? guest : other)),
      ),
    });
  };
  try {
    return await withTenantTx(db, inTx);
  } catch (e) {
    if (isStayGuestDocumentViolation(e)) return withTenantTx(db, inTx);
    throw e;
  }
}

/**
 * Take a guest off a stay: someone entered by mistake, or on the wrong
 * reservation. The row is marked and kept. A guest already removed, or
 * never there, is `StayGuestNotFound` unless it is this stay's removed
 * guest, for whom repeating changes nothing.
 */
export async function removeStayGuest(
  db: Database,
  deps: Pick<AccommodationDeps, 'clock' | 'businessUnits'>,
  input: { businessUnitId: BusinessUnitId; reservationId: RoomReservationId; guestId: StayGuestId },
): Promise<Result<GuestsOfStay, WriteStayGuestError | StayGuestNotFoundError>> {
  const { businessUnitId, reservationId, guestId } = input;
  return withTenantTx(db, async (tx) => {
    const ctx = getCurrentTenantContext();
    const opened = await openStay(tx, deps, businessUnitId, reservationId);
    if (!isOk(opened)) return err(opened.error);
    const { details, standing } = opened.value;
    if (!standing.some((guest) => guest.id === guestId)) {
      const known = await findStayGuest(tx, reservationId, guestId);
      if (known === null) return err({ kind: 'StayGuestNotFound', id: guestId });
      return ok(guestsOfStay(details, standing));
    }
    await markStayGuestRemoved(tx, guestId, ctx.userId);
    return ok(
      guestsOfStay(
        details,
        standing.filter((guest) => guest.id !== guestId),
      ),
    );
  });
}

/** A stay that still needs something done about its guests. */
export type StayToRegister = {
  readonly details: ReservationDetails;
  readonly expected: number;
  readonly entered: number;
  readonly missing: number;
};

/**
 * The stays whose guests are not all entered: those in the house, and
 * those checked out in the last seven days (docs/modules/accommodation.md,
 * "Stays to register"). The one that checked in first comes first.
 * `null` when the tenant has no such venue.
 */
export async function readStaysToRegister(
  tx: TenantTx,
  deps: Pick<AccommodationDeps, 'clock' | 'businessUnits'>,
  businessUnitId: BusinessUnitId,
): Promise<StayToRegister[] | null> {
  const unit = await deps.businessUnits.findBusinessUnit(tx, businessUnitId);
  if (unit === null) return null;
  const since = new Date(deps.clock().getTime() - TO_REGISTER_DAYS * DAY_MS);
  const stays = await listStaysSince(tx, businessUnitId, since);
  const entered = await countStandingGuests(tx, businessUnitId);
  return stays
    .map((details) => {
      const expected = expectedOf(details);
      const count = entered.get(details.reservation.id) ?? 0;
      return { details, expected, entered: count, missing: Math.max(0, expected - count) };
    })
    .filter((stay) => stay.missing > 0);
}
