import {
  type BusinessUnitId,
  type Result,
  type RoomId,
  type RoomReservationId,
  type RoomTypeId,
  err,
  getCurrentTenantContext,
  isOk,
  localCalendarDateOf,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  type ReservationStatus,
  blocksStay,
  calendarDateText,
  checkDateChange,
  metadataWithChangeEvent,
} from '../domain/reservation.js';
import {
  type ReservationDetails,
  findReservationDetails,
  listHoldsFrom,
  lockBooking,
  lockReservationById,
  writeReservationDates,
} from '../infrastructure/repositories/reservation-repository.js';
import { findFreeRooms } from '../infrastructure/repositories/room-repository.js';
import {
  listStandingGuests,
  reopenArrivalReport,
} from '../infrastructure/repositories/stay-guest-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import type { ReservationNotFoundError } from './change-reservation.js';
import { reportGuestsAfterCommit } from './guest-reports.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

/** A reservation that keeps a room from a stay: its number and its dates. **Never the guest's name.** */
export type ReservationInTheWay = {
  readonly number: number;
  readonly arrival: Date;
  readonly departure: Date;
};

/** The reservation is over, cancelled, or its guest never came: nothing of it changes. */
export type ReservationNotChangeableError = {
  kind: 'ReservationNotChangeable';
  id: RoomReservationId;
  status: ReservationStatus;
};

/**
 * Why a reservation's dates were not changed.
 *
 *   - `ArrivalFixedAfterCheckIn`: the guest is in the house; only the
 *     departure can move.
 *   - `ArrivalInThePast`: a new arrival before `today`, the venue's own
 *     calendar date.
 *   - `DepartureInThePast`: a guest in the house leaves today at the
 *     earliest; a reservation that has not arrived needs a night left
 *     to stay.
 *   - `StayRoomTaken`: the guest is in the house, and their room is
 *     held by others for one of the new nights. `inTheWay` names them.
 *     The reception moves one of the two.
 *   - `NoRoomFree`: the reservation has not arrived, and neither its
 *     room nor any other of its type is free for the new nights.
 */
export type ChangeReservationDatesError =
  | BusinessUnitGateError
  | ReservationNotFoundError
  | ReservationNotChangeableError
  | { kind: 'ArrivalFixedAfterCheckIn'; id: RoomReservationId }
  | {
      kind: 'InvalidDates';
      reason: 'not_calendar_dates' | 'departure_not_after_arrival' | 'too_long';
    }
  | { kind: 'ArrivalInThePast'; arrival: Date; today: Date }
  | { kind: 'DepartureInThePast'; departure: Date; today: Date }
  | {
      kind: 'StayRoomTaken';
      id: RoomId;
      number: string;
      inTheWay: readonly ReservationInTheWay[];
    }
  | { kind: 'NoRoomFree'; roomTypeId: RoomTypeId };

/** The reservation as it now is. `movedFromRoom`: the number of the room it held before, when it holds another. */
export type ReservationWithNewDates = ReservationDetails & {
  readonly movedFromRoom: string | null;
};

/**
 * Change the dates of a reservation (docs/modules/accommodation.md,
 * "Changing the dates"; ADR 0024, "Changing a stay"): a guest in the
 * house stays longer or leaves earlier, a reservation that has not
 * arrived moves to other nights. A date left out stays as it is; dates
 * that are the ones it has change and record nothing.
 *
 * Under the venue's booking lock, like everything that decides who
 * holds a room.
 *
 *   - **A guest in the house keeps their room** or is refused
 *     (`StayRoomTaken`).
 *   - **A reservation that has not arrived** keeps its room if that is
 *     free for the new nights, and otherwise takes the free room of its
 *     type with the lowest number, as when it was made.
 *   - **The price per night stays the reservation's own.**
 *
 * The bill follows by itself: it is worked out from the dates each
 * time it is read.
 *
 * A changed departure of a stay in the house is told to the register
 * of guests: every arrival it had accepted is pending again, and is
 * sent again after the commit (a report of arrival carries the
 * departure date; ADR 0027). That step never throws and never undoes
 * the change.
 *
 * Tenant context required. `err` means nothing was written.
 */
export async function changeReservationDates(
  db: Database,
  deps: AccommodationDeps,
  input: {
    businessUnitId: BusinessUnitId;
    id: RoomReservationId;
    arrival?: Date;
    departure?: Date;
  },
): Promise<Result<ReservationWithNewDates, ChangeReservationDatesError>> {
  const { businessUnitId, id } = input;
  type Outcome = Result<
    ReservationWithNewDates & { reportAgain: boolean },
    ChangeReservationDatesError
  >;

  const outcome = await withTenantTx(db, async (tx): Promise<Outcome> => {
    const ctx = getCurrentTenantContext();
    const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(gate)) return err(gate.error);

    await lockBooking(tx, businessUnitId);
    const current = await lockReservationById(tx, businessUnitId, id);
    if (current === null) return err({ kind: 'ReservationNotFound', id });
    const before = await findReservationDetails(tx, businessUnitId, id);
    if (before === null) throw new Error(`reservation ${id} disappeared mid-transaction`);

    const now = deps.clock();
    const today = localCalendarDateOf(now, gate.value.timeZone);
    const verdict = checkDateChange(
      current,
      {
        ...(input.arrival === undefined ? {} : { arrival: input.arrival }),
        ...(input.departure === undefined ? {} : { departure: input.departure }),
      },
      today,
    );
    switch (verdict.kind) {
      case 'same':
        return ok({ ...before, movedFromRoom: null, reportAgain: false });
      case 'not_changeable':
        return err({ kind: 'ReservationNotChangeable', id, status: current.status });
      case 'arrival_fixed':
        return err({ kind: 'ArrivalFixedAfterCheckIn', id });
      case 'invalid_dates':
        return err({ kind: 'InvalidDates', reason: verdict.reason });
      case 'arrival_in_the_past':
        return err({
          kind: 'ArrivalInThePast',
          arrival: input.arrival ?? current.arrival,
          today,
        });
      case 'departure_in_the_past':
        return err({
          kind: 'DepartureInThePast',
          departure: input.departure ?? current.departure,
          today,
        });
      case 'ok':
        break;
    }
    const stay = { arrival: verdict.arrival, departure: verdict.departure };

    // The room for the new nights.
    const inHouse = current.status === 'in-house';
    const free = await findFreeRooms(tx, businessUnitId, current.roomTypeId, stay, today, id);
    let room = { id: current.roomId, number: before.roomNumber };
    if (!free.some((candidate) => candidate.id === current.roomId)) {
      if (inHouse) {
        // The guest is in this room and stays in it: say who else holds it.
        const holds = await listHoldsFrom(tx, businessUnitId, stay.arrival, current.roomId);
        return err({
          kind: 'StayRoomTaken',
          id: current.roomId,
          number: before.roomNumber,
          inTheWay: holds
            .filter((hold) => hold.id !== id && blocksStay(hold, stay, today))
            .map((hold) => ({
              number: hold.number,
              arrival: hold.arrival,
              departure: hold.departure,
            })),
        });
      }
      // Not arrived yet: as when it was made, the free room of the type with the lowest number.
      const first = free[0];
      if (first === undefined) return err({ kind: 'NoRoomFree', roomTypeId: current.roomTypeId });
      room = { id: first.id, number: first.number };
    }

    await writeReservationDates(tx, id, {
      ...stay,
      roomId: room.id,
      metadata: metadataWithChangeEvent(current.metadata, {
        kind: 'dates',
        at: now.toISOString(),
        by: ctx.userId,
        from: {
          arrival: calendarDateText(current.arrival),
          departure: calendarDateText(current.departure),
          room: before.roomNumber,
        },
        to: {
          arrival: calendarDateText(stay.arrival),
          departure: calendarDateText(stay.departure),
          room: room.number,
        },
      }),
    });

    // A report of arrival carries the departure date: one that was accepted is sent again.
    const departureMoved = stay.departure.getTime() !== current.departure.getTime();
    let reportAgain = false;
    if (inHouse && departureMoved) {
      for (const guest of await listStandingGuests(tx, id)) {
        if (guest.arrivalReportedAt === null) continue;
        await reopenArrivalReport(tx, guest.id);
        reportAgain = true;
      }
    }

    const details = await findReservationDetails(tx, businessUnitId, id);
    if (details === null) throw new Error(`reservation ${id} disappeared mid-transaction`);
    return ok({
      ...details,
      movedFromRoom: room.id === current.roomId ? null : before.roomNumber,
      reportAgain,
    });
  });

  if (!isOk(outcome)) return outcome;
  const { reportAgain, ...changed } = outcome.value;
  if (reportAgain) await reportGuestsAfterCommit(db, deps, businessUnitId, id);
  return ok(changed);
}
