import {
  type BusinessUnitId,
  money,
  unsafeBusinessUnitId,
  unsafeRoomId,
  unsafeTillShiftId,
} from '@bi/core';
import { describe, expect, it } from 'vitest';
import { buildExceptions } from './build-exceptions.js';

const hotel: BusinessUnitId = unsafeBusinessUnitId('00000000-0000-0000-0000-0000000000a1');
const cafe: BusinessUnitId = unsafeBusinessUnitId('00000000-0000-0000-0000-0000000000a2');
const at = (iso: string) => new Date(iso);
const register = { name: 'Šank', code: 'POSL1/1' };

describe('buildExceptions', () => {
  it('lists every finding most severe first, then the oldest, with ids that name what they are about', () => {
    const list = buildExceptions([
      {
        businessUnitId: cafe,
        till: {
          unfiscalized: { count: 3, oldestIssuedAt: at('2026-12-14T08:00:00Z') },
          shiftsLeftOpen: [
            {
              shiftId: unsafeTillShiftId('00000000-0000-0000-0000-0000000000b1'),
              register,
              openedAt: at('2026-12-13T16:00:00Z'),
              businessDate: at('2026-12-13T00:00:00Z'),
            },
          ],
          cashDifferences: [
            {
              shiftId: unsafeTillShiftId('00000000-0000-0000-0000-0000000000b2'),
              register,
              closedAt: at('2026-12-12T22:00:00Z'),
              difference: money(-450n, 'EUR'),
            },
          ],
        },
        accommodation: null,
      },
      {
        businessUnitId: hotel,
        till: null,
        accommodation: {
          guestsNotRegistered: { stays: 2, refusedReports: 1, since: at('2026-12-13T12:00:00Z') },
          staysLeftUnpaid: null,
          arrivalsOverdue: { reservations: 1, earliestArrival: at('2026-12-14T00:00:00Z') },
          roomsOutOfOrder: [
            {
              roomId: unsafeRoomId('00000000-0000-0000-0000-0000000000c1'),
              number: '204',
              since: at('2026-12-01T09:00:00Z'),
              reason: 'Leaking pipe',
            },
          ],
        },
      },
    ]);

    expect(list.map((e) => [e.severity, e.kind, e.businessUnitId])).toEqual([
      ['critical', 'guests-not-registered', hotel],
      ['critical', 'receipts-not-fiscalized', cafe],
      ['warning', 'shift-left-open', cafe],
      ['warning', 'arrivals-overdue', hotel],
      ['info', 'room-out-of-order', hotel],
      ['info', 'cash-difference', cafe],
    ]);
    expect(list.map((e) => e.id)).toEqual([
      `guests-not-registered:${hotel}`,
      `receipts-not-fiscalized:${cafe}`,
      'shift-left-open:00000000-0000-0000-0000-0000000000b1',
      `arrivals-overdue:${hotel}`,
      'room-out-of-order:00000000-0000-0000-0000-0000000000c1',
      'cash-difference:00000000-0000-0000-0000-0000000000b2',
    ]);
  });

  it('has nothing to say about venues whose modules found nothing or are off', () => {
    expect(buildExceptions([{ businessUnitId: hotel, till: null, accommodation: null }])).toEqual(
      [],
    );
  });
});
