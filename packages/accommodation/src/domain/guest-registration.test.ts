import {
  type BusinessUnitId,
  type StayGuestId,
  unsafeBusinessUnitId,
  unsafeStayGuestId,
} from '@bi/core';
import { describe, expect, it } from 'vitest';
import {
  type ArrivalReport,
  createSimulatedGuestRegistration,
  reportStatusOf,
} from './guest-registration.js';

const NOW = new Date('2026-12-12T10:00:00.000Z');
const HOTEL: BusinessUnitId = unsafeBusinessUnitId('00000000-0000-0000-0000-0000000000b1');
const id = (n: number): StayGuestId =>
  unsafeStayGuestId(`00000000-0000-0000-0000-${String(n).padStart(12, '0')}`);

const arrival = (n: number, over: Partial<ArrivalReport['guest']> = {}): ArrivalReport => ({
  reportId: id(n),
  businessUnitId: HOTEL,
  arrivedAt: new Date('2026-12-10T14:00:00.000Z'),
  expectedDeparture: new Date('2026-12-13T00:00:00.000Z'),
  guest: {
    givenName: 'Ana',
    surname: 'Kovač',
    sex: 'female',
    dateOfBirth: new Date('1988-05-02T00:00:00.000Z'),
    countryOfBirth: 'HRV',
    cityOfBirth: 'Osijek',
    citizenship: 'HRV',
    countryOfResidence: 'DEU',
    cityOfResidence: 'München',
    residenceAddress: null,
    documentType: 'passport',
    documentNumber: `P${n}`,
    taxExemption: null,
    ...over,
  },
});

describe('reportStatusOf', () => {
  const guest = (arrivalReportedAt: Date | null, departureReportedAt: Date | null) => ({
    arrivalReportedAt,
    departureReportedAt,
  });
  const at = new Date();

  it('makes nothing due before check-in', () => {
    expect(reportStatusOf(guest(null, null), { checkedIn: false, checkedOut: false })).toEqual({
      arrival: 'not-due',
      departure: 'not-due',
    });
  });

  it('makes the arrival due from check-in, and the departure from check-out once the arrival is in', () => {
    const inHouse = { checkedIn: true, checkedOut: false };
    const gone = { checkedIn: true, checkedOut: true };

    expect(reportStatusOf(guest(null, null), inHouse)).toEqual({
      arrival: 'pending',
      departure: 'not-due',
    });
    expect(reportStatusOf(guest(at, null), inHouse)).toEqual({
      arrival: 'accepted',
      departure: 'not-due',
    });
    // Gone, the arrival never accepted: there is nothing to depart from yet.
    expect(reportStatusOf(guest(null, null), gone)).toEqual({
      arrival: 'pending',
      departure: 'not-due',
    });
    expect(reportStatusOf(guest(at, null), gone)).toEqual({
      arrival: 'accepted',
      departure: 'pending',
    });
    expect(reportStatusOf(guest(at, at), gone)).toEqual({
      arrival: 'accepted',
      departure: 'accepted',
    });
  });
});

describe('the simulated register', () => {
  const register = () => createSimulatedGuestRegistration({ clock: () => NOW });

  it('accepts an arrival, and the same arrival sent again as a change', async () => {
    const port = register();

    expect(port.mode).toBe('simulated');
    expect(await port.reportArrival(arrival(1))).toEqual({ kind: 'accepted' });
    expect(await port.reportArrival(arrival(1, { surname: 'Kovačević' }))).toEqual({
      kind: 'accepted',
    });
  });

  it('refuses one document reported twice at a property while the first has not left', async () => {
    const port = register();
    await port.reportArrival(arrival(1, { documentNumber: 'SAME' }));

    const twice = await port.reportArrival(arrival(2, { documentNumber: 'SAME' }));
    expect(twice.kind).toBe('rejected');

    await port.reportDeparture({ reportId: id(1), businessUnitId: HOTEL, departedAt: NOW });
    expect(await port.reportArrival(arrival(2, { documentNumber: 'SAME' }))).toEqual({
      kind: 'accepted',
    });
  });

  it('refuses an arrival in the future and a country it does not know', async () => {
    const port = register();
    const later = { ...arrival(1), arrivedAt: new Date(NOW.getTime() + 60_000) };

    expect((await port.reportArrival(later)).kind).toBe('rejected');
    expect((await port.reportArrival(arrival(2, { citizenship: 'XXX' }))).kind).toBe('rejected');
  });

  it('refuses a departure before the arrival or in the future, and never names the guest', async () => {
    const port = register();
    await port.reportArrival(arrival(1));

    const before = await port.reportDeparture({
      reportId: id(1),
      businessUnitId: HOTEL,
      departedAt: new Date('2026-12-09T10:00:00.000Z'),
    });
    const future = await port.reportDeparture({
      reportId: id(1),
      businessUnitId: HOTEL,
      departedAt: new Date(NOW.getTime() + 60_000),
    });

    expect([before.kind, future.kind]).toEqual(['rejected', 'rejected']);
    expect(JSON.stringify([before, future])).not.toMatch(/Ana|Kovač|P1/);
  });

  it('accepts the departure of a guest it has not heard of: it remembers only this process', async () => {
    expect(
      await register().reportDeparture({ reportId: id(9), businessUnitId: HOTEL, departedAt: NOW }),
    ).toEqual({ kind: 'accepted' });
  });
});
