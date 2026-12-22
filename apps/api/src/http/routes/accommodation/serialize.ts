import {
  type BillSettings,
  type GuestBillOfStay,
  type GuestsOfStay,
  type HotelRevenueReport,
  type HotelToday,
  type HousekeepingBoard,
  type HousekeepingBoardTask,
  type MyHousekeepingTasks,
  type NightFigures,
  type NightTotals,
  type RatePlan,
  type Reservation,
  type ReservationChangeEvent,
  type ReservationDetails,
  type Room,
  type RoomBoardEntry,
  type RoomType,
  type StayGuest,
  type StayInvoice,
  type StayToRegister,
  type TermsOnRecord,
  type UnpaidStay,
  formatReservationCode,
  nightsOf,
  reportStatusOf,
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
    // Every change of its dates (with the room before and after), every
    // correction of its guest (which fields, never their values), and
    // every change of its room type, plan and price (before and after).
    changes: r.changeHistory.map(serializeChange),
    createdBy: r.createdBy,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** What a reservation was sold as, with its price per night as money on the wire. */
const serializeTerms = (terms: TermsOnRecord): Record<string, unknown> => ({
  roomType: terms.roomType,
  ratePlan: terms.ratePlan,
  room: terms.room,
  rate: {
    amount: bigintToSafeNumber(BigInt(terms.rateAmount), 'rate'),
    currency: terms.rateCurrency,
  },
});

function serializeChange(change: ReservationChangeEvent): Record<string, unknown> {
  if (change.kind !== 'terms') return change;
  return { ...change, from: serializeTerms(change.from), to: serializeTerms(change.to) };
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
 * The record that a bill of a stay was paid: which receipt of the till
 * is its invoice, with what stood on that receipt when it was issued.
 * The receipt itself is read from the till
 * (`GET .../till/receipts/:receiptId`).
 *
 * `cancellation` is null while the invoice stands. Once it is
 * cancelled it says when, by which signed-in user, why, and which
 * receipt of the till takes it back.
 */
export function serializeStayInvoice(invoice: StayInvoice): Record<string, unknown> {
  return {
    id: invoice.id,
    reservationId: invoice.reservationId,
    bill: invoice.bill,
    receiptId: invoice.receiptId,
    // As printed: number/premises/register.
    receiptNumber: invoice.receiptNumber,
    issuedAt: invoice.issuedAt.toISOString(),
    total: bigintToSafeNumber(invoice.total.amount, 'total'),
    currency: invoice.total.currency,
    paymentMethod: invoice.paymentMethod,
    cancellation:
      invoice.cancellation === null
        ? null
        : {
            at: invoice.cancellation.at.toISOString(),
            by: invoice.cancellation.by,
            reason: invoice.cancellation.reason,
            receiptId: invoice.cancellation.receiptId,
            receiptNumber: invoice.cancellation.receiptNumber,
          },
  };
}

/**
 * A stay's bill. Every amount is a whole number of minor units in the
 * bill's `currency`, **VAT included**; a removal's is negative. Each of
 * `bills` has what it comes to, how much of that is tourist tax, and
 * the rest by pair of rates: gross, and the net, VAT and consumption
 * tax it splits into.
 *
 * `paid` is what the standing invoices come to and `balance` what is
 * still to pay, for each bill and for the stay. A bill with a standing
 * invoice is settled: its balance is zero and nothing on it moves any
 * more. `invoices` are the standing ones; `cancelledInvoices` are those
 * that were cancelled, whose bills are open again or paid anew.
 *
 * It carries the reservation, so the guest's name is in it: never log
 * it. **The bill is not an invoice**: an invoice is a receipt of the
 * till, named under `invoices` once the bill is paid.
 */
export function serializeGuestBill(stay: GuestBillOfStay): Record<string, unknown> {
  const { bill } = stay;
  const amount = (m: Money, field: string) => bigintToSafeNumber(m.amount, field);
  const invoiceOf = (part: number) => stay.invoices.find((invoice) => invoice.bill === part);
  const paid = stay.invoices.reduce((sum, invoice) => sum + invoice.total.amount, 0n);
  const balance = bill.bills.reduce(
    (sum, part) => (invoiceOf(part.bill) === undefined ? sum + part.total.amount : sum),
    0n,
  );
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
      // For the tourist tax: who pays at which amount, and who pays nothing on which basis (ADR 0027).
      touristTax:
        line.touristTax === null
          ? null
          : {
              parts: line.touristTax.parts.map((part) => ({
                unitAmount: amount(part.unitAmount, 'unitAmount'),
                persons: part.persons,
                reduced: part.reduced,
              })),
              exempt: line.touristTax.exempt,
            },
      chargeId: line.chargeId,
      removesChargeId: line.removesChargeId,
      reason: line.reason,
      removed: line.removed,
    })),
    total: amount(bill.total, 'total'),
    touristTax: amount(bill.touristTax, 'touristTax'),
    paid: bigintToSafeNumber(paid, 'paid'),
    balance: bigintToSafeNumber(balance, 'balance'),
    invoices: stay.invoices.map(serializeStayInvoice),
    cancelledInvoices: stay.cancelledInvoices.map(serializeStayInvoice),
    bills: bill.bills.map((part) => {
      const invoice = invoiceOf(part.bill);
      return {
        bill: part.bill,
        total: amount(part.total, 'total'),
        paid: invoice === undefined ? 0 : amount(invoice.total, 'paid'),
        balance: invoice === undefined ? amount(part.total, 'balance') : 0,
        invoice: invoice === undefined ? null : serializeStayInvoice(invoice),
        touristTax: amount(part.touristTax, 'touristTax'),
        taxes: part.taxes.map((tax) => ({
          vatRateBp: tax.vatRateBp,
          consumptionTaxRateBp: tax.consumptionTaxRateBp,
          gross: amount(tax.gross, 'gross'),
          net: amount(tax.net, 'net'),
          vat: amount(tax.vat, 'vat'),
          consumptionTax: amount(tax.consumptionTax, 'consumptionTax'),
        })),
      };
    }),
    byDepartment: bill.byDepartment.map((row) => ({
      department: row.department,
      amount: amount(row.amount, 'amount'),
    })),
    // The departments a charge can be added under at this venue.
    chargeableDepartments: stay.chargeableDepartments,
  };
}

/**
 * A stay that has ended with something still to invoice. `reason` is
 * what the reception said when the guest left without paying or when
 * an invoice was cancelled (`cancelledInvoice` is then that invoice's
 * number), or null when one of two bills was paid and the other was
 * not, or a charge was added after the stay had ended. Carries the
 * guest's name: never log it.
 */
export function serializeUnpaidStay(stay: UnpaidStay): Record<string, unknown> {
  return {
    reservation: serializeReservation(stay.reservation),
    owed: bigintToSafeNumber(stay.owed.amount, 'owed'),
    currency: stay.owed.currency,
    // The bills still to pay: 1 is A, 2 is B.
    bills: stay.bills,
    leftAt: stay.left.at,
    leftBy: stay.left.by,
    reason: stay.left.reason,
    cancelledInvoice: stay.left.cancelledInvoice,
  };
}

export function serializeBillSettings(settings: BillSettings): Record<string, unknown> {
  return {
    businessUnitId: settings.businessUnitId,
    roomTaxClassId: settings.roomTaxClassId,
    departmentTaxClasses: settings.departmentTaxClasses,
    // The liability account the tourist tax is owed to, or null.
    touristTaxAccountId: settings.touristTaxAccountId,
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

/**
 * A housekeeping task as the board shows it: with its room, the one
 * status a screen shows for the room, who has it, and whether a guest
 * is due into the room today or was due earlier. `completedBy` and
 * `inspectedBy` are signed-in users' ids. No guest's name is in it.
 */
export function serializeHousekeepingTask(entry: HousekeepingBoardTask): Record<string, unknown> {
  const { task } = entry;
  return {
    id: task.id,
    businessUnitId: task.businessUnitId,
    roomId: task.roomId,
    roomNumber: entry.roomNumber,
    floor: entry.floor,
    roomTypeName: entry.roomTypeName,
    roomStatus: entry.roomStatus,
    kind: task.kind,
    status: task.status,
    priority: entry.priority,
    reservationId: task.reservationId,
    assigneeStaffMemberId: task.assigneeStaffMemberId,
    assigneeName: entry.assigneeName,
    startedAt: iso(task.startedAt),
    completedAt: iso(task.completedAt),
    completedBy: task.completedBy,
    issue: task.issue,
    inspectedAt: iso(task.inspectedAt),
    inspectedBy: task.inspectedBy,
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
  };
}

/** The housekeeping board: the venue's own date, its tasks oldest first, and its staff with their rooms. */
export function serializeHousekeepingBoard(board: HousekeepingBoard): Record<string, unknown> {
  return {
    today: calendar(board.today),
    tasks: board.tasks.map(serializeHousekeepingTask),
    staff: board.staff.map((person) => ({
      id: person.id,
      name: person.name,
      open: person.open,
      finished: person.finished,
    })),
  };
}

/** One staff member's own rooms ("My rooms"). `staffMember` is `null` for someone who has none here. */
export function serializeMyHousekeepingTasks(mine: MyHousekeepingTasks): Record<string, unknown> {
  return {
    today: calendar(mine.today),
    staffMember: mine.staffMember,
    tasks: mine.tasks.map(serializeHousekeepingTask),
  };
}

// ---------------------------------------------------------------------------
// The guests of a stay. All of it is personal data.
// ---------------------------------------------------------------------------

/** A guest as the reception reads them back. The document number is `null` once it has been erased. */
export function serializeStayGuest(guest: StayGuest): Record<string, unknown> {
  return {
    id: guest.id,
    givenName: guest.givenName,
    surname: guest.surname,
    sex: guest.sex,
    dateOfBirth: calendar(guest.dateOfBirth),
    countryOfBirth: guest.countryOfBirth,
    cityOfBirth: guest.cityOfBirth,
    citizenship: guest.citizenship,
    countryOfResidence: guest.countryOfResidence,
    cityOfResidence: guest.cityOfResidence,
    residenceAddress: guest.residenceAddress,
    documentType: guest.documentType,
    documentNumber: guest.documentNumber,
    documentErasedAt: iso(guest.documentErasedAt),
    taxExemption: guest.taxExemption,
  };
}

/**
 * Where a guest's two reports stand: `not-due`, `pending` or `accepted`,
 * how often they were tried, and what the last refusal said. `mode` is
 * `simulated` while only the simulator exists: **nothing reached
 * eVisitor**, and a screen must say so.
 */
function serializeGuestReports(
  guest: StayGuest,
  stay: Pick<GuestsOfStay, 'checkedIn' | 'checkedOut'>,
): Record<string, unknown> {
  const status = reportStatusOf(guest, stay);
  return {
    mode: guest.registrationMode,
    arrival: {
      status: status.arrival,
      attempts: guest.arrivalReportAttempts,
      error: status.arrival === 'pending' ? guest.arrivalReportError : null,
      reportedAt: iso(guest.arrivalReportedAt),
    },
    departure: {
      status: status.departure,
      attempts: guest.departureReportAttempts,
      error: status.departure === 'pending' ? guest.departureReportError : null,
      reportedAt: iso(guest.departureReportedAt),
    },
  };
}

export function serializeGuestsOfStay(stay: GuestsOfStay): Record<string, unknown> {
  return {
    guests: stay.guests.map((guest) => ({
      ...serializeStayGuest(guest),
      reports: serializeGuestReports(guest, stay),
    })),
    expected: stay.expected,
    missing: stay.missing,
  };
}

/** A stay whose guests are not all entered: which stay, and how many are missing. No guest is in it. */
export function serializeStayToRegister(stay: StayToRegister): Record<string, unknown> {
  const r = stay.details.reservation;
  return {
    reservationId: r.id,
    code: formatReservationCode(r.number),
    guestName: r.guestName,
    roomNumber: stay.details.roomNumber,
    status: r.status,
    arrival: calendar(r.arrival),
    departure: calendar(r.departure),
    checkedInAt: iso(r.checkedInAt),
    checkedOutAt: iso(r.checkedOutAt),
    expected: stay.expected,
    entered: stay.entered,
    missing: stay.missing,
    pendingReports: stay.pendingReports,
  };
}

/** The hotel's day for its Today screen. Room revenue is without VAT, in minor units, or `null`. */
export function serializeHotelToday(day: HotelToday): Record<string, unknown> {
  const night = (figures: NightFigures) => ({
    roomsSold: figures.roomsSold,
    available: figures.available,
    roomRevenue: figures.roomRevenue === null ? null : price(figures.roomRevenue, 'roomRevenue'),
  });
  return {
    today: calendar(day.today),
    tonight: night(day.tonight),
    lastNight: night(day.lastNight),
    arrivals: day.arrivals,
    departures: day.departures,
    inHouse: day.inHouse,
    roomsByStatus: day.roomsByStatus,
    housekeeping: day.housekeeping,
  };
}

/**
 * The hotel's revenue for its Revenue screen. Money is without VAT, in
 * minor units, or `null`. Every rate plan that is active or had nights
 * in the period is listed, with its figures.
 */
export function serializeHotelRevenue(report: HotelRevenueReport): Record<string, unknown> {
  const money = (m: Money | null, field: string) => (m === null ? null : price(m, field));
  const totals = (t: NightTotals) => ({
    roomsSold: t.roomsSold,
    available: t.available,
    roomRevenue: money(t.roomRevenue, 'roomRevenue'),
  });
  const figuresOf = new Map(report.ratePlans.map((plan) => [plan.ratePlanId, plan]));
  return {
    period: {
      from: calendar(report.period.from),
      to: calendar(report.period.to),
      previousFrom: calendar(report.period.previousFrom),
      previousTo: calendar(report.period.previousTo),
    },
    current: totals(report.current),
    previous: totals(report.previous),
    nights: report.nights.map((night) => ({ date: calendar(night.date), ...totals(night) })),
    pace: report.pace.map((week) => ({
      weekStart: calendar(week.weekStart),
      onBooks: week.onBooks,
      capacity: week.capacity,
      pickup: week.pickup,
      roomRevenue: money(week.roomRevenue, 'roomRevenue'),
    })),
    channels: report.channels.map((channel) => ({
      ...channel,
      roomRevenue: money(channel.roomRevenue, 'roomRevenue'),
    })),
    ratePlans: report.plans
      .filter((plan) => plan.isActive || figuresOf.has(plan.id))
      .map((plan) => {
        const figures = figuresOf.get(plan.id);
        return {
          id: plan.id,
          name: plan.name,
          includes: plan.includes,
          adjustmentBp: plan.adjustmentBp,
          isActive: plan.isActive,
          roomNights: figures?.roomNights ?? 0,
          roomRevenue: money(figures?.roomRevenue ?? null, 'roomRevenue'),
        };
      }),
  };
}
