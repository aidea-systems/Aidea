import type { BusinessUnitId, StayGuestId } from '@bi/core';
import { isCountryCode } from './countries.js';
import type { GuestParticulars } from './stay-guest.js';

/**
 * Reporting a stay's guests to eVisitor (ADR 0027, decision 6;
 * docs/modules/accommodation.md, "Reporting guests").
 *
 * A port, as fiscalization is (ADR 0022, decision 6): the module calls
 * it after the commit of whatever made a report due, with no
 * transaction open, and records what came back. The only implementation
 * is a simulator. **A guest it reports was reported to nobody**, and
 * every screen that shows a report says so.
 */

/**
 * Which implementation answers. Paired with the DB CHECK
 * `stay_guests_registration_mode_check` (migration 0007).
 */
export const GUEST_REGISTRATION_MODES = ['simulated'] as const;
export type GuestRegistrationMode = (typeof GUEST_REGISTRATION_MODES)[number];

/**
 * A guest's arrival, as eVisitor's `CheckInTourist` asks for it. The
 * report's id is the guest's own: the interface lets the caller choose
 * it, and uses it again to change the report and to report the
 * departure. Sending it again with the same id changes it.
 *
 * Personal data: an implementation must not log it.
 */
export type ArrivalReport = {
  readonly reportId: StayGuestId;
  readonly businessUnitId: BusinessUnitId;
  readonly guest: GuestParticulars & { readonly documentNumber: string };
  /** The moment of the stay's check-in. */
  readonly arrivedAt: Date;
  /** The stay's departure date, a calendar date. */
  readonly expectedDeparture: Date;
};

/** A guest's departure, as `CheckOutTourist` asks for it: the id of the arrival, and when. */
export type DepartureReport = {
  readonly reportId: StayGuestId;
  readonly businessUnitId: BusinessUnitId;
  /** The moment of the stay's check-out. */
  readonly departedAt: Date;
};

/**
 * What came back. `rejected`: the service read the report and refused
 * it; sending it unchanged will be refused again. `unavailable`: it was
 * not read (no connection, a timeout, the service down); it may go
 * through later. The reason is the service's own words, shown to the
 * reception, and never a guest's particulars.
 */
export type GuestReportOutcome =
  | { readonly kind: 'accepted' }
  | { readonly kind: 'rejected'; readonly reason: string }
  | { readonly kind: 'unavailable'; readonly reason: string };

export type GuestRegistrationPort = {
  readonly mode: GuestRegistrationMode;
  reportArrival(report: ArrivalReport): Promise<GuestReportOutcome>;
  reportDeparture(report: DepartureReport): Promise<GuestReportOutcome>;
};

/** Where a guest's two reports stand, worked out from the guest and the stay. */
export type ReportStatus = 'not-due' | 'pending' | 'accepted';

/** What `reportStatusOf` needs of a guest. */
export type ReportedGuest = {
  readonly arrivalReportedAt: Date | null;
  readonly departureReportedAt: Date | null;
};

/**
 * Whether a guest's arrival and departure are due, pending or done.
 *
 *   - The arrival is due once the stay has been checked in.
 *   - The departure is due once the stay has been checked out **and the
 *     arrival was accepted**: there is nothing to depart from before.
 */
export function reportStatusOf(
  guest: ReportedGuest,
  stay: { readonly checkedIn: boolean; readonly checkedOut: boolean },
): { readonly arrival: ReportStatus; readonly departure: ReportStatus } {
  const arrival: ReportStatus =
    guest.arrivalReportedAt !== null ? 'accepted' : stay.checkedIn ? 'pending' : 'not-due';
  const departure: ReportStatus =
    guest.departureReportedAt !== null
      ? 'accepted'
      : stay.checkedOut && arrival === 'accepted'
        ? 'pending'
        : 'not-due';
  return { arrival, departure };
}

/** The longest reason kept; a longer one is cut. Paired with the CHECKs of migration 0007. */
export const REPORT_ERROR_MAX_LENGTH = 500;

const docKey = (report: ArrivalReport): string =>
  [
    report.businessUnitId,
    report.guest.documentType,
    report.guest.documentNumber,
    report.guest.countryOfResidence,
  ].join('|');

/**
 * The simulator: it answers as eVisitor is documented to answer to the
 * cases it can know of, and reports to nobody (ADR 0027, decision 6).
 *
 * It refuses:
 *   - an arrival in the future, and a country that is not a country;
 *   - the same document reported at the venue under another id while
 *     that guest has not departed ("Turist je već prijavljen u navedenom
 *     objektu", its interface page);
 *   - a departure before the arrival, or in the future ("Datum odjave
 *     turista ne smije biti veći od današnjeg datuma").
 *
 * It does not know eVisitor's own code lists (towns, document types,
 * kinds of service), nor ask for the border crossing of a resident
 * outside the EU. What it remembers is kept in this process and lost
 * when it stops: a departure of a guest it has never heard of is
 * accepted, because the module sends one only for an arrival that was.
 */
export function createSimulatedGuestRegistration(deps: {
  clock: () => Date;
}): GuestRegistrationPort {
  const arrivals = new Map<StayGuestId, { key: string; arrivedAt: Date; departed: boolean }>();
  return {
    mode: 'simulated',
    async reportArrival(report) {
      if (report.arrivedAt.getTime() > deps.clock().getTime()) {
        return { kind: 'rejected', reason: 'The arrival is after the present moment.' };
      }
      const { guest } = report;
      for (const country of [guest.countryOfBirth, guest.citizenship, guest.countryOfResidence]) {
        if (!isCountryCode(country)) {
          return { kind: 'rejected', reason: 'A country is not one the register knows.' };
        }
      }
      const key = docKey(report);
      for (const [id, other] of arrivals) {
        if (id !== report.reportId && other.key === key && !other.departed) {
          return {
            kind: 'rejected',
            reason:
              'A guest with this document is already reported at this property and has not left.',
          };
        }
      }
      arrivals.set(report.reportId, { key, arrivedAt: report.arrivedAt, departed: false });
      return { kind: 'accepted' };
    },
    async reportDeparture(report) {
      if (report.departedAt.getTime() > deps.clock().getTime()) {
        return { kind: 'rejected', reason: 'The departure is after the present moment.' };
      }
      const arrival = arrivals.get(report.reportId);
      if (arrival !== undefined) {
        if (report.departedAt.getTime() < arrival.arrivedAt.getTime()) {
          return { kind: 'rejected', reason: 'The departure is before the arrival.' };
        }
        arrivals.set(report.reportId, { ...arrival, departed: true });
      }
      return { kind: 'accepted' };
    },
  };
}
