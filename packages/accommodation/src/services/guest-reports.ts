import type { BusinessUnitId, RoomReservationId } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import {
  type ArrivalReport,
  type DepartureReport,
  type GuestReportOutcome,
  REPORT_ERROR_MAX_LENGTH,
  reportStatusOf,
} from '../domain/guest-registration.js';
import { findReservationDetails } from '../infrastructure/repositories/reservation-repository.js';
import {
  listStandingGuests,
  recordArrivalReport,
  recordDepartureReport,
} from '../infrastructure/repositories/stay-guest-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';

/**
 * What a run of the reporting step did: how many reports were accepted
 * now, and how many are still pending after it.
 */
export type GuestReportRun = { readonly accepted: number; readonly pending: number };

const NOTHING: GuestReportRun = { accepted: 0, pending: 0 };

/** A reason as it is kept: never empty, never longer than the column takes. */
const reasonOf = (outcome: Exclude<GuestReportOutcome, { kind: 'accepted' }>): string =>
  (outcome.reason.trim() === '' ? outcome.kind : outcome.reason.trim()).slice(
    0,
    REPORT_ERROR_MAX_LENGTH,
  );

/**
 * Report what is due for the guests of one stay (docs/modules/
 * accommodation.md, "Reporting guests"; ADR 0027, decision 6).
 *
 * **After the commit, never inside it**, in three steps: read what is
 * due in a short transaction, call the port with no transaction open,
 * record each outcome in a transaction of its own. A check-in, a
 * check-out or a payment that has committed stays committed whatever
 * happens here.
 *
 * **It never throws.** A port that throws counts as `unavailable`; a
 * failure of the database while reading or recording leaves the reports
 * pending, to be sent again from the screen. So a caller can await it
 * and go on.
 *
 * Two runs for one stay at once may send one report twice. That is
 * harmless: an arrival sent again with the same id changes it, and the
 * second answer to an accepted report is not recorded.
 */
export async function reportGuestsAfterCommit(
  db: Database,
  deps: Pick<AccommodationDeps, 'guestRegistration'>,
  businessUnitId: BusinessUnitId,
  reservationId: RoomReservationId,
): Promise<GuestReportRun> {
  try {
    return await reportDue(db, deps, businessUnitId, reservationId);
  } catch {
    // Pending stays pending. Nothing about a guest is logged.
    return NOTHING;
  }
}

async function reportDue(
  db: Database,
  deps: Pick<AccommodationDeps, 'guestRegistration'>,
  businessUnitId: BusinessUnitId,
  reservationId: RoomReservationId,
): Promise<GuestReportRun> {
  const port = deps.guestRegistration;
  const due = await withTenantTx(db, async (tx) => {
    const details = await findReservationDetails(tx, businessUnitId, reservationId);
    if (details === null) return null;
    const { reservation } = details;
    const stay = {
      checkedIn: reservation.checkedInAt !== null,
      checkedOut: reservation.checkedOutAt !== null,
    };
    const arrivals: ArrivalReport[] = [];
    const departures: DepartureReport[] = [];
    for (const guest of await listStandingGuests(tx, reservationId)) {
      const status = reportStatusOf(guest, stay);
      if (status.arrival === 'pending' && reservation.checkedInAt !== null) {
        // Entered before the number was erased: an arrival that was never accepted still has it.
        if (guest.documentNumber === null) continue;
        arrivals.push({
          reportId: guest.id,
          businessUnitId,
          guest: { ...guest, documentNumber: guest.documentNumber },
          arrivedAt: reservation.checkedInAt,
          expectedDeparture: reservation.departure,
        });
      }
      if (status.departure === 'pending' && reservation.checkedOutAt !== null) {
        departures.push({
          reportId: guest.id,
          businessUnitId,
          departedAt: reservation.checkedOutAt,
        });
      }
    }
    return { arrivals, departures };
  });
  if (due === null) return NOTHING;

  const ask = async (send: () => Promise<GuestReportOutcome>): Promise<GuestReportOutcome> => {
    try {
      return await send();
    } catch {
      return { kind: 'unavailable', reason: 'The register could not be reached.' };
    }
  };

  let accepted = 0;
  let pending = 0;
  // Arrivals first: a departure is sent only for an arrival that was accepted, which a later run sees.
  for (const report of due.arrivals) {
    const outcome = await ask(() => port.reportArrival(report));
    const error = outcome.kind === 'accepted' ? null : reasonOf(outcome);
    await withTenantTx(db, (tx) =>
      recordArrivalReport(tx, report.reportId, { mode: port.mode, error }),
    );
    if (error === null) accepted += 1;
    else pending += 1;
  }
  for (const report of due.departures) {
    const outcome = await ask(() => port.reportDeparture(report));
    const error = outcome.kind === 'accepted' ? null : reasonOf(outcome);
    await withTenantTx(db, (tx) =>
      recordDepartureReport(tx, report.reportId, { mode: port.mode, error }),
    );
    if (error === null) accepted += 1;
    else pending += 1;
  }
  return { accepted, pending };
}

/**
 * Send what is pending for a stay again, asked for from the screen. The
 * same step as after a commit, and as safe to repeat. Then, if arrivals
 * were accepted on a stay that has already ended, once more: their
 * departures have just become due.
 */
export async function retryGuestReports(
  db: Database,
  deps: Pick<AccommodationDeps, 'guestRegistration'>,
  input: { businessUnitId: BusinessUnitId; reservationId: RoomReservationId },
): Promise<GuestReportRun> {
  const first = await reportGuestsAfterCommit(db, deps, input.businessUnitId, input.reservationId);
  if (first.accepted === 0) return first;
  const second = await reportGuestsAfterCommit(db, deps, input.businessUnitId, input.reservationId);
  return { accepted: first.accepted + second.accepted, pending: second.pending };
}
