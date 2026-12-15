import { type BusinessUnitId, localCalendarDateOf } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type RoomNights, countRoomNights } from '../domain/room-nights.js';
import { listStaysTouching } from '../infrastructure/repositories/reservation-repository.js';
import {
  listRoomsOfUnit,
  listUnitsWithRooms,
} from '../infrastructure/repositories/room-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';

/**
 * The room nights of every venue of the tenant that has rooms, over a
 * range of nights (docs/modules/accommodation.md, "Room nights"): how
 * many were stayed and how many there were to sell. What the owner's
 * overview shows as a hotel's utilization. Stores nothing.
 *
 * `from` and `to` are calendar dates at UTC midnight, both included.
 * Each venue's dates are its own: the night of a check-out and today
 * are read in its time zone. Tenant context required (RLS).
 */
export async function readRoomNights(
  tx: TenantTx,
  deps: Pick<AccommodationDeps, 'clock' | 'businessUnits'>,
  range: { from: Date; to: Date },
): Promise<Map<BusinessUnitId, RoomNights>> {
  const now = deps.clock();
  const counted = new Map<BusinessUnitId, RoomNights>();
  for (const unitId of await listUnitsWithRooms(tx)) {
    const unit = await deps.businessUnits.findBusinessUnit(tx, unitId);
    if (unit === null) continue;
    const dateOf = (moment: Date) => localCalendarDateOf(moment, unit.timeZone);
    const rooms = await listRoomsOfUnit(tx, unitId);
    const stays = await listStaysTouching(tx, unitId, range.from, range.to);
    counted.set(
      unitId,
      countRoomNights({
        ...range,
        today: dateOf(now),
        roomsDeactivatedOn: rooms.map((room) =>
          room.deactivatedAt === null ? null : dateOf(room.deactivatedAt),
        ),
        stays: stays.map((row) => ({
          reservation: row,
          checkedOutOn: row.checkedOutAt === null ? null : dateOf(row.checkedOutAt),
        })),
      }),
    );
  }
  return counted;
}
