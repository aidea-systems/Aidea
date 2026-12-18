import { randomUUID } from 'node:crypto';
import { listReservations } from '@bi/accommodation';
import {
  type BusinessUnitId,
  SYSTEM_ACTOR_ID,
  isOk,
  localCalendarDateOf,
  runWithTenantContext,
} from '@bi/core';
import { type Database, type TenantTx, withExplicitTenant } from '@bi/db';
import { type Department, businessUnitLookup, findBusinessUnitById, staffDirectory } from '@bi/org';
import {
  type TaskPriority,
  type TaskTemplate,
  type TasksDeps,
  cancelTask,
  completeTask,
  createTask,
  createTaskTemplate,
  isOpenTask,
  listTaskTemplates,
  listTasks,
} from '@bi/tasks';
import { ownerOfEverything } from './access.js';
import { type AboutInput, resolveAbout } from './http/lib/task-subjects.js';
import { moduleRegistry } from './modules.js';

/**
 * Sample tasks for the demo hotel (docs/modules/tasks.md): the kinds of
 * request its reception picks from, and a handful of requests around
 * now, so that the Tasks screen and a housekeeper's own list have
 * something on them.
 *
 * Everything goes through the module's own services, and what a task
 * is about through the same check the route uses.
 *
 * **The request types and their times are placeholders**, to be
 * replaced by what a hotel's reception actually gets asked and how
 * fast it answers.
 */

const HOTEL = 'Hotel Dunav';
/** The demo attendant, made by the till seed when the staff PIN is set. */
const DEMO_HOUSEKEEPER = 'Jasna (demo)';

type TemplateSeed = {
  title: string;
  department: Department;
  priority: TaskPriority;
  dueInMinutes: number;
};

/** In the order the reception is offered them. */
const TEMPLATES: readonly TemplateSeed[] = [
  { title: 'Extra towels', department: 'housekeeping', priority: 'normal', dueInMinutes: 15 },
  { title: 'Extra pillow', department: 'housekeeping', priority: 'normal', dueInMinutes: 15 },
  { title: 'Extra blanket', department: 'housekeeping', priority: 'normal', dueInMinutes: 15 },
  { title: 'Toiletries', department: 'housekeeping', priority: 'normal', dueInMinutes: 15 },
  { title: 'Baby cot', department: 'housekeeping', priority: 'high', dueInMinutes: 30 },
  {
    title: 'Iron and ironing board',
    department: 'housekeeping',
    priority: 'normal',
    dueInMinutes: 20,
  },
  { title: 'Clean the room now', department: 'housekeeping', priority: 'high', dueInMinutes: 30 },
  { title: 'Change the linen', department: 'housekeeping', priority: 'normal', dueInMinutes: 60 },
  {
    title: 'Luggage to the room',
    department: 'front-office',
    priority: 'normal',
    dueInMinutes: 10,
  },
  { title: 'Call a taxi', department: 'front-office', priority: 'normal', dueInMinutes: 10 },
  {
    title: 'Arrange a late check-out',
    department: 'front-office',
    priority: 'low',
    dueInMinutes: 120,
  },
];

const MINUTE_MS = 60_000;

export async function seedTasksDemo(
  userDb: Database,
  tenantId: string,
  unitIds: ReadonlyMap<string, BusinessUnitId>,
  now: Date,
): Promise<void> {
  const unitId = unitIds.get(HOTEL);
  if (unitId === undefined) {
    throw new Error(`Seed: the venue "${HOTEL}" does not exist.`);
  }

  const asSystem = <T>(fn: () => Promise<T>): Promise<T> =>
    runWithTenantContext({ tenantId, userId: SYSTEM_ACTOR_ID, roles: [] }, fn);
  const read = <T>(fn: (tx: TenantTx) => Promise<T>): Promise<T> =>
    withExplicitTenant(userDb, tenantId, SYSTEM_ACTOR_ID, fn);

  // The clock the services read: moved back for a request made a while ago.
  let moment = now;
  const deps: TasksDeps = {
    clock: () => moment,
    businessUnits: businessUnitLookup,
    staff: staffDirectory,
  };

  // 1. The request types, each only if the venue has none by that title.
  const existing = new Set(
    (await read((tx) => listTaskTemplates(tx, unitId))).map((t) => t.title.toLowerCase()),
  );
  for (const [sortOrder, seed] of TEMPLATES.entries()) {
    if (existing.has(seed.title.toLowerCase())) continue;
    const made = await asSystem(() =>
      createTaskTemplate(userDb, deps, { businessUnitId: unitId, ...seed, sortOrder }),
    );
    // A deactivated template of that title counts as there.
    if (!isOk(made) && made.error.kind !== 'TaskTemplateTitleAlreadyExists') {
      throw new Error(`Seed: request type "${seed.title}" failed: ${JSON.stringify(made.error)}`);
    }
  }
  const templates = new Map<string, TaskTemplate>(
    (await read((tx) => listTaskTemplates(tx, unitId))).map((t) => [t.title, t]),
  );
  console.info(`Seed: ${HOTEL} offers ${templates.size} kinds of request.`);

  // 2. Yesterday's sample requests that nobody did are cancelled, so
  //    that a seed run on a later day does not leave the list full of
  //    requests days overdue. Only the seed's own: a task someone
  //    added by hand is never touched.
  const unit = await read((tx) => findBusinessUnitById(tx, unitId));
  if (unit === null) throw new Error(`Seed: "${HOTEL}" vanished.`);
  const today = localCalendarDateOf(now, unit.timeZone).getTime();
  const ours = (await read((tx) => listTasks(tx, deps, unitId))).filter(
    ({ task }) => task.createdBy === SYSTEM_ACTOR_ID && isOpenTask(task),
  );
  let stale = 0;
  for (const { task } of ours) {
    if (localCalendarDateOf(task.dueAt, unit.timeZone).getTime() >= today) continue;
    const cancelled = await asSystem(() =>
      cancelTask(userDb, deps, {
        businessUnitId: unitId,
        taskId: task.id,
        reason: 'Sample data from an earlier day',
      }),
    );
    if (!isOk(cancelled)) {
      throw new Error(
        `Seed: cancelling a stale sample task failed: ${JSON.stringify(cancelled.error)}`,
      );
    }
    stale += 1;
  }
  if (ours.length > stale) {
    console.info(`Seed: ${HOTEL} has sample requests still to do; none added.`);
    return;
  }

  // 3. A handful of requests around now: for guests in the house, for
  //    an arrival of today, and one for the reception itself.
  const page = (statuses: readonly ('in-house' | 'confirmed')[], from?: Date, to?: Date) =>
    read((tx) =>
      listReservations(
        tx,
        unitId,
        { statuses, ...(from ? { from } : {}), ...(to ? { to } : {}) },
        null,
        50,
      ),
    );
  const inHouse = (await page(['in-house'])).reservations;
  const day = new Date(today);
  const arrivingToday = (await page(['confirmed'], day, day)).reservations.filter(
    (r) => r.reservation.arrival.getTime() === today,
  );
  const housekeeper = (await read((tx) => staffDirectory.listStaffAtUnit(tx, unitId))).find(
    (person) => person.name === DEMO_HOUSEKEEPER,
  );

  type Stay = (typeof inHouse)[number];
  const about = (stay: Stay): AboutInput[] => [
    { kind: 'room', id: stay.reservation.roomId },
    { kind: 'reservation', id: stay.reservation.id },
  ];

  /** Add a request as it would have been added `minutesAgo`; `null` when its room or stay cannot be named. */
  const add = async (
    title: string,
    minutesAgo: number,
    options: { detail?: string; about?: AboutInput[] } = {},
  ) => {
    const template = templates.get(title);
    if (template === undefined) throw new Error(`Seed: no request type "${title}".`);
    moment = new Date(now.getTime() - minutesAgo * MINUTE_MS);
    const resolved = await read((tx) =>
      resolveAbout(
        tx,
        { modules: moduleRegistry, unit, access: ownerOfEverything() },
        options.about ?? [],
      ),
    );
    if (!isOk(resolved)) {
      throw new Error(
        `Seed: "${title}" is about something that cannot be named: ${JSON.stringify(resolved.error)}`,
      );
    }
    const made = await asSystem(() =>
      createTask(userDb, deps, {
        businessUnitId: unitId,
        clientRequestId: randomUUID(),
        what: { templateId: template.id },
        ...(options.detail === undefined ? {} : { detail: options.detail }),
        source: resolved.value.forGuest ? 'guest-request' : 'manual',
        links: resolved.value.links,
      }),
    );
    if (!isOk(made)) {
      throw new Error(`Seed: request "${title}" failed: ${JSON.stringify(made.error)}`);
    }
    return made.value.task;
  };

  let added = 0;
  const [first, second, third] = inHouse;
  if (first !== undefined) {
    await add('Extra towels', 4, { detail: '2', about: about(first) });
    added += 1;
  }
  if (second !== undefined) {
    // Asked forty minutes ago and brought twenty-five minutes ago.
    const pillow = await add('Extra pillow', 40, { about: about(second) });
    moment = new Date(now.getTime() - 25 * MINUTE_MS);
    const done = await asSystem(() =>
      completeTask(userDb, deps, {
        businessUnitId: unitId,
        taskId: pillow.id,
        ...(housekeeper === undefined
          ? {}
          : { as: { staffMemberId: housekeeper.id, departments: ['housekeeping'] } }),
      }),
    );
    if (!isOk(done)) {
      throw new Error(`Seed: finishing a sample request failed: ${JSON.stringify(done.error)}`);
    }
    added += 1;
  }
  if (third !== undefined) {
    // Due twenty minutes after it was asked, fifty minutes ago: overdue.
    await add('Iron and ironing board', 50, { about: about(third) });
    added += 1;
  }
  const arrival = arrivingToday[0];
  if (arrival !== undefined) {
    await add('Baby cot', 10, { detail: 'Before the guests arrive', about: about(arrival) });
    added += 1;
  }
  await add('Arrange a late check-out', 15, { detail: 'Until 14:00, if the room allows' });
  added += 1;
  moment = now;

  console.info(
    `Seed: ${added} sample requests added at ${HOTEL}${stale > 0 ? `; ${stale} from an earlier day cancelled` : ''}.`,
  );
}
