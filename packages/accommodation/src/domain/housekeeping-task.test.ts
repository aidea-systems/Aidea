import type { HousekeepingTaskId, RoomId } from '@bi/core';
import { describe, expect, it } from 'vitest';
import { type HousekeepingTask, isOpenTask, tasksOnBoard } from './housekeeping-task.js';

const ROOM_1 = 'room-1' as RoomId;
const ROOM_2 = 'room-2' as RoomId;
// The venue's calendar is UTC here: the day of a moment is its UTC date.
const dateOf = (moment: Date) => new Date(`${moment.toISOString().slice(0, 10)}T00:00:00.000Z`);
const TODAY = new Date('2026-12-14T00:00:00.000Z');

function task(
  id: string,
  roomId: RoomId,
  createdAt: string,
  progress: Partial<HousekeepingTask> = {},
): HousekeepingTask {
  return {
    id: id as HousekeepingTaskId,
    tenantId: 'tenant',
    businessUnitId: 'unit' as HousekeepingTask['businessUnitId'],
    roomId,
    kind: 'checkout',
    status: 'pending',
    reservationId: null,
    assigneeStaffMemberId: null,
    startedAt: null,
    completedAt: null,
    completedBy: null,
    issue: null,
    inspectedAt: null,
    inspectedBy: null,
    createdBy: 'user',
    createdAt: new Date(createdAt),
    updatedAt: new Date(createdAt),
    ...progress,
  };
}
const done = (at: string): Partial<HousekeepingTask> => ({
  status: 'done',
  completedAt: new Date(at),
  completedBy: 'user',
});
const inspected = (doneAt: string, at: string): Partial<HousekeepingTask> => ({
  ...done(doneAt),
  status: 'inspected',
  inspectedAt: new Date(at),
  inspectedBy: 'user',
});
const shown = (tasks: HousekeepingTask[], clean: RoomId[] = []) =>
  tasksOnBoard(tasks, TODAY, dateOf, (roomId) => clean.includes(roomId)).map((t) => t.id);

describe('isOpenTask', () => {
  it('is true while a clean is still to do', () => {
    expect(
      (['pending', 'in-progress', 'done', 'inspected'] as const).map((status) =>
        isOpenTask({ status }),
      ),
    ).toEqual([true, true, false, false]);
  });
});

describe('tasksOnBoard', () => {
  it('shows every task still to do, whatever day it is from', () => {
    expect(
      shown([
        task('old', ROOM_1, '2026-12-01T10:00:00Z'),
        task('begun', ROOM_2, '2026-12-13T10:00:00Z', { status: 'in-progress' }),
      ]),
    ).toEqual(['old', 'begun']);
  });

  it('shows what was finished or inspected today, and not what was inspected before', () => {
    expect(
      shown([
        task('done-today', ROOM_1, '2026-12-13T10:00:00Z', done('2026-12-14T08:00:00Z')),
        task(
          'inspected-today',
          ROOM_2,
          '2026-12-13T10:00:00Z',
          inspected('2026-12-13T12:00:00Z', '2026-12-14T09:00:00Z'),
        ),
        task(
          'inspected-yesterday',
          ROOM_2,
          '2026-12-12T10:00:00Z',
          inspected('2026-12-13T08:00:00Z', '2026-12-13T09:00:00Z'),
        ),
      ]),
    ).toEqual(['done-today', 'inspected-today']);
  });

  it('keeps a clean of an earlier day that still waits for its inspection, while the room is as it left it', () => {
    const waiting = task('waiting', ROOM_1, '2026-12-12T10:00:00Z', done('2026-12-12T12:00:00Z'));
    // The room is still clean: the clean can be looked at.
    expect(shown([waiting], [ROOM_1])).toEqual(['waiting']);
    // The room is no longer clean: inspected by hand, or dirty again.
    expect(shown([waiting], [])).toEqual([]);
    // A guest came and went, and the room was cleaned again: the later clean is the one to inspect.
    const later = task('later', ROOM_1, '2026-12-13T10:00:00Z', done('2026-12-13T12:00:00Z'));
    expect(shown([waiting, later], [ROOM_1])).toEqual(['later']);
  });
});
