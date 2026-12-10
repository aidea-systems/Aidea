import {
  type BillSettings,
  type GuestBillOfStay,
  type RatePlan,
  type Reservation,
  type ReservationDetails,
  type Room,
  type RoomBoardEntry,
  type RoomType,
  formatReservationCode,
  nightsOf,
} from '@bi/accommodation';
import type { Money } from '@bi/core';
import { bigintToSafeNumber } from '../../serialize/bigint.js';

/**
 * How accommodation's entities go on the wire. In a file of its own
 * because both route files use them and neither may import the other.
 *
 * A price is `{ amount, currency }` in whole minor units, VAT included.
 * A calendar date is `YYYY-MM-DD`.
 */

const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());
const calendar = (date: Date): string => date.toISOString().slice(0, 10);
const price = (m: Money, field: string) => ({
  amount: bigintToSafeNumber(m.amount, field),
  currency: m.currency,
});

export function serializeRoomType(type: RoomType): Record<string, unknown> {
  return {
    id: type.id,
    tenantId: type.tenantId,
    businessUnitId: type.businessUnitId,
    name: type.name,
    capacity: type.capacity,
    rate: price(type.rate, 'rate'),
    sortOrder: type.sortOrder,
    metadata: type.metadata,
    isActive: type.isActive,
    deactivatedAt: iso(type.deactivatedAt),
    createdAt: type.createdAt.toISOString(),
    updatedAt: type.updatedAt.toISOString(),
  };
}

function serializeOutOfOrder(room: Room): Record<string, unknown> | null {
  if (room.outOfOrder === null) return null;
  const { since, reason, by } = room.outOfOrder;
  return { since: since.toISOString(), reason, by };
}

export function serializeRoom(room: Room): Record<string, unknown> {
  return {
    id: room.id,
    tenantId: room.tenantId,
    businessUnitId: room.businessUnitId,
    roomTypeId: room.roomTypeId,
    number: room.number,
    floor: room.floor,
    // How clean it is, and why it cannot be let if it cannot. Whether a
    // guest is in it is not here: see `status` on the room board.
    housekeepingStatus: room.housekeepingStatus,
    outOfOrder: serializeOutOfOrder(room),
    metadata: room.metadata,
    isActive: room.isActive,
    deactivatedAt: iso(room.deactivatedAt),
    createdAt: room.createdAt.toISOString(),
    updatedAt: room.updatedAt.toISOString(),
  };
}

export function serializeRatePlan(plan: RatePlan): Record<string, unknown> {
  return {
    id: plan.id,
    tenantId: plan.tenantId,
    businessUnitId: plan.businessUnitId,
    name: plan.name,
    includes: plan.includes,
    // Signed basis points of the room type's price.
    adjustmentBp: plan.adjustmentBp,
    sortOrder: plan.sortOrder,
    metadata: plan.metadata,
    isActive: plan.isActive,
    deactivatedAt: iso(plan.deactivatedAt),
    createdAt: plan.createdAt.toISOString(),
    updatedAt: plan.updatedAt.toISOString(),
  };
}

/**
 * A reservation with its room, type and rate plan by name. The guest's
 * name and contact are in it: this is what the reception reads. Never
 * log it.
 */
export function serializeReservation(details: ReservationDetails): Record<string, unknown> {
  const r = details.reservation;
  return {
    id: r.id,
    businessUnitId: r.businessUnitId,
    // As people say it: R-00042.
    code: formatReservationCode(r.number),
    number: r.number,
    guestName: r.guestName,
    guestEmail: r.guestEmail,
    guestPhone: r.guestPhone,
    adults: r.adults,
    children: r.children,
    roomTypeId: r.roomTypeId,
    roomTypeName: details.roomTypeName,
    // The room it holds; for a cancelled reservation or a no-show, the
    // room it held.
    roomId: r.roomId,
    roomNumber: details.roomNumber,
    arrival: calendar(r.arrival),
    departure: calendar(r.departure),
    nights: nightsOf(r.arrival, r.departure),
    ratePlanId: r.ratePlanId,
    ratePlanName: details.ratePlanName,
    // Per night, for the room, VAT included, as fixed when it was made.
    rate: price(r.rate, 'rate'),
    channel: r.channel,
    requests: r.requests,
    status: r.status,
    checkedInAt: iso(r.checkedInAt),
    checkedOutAt: iso(r.checkedOutAt),
    history: r.statusHistory,
    createdBy: r.createdBy,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** The little of a reservation that the room board shows beside a room. */
export function serializeHold(reservation: Reservation | null): Record<string, unknown> | null {
  if (reservation === null) return null;
  return {
    reservationId: reservation.id,
    code: formatReservationCode(reservation.number),
    guestName: reservation.guestName,
    arrival: calendar(reservation.arrival),
    departure: calendar(reservation.departure),
    status: reservation.status,
  };
}

/**
 * A room as the reception sees it. `status` is the one status a screen
 * shows (occupied, inspected, clean, dirty, out-of-order), worked out
 * from the room and the guest in it; `guest` is the reservation whose
 * guest is in the room, `next` the next one due into it.
 */
export function serializeBoardEntry(entry: RoomBoardEntry): Record<string, unknown> {
  return {
    id: entry.room.id,
    number: entry.room.number,
    floor: entry.room.floor,
    roomTypeId: entry.room.roomTypeId,
    roomTypeName: entry.roomTypeName,
    isActive: entry.room.isActive,
    status: entry.status,
    housekeepingStatus: entry.room.housekeepingStatus,
    outOfOrder: serializeOutOfOrder(entry.room),
    guest: serializeHold(entry.guest),
    next: serializeHold(entry.next),
  };
}

/**
 * A stay's bill. Every amount is a whole number of minor units in the
 * bill's `currency`, **VAT included**; a removal's is negative. Each of
 * `bills` has what it comes to, how much of that is tourist tax, and
 * the rest by pair of rates: gross, and the net, VAT and consumption
 * tax it splits into.
 *
 * It carries the reservation, so the guest's name is in it: never log
 * it. **It is not an invoice**: nothing here has a number or was sent
 * to anyone.
 */
export function serializeGuestBill(stay: GuestBillOfStay): Record<string, unknown> {
  const { bill } = stay;
  const amount = (m: Money, field: string) => bigintToSafeNumber(m.amount, field);
  return {
    reservation: serializeReservation(stay.reservation),
    // The venue's own calendar date the bill was worked out for.
    today: calendar(stay.today),
    currency: bill.currency,
    nights: bill.nights,
    lines: bill.lines.map((line) => ({
      // How the line is named when it is moved to the other bill.
      key: line.key,
      kind: line.kind,
      date: calendar(line.date),
      department: line.department,
      description: line.description,
      amount: amount(line.amount, 'amount'),
      bill: line.bill,
      adults: line.adults,
      chargeId: line.chargeId,
      removesChargeId: line.removesChargeId,
      reason: line.reason,
      removed: line.removed,
    })),
    total: amount(bill.total, 'total'),
    touristTax: amount(bill.touristTax, 'touristTax'),
    bills: bill.bills.map((part) => ({
      bill: part.bill,
      total: amount(part.total, 'total'),
      touristTax: amount(part.touristTax, 'touristTax'),
      taxes: part.taxes.map((tax) => ({
        vatRateBp: tax.vatRateBp,
        consumptionTaxRateBp: tax.consumptionTaxRateBp,
        gross: amount(tax.gross, 'gross'),
        net: amount(tax.net, 'net'),
        vat: amount(tax.vat, 'vat'),
        consumptionTax: amount(tax.consumptionTax, 'consumptionTax'),
      })),
    })),
    byDepartment: bill.byDepartment.map((row) => ({
      department: row.department,
      amount: amount(row.amount, 'amount'),
    })),
    // The departments a charge can be added under at this venue.
    chargeableDepartments: stay.chargeableDepartments,
  };
}

export function serializeBillSettings(settings: BillSettings): Record<string, unknown> {
  return {
    businessUnitId: settings.businessUnitId,
    roomTaxClassId: settings.roomTaxClassId,
    departmentTaxClasses: settings.departmentTaxClasses,
    // Per person per night: `summer` for nights from 1 April to 30 September.
    touristTax: {
      summer: bigintToSafeNumber(settings.touristTaxSummer.amount, 'touristTax.summer'),
      winter: bigintToSafeNumber(settings.touristTaxWinter.amount, 'touristTax.winter'),
      currency: settings.touristTaxSummer.currency,
    },
    metadata: settings.metadata,
    createdAt: settings.createdAt.toISOString(),
    updatedAt: settings.updatedAt.toISOString(),
  };
}
