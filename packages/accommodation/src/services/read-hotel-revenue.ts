import { type BusinessUnitId, localCalendarDateOf } from '@bi/core';
import type { TenantTx } from '@bi/db';
import {
  type HotelRevenue,
  PACE_WEEKS,
  type RevenuePeriod,
  buildHotelRevenue,
} from '../domain/hotel-revenue.js';
import type { RatePlan } from '../domain/rate-plan.js';
import { findBillSettings } from '../infrastructure/repositories/bill-repository.js';
import {
  type RatePlanCursor,
  listRatePlans,
} from '../infrastructure/repositories/rate-plan-repository.js';
import { listReservationsForRevenue } from '../infrastructure/repositories/reservation-repository.js';
import { listRoomsOfUnit } from '../infrastructure/repositories/room-repository.js';
import { MAX_LIST_LIMIT } from '../infrastructure/repositories/room-type-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';

const DAY_MS = 86_400_000;

/** The revenue figures, with the rate plans they name (active or not). */
export type HotelRevenueReport = HotelRevenue & { readonly plans: readonly RatePlan[] };

/**
 * The hotel's revenue for the last `nights` completed nights, the
 * period before, and the weeks ahead (docs/modules/accommodation.md,
 * "The hotel's revenue"). Stores nothing. `null` when the unit is not in
 * the caller's tenant. Tenant context required.
 */
export async function readHotelRevenue(
  tx: TenantTx,
  deps: Pick<AccommodationDeps, 'clock' | 'businessUnits' | 'taxClasses'>,
  businessUnitId: BusinessUnitId,
  nights: RevenuePeriod,
): Promise<HotelRevenueReport | null> {
  const unit = await deps.businessUnits.findBusinessUnit(tx, businessUnitId);
  if (unit === null) return null;
  const dateOf = (moment: Date) => localCalendarDateOf(moment, unit.timeZone);
  const today = dateOf(deps.clock());

  // From the first night of the period before to the last night of the pace.
  const from = new Date(today.getTime() - 2 * nights * DAY_MS);
  const to = new Date(today.getTime() + (PACE_WEEKS + 1) * 7 * DAY_MS);
  const reservations = await listReservationsForRevenue(tx, businessUnitId, from, to);
  const rooms = await listRoomsOfUnit(tx, businessUnitId);

  const settings = await findBillSettings(tx, businessUnitId);
  const roomClass =
    settings === null ? null : await deps.taxClasses.findTaxClass(tx, settings.roomTaxClassId);

  const revenue = buildHotelRevenue({
    today,
    nights,
    roomsDeactivatedOn: rooms.map((room) =>
      room.deactivatedAt === null ? null : dateOf(room.deactivatedAt),
    ),
    roomRates:
      roomClass === null
        ? null
        : { vatRateBp: roomClass.vatRateBp, consumptionTaxRateBp: roomClass.consumptionTaxRateBp },
    stays: reservations.map((reservation) => {
      // When it was made: the first entry of its history, else when the row was written.
      const first = reservation.statusHistory[0];
      return {
        status: reservation.status,
        arrival: reservation.arrival,
        departure: reservation.departure,
        checkedOutOn: reservation.checkedOutAt === null ? null : dateOf(reservation.checkedOutAt),
        rate: reservation.rate,
        channel: reservation.channel,
        ratePlanId: reservation.ratePlanId,
        bookedOn: dateOf(first === undefined ? reservation.createdAt : new Date(first.at)),
      };
    }),
  });

  const plans: RatePlan[] = [];
  let cursor: RatePlanCursor | null = null;
  do {
    const page = await listRatePlans(
      tx,
      businessUnitId,
      { includeInactive: true },
      cursor,
      MAX_LIST_LIMIT,
    );
    plans.push(...page.ratePlans);
    cursor = page.nextCursor;
  } while (cursor !== null);

  return { ...revenue, plans };
}
