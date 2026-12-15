import { randomUUID } from 'node:crypto';
import {
  type HousekeepingTaskId,
  type RoomId,
  type RoomReservationId,
  type StaffMemberId,
  isOk,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type CreateReservationInput,
  type RoomHousekeepingStatus,
  assignHousekeepingTask,
  changeReservationRoom,
  checkInGuest,
  checkOutGuest,
  completeHousekeepingTask,
  createReservation,
  inspectHousekeepingTask,
  readHousekeepingBoard,
  readMyHousekeepingTasks,
  readRoomBoard,
  returnRoomToService,
  setRoomHousekeepingStatus,
  setRoomOutOfOrder,
  startHousekeepingTask,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import {
  type Hotel,
  type TestClock,
  UNKNOWN_ID,
  accommodationDeps,
  asA,
  asB,
  businessUnit,
  day,
  hotel,
  must,
  staffMember,
  testClock,
} from './helpers/hotel.js';
import {
  ACC_USER_A,
  cleanupAccommodationTestData,
  ensureTestTenants,
} from './helpers/test-tenants.js';

/**
 * Housekeeping tasks: one clean of one room, written when the room
 * becomes dirty and finished when it is clean again
 * (docs/modules/accommodation.md, "HousekeepingTask"; ADR 0024,
 * "Housekeeping: cleaning tasks"). Against a real database. Which
 * tasks a board shows is tested in src/domain/housekeeping-task.test.ts.
 */

let userDb: Database;
let superuserDb: Database;
let clock: TestClock;
let h: Hotel;

beforeAll(async () => {
  const clients = getTestDbClients();
  userDb = clients.userDb;
  superuserDb = clients.superuserDb;
  await ensureTestTenants(clients.serviceDb);
});

beforeEach(async () => {
  await cleanupAccommodationTestData(superuserDb);
  // Ten in the morning in Zagreb on Thursday 10 December 2026.
  clock = testClock('2026-12-10T09:00:00Z');
  h = await hotel(userDb, clock);
});

afterAll(async () => {
  await cleanupAccommodationTestData(superuserDb);
});

const deps = () => accommodationDeps(clock);
const at = (iso: string) => {
  clock.now = new Date(iso);
};
const inA = <T>(fn: (tx: TenantTx) => Promise<T>) => asA(() => withTenantTx(userDb, fn));
const kindOf = <E extends { kind: string }>(r: { kind: 'ok' } | { kind: 'err'; error: E }) =>
  r.kind === 'ok' ? 'ok' : r.error.kind;

/** Two adults in a double from today to the 12th, in room 101 unless said otherwise, checked in. */
async function inHouse(guestName: string, overrides: Partial<CreateReservationInput> = {}) {
  const made = await asA(() =>
    createReservation(userDb, deps(), {
      businessUnitId: h.hotel,
      clientRequestId: randomUUID(),
      guestName,
      adults: 2,
      roomTypeId: h.double,
      arrival: day('2026-12-10'),
      departure: day('2026-12-12'),
      ratePlanId: h.flexible,
      ...overrides,
    }),
  );
  const { reservation } = must(`reservation for ${guestName}`, made);
  if (overrides.status !== 'booked') {
    must(
      'check-in',
      await asA(() =>
        checkInGuest(userDb, deps(), { businessUnitId: h.hotel, id: reservation.id }),
      ),
    );
  }
  return reservation;
}
// This venue keeps no bills (no bill settings), so a guest checks out with nothing asked.
const checkOut = (id: RoomReservationId) =>
  asA(() => checkOutGuest(userDb, deps(), { businessUnitId: h.hotel, id }));
const setState = (roomId: RoomId, status: RoomHousekeepingStatus) =>
  asA(() => setRoomHousekeepingStatus(userDb, deps(), { businessUnitId: h.hotel, roomId, status }));
const board = async () => {
  const read = await inA((tx) => readHousekeepingBoard(tx, deps(), h.hotel));
  if (read === null) throw new Error('no board');
  return read;
};
/** The tasks on the board, as room number and status, in the board's order. */
const onBoard = async () => (await board()).tasks.map((t) => [t.roomNumber, t.task.status]);
const taskOf = async (roomNumber: string) => {
  const found = (await board()).tasks.filter((t) => t.roomNumber === roomNumber).at(-1);
  if (found === undefined) throw new Error(`no task for room ${roomNumber}`);
  return found;
};
const roomState = async (roomId: RoomId) => {
  const rooms = await inA((tx) => readRoomBoard(tx, deps(), h.hotel));
  return rooms?.rooms.find((entry) => entry.room.id === roomId)?.room.housekeepingStatus;
};
const assign = (taskId: HousekeepingTaskId, staffMemberId: StaffMemberId | null) =>
  asA(() =>
    assignHousekeepingTask(userDb, deps(), { businessUnitId: h.hotel, taskId, staffMemberId }),
  );
const start = (taskId: HousekeepingTaskId) =>
  asA(() => startHousekeepingTask(userDb, deps(), { businessUnitId: h.hotel, taskId }));
const complete = (taskId: HousekeepingTaskId, issue?: string) =>
  asA(() =>
    completeHousekeepingTask(userDb, deps(), {
      businessUnitId: h.hotel,
      taskId,
      ...(issue === undefined ? {} : { issue }),
    }),
  );
const inspect = (taskId: HousekeepingTaskId) =>
  asA(() => inspectHousekeepingTask(userDb, deps(), { businessUnitId: h.hotel, taskId }));
const count = async (): Promise<number> => {
  const rows = await inA((tx) =>
    tx.execute(sql`select count(*)::int as n from app.housekeeping_tasks`),
  );
  return (rows[0] as { n: number }).n;
};

describe('a room that becomes dirty', () => {
  it('gets a task when its guest checks out, and no second one while that is still to do', async () => {
    const ana = await inHouse('Ana Anić');
    expect(await onBoard()).toEqual([]);

    at('2026-12-11T08:00:00Z');
    must('check-out', await checkOut(ana.id));

    const listed = await board();
    expect(listed.today).toEqual(day('2026-12-11'));
    expect(listed.tasks).toHaveLength(1);
    expect(listed.tasks[0]).toMatchObject({
      roomNumber: '101',
      floor: 1,
      roomTypeName: 'Double',
      roomStatus: 'dirty',
      assigneeName: null,
      priority: false,
      task: {
        kind: 'checkout',
        status: 'pending',
        roomId: h.room101,
        // The stay that left the room; no guest's name is on the board.
        reservationId: ana.id,
        createdBy: ACC_USER_A,
        startedAt: null,
        completedAt: null,
      },
    });
    expect(JSON.stringify(listed)).not.toContain('Ana Anić');

    // Said to be dirty once more by hand: it is, and it has its task.
    must('dirty again', await setState(h.room101, 'dirty'));
    expect(await count()).toBe(1);
  });

  it('gets one however it becomes dirty: a guest moved out of it, back in service, or said so by hand', async () => {
    // A guest in the house is moved to another room: the room they leave is to clean.
    const ana = await inHouse('Ana Anić');
    must(
      'move',
      await asA(() =>
        changeReservationRoom(userDb, deps(), {
          businessUnitId: h.hotel,
          id: ana.id,
          roomId: h.room102,
        }),
      ),
    );
    expect((await taskOf('101')).task).toMatchObject({ status: 'pending', reservationId: ana.id });

    // A room comes back into service dirty.
    must(
      'out of order',
      await asA(() =>
        setRoomOutOfOrder(userDb, deps(), {
          businessUnitId: h.hotel,
          roomId: h.room201,
          reason: 'Leak in the bathroom',
        }),
      ),
    );
    expect(await count()).toBe(1);
    must(
      'back in service',
      await asA(() =>
        returnRoomToService(userDb, deps(), { businessUnitId: h.hotel, roomId: h.room201 }),
      ),
    );
    expect((await taskOf('201')).task).toMatchObject({ status: 'pending', reservationId: null });

    // The room that was already dirty goes out of order and comes back: still one clean to do.
    must(
      'out of order',
      await asA(() =>
        setRoomOutOfOrder(userDb, deps(), {
          businessUnitId: h.hotel,
          roomId: h.room101,
          reason: 'Broken window',
        }),
      ),
    );
    must(
      'back in service',
      await asA(() =>
        returnRoomToService(userDb, deps(), { businessUnitId: h.hotel, roomId: h.room101 }),
      ),
    );
    expect(await onBoard()).toEqual([
      ['101', 'pending'],
      ['201', 'pending'],
    ]);
  });
});

describe('a task', () => {
  it('is given to someone, started, finished and inspected, and takes the room with it', async () => {
    const mira = await staffMember(userDb, 'Mira', null, [h.hotel]);
    const ana = await inHouse('Ana Anić');
    at('2026-12-11T08:00:00Z');
    must('check-out', await checkOut(ana.id));
    const id = (await taskOf('101')).task.id;

    const given = must('assign', await assign(id, mira));
    expect(given).toMatchObject({ assigneeName: 'Mira', task: { assigneeStaffMemberId: mira } });

    at('2026-12-11T09:00:00Z');
    const begun = must('start', await start(id));
    expect(begun.task).toMatchObject({ status: 'in-progress', startedAt: clock.now });
    // Asked again later, it began when it began.
    at('2026-12-11T09:10:00Z');
    expect(must('start again', await start(id)).task.startedAt).toEqual(
      new Date('2026-12-11T09:00:00Z'),
    );
    expect(await roomState(h.room101)).toBe('dirty');

    at('2026-12-11T09:40:00Z');
    const finished = must('complete', await complete(id, 'A lamp does not work'));
    expect(finished).toMatchObject({
      roomStatus: 'clean',
      task: {
        status: 'done',
        completedAt: clock.now,
        completedBy: ACC_USER_A,
        issue: 'A lamp does not work',
      },
    });
    // The room is ready: a guest can be checked in to it.
    expect(await roomState(h.room101)).toBe('clean');
    // A second tap changes nothing, and overwrites no issue.
    at('2026-12-11T09:45:00Z');
    expect(must('complete again', await complete(id)).task).toMatchObject({
      completedAt: new Date('2026-12-11T09:40:00Z'),
      issue: 'A lamp does not work',
    });

    at('2026-12-11T10:00:00Z');
    const looked = must('inspect', await inspect(id));
    expect(looked).toMatchObject({
      roomStatus: 'inspected',
      task: { status: 'inspected', inspectedAt: clock.now, inspectedBy: ACC_USER_A },
    });
    expect(await roomState(h.room101)).toBe('inspected');
    expect(must('inspect again', await inspect(id)).task.inspectedAt).toEqual(clock.now);

    // The board of the day: the room is done, and Mira finished one.
    const listed = await board();
    expect(listed.tasks.map((t) => [t.roomNumber, t.task.status])).toEqual([['101', 'inspected']]);
    expect(listed.staff).toEqual([{ id: mira, name: 'Mira', open: 0, finished: 1 }]);
  });

  it('refuses a step that cannot be taken, and changes nothing', async () => {
    const mira = await staffMember(userDb, 'Mira', null, [h.hotel]);
    const elsewhere = await businessUnit(userDb, asA, h.company, 'Hotel Drava');
    const stranger = await staffMember(userDb, 'Stranac', null, [elsewhere]);
    const ana = await inHouse('Ana Anić');
    must('check-out', await checkOut(ana.id));
    const id = (await taskOf('101')).task.id;

    // Only someone who works here can be given a room.
    expect(await assign(id, stranger)).toEqual({
      kind: 'err',
      error: { kind: 'StaffMemberNotAtVenue', staffMemberId: stranger },
    });
    expect(kindOf(await assign(id, UNKNOWN_ID as StaffMemberId))).toBe('StaffMemberNotAtVenue');
    // A room is inspected after it is cleaned.
    expect(await inspect(id)).toEqual({
      kind: 'err',
      error: { kind: 'HousekeepingTaskNotFinished', id, status: 'pending' },
    });
    expect(kindOf(await complete(id, ' padded '))).toBe('InvalidIssue');
    expect(kindOf(await complete(id, ''))).toBe('InvalidIssue');
    expect(kindOf(await complete(id, 'x'.repeat(501)))).toBe('InvalidIssue');
    for (const attempt of [assign, start, complete, inspect] as const) {
      expect(kindOf(await attempt(UNKNOWN_ID as HousekeepingTaskId, null))).toBe(
        'HousekeepingTaskNotFound',
      );
    }
    expect((await taskOf('101')).task).toMatchObject({
      status: 'pending',
      assigneeStaffMemberId: null,
    });
    expect(await roomState(h.room101)).toBe('dirty');

    // Given to Mira, and taken from her again.
    must('assign', await assign(id, mira));
    expect(must('unassign', await assign(id, null)).assigneeName).toBeNull();

    // Once it is finished it is no longer given to anyone or started.
    must('complete', await complete(id));
    expect(await assign(id, mira)).toEqual({
      kind: 'err',
      error: { kind: 'HousekeepingTaskNotOpen', id, status: 'done' },
    });
    expect(kindOf(await start(id))).toBe('HousekeepingTaskNotOpen');
  });

  it('does not make a room inspected that has been dirtied since', async () => {
    const ana = await inHouse('Ana Anić');
    must('check-out', await checkOut(ana.id));
    const first = (await taskOf('101')).task.id;
    must('complete', await complete(first));

    // The next guest comes and goes before anyone has looked at the first clean.
    const iva = await inHouse('Iva Ivić', { roomId: h.room101 });
    at('2026-12-11T08:00:00Z');
    must('check-out', await checkOut(iva.id));
    expect(await roomState(h.room101)).toBe('dirty');

    const looked = must('inspect', await inspect(first));
    expect(looked.task.status).toBe('inspected');
    // The room has a clean of its own to do, and stays dirty.
    expect(await roomState(h.room101)).toBe('dirty');
    expect((await taskOf('101')).task).toMatchObject({ status: 'pending', reservationId: iva.id });
  });
});

describe('a room’s state set by hand', () => {
  it('moves the room’s task with it: clean finishes it, inspected inspects it', async () => {
    const ana = await inHouse('Ana Anić');
    const iva = await inHouse('Iva Ivić', { roomId: h.room102 });
    at('2026-12-11T08:00:00Z');
    must('check-out', await checkOut(ana.id));
    must('check-out', await checkOut(iva.id));

    // "Mark as clean" at the reception: the room's clean is finished, by whoever said so.
    at('2026-12-11T09:00:00Z');
    must('clean', await setState(h.room101, 'clean'));
    expect((await taskOf('101')).task).toMatchObject({
      status: 'done',
      completedAt: clock.now,
      completedBy: ACC_USER_A,
      inspectedAt: null,
    });

    // Said to be inspected while still dirty: finished and inspected at once.
    must('inspected', await setState(h.room102, 'inspected'));
    expect((await taskOf('102')).task).toMatchObject({
      status: 'inspected',
      completedAt: clock.now,
      inspectedAt: clock.now,
    });

    // Said to be inspected after it was cleaned: the clean that waited is inspected.
    at('2026-12-11T10:00:00Z');
    must('inspected', await setState(h.room101, 'inspected'));
    expect((await taskOf('101')).task).toMatchObject({
      status: 'inspected',
      completedAt: new Date('2026-12-11T09:00:00Z'),
      inspectedAt: clock.now,
    });
    expect(await count()).toBe(2);

    // And dirty by hand writes a new one.
    must('dirty', await setState(h.room101, 'dirty'));
    expect(await count()).toBe(3);
    expect((await taskOf('101')).task).toMatchObject({ status: 'pending', reservationId: null });
  });

  it('and a task finished at the same moment make one clean', async () => {
    const ana = await inHouse('Ana Anić');
    must('check-out', await checkOut(ana.id));
    const id = (await taskOf('101')).task.id;

    const both = await Promise.all([complete(id), setState(h.room101, 'clean')]);
    expect(both.map(kindOf)).toEqual(['ok', 'ok']);
    expect(await count()).toBe(1);
    expect((await taskOf('101')).task.status).toBe('done');
    expect(await roomState(h.room101)).toBe('clean');
  });
});

describe('the board', () => {
  it('says which rooms someone is waiting for, and who has how many', async () => {
    const mira = await staffMember(userDb, 'Mira', null, [h.hotel]);
    const sanja = await staffMember(userDb, 'Sanja', null, [h.hotel]);
    const ana = await inHouse('Ana Anić', { departure: day('2026-12-11') });
    const iva = await inHouse('Iva Ivić', { roomId: h.room102, departure: day('2026-12-11') });
    at('2026-12-11T08:00:00Z');
    must('check-out', await checkOut(ana.id));
    must('check-out', await checkOut(iva.id));
    // Someone is booked into room 101 from today.
    await inHouse('Čeka', {
      roomId: h.room101,
      arrival: day('2026-12-11'),
      departure: day('2026-12-13'),
      status: 'booked',
    });

    must('assign', await assign((await taskOf('101')).task.id, mira));
    must('assign', await assign((await taskOf('102')).task.id, mira));
    must('complete', await complete((await taskOf('102')).task.id));

    const listed = await board();
    expect(
      listed.tasks.map((t) => [t.roomNumber, t.task.status, t.priority, t.roomStatus]),
    ).toEqual([
      ['101', 'pending', true, 'dirty'],
      ['102', 'done', false, 'clean'],
    ]);
    expect(listed.staff).toEqual([
      { id: mira, name: 'Mira', open: 1, finished: 1 },
      { id: sanja, name: 'Sanja', open: 0, finished: 0 },
    ]);

    // The next day: the room still to clean is still there; the clean that waits for its
    // inspection too, while its room is as it was left; Mira finished nothing today.
    at('2026-12-12T08:00:00Z');
    const next = await board();
    expect(next.tasks.map((t) => [t.roomNumber, t.task.status])).toEqual([
      ['101', 'pending'],
      ['102', 'done'],
    ]);
    expect(next.staff[0]).toMatchObject({ open: 1, finished: 0 });

    // Inspected yesterday is not on today's board.
    must('inspect', await inspect((await taskOf('102')).task.id));
    at('2026-12-13T08:00:00Z');
    expect(await onBoard()).toEqual([['101', 'pending']]);

    // A clean nobody looked at leaves the board once a guest is in the room.
    must('complete', await complete((await taskOf('101')).task.id));
    at('2026-12-14T08:00:00Z');
    expect(await onBoard()).toEqual([['101', 'done']]);
    await inHouse('Novi', {
      roomId: h.room101,
      arrival: day('2026-12-14'),
      departure: day('2026-12-16'),
    });
    expect(await onBoard()).toEqual([]);
  });
});

describe('someone’s own rooms', () => {
  const mine = async (staffMemberId: StaffMemberId) => {
    const read = await inA((tx) => readMyHousekeepingTasks(tx, deps(), h.hotel, staffMemberId));
    if (read === null) throw new Error('no rooms');
    return read;
  };
  const startAs = (taskId: HousekeepingTaskId, assignedTo: StaffMemberId) =>
    asA(() =>
      startHousekeepingTask(userDb, deps(), { businessUnitId: h.hotel, taskId, assignedTo }),
    );
  const completeAs = (taskId: HousekeepingTaskId, assignedTo: StaffMemberId) =>
    asA(() =>
      completeHousekeepingTask(userDb, deps(), { businessUnitId: h.hotel, taskId, assignedTo }),
    );

  it('are the rooms given to them, still to do and finished today, and only those can they work', async () => {
    const mira = await staffMember(userDb, 'Mira', null, [h.hotel]);
    const sanja = await staffMember(userDb, 'Sanja', null, [h.hotel]);
    const cafe = await businessUnit(userDb, asA, h.company, 'Kavana');
    const elsewhere = await staffMember(userDb, 'Drugdje', null, [cafe]);
    const ana = await inHouse('Ana Anić', { departure: day('2026-12-11') });
    const iva = await inHouse('Iva Ivić', { roomId: h.room102, departure: day('2026-12-11') });
    at('2026-12-11T08:00:00Z');
    must('check-out', await checkOut(ana.id));
    must('check-out', await checkOut(iva.id));
    const t101 = (await taskOf('101')).task.id;
    const t102 = (await taskOf('102')).task.id;
    must('assign', await assign(t101, mira));
    must('assign', await assign(t102, sanja));

    expect((await mine(mira)).staffMember).toEqual({ id: mira, name: 'Mira' });
    expect((await mine(mira)).tasks.map((t) => t.roomNumber)).toEqual(['101']);
    // Someone who does not work at the venue has nothing here, and is told so by `null`.
    expect(await mine(elsewhere)).toMatchObject({ staffMember: null, tasks: [] });

    // Sanja's room is not Mira's to start or finish: not found, and nothing changes.
    expect(kindOf(await startAs(t102, mira))).toBe('HousekeepingTaskNotFound');
    expect(kindOf(await completeAs(t102, mira))).toBe('HousekeepingTaskNotFound');
    expect((await taskOf('102')).task.status).toBe('pending');

    expect(kindOf(await startAs(t101, mira))).toBe('ok');
    expect(kindOf(await completeAs(t101, mira))).toBe('ok');
    expect(await roomState(h.room101)).toBe('clean');
    expect((await mine(mira)).tasks.map((t) => [t.roomNumber, t.task.status])).toEqual([
      ['101', 'done'],
    ]);

    // The next day what she finished is no longer hers to look at.
    at('2026-12-12T08:00:00Z');
    expect((await mine(mira)).tasks).toEqual([]);
  });
});

describe('what the database itself keeps of a task', () => {
  const raw = (statement: ReturnType<typeof sql>) => inA((tx) => tx.execute(statement));
  const refusal = async (attempt: Promise<unknown>): Promise<string> => {
    try {
      await attempt;
      return 'allowed';
    } catch (e: unknown) {
      const r = e as { constraint_name?: unknown; code?: unknown };
      return typeof r.constraint_name === 'string' ? r.constraint_name : String(r.code);
    }
  };

  it('gives a room one clean to do at a time, of its own venue, and keeps the steps in step', async () => {
    const ana = await inHouse('Ana Anić');
    must('check-out', await checkOut(ana.id));
    const id = (await taskOf('101')).task.id;
    const elsewhere = await businessUnit(userDb, asA, h.company, 'Hotel Drava');
    const insert = (roomId: RoomId, unit: string = h.hotel) =>
      raw(sql`
        insert into app.housekeeping_tasks (tenant_id, business_unit_id, room_id, kind, created_by)
        select tenant_id, ${unit}, ${roomId}, 'checkout', ${ACC_USER_A}
        from app.housekeeping_tasks where id = ${id}`);

    expect(await refusal(insert(h.room101))).toBe('housekeeping_tasks_one_open_per_room');
    // A task of one venue for a room of another.
    expect(await refusal(insert(h.room102, elsewhere))).toBe(
      'housekeeping_tasks_room_in_business_unit_fk',
    );
    // Finished without a moment or a person; inspected without having been finished.
    expect(
      await refusal(raw(sql`update app.housekeeping_tasks set status = 'done' where id = ${id}`)),
    ).toBe('housekeeping_tasks_completed_consistency_check');
    expect(
      await refusal(
        raw(sql`
          update app.housekeeping_tasks
          set status = 'inspected', inspected_at = now(), inspected_by = ${ACC_USER_A}
          where id = ${id}`),
      ),
    ).toBe('housekeeping_tasks_completed_consistency_check');
    expect(
      await refusal(raw(sql`update app.housekeeping_tasks set issue = 'Early' where id = ${id}`)),
    ).toBe('housekeeping_tasks_issue_when_finished_check');
    expect(
      await refusal(
        raw(sql`update app.housekeeping_tasks set status = 'cleaning' where id = ${id}`),
      ),
    ).toBe('housekeeping_tasks_status_check');
    // Which room it is cannot be changed, and nothing is deleted.
    expect(
      await refusal(
        raw(sql`update app.housekeeping_tasks set room_id = ${h.room102} where id = ${id}`),
      ),
    ).toBe('42501');
    expect(await refusal(raw(sql`delete from app.housekeeping_tasks where id = ${id}`))).toBe(
      '42501',
    );
  });

  it('shows another tenant none of it', async () => {
    const ana = await inHouse('Ana Anić');
    must('check-out', await checkOut(ana.id));
    const id = (await taskOf('101')).task.id;

    expect(await count()).toBe(1);
    const theirs = await asB(() =>
      withTenantTx(userDb, (tx) =>
        tx.execute(sql`select count(*)::int as n from app.housekeeping_tasks`),
      ),
    );
    expect((theirs[0] as { n: number }).n).toBe(0);
    expect(
      await asB(() => withTenantTx(userDb, (tx) => readHousekeepingBoard(tx, deps(), h.hotel))),
    ).toBeNull();
    const asOther = await asB(() =>
      completeHousekeepingTask(userDb, deps(), { businessUnitId: h.hotel, taskId: id }),
    );
    expect(isOk(asOther) ? 'ok' : asOther.error.kind).toBe('BusinessUnitNotFound');
    expect(await roomState(h.room101)).toBe('dirty');
  });
});
