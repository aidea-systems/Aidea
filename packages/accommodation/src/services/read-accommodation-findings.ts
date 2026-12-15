import { type BusinessUnitId, type RoomId, localCalendarDateOf } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { listOverdueArrivals } from '../infrastructure/repositories/reservation-repository.js';
import { listRoomsOfUnit } from '../infrastructure/repositories/room-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import { readUnpaidStays } from './guest-bill.js';
import { readStaysToRegister } from './stay-guests.js';

/** How long after check-in a stay's guests should be entered and reported before it is a finding. */
export const REGISTER_WITHIN_MS = 24 * 60 * 60 * 1000;

/**
 * What of a hotel needs attention (docs/modules/accommodation.md,
 * "Findings"). Each part is `null`, or empty, when there is nothing.
 * **No guest's name is in it.**
 */
export type AccommodationFindings = {
  /** Stays checked in more than a day ago whose guests are not all entered and reported, or with a refused report. */
  readonly guestsNotRegistered: {
    readonly stays: number;
    readonly refusedReports: number;
    /** The earliest check-in among them. */
    readonly since: Date;
  } | null;
  /** Stays that ended with something still to invoice. */
  readonly staysLeftUnpaid: { readonly stays: number; readonly since: Date } | null;
  /** Reservations expected on an earlier day: neither checked in nor marked a no-show. */
  readonly arrivalsOverdue: {
    readonly reservations: number;
    readonly earliestArrival: Date;
  } | null;
  readonly roomsOutOfOrder: readonly {
    readonly roomId: RoomId;
    readonly number: string;
    readonly since: Date;
    readonly reason: string;
  }[];
};

/**
 * What of a hotel needs attention, for the group's exceptions
 * (docs/architecture.md, "Exceptions"). Stores nothing. `null` when the
 * unit is not in the caller's tenant. Tenant context required.
 */
export async function readAccommodationFindings(
  tx: TenantTx,
  deps: AccommodationDeps,
  businessUnitId: BusinessUnitId,
): Promise<AccommodationFindings | null> {
  const unit = await deps.businessUnits.findBusinessUnit(tx, businessUnitId);
  if (unit === null) return null;
  const now = deps.clock();
  const today = localCalendarDateOf(now, unit.timeZone);

  const toRegister = ((await readStaysToRegister(tx, deps, businessUnitId)) ?? []).filter(
    (stay) => {
      const checkedInAt = stay.details.reservation.checkedInAt;
      const late =
        checkedInAt !== null && now.getTime() - checkedInAt.getTime() > REGISTER_WITHIN_MS;
      return late || stay.refusedReports > 0;
    },
  );
  const checkIns = toRegister.flatMap((stay) =>
    stay.details.reservation.checkedInAt === null ? [] : [stay.details.reservation.checkedInAt],
  );
  const unpaid = await readUnpaidStays(tx, deps, businessUnitId);
  const overdue = await listOverdueArrivals(tx, businessUnitId, today);
  const rooms = await listRoomsOfUnit(tx, businessUnitId);

  const earliest = (moments: readonly Date[]): Date | null =>
    moments.reduce<Date | null>((first, m) => (first === null || m < first ? m : first), null);
  const firstCheckIn = earliest(checkIns);
  const firstLeft = earliest(unpaid.map((stay) => new Date(stay.left.at)));
  const firstArrival = overdue[0];

  return {
    guestsNotRegistered:
      toRegister.length > 0 && firstCheckIn !== null
        ? {
            stays: toRegister.length,
            refusedReports: toRegister.reduce((sum, stay) => sum + stay.refusedReports, 0),
            since: firstCheckIn,
          }
        : null,
    staysLeftUnpaid:
      unpaid.length > 0 && firstLeft !== null ? { stays: unpaid.length, since: firstLeft } : null,
    arrivalsOverdue:
      firstArrival === undefined
        ? null
        : { reservations: overdue.length, earliestArrival: firstArrival },
    roomsOutOfOrder: rooms.flatMap((room) =>
      room.isActive && room.outOfOrder !== null
        ? [
            {
              roomId: room.id,
              number: room.number,
              since: room.outOfOrder.since,
              reason: room.outOfOrder.reason,
            },
          ]
        : [],
    ),
  };
}
