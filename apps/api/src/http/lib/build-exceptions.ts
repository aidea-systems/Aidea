import type { AccommodationFindings } from '@bi/accommodation';
import type { BusinessUnitId, Money, RoomId, TillShiftId } from '@bi/core';
import type { FindingRegister, TillFindings } from '@bi/till';

/**
 * The group's exceptions: what in the records of each venue needs
 * someone's attention now (docs/architecture.md, "Exceptions"). Built
 * from the findings the modules give; the route does the reading.
 *
 * Pure: no database, no clock.
 */

export type ExceptionSeverity = 'critical' | 'warning' | 'info';

/** One finding. `at` is when it began; `id` is stable while the finding stands. */
export type GroupException = {
  readonly id: string;
  readonly businessUnitId: BusinessUnitId;
  readonly severity: ExceptionSeverity;
  readonly at: Date;
} & (
  | { readonly kind: 'receipts-not-fiscalized'; readonly receipts: number }
  | {
      readonly kind: 'guests-not-registered';
      readonly stays: number;
      readonly refusedReports: number;
    }
  | { readonly kind: 'stays-left-unpaid'; readonly stays: number }
  | {
      readonly kind: 'shift-left-open';
      readonly shiftId: TillShiftId;
      readonly register: FindingRegister;
      readonly businessDate: Date;
    }
  | { readonly kind: 'arrivals-overdue'; readonly reservations: number }
  | {
      readonly kind: 'cash-difference';
      readonly shiftId: TillShiftId;
      readonly register: FindingRegister;
      readonly difference: Money;
    }
  | {
      readonly kind: 'room-out-of-order';
      readonly roomId: RoomId;
      readonly roomNumber: string;
      readonly reason: string;
    }
);

/** What one venue's switched-on modules found. A module that is off gives `null`. */
export type VenueFindings = {
  readonly businessUnitId: BusinessUnitId;
  readonly till: TillFindings | null;
  readonly accommodation: AccommodationFindings | null;
};

const RANK: Record<ExceptionSeverity, number> = { critical: 0, warning: 1, info: 2 };

/** Every venue's findings as one list: most severe first, then the oldest. */
export function buildExceptions(venues: readonly VenueFindings[]): GroupException[] {
  const all: GroupException[] = [];
  for (const { businessUnitId, till, accommodation } of venues) {
    const of = (key: string) => `${key}:${businessUnitId}`;
    if (till?.unfiscalized) {
      all.push({
        id: of('receipts-not-fiscalized'),
        kind: 'receipts-not-fiscalized',
        severity: 'critical',
        businessUnitId,
        at: till.unfiscalized.oldestIssuedAt,
        receipts: till.unfiscalized.count,
      });
    }
    for (const shift of till?.shiftsLeftOpen ?? []) {
      all.push({
        id: `shift-left-open:${shift.shiftId}`,
        kind: 'shift-left-open',
        severity: 'warning',
        businessUnitId,
        at: shift.openedAt,
        shiftId: shift.shiftId,
        register: shift.register,
        businessDate: shift.businessDate,
      });
    }
    for (const shift of till?.cashDifferences ?? []) {
      all.push({
        id: `cash-difference:${shift.shiftId}`,
        kind: 'cash-difference',
        severity: 'info',
        businessUnitId,
        at: shift.closedAt,
        shiftId: shift.shiftId,
        register: shift.register,
        difference: shift.difference,
      });
    }
    if (accommodation?.guestsNotRegistered) {
      all.push({
        id: of('guests-not-registered'),
        kind: 'guests-not-registered',
        severity: 'critical',
        businessUnitId,
        at: accommodation.guestsNotRegistered.since,
        stays: accommodation.guestsNotRegistered.stays,
        refusedReports: accommodation.guestsNotRegistered.refusedReports,
      });
    }
    if (accommodation?.staysLeftUnpaid) {
      all.push({
        id: of('stays-left-unpaid'),
        kind: 'stays-left-unpaid',
        severity: 'warning',
        businessUnitId,
        at: accommodation.staysLeftUnpaid.since,
        stays: accommodation.staysLeftUnpaid.stays,
      });
    }
    if (accommodation?.arrivalsOverdue) {
      all.push({
        id: of('arrivals-overdue'),
        kind: 'arrivals-overdue',
        severity: 'warning',
        businessUnitId,
        at: accommodation.arrivalsOverdue.earliestArrival,
        reservations: accommodation.arrivalsOverdue.reservations,
      });
    }
    for (const room of accommodation?.roomsOutOfOrder ?? []) {
      all.push({
        id: `room-out-of-order:${room.roomId}`,
        kind: 'room-out-of-order',
        severity: 'info',
        businessUnitId,
        at: room.since,
        roomId: room.roomId,
        roomNumber: room.number,
        reason: room.reason,
      });
    }
  }
  return all.sort(
    (a, b) =>
      RANK[a.severity] - RANK[b.severity] ||
      a.at.getTime() - b.at.getTime() ||
      a.id.localeCompare(b.id),
  );
}
