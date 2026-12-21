import { randomUUID } from 'node:crypto';
import {
  type BusinessUnitId,
  type StaffMemberId,
  type TaskId,
  type TaskTemplateId,
  isOk,
  unsafeTaskId,
  unsafeTaskTemplateId,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import { DEPARTMENTS } from '@bi/org-api';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type CreateTaskInput,
  TASK_PRIORITIES,
  TASK_SOURCES,
  type TaskLink,
  type TaskWorker,
  assignTask,
  cancelTask,
  completeTask,
  createTask,
  createTaskTemplate,
  deactivateTaskTemplate,
  findTaskDetails,
  listTaskTemplates,
  listTasks,
  reactivateTaskTemplate,
  readMyTasks,
  reopenTask,
  reportFault,
  startTask,
  updateTaskTemplate,
} from '../src/index.js';
import { getTestDbClients } from './helpers/db-clients.js';
import { TASKS_USER_A, cleanupTasksTestData, ensureTestTenants } from './helpers/test-tenants.js';
import {
  type TestClock,
  UNKNOWN_ID,
  asA,
  asB,
  must,
  staffMember,
  tasksDeps,
  testClock,
  venue,
} from './helpers/venue.js';

/**
 * The tasks module against a real database (docs/modules/tasks.md):
 * templates, adding a task, its steps, a person's own tasks, what a
 * task is about, and tenant isolation for all three tables.
 */

const OIB_A = '18683136487';
const OIB_A2 = '34567890125';
const ROOM_204 = '00000000-0000-0000-0000-000000000204';
const ROOM_305 = '00000000-0000-0000-0000-000000000305';
const STAY = '00000000-0000-0000-0000-00000000a042';

let userDb: Database;
let superuserDb: Database;
let clock: TestClock;
let hotel: BusinessUnitId;
let jasna: StaffMemberId;
let mira: StaffMemberId;
let towels: TaskTemplateId;

beforeAll(async () => {
  const clients = getTestDbClients();
  userDb = clients.userDb;
  superuserDb = clients.superuserDb;
  await ensureTestTenants(clients.serviceDb);
});

beforeEach(async () => {
  await cleanupTasksTestData(superuserDb);
  clock = testClock('2026-12-18T09:00:00Z');
  hotel = await venue(userDb, asA, OIB_A, 'Hotel Dunav');
  jasna = await staffMember(userDb, asA, 'Jasna', [hotel]);
  mira = await staffMember(userDb, asA, 'Mira', [hotel]);
  towels = must(
    'template',
    await asA(() =>
      createTaskTemplate(userDb, deps(), {
        businessUnitId: hotel,
        title: 'Extra towels',
        department: 'housekeeping',
        priority: 'normal',
        dueInMinutes: 15,
      }),
    ),
  ).id;
});

afterAll(async () => {
  await cleanupTasksTestData(superuserDb);
});

const deps = () => tasksDeps(clock);
const read = <T>(fn: (tx: TenantTx) => Promise<T>) => asA(() => withTenantTx(userDb, fn));

const roomLink = (refId = ROOM_204, label = '204'): TaskLink => ({
  moduleKey: 'accommodation',
  kind: 'room',
  refId,
  label,
});
const stayLink: TaskLink = {
  moduleKey: 'accommodation',
  kind: 'reservation',
  refId: STAY,
  label: 'R-00042',
};

/** Add a task from the towels template unless told otherwise. */
const add = (overrides: Partial<CreateTaskInput> = {}) =>
  asA(() =>
    createTask(userDb, deps(), {
      businessUnitId: hotel,
      clientRequestId: randomUUID(),
      what: { templateId: towels },
      ...overrides,
    }),
  );
const added = async (overrides: Partial<CreateTaskInput> = {}) =>
  must('task', await add(overrides));

const housekeeper = (staffMemberId: StaffMemberId): TaskWorker => ({
  staffMemberId,
  departments: ['housekeeping'],
});

const minutes = (n: number) => {
  clock.now = new Date(clock.now.getTime() + n * 60_000);
};

describe('task templates', () => {
  it('lists a venue’s templates in their order and refuses a title twice', async () => {
    const cot = await asA(() =>
      createTaskTemplate(userDb, deps(), {
        businessUnitId: hotel,
        title: 'Baby cot',
        department: 'housekeeping',
        priority: 'high',
        dueInMinutes: 30,
        sortOrder: 1,
      }),
    );
    expect(isOk(cot)).toBe(true);

    const listed = await read((tx) => listTaskTemplates(tx, hotel));
    expect(listed.map((t) => [t.title, t.department, t.priority, t.dueInMinutes])).toEqual([
      ['Extra towels', 'housekeeping', 'normal', 15],
      ['Baby cot', 'housekeeping', 'high', 30],
    ]);

    const again = await asA(() =>
      createTaskTemplate(userDb, deps(), {
        businessUnitId: hotel,
        title: 'extra TOWELS',
        department: 'housekeeping',
        priority: 'low',
        dueInMinutes: 5,
      }),
    );
    expect(again).toMatchObject({
      kind: 'err',
      error: { kind: 'TaskTemplateTitleAlreadyExists' },
    });
  });

  it('refuses a title, a due time or an order that is out of bounds, and an unknown venue', async () => {
    const base = {
      businessUnitId: hotel,
      title: 'Iron',
      department: 'housekeeping',
      priority: 'normal',
      dueInMinutes: 20,
    } as const;
    const create = (change: object) =>
      asA(() => createTaskTemplate(userDb, deps(), { ...base, ...change }));
    expect(await create({ title: ' Iron' })).toMatchObject({ error: { kind: 'InvalidTaskTitle' } });
    expect(await create({ title: 'x'.repeat(81) })).toMatchObject({
      error: { kind: 'InvalidTaskTitle' },
    });
    expect(await create({ dueInMinutes: 0 })).toMatchObject({
      error: { kind: 'InvalidDueInMinutes' },
    });
    expect(await create({ sortOrder: -1 })).toMatchObject({ error: { kind: 'InvalidSortOrder' } });
    expect(await create({ businessUnitId: UNKNOWN_ID })).toMatchObject({
      error: { kind: 'BusinessUnitNotFound' },
    });
  });

  const template = (title: string, extra: { sortOrder?: number } = {}) =>
    asA(() =>
      createTaskTemplate(userDb, deps(), {
        businessUnitId: hotel,
        title,
        department: 'housekeeping',
        priority: 'normal',
        dueInMinutes: 20,
        ...extra,
      }),
    );
  const change = (id: TaskTemplateId, fields: Parameters<typeof updateTaskTemplate>[2]['fields']) =>
    asA(() => updateTaskTemplate(userDb, deps(), { businessUnitId: hotel, id, fields }));
  const switchOff = (id: TaskTemplateId, reason?: string) =>
    asA(() =>
      deactivateTaskTemplate(userDb, deps(), {
        businessUnitId: hotel,
        id,
        ...(reason === undefined ? {} : { reason }),
      }),
    );
  const switchOn = (id: TaskTemplateId, reason?: string) =>
    asA(() =>
      reactivateTaskTemplate(userDb, deps(), {
        businessUnitId: hotel,
        id,
        ...(reason === undefined ? {} : { reason }),
      }),
    );
  const titles = async (options: { includeInactive?: boolean } = {}) =>
    (await read((tx) => listTaskTemplates(tx, hotel, options))).map((t) => t.title);

  it('puts a template added without an order after the venue’s last, counting the deactivated', async () => {
    // The towels of every test came first, with no order given: 0.
    const cot = must('cot', await template('Baby cot', { sortOrder: 5 }));
    must('off', await switchOff(cot.id));
    const iron = must('iron', await template('Iron'));
    expect(iron.sortOrder).toBe(6);

    expect(await titles()).toEqual(['Extra towels', 'Iron']);
    expect(await titles({ includeInactive: true })).toEqual(['Extra towels', 'Baby cot', 'Iron']);
  });

  it('changes a template and no task made from it', async () => {
    const before = await added({ detail: '2' });
    const stamped = (await read((tx) => listTaskTemplates(tx, hotel)))[0]?.updatedAt;

    // Nothing to change: the template as it is, and no write.
    const same = must('same', await change(towels, {}));
    expect(same.title).toBe('Extra towels');
    expect(same.updatedAt).toEqual(stamped);

    const changed = must(
      'changed',
      await change(towels, {
        title: 'Fresh towels',
        department: 'front-office',
        priority: 'high',
        dueInMinutes: 45,
        sortOrder: 3,
      }),
    );
    expect(changed).toMatchObject({
      id: towels,
      title: 'Fresh towels',
      department: 'front-office',
      priority: 'high',
      dueInMinutes: 45,
      sortOrder: 3,
      isActive: true,
    });

    // The task made earlier keeps its words; the next one copies the new ones.
    const earlier = await read((tx) => findTaskDetails(tx, deps(), hotel, before.task.id));
    expect(earlier?.task).toMatchObject({
      title: 'Extra towels',
      department: 'housekeeping',
      priority: 'normal',
    });
    const later = await added();
    expect(later.task).toMatchObject({
      title: 'Fresh towels',
      department: 'front-office',
      priority: 'high',
    });
    expect(later.task.dueAt.getTime() - clock.now.getTime()).toBe(45 * 60_000);

    // Its own title in other letters is not "taken".
    expect(must('recased', await change(towels, { title: 'FRESH towels' })).title).toBe(
      'FRESH towels',
    );
  });

  it('refuses a change that is out of bounds, a title another template has, and a template that is not the venue’s', async () => {
    const cot = must('cot', await template('Baby cot'));
    must('off', await switchOff(cot.id));

    expect(await change(towels, { title: ' Towels' })).toMatchObject({
      error: { kind: 'InvalidTaskTitle' },
    });
    expect(await change(towels, { dueInMinutes: 10081 })).toMatchObject({
      error: { kind: 'InvalidDueInMinutes' },
    });
    expect(await change(towels, { sortOrder: 1.5 })).toMatchObject({
      error: { kind: 'InvalidSortOrder' },
    });
    // Also the title of a template that is switched off.
    expect(await change(towels, { title: 'baby COT' })).toMatchObject({
      kind: 'err',
      error: { kind: 'TaskTemplateTitleAlreadyExists', title: 'baby COT' },
    });
    expect((await titles())[0]).toBe('Extra towels');

    const other = await venue(userDb, asA, OIB_A2, 'Hotel Drugi');
    expect(
      await asA(() =>
        updateTaskTemplate(userDb, deps(), {
          businessUnitId: other,
          id: towels,
          fields: { title: 'Theirs' },
        }),
      ),
    ).toMatchObject({ error: { kind: 'TaskTemplateNotFound' } });
    expect(await change(unsafeTaskTemplateId(UNKNOWN_ID), { title: 'None' })).toMatchObject({
      error: { kind: 'TaskTemplateNotFound' },
    });
    // Another tenant does not even find the venue.
    expect(
      await asB(() =>
        updateTaskTemplate(userDb, deps(), {
          businessUnitId: hotel,
          id: towels,
          fields: { title: 'Theirs' },
        }),
      ),
    ).toMatchObject({ error: { kind: 'BusinessUnitNotFound' } });
    expect(
      await asB(() =>
        deactivateTaskTemplate(userDb, deps(), { businessUnitId: hotel, id: towels }),
      ),
    ).toMatchObject({ error: { kind: 'BusinessUnitNotFound' } });
    expect((await titles())[0]).toBe('Extra towels');
  });

  it('is switched off and on: off, it is offered to nobody, makes no task and is not changed', async () => {
    const made = await added();

    const off = must('off', await switchOff(towels));
    expect(off.isActive).toBe(false);
    expect(off.deactivatedAt).not.toBeNull();
    expect(off.metadata).toMatchObject({
      lifecycle_history: [
        { event: 'deactivate', reason: null, occurredAt: clock.now.toISOString() },
      ],
    });

    // Asked again: nothing moves, and without a reason nothing is written.
    minutes(5);
    const again = must('again', await switchOff(towels));
    expect(again.deactivatedAt).toEqual(off.deactivatedAt);
    expect(again.updatedAt).toEqual(off.updatedAt);
    // With a reason it is recorded, and the moment it was switched off stays.
    const noted = must('noted', await switchOff(towels, 'Guests bring their own'));
    expect(noted.deactivatedAt).toEqual(off.deactivatedAt);
    expect(noted.metadata).toMatchObject({
      lifecycle_history: [
        { event: 'deactivate', reason: null },
        {
          event: 'deactivate',
          reason: 'Guests bring their own',
          occurredAt: clock.now.toISOString(),
        },
      ],
    });

    expect(await titles()).toEqual([]);
    expect(await titles({ includeInactive: true })).toEqual(['Extra towels']);
    expect(await add()).toMatchObject({ error: { kind: 'TaskTemplateInactive' } });
    expect(await change(towels, { title: 'Towels' })).toMatchObject({
      error: { kind: 'CannotUpdateInactiveTaskTemplate' },
    });
    // The task made from it is still there, as it was.
    const still = await read((tx) => findTaskDetails(tx, deps(), hotel, made.task.id));
    expect(still?.task).toMatchObject({ title: 'Extra towels', status: 'open' });

    const on = must('on', await switchOn(towels));
    expect(on.isActive).toBe(true);
    expect(on.deactivatedAt).toBeNull();
    expect(must('on again', await switchOn(towels)).updatedAt).toEqual(on.updatedAt);
    expect(await titles()).toEqual(['Extra towels']);
    expect(isOk(await add())).toBe(true);
    expect(must('renamed', await change(towels, { title: 'Towels' })).title).toBe('Towels');

    expect(await switchOff(unsafeTaskTemplateId(UNKNOWN_ID))).toMatchObject({
      error: { kind: 'TaskTemplateNotFound' },
    });
  });
});

describe('adding a task', () => {
  it('copies its template, is due by the server’s clock, and keeps what it is about', async () => {
    const { task, links, assigneeName, repeated } = await added({
      detail: '2',
      source: 'guest-request',
      links: [roomLink(), stayLink],
    });

    expect(repeated).toBe(false);
    expect(task).toMatchObject({
      title: 'Extra towels',
      detail: '2',
      department: 'housekeeping',
      priority: 'normal',
      source: 'guest-request',
      templateId: towels,
      status: 'open',
      assigneeStaffMemberId: null,
      createdBy: TASKS_USER_A,
    });
    expect(task.dueAt).toEqual(new Date('2026-12-18T09:15:00Z'));
    expect(task.statusHistory).toEqual([
      { status: 'open', at: new Date('2026-12-18T09:00:00Z'), by: TASKS_USER_A },
    ]);
    expect(assigneeName).toBeNull();
    // By module and kind.
    expect(links).toEqual([stayLink, roomLink()]);

    // A change to the template afterwards changes no task: the task holds its own copy.
    await superuserDb.execute(
      sql`update app.task_templates set title = 'Towels', due_in_minutes = 60 where id = ${towels}`,
    );
    const later = await read((tx) => findTaskDetails(tx, deps(), hotel, task.id));
    expect(later?.task.title).toBe('Extra towels');
    expect(later?.task.dueAt).toEqual(new Date('2026-12-18T09:15:00Z'));
  });

  it('takes a task said in full, with no template, for someone at once', async () => {
    const { task, assigneeName } = await added({
      what: {
        title: 'Sweep the terrace',
        department: 'service',
        priority: 'low',
        dueInMinutes: 120,
      },
      assigneeStaffMemberId: mira,
    });
    expect(task).toMatchObject({
      title: 'Sweep the terrace',
      department: 'service',
      priority: 'low',
      source: 'manual',
      templateId: null,
      assigneeStaffMemberId: mira,
    });
    expect(task.dueAt).toEqual(new Date('2026-12-18T11:00:00Z'));
    expect(assigneeName).toBe('Mira');
  });

  it('refuses what is malformed, and writes nothing', async () => {
    const full = {
      title: 'Sweep',
      department: 'service',
      priority: 'low',
      dueInMinutes: 30,
    } as const;
    expect(await add({ clientRequestId: 'not-a-uuid' })).toMatchObject({
      error: { kind: 'InvalidClientRequestId' },
    });
    expect(await add({ detail: ' 2' })).toMatchObject({ error: { kind: 'InvalidTaskDetail' } });
    expect(await add({ detail: 'x'.repeat(201) })).toMatchObject({
      error: { kind: 'InvalidTaskDetail' },
    });
    expect(await add({ what: { ...full, title: '' } })).toMatchObject({
      error: { kind: 'InvalidTaskTitle' },
    });
    expect(await add({ what: { ...full, dueInMinutes: 10081 } })).toMatchObject({
      error: { kind: 'InvalidDueInMinutes' },
    });
    expect(await add({ what: { templateId: unsafeTaskTemplateId(UNKNOWN_ID) } })).toMatchObject({
      error: { kind: 'TaskTemplateNotFound' },
    });
    expect(await add({ businessUnitId: UNKNOWN_ID as BusinessUnitId })).toMatchObject({
      error: { kind: 'BusinessUnitNotFound' },
    });
    expect(await read((tx) => listTasks(tx, deps(), hotel))).toEqual([]);
  });

  it('refuses a template of another venue, one no longer offered, and an assignee from elsewhere', async () => {
    const other = await venue(userDb, asA, OIB_A2, 'Hotel Drugi');
    const elsewhere = await staffMember(userDb, asA, 'Ana', [other]);
    expect(await add({ businessUnitId: other })).toMatchObject({
      error: { kind: 'TaskTemplateNotFound' },
    });
    expect(await add({ assigneeStaffMemberId: elsewhere })).toMatchObject({
      error: { kind: 'StaffMemberNotAtVenue' },
    });

    await superuserDb.execute(
      sql`update app.task_templates set is_active = false, deactivated_at = now() where id = ${towels}`,
    );
    expect(await add()).toMatchObject({ error: { kind: 'TaskTemplateInactive' } });
  });

  it('throws on a malformed link: that is the caller’s bug, not a request’s', async () => {
    await expect(add({ links: [{ ...roomLink(), refId: '204' }] })).rejects.toThrow(/link/);
    await expect(add({ links: [roomLink(), roomLink(ROOM_305, '305')] })).rejects.toThrow(/link/);
  });

  it('is safe to repeat: the same request id makes one task', async () => {
    const clientRequestId = randomUUID();
    const first = await added({ clientRequestId, detail: '2' });
    // The repeat is not compared with the original.
    const second = await added({ clientRequestId, detail: '5' });
    expect(second.repeated).toBe(true);
    expect(second.task.id).toBe(first.task.id);
    expect(second.task.detail).toBe('2');
    expect(await read((tx) => listTasks(tx, deps(), hotel))).toHaveLength(1);
  });

  it('makes one task of two copies that race', async () => {
    const clientRequestId = randomUUID();
    const [a, b] = await Promise.all([
      added({ clientRequestId, links: [roomLink()] }),
      added({ clientRequestId, links: [roomLink()] }),
    ]);
    expect(a.task.id).toBe(b.task.id);
    expect([a.repeated, b.repeated].sort()).toEqual([false, true]);
    expect(await read((tx) => listTasks(tx, deps(), hotel))).toHaveLength(1);
  });
});

describe('the steps of a task', () => {
  const step = (fn: typeof startTask, taskId: TaskId, as?: TaskWorker) =>
    asA(() => fn(userDb, deps(), { businessUnitId: hotel, taskId, ...(as ? { as } : {}) }));
  const cancel = (taskId: TaskId, reason = 'Wrong room') =>
    asA(() => cancelTask(userDb, deps(), { businessUnitId: hotel, taskId, reason }));

  it('goes from open to in progress to done, recording who and when', async () => {
    const { task } = await added();
    minutes(3);
    const started = must('start', await step(startTask, task.id));
    expect(started.task).toMatchObject({ status: 'in-progress' });
    expect(started.task.startedAt).toEqual(new Date('2026-12-18T09:03:00Z'));

    minutes(9);
    const done = must('complete', await step(completeTask, task.id));
    expect(done.task).toMatchObject({ status: 'done', completedBy: TASKS_USER_A });
    expect(done.task.completedAt).toEqual(new Date('2026-12-18T09:12:00Z'));
    expect(done.task.statusHistory.map((e) => e.status)).toEqual(['open', 'in-progress', 'done']);
  });

  it('answers a step asked twice with the task as it is', async () => {
    const { task } = await added();
    must('start', await step(startTask, task.id));
    minutes(5);
    const again = must('start again', await step(startTask, task.id));
    expect(again.task.startedAt).toEqual(new Date('2026-12-18T09:00:00Z'));
    expect(again.task.statusHistory).toHaveLength(2);

    must('complete', await step(completeTask, task.id));
    minutes(5);
    const doneAgain = must('complete again', await step(completeTask, task.id));
    expect(doneAgain.task.completedAt).toEqual(new Date('2026-12-18T09:05:00Z'));
    expect(doneAgain.task.statusHistory).toHaveLength(3);
  });

  it('opens a finished task again, as if it had not been started, keeping its assignee', async () => {
    const { task } = await added({ assigneeStaffMemberId: jasna });
    must('start', await step(startTask, task.id));
    must('complete', await step(completeTask, task.id));
    const reopened = must('reopen', await step(reopenTask, task.id));
    expect(reopened.task).toMatchObject({
      status: 'open',
      startedAt: null,
      completedAt: null,
      completedBy: null,
      assigneeStaffMemberId: jasna,
    });
    // Nothing to undo on a task that is still to do.
    const same = must('reopen again', await step(reopenTask, task.id));
    expect(same.task.statusHistory).toHaveLength(4);
  });

  it('cancels with a reason, for good', async () => {
    const { task } = await added();
    expect(await cancel(task.id, '')).toMatchObject({
      error: { kind: 'InvalidCancellationReason' },
    });
    minutes(2);
    const cancelled = must('cancel', await cancel(task.id));
    expect(cancelled.task).toMatchObject({
      status: 'cancelled',
      cancellationReason: 'Wrong room',
      cancelledBy: TASKS_USER_A,
    });
    expect(cancelled.task.cancelledAt).toEqual(new Date('2026-12-18T09:02:00Z'));

    // Asked again: nothing changes, and the first reason stays.
    const again = must('cancel again', await cancel(task.id, 'Another reason'));
    expect(again.task.cancellationReason).toBe('Wrong room');

    for (const fn of [startTask, completeTask, reopenTask]) {
      expect(await step(fn, task.id)).toMatchObject({
        error: { kind: 'TaskStepNotAllowed', status: 'cancelled' },
      });
    }
    expect(
      await asA(() =>
        assignTask(userDb, deps(), {
          businessUnitId: hotel,
          taskId: task.id,
          staffMemberId: jasna,
        }),
      ),
    ).toMatchObject({ error: { kind: 'TaskStepNotAllowed', step: 'assign' } });
  });

  it('does not start or cancel a finished task', async () => {
    const { task } = await added();
    must('complete', await step(completeTask, task.id));
    expect(await step(startTask, task.id)).toMatchObject({
      error: { kind: 'TaskStepNotAllowed', step: 'start', status: 'done' },
    });
    expect(await cancel(task.id)).toMatchObject({
      error: { kind: 'TaskStepNotAllowed', step: 'cancel', status: 'done' },
    });
  });

  it('gives a task to someone of the venue, or to nobody, while it is still to do', async () => {
    const other = await venue(userDb, asA, OIB_A2, 'Hotel Drugi');
    const elsewhere = await staffMember(userDb, asA, 'Ana', [other]);
    const { task } = await added();
    const assign = (staffMemberId: StaffMemberId | null) =>
      asA(() =>
        assignTask(userDb, deps(), { businessUnitId: hotel, taskId: task.id, staffMemberId }),
      );

    expect(must('assign', await assign(jasna))).toMatchObject({
      task: { assigneeStaffMemberId: jasna },
      assigneeName: 'Jasna',
    });
    expect(await assign(elsewhere)).toMatchObject({ error: { kind: 'StaffMemberNotAtVenue' } });
    expect(must('unassign', await assign(null)).task.assigneeStaffMemberId).toBeNull();

    must('complete', await step(completeTask, task.id));
    expect(await assign(jasna)).toMatchObject({
      error: { kind: 'TaskStepNotAllowed', step: 'assign', status: 'done' },
    });
  });

  it('finds no task of another venue, and none that is not there', async () => {
    const other = await venue(userDb, asA, OIB_A2, 'Hotel Drugi');
    const { task } = await added();
    expect(
      await asA(() => startTask(userDb, deps(), { businessUnitId: other, taskId: task.id })),
    ).toMatchObject({ error: { kind: 'TaskNotFound' } });
    expect(await step(startTask, unsafeTaskId(UNKNOWN_ID))).toMatchObject({
      error: { kind: 'TaskNotFound' },
    });
  });

  it('refuses any change to a cancelled task in the database itself', async () => {
    const { task } = await added();
    must('cancel', await cancel(task.id));
    await expect(
      superuserDb.execute(sql`update app.tasks set status = 'open', cancelled_at = null,
        cancelled_by = null, cancellation_reason = null where id = ${task.id}`),
    ).rejects.toMatchObject({ constraint_name: 'tasks_cancelled_immutable' });
  });
});

describe('a person’s own tasks', () => {
  const mine = (worker: TaskWorker) => read((tx) => readMyTasks(tx, deps(), hotel, worker));
  const start = (taskId: TaskId, as: TaskWorker) =>
    asA(() => startTask(userDb, deps(), { businessUnitId: hotel, taskId, as }));
  const complete = (taskId: TaskId, as: TaskWorker) =>
    asA(() => completeTask(userDb, deps(), { businessUnitId: hotel, taskId, as }));

  it('are those given to them and those of their department that nobody has', async () => {
    const untaken = await added({ links: [roomLink()] });
    const hers = await added({ assigneeStaffMemberId: jasna });
    await added({ assigneeStaffMemberId: mira });
    await added({
      what: {
        title: 'Call a taxi',
        department: 'front-office',
        priority: 'normal',
        dueInMinutes: 10,
      },
    });

    const list = await mine(housekeeper(jasna));
    expect(list?.staffMember).toEqual({ id: jasna, name: 'Jasna' });
    expect(list?.tasks.map((t) => t.task.id).sort()).toEqual(
      [untaken.task.id, hers.task.id].sort(),
    );
    // With what each is about.
    expect(list?.tasks.find((t) => t.task.id === untaken.task.id)?.links).toEqual([roomLink()]);
  });

  it('become theirs when they start or finish one nobody has', async () => {
    const first = await added();
    const second = await added();

    const started = must('start', await start(first.task.id, housekeeper(jasna)));
    expect(started).toMatchObject({
      task: { status: 'in-progress', assigneeStaffMemberId: jasna },
      assigneeName: 'Jasna',
    });
    // Finished without a start: one tap.
    const done = must('complete', await complete(second.task.id, housekeeper(mira)));
    expect(done.task).toMatchObject({
      status: 'done',
      assigneeStaffMemberId: mira,
      startedAt: null,
    });

    // Mira no longer sees the task Jasna took; she sees the one she finished today.
    const miras = await mine(housekeeper(mira));
    expect(miras?.tasks.map((t) => t.task.id)).toEqual([second.task.id]);
  });

  it('do not include someone else’s task, or another department’s: those are not found', async () => {
    const jasnas = await added({ assigneeStaffMemberId: jasna });
    const frontOffice = await added({
      what: {
        title: 'Call a taxi',
        department: 'front-office',
        priority: 'normal',
        dueInMinutes: 10,
      },
    });
    expect(await start(jasnas.task.id, housekeeper(mira))).toMatchObject({
      error: { kind: 'TaskNotFound' },
    });
    expect(await complete(frontOffice.task.id, housekeeper(mira))).toMatchObject({
      error: { kind: 'TaskNotFound' },
    });
    // Nothing moved.
    const after = await read((tx) => findTaskDetails(tx, deps(), hotel, jasnas.task.id));
    expect(after?.task.status).toBe('open');
  });

  it('give one untaken task to one of two people who start it at the same moment', async () => {
    const { task } = await added();
    const outcomes = await Promise.all([
      start(task.id, housekeeper(jasna)),
      start(task.id, housekeeper(mira)),
    ]);
    expect(outcomes.filter(isOk)).toHaveLength(1);
    expect(outcomes.find((o) => !isOk(o))).toMatchObject({ error: { kind: 'TaskNotFound' } });

    const after = await read((tx) => findTaskDetails(tx, deps(), hotel, task.id));
    const winner = outcomes.find(isOk);
    expect(after?.task.assigneeStaffMemberId).toBe(
      winner && isOk(winner) ? winner.value.task.assigneeStaffMemberId : undefined,
    );
    expect(after?.task.statusHistory.map((e) => e.status)).toEqual(['open', 'in-progress']);
  });

  it('show what they finished today by the venue’s date, and not yesterday’s', async () => {
    // 23:30 in Zagreb on the 18th.
    clock.now = new Date('2026-12-18T22:30:00Z');
    const lateEvening = await added();
    must('complete', await complete(lateEvening.task.id, housekeeper(jasna)));
    expect((await mine(housekeeper(jasna)))?.tasks).toHaveLength(1);

    // Half past midnight: another day at the venue.
    clock.now = new Date('2026-12-18T23:30:00Z');
    expect((await mine(housekeeper(jasna)))?.tasks).toEqual([]);
  });

  it('are none for someone who does not work at the venue, and such a person takes no step', async () => {
    const other = await venue(userDb, asA, OIB_A2, 'Hotel Drugi');
    const elsewhere = await staffMember(userDb, asA, 'Ana', [other]);
    const { task } = await added();
    expect(await mine(housekeeper(elsewhere))).toEqual({ staffMember: null, tasks: [] });
    expect(await start(task.id, housekeeper(elsewhere))).toMatchObject({
      error: { kind: 'TaskNotFound' },
    });
    expect(
      await read((tx) => readMyTasks(tx, deps(), UNKNOWN_ID as BusinessUnitId, housekeeper(jasna))),
    ).toBeNull();
  });
});

describe('a venue’s list', () => {
  it('shows what is to do first, the soonest due on top, then the rest, the newest first', async () => {
    const cot = await added({
      what: { title: 'Baby cot', department: 'housekeeping', priority: 'high', dueInMinutes: 60 },
    });
    const soon = await added(); // due in 15 minutes
    const doneEarly = await added();
    const cancelled = await added();
    minutes(1);
    must(
      'complete',
      await asA(() =>
        completeTask(userDb, deps(), { businessUnitId: hotel, taskId: doneEarly.task.id }),
      ),
    );
    minutes(1);
    must(
      'cancel',
      await asA(() =>
        cancelTask(userDb, deps(), {
          businessUnitId: hotel,
          taskId: cancelled.task.id,
          reason: 'Twice',
        }),
      ),
    );

    const list = await read((tx) => listTasks(tx, deps(), hotel));
    expect(list.map((t) => t.task.id)).toEqual([
      soon.task.id,
      cot.task.id,
      cancelled.task.id,
      doneEarly.task.id,
    ]);
  });

  it('drops a finished task after seven days, and keeps one still to do however old', async () => {
    const stillOpen = await added();
    const finished = await added();
    must(
      'complete',
      await asA(() =>
        completeTask(userDb, deps(), { businessUnitId: hotel, taskId: finished.task.id }),
      ),
    );

    minutes(7 * 24 * 60 - 1);
    expect(await read((tx) => listTasks(tx, deps(), hotel))).toHaveLength(2);
    minutes(2);
    const list = await read((tx) => listTasks(tx, deps(), hotel));
    expect(list.map((t) => t.task.id)).toEqual([stillOpen.task.id]);
  });

  it('finds every task about one thing, whatever its age', async () => {
    const forStay = await added({ links: [roomLink(), stayLink], source: 'guest-request' });
    const forRoom = await added({ links: [roomLink()] });
    await added({ links: [roomLink(ROOM_305, '305')] });
    must(
      'complete',
      await asA(() =>
        completeTask(userDb, deps(), { businessUnitId: hotel, taskId: forStay.task.id }),
      ),
    );
    minutes(30 * 24 * 60);

    const about = (kind: string, refId: string) =>
      read((tx) =>
        listTasks(tx, deps(), hotel, { about: { moduleKey: 'accommodation', kind, refId } }),
      );
    expect((await about('reservation', STAY)).map((t) => t.task.id)).toEqual([forStay.task.id]);
    expect((await about('room', ROOM_204)).map((t) => t.task.id)).toEqual([
      forRoom.task.id,
      forStay.task.id,
    ]);
    // The same id under another kind is another thing.
    expect(await about('room', STAY)).toEqual([]);
  });
});

describe('a fault', () => {
  const report = (overrides: Partial<Parameters<typeof reportFault>[2]> = {}) =>
    asA(() =>
      reportFault(userDb, deps(), {
        businessUnitId: hotel,
        clientRequestId: randomUUID(),
        title: 'Lamp does not work',
        priority: 'normal',
        ...overrides,
      }),
    );

  it('is a task for maintenance, due by its priority, with the room it is in', async () => {
    const { task, links, repeated } = must(
      'fault',
      await report({ detail: 'By the bed', links: [roomLink()] }),
    );
    expect(repeated).toBe(false);
    expect(task).toMatchObject({
      title: 'Lamp does not work',
      detail: 'By the bed',
      department: 'maintenance',
      priority: 'normal',
      source: 'maintenance',
      templateId: null,
      status: 'open',
      assigneeStaffMemberId: null,
    });
    // Three days for a normal fault.
    expect(task.dueAt).toEqual(new Date('2026-12-21T09:00:00Z'));
    expect(links).toEqual([roomLink()]);

    const due = async (priority: 'low' | 'high' | 'urgent') =>
      must('fault', await report({ priority })).task.dueAt;
    expect(await due('urgent')).toEqual(new Date('2026-12-18T13:00:00Z'));
    expect(await due('high')).toEqual(new Date('2026-12-19T09:00:00Z'));
    expect(await due('low')).toEqual(new Date('2026-12-25T09:00:00Z'));
  });

  it('is offered to a technician and not to a housekeeper, and is taken by starting it', async () => {
    const technician: TaskWorker = { staffMemberId: mira, departments: ['maintenance'] };
    const { task } = must('fault', await report());
    const towelsTask = await added();

    const mine = (worker: TaskWorker) => read((tx) => readMyTasks(tx, deps(), hotel, worker));
    expect((await mine(technician))?.tasks.map((t) => t.task.id)).toEqual([task.id]);
    expect((await mine(housekeeper(jasna)))?.tasks.map((t) => t.task.id)).toEqual([
      towelsTask.task.id,
    ]);

    const started = must(
      'start',
      await asA(() =>
        startTask(userDb, deps(), { businessUnitId: hotel, taskId: task.id, as: technician }),
      ),
    );
    expect(started.task).toMatchObject({ status: 'in-progress', assigneeStaffMemberId: mira });
    expect(
      await asA(() =>
        startTask(userDb, deps(), {
          businessUnitId: hotel,
          taskId: task.id,
          as: housekeeper(jasna),
        }),
      ),
    ).toMatchObject({ error: { kind: 'TaskNotFound' } });
  });

  it('is safe to repeat, and is refused like any task when it is malformed', async () => {
    const clientRequestId = randomUUID();
    const first = must('fault', await report({ clientRequestId }));
    const second = must('fault', await report({ clientRequestId, title: 'Another' }));
    expect(second.repeated).toBe(true);
    expect(second.task.id).toBe(first.task.id);
    expect(await report({ title: '' })).toMatchObject({ error: { kind: 'InvalidTaskTitle' } });
    expect(await report({ detail: 'x'.repeat(201) })).toMatchObject({
      error: { kind: 'InvalidTaskDetail' },
    });
  });

  it('is found by its source: a venue’s faults, and a room’s', async () => {
    const inRoom = must('fault', await report({ links: [roomLink()] }));
    const elsewhere = must('fault', await report({ title: 'Lift is stuck', priority: 'urgent' }));
    await added({ links: [roomLink()] });

    const faults = await read((tx) => listTasks(tx, deps(), hotel, { source: 'maintenance' }));
    // The urgent one is due first.
    expect(faults.map((t) => t.task.id)).toEqual([elsewhere.task.id, inRoom.task.id]);

    const ofRoom = await read((tx) =>
      listTasks(tx, deps(), hotel, {
        about: { moduleKey: 'accommodation', kind: 'room', refId: ROOM_204 },
        source: 'maintenance',
      }),
    );
    expect(ofRoom.map((t) => t.task.id)).toEqual([inRoom.task.id]);
    expect(await read((tx) => listTasks(tx, deps(), hotel))).toHaveLength(3);
  });
});

describe('what the database itself keeps', () => {
  async function refusal(statement: ReturnType<typeof sql>) {
    try {
      await asA(() => withTenantTx(userDb, (tx) => tx.execute(statement)));
      return null;
    } catch (e: unknown) {
      const r = e as { code?: string; constraint_name?: string };
      return { code: r.code, constraint: r.constraint_name };
    }
  }

  it('lets nobody rewrite a task, delete one, or touch a link', async () => {
    const { task } = await added({ links: [roomLink()] });
    expect(
      await refusal(sql`update app.tasks set title = 'Other' where id = ${task.id}`),
    ).toMatchObject({ code: '42501' });
    expect(
      await refusal(sql`update app.tasks set department = 'bar' where id = ${task.id}`),
    ).toMatchObject({ code: '42501' });
    expect(
      await refusal(sql`update app.tasks set due_at = now() where id = ${task.id}`),
    ).toMatchObject({ code: '42501' });
    expect(await refusal(sql`delete from app.tasks where id = ${task.id}`)).toMatchObject({
      code: '42501',
    });
    expect(
      await refusal(sql`update app.task_links set label = '205' where task_id = ${task.id}`),
    ).toMatchObject({ code: '42501' });
    expect(await refusal(sql`delete from app.task_links where task_id = ${task.id}`)).toMatchObject(
      {
        code: '42501',
      },
    );
    expect(await refusal(sql`delete from app.task_templates where id = ${towels}`)).toMatchObject({
      code: '42501',
    });
  });

  it('holds a task’s status and its moments together', async () => {
    const { task } = await added();
    expect(
      await refusal(sql`update app.tasks set status = 'done' where id = ${task.id}`),
    ).toMatchObject({ code: '23514', constraint: 'tasks_completed_consistency_check' });
    expect(
      await refusal(sql`update app.tasks set status = 'cancelled' where id = ${task.id}`),
    ).toMatchObject({ code: '23514', constraint: 'tasks_cancelled_consistency_check' });
    expect(
      await refusal(sql`update app.tasks set status = 'in-progress' where id = ${task.id}`),
    ).toMatchObject({ code: '23514', constraint: 'tasks_started_consistency_check' });
  });

  it('accepts every department of the list, on a template and on a task, and no other', async () => {
    // The CHECKs are paired with DEPARTMENTS in @bi/org-api (ADR 0012).
    for (const department of DEPARTMENTS) {
      const made = await asA(() =>
        createTaskTemplate(userDb, deps(), {
          businessUnitId: hotel,
          title: `For ${department}`,
          department,
          priority: 'normal',
          dueInMinutes: 30,
        }),
      );
      expect(isOk(made)).toBe(true);
      expect(
        (await added({ what: { title: 'Do it', department, priority: 'low', dueInMinutes: 5 } }))
          .task.department,
      ).toBe(department);
    }
    expect(
      await refusal(sql`insert into app.task_templates (tenant_id, business_unit_id, title, department, priority, due_in_minutes)
        select tenant_id, business_unit_id, 'Mow the lawn', 'garden', 'normal', 30 from app.task_templates where id = ${towels}`),
    ).toMatchObject({ code: '23514', constraint: 'task_templates_department_check' });
    expect(
      await refusal(sql`insert into app.tasks (tenant_id, business_unit_id, title, department, priority, source, due_at, client_request_id, created_by)
        select tenant_id, business_unit_id, 'Mow the lawn', 'garden', 'normal', 'manual', now(), gen_random_uuid(), ${TASKS_USER_A}::uuid
        from app.task_templates where id = ${towels}`),
    ).toMatchObject({ code: '23514', constraint: 'tasks_department_check' });
  });

  it('accepts the four priorities and the three sources, and no other', async () => {
    // Paired with TASK_PRIORITIES and TASK_SOURCES (ADR 0012).
    for (const priority of TASK_PRIORITIES) {
      expect(
        (await added({ what: { title: 'Do it', department: 'bar', priority, dueInMinutes: 5 } }))
          .task.priority,
      ).toBe(priority);
    }
    for (const source of TASK_SOURCES) {
      expect((await added({ source })).task.source).toBe(source);
    }
    const insert = (priority: string, source: string) =>
      refusal(sql`insert into app.tasks (tenant_id, business_unit_id, title, department, priority, source, due_at, client_request_id, created_by)
        select tenant_id, business_unit_id, 'Do it', 'bar', ${priority}, ${source}, now(), gen_random_uuid(), ${TASKS_USER_A}::uuid
        from app.task_templates where id = ${towels}`);
    expect(await insert('critical', 'manual')).toMatchObject({
      code: '23514',
      constraint: 'tasks_priority_check',
    });
    expect(await insert('normal', 'guest')).toMatchObject({
      code: '23514',
      constraint: 'tasks_source_check',
    });
    expect(
      await refusal(sql`insert into app.task_templates (tenant_id, business_unit_id, title, department, priority, due_in_minutes)
        select tenant_id, business_unit_id, 'Critical thing', 'bar', 'critical', 30 from app.task_templates where id = ${towels}`),
    ).toMatchObject({ code: '23514', constraint: 'task_templates_priority_check' });
  });

  it('keeps every table to its tenant', async () => {
    const { task } = await added({ links: [roomLink()] });
    const seenBy = (as: typeof asA) =>
      as(() =>
        withTenantTx(userDb, async (tx) => {
          const count = async (table: string) => {
            const rows = await tx.execute(sql.raw(`select count(*)::int as n from app.${table}`));
            return (rows[0] as { n: number }).n;
          };
          return {
            templates: await count('task_templates'),
            tasks: await count('tasks'),
            links: await count('task_links'),
          };
        }),
      );
    expect(await seenBy(asA)).toEqual({ templates: 1, tasks: 1, links: 1 });
    expect(await seenBy(asB)).toEqual({ templates: 0, tasks: 0, links: 0 });

    // And through the services: tenant B finds neither the venue nor the task.
    expect(
      await asB(() => withTenantTx(userDb, (tx) => findTaskDetails(tx, deps(), hotel, task.id))),
    ).toBeNull();
    expect(
      await asB(() => startTask(userDb, deps(), { businessUnitId: hotel, taskId: task.id })),
    ).toMatchObject({ error: { kind: 'BusinessUnitNotFound' } });
    expect(
      await asB(() =>
        createTask(userDb, deps(), {
          businessUnitId: hotel,
          clientRequestId: randomUUID(),
          what: { templateId: towels },
        }),
      ),
    ).toMatchObject({ error: { kind: 'BusinessUnitNotFound' } });
  });
});
