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
import {
  type Department,
  MAX_LIST_LIMIT as ORG_LIST_LIMIT,
  businessUnitLookup,
  createStaffMember,
  findBusinessUnitById,
  listStaffMembers,
  parsePin,
  staffDirectory,
} from '@bi/org';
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
  reportFault,
  startTask,
} from '@bi/tasks';
import { ownerOfEverything } from './access.js';
import { type AboutInput, resolveAbout } from './http/lib/task-subjects.js';
import { moduleRegistry } from './modules.js';

/**
 * Sample tasks for the demo hotel (docs/modules/tasks.md): the kinds of
 * request its reception picks from, a handful of requests around now
 * and two faults, so that the Tasks and Maintenance screens and the
 * lists of a housekeeper and a technician have something on them.
 *
 * Everything goes through the module's own services, and what a task
 * is about through the same check the route uses.
 *
 * **The request types and their times are placeholders**, to be
 * replaced by what a hotel's reception actually gets asked and how
 * fast it answers.
 */

const HOTEL = 'Hotel Dunav';
/** The demo attendant, made by the hotel's seed when the staff PIN is set. */
const DEMO_HOUSEKEEPER = 'Jasna (demo)';
/**
 * The demo technician, made here; the seed links the `+maintenance`
 * sign-in to him (seed-organization.ts). A staff member's name is unique
 * in the tenant, so it must be nobody else's: "Ivan (demo)" is the
 * Lobby bar's waiter (seed-till-demo.ts).
 */
const DEMO_TECHNICIAN = 'Stjepan (demo)';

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
  staffPin: string | undefined,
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

  // 2. A technician, for the faults: made only with the staff PIN, like
  //    every demo staff member, and holding no staff permission (he
  //    repairs; he issues no receipt).
  const everyone = await read((tx) =>
    listStaffMembers(tx, { includeInactive: true }, null, ORG_LIST_LIMIT),
  );
  if (!everyone.staffMembers.some((member) => member.name === DEMO_TECHNICIAN)) {
    if (staffPin === undefined || staffPin === '') {
      console.info(`Seed: BI_DEV_STAFF_PIN is not set, so "${DEMO_TECHNICIAN}" was not created.`);
    } else {
      const pin = parsePin(staffPin);
      // The reason only. A PIN is never printed.
      if (!isOk(pin)) {
        throw new Error(`Seed: BI_DEV_STAFF_PIN is not a valid PIN (${pin.error.reason}).`);
      }
      const made = await asSystem(() =>
        createStaffMember(userDb, {
          name: DEMO_TECHNICIAN,
          pin: pin.value,
          businessUnitIds: [unitId],
        }),
      );
      if (!isOk(made)) {
        throw new Error(`Seed: staff member "${DEMO_TECHNICIAN}" failed: ${made.error.kind}`);
      }
      console.info(`Seed: created staff member "${DEMO_TECHNICIAN}" at "${HOTEL}".`);
    }
  }

  // 3. Yesterday's sample tasks that nobody did are cancelled, so that
  //    a seed run on a later day does not leave the lists full of work
  //    days overdue. Only the seed's own: a task someone added by hand
  //    is never touched.
  const unit = await read((tx) => findBusinessUnitById(tx, unitId));
  if (unit === null) throw new Error(`Seed: "${HOTEL}" vanished.`);
  const today = localCalendarDateOf(now, unit.timeZone).getTime();
  const ours = (await read((tx) => listTasks(tx, deps, unitId))).filter(
    ({ task }) => task.createdBy === SYSTEM_ACTOR_ID && isOpenTask(task),
  );
  let stale = 0;
  let requestsToDo = 0;
  let faultsToDo = 0;
  for (const { task } of ours) {
    if (localCalendarDateOf(task.dueAt, unit.timeZone).getTime() >= today) {
      if (task.source === 'maintenance') faultsToDo += 1;
      else requestsToDo += 1;
      continue;
    }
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
  if (stale > 0)
    console.info(`Seed: ${stale} sample tasks of an earlier day cancelled at ${HOTEL}.`);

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
  const people = await read((tx) => staffDirectory.listStaffAtUnit(tx, unitId));
  const named = (name: string) => people.find((person) => person.name === name);

  type Stay = (typeof inHouse)[number];
  /** What a task is about, checked the way the routes check it. */
  const resolve = async (what: string, about: AboutInput[]) => {
    const resolved = await read((tx) =>
      resolveAbout(tx, { modules: moduleRegistry, unit, access: ownerOfEverything() }, about),
    );
    if (!isOk(resolved)) {
      throw new Error(
        `Seed: "${what}" is about something that cannot be named: ${JSON.stringify(resolved.error)}`,
      );
    }
    return resolved.value;
  };
  const [first, second, third] = inHouse;

  // 4. A handful of requests around now: for guests in the house, for
  //    an arrival of today, and one for the reception itself. Only
  //    while none of the seed's own requests is still to do.
  if (requestsToDo > 0) {
    console.info(`Seed: ${HOTEL} has sample requests still to do; none added.`);
  } else {
    const day = new Date(today);
    const arrivingToday = (await page(['confirmed'], day, day)).reservations.filter(
      (r) => r.reservation.arrival.getTime() === today,
    );
    const housekeeper = named(DEMO_HOUSEKEEPER);
    const about = (stay: Stay): AboutInput[] => [
      { kind: 'room', id: stay.reservation.roomId },
      { kind: 'reservation', id: stay.reservation.id },
    ];

    /** Add a request as it would have been added `minutesAgo`. */
    const add = async (
      title: string,
      minutesAgo: number,
      options: { detail?: string; about?: AboutInput[] } = {},
    ) => {
      const template = templates.get(title);
      if (template === undefined) throw new Error(`Seed: no request type "${title}".`);
      moment = new Date(now.getTime() - minutesAgo * MINUTE_MS);
      const resolved = await resolve(title, options.about ?? []);
      const made = await asSystem(() =>
        createTask(userDb, deps, {
          businessUnitId: unitId,
          clientRequestId: randomUUID(),
          what: { templateId: template.id },
          ...(options.detail === undefined ? {} : { detail: options.detail }),
          source: resolved.forGuest ? 'guest-request' : 'manual',
          links: resolved.links,
        }),
      );
      if (!isOk(made)) {
        throw new Error(`Seed: request "${title}" failed: ${JSON.stringify(made.error)}`);
      }
      return made.value.task;
    };

    let added = 0;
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
    console.info(`Seed: ${added} sample requests added at ${HOTEL}.`);
  }

  // 5. Two faults, in rooms with a guest in them: one that waits for
  //    someone, one the technician is working on. Only while none of
  //    the seed's own faults is still to do.
  if (faultsToDo > 0) {
    console.info(`Seed: ${HOTEL} has sample faults still to do; none added.`);
  } else {
    const technician = named(DEMO_TECHNICIAN);
    /** Report a fault in a stay's room as it would have been reported `minutesAgo`. */
    const fault = async (
      title: string,
      priority: TaskPriority,
      minutesAgo: number,
      stay: Stay,
      detail?: string,
    ) => {
      moment = new Date(now.getTime() - minutesAgo * MINUTE_MS);
      const resolved = await resolve(title, [{ kind: 'room', id: stay.reservation.roomId }]);
      const made = await asSystem(() =>
        reportFault(userDb, deps, {
          businessUnitId: unitId,
          clientRequestId: randomUUID(),
          title,
          priority,
          ...(detail === undefined ? {} : { detail }),
          links: resolved.links,
        }),
      );
      if (!isOk(made)) {
        throw new Error(`Seed: fault "${title}" failed: ${JSON.stringify(made.error)}`);
      }
      return made.value.task;
    };

    let reported = 0;
    if (first !== undefined) {
      await fault('Lamp by the bed does not work', 'normal', 35, first);
      reported += 1;
    }
    if (second !== undefined) {
      // Reported three hours ago; the technician has been on it for two.
      const drain = await fault(
        'Shower drains slowly',
        'high',
        180,
        second,
        'Water stands in the tray',
      );
      if (technician !== undefined) {
        moment = new Date(now.getTime() - 120 * MINUTE_MS);
        const started = await asSystem(() =>
          startTask(userDb, deps, {
            businessUnitId: unitId,
            taskId: drain.id,
            as: { staffMemberId: technician.id, departments: ['maintenance'] },
          }),
        );
        if (!isOk(started)) {
          throw new Error(`Seed: starting a sample fault failed: ${JSON.stringify(started.error)}`);
        }
      }
      reported += 1;
    }
    console.info(`Seed: ${reported} sample faults reported at ${HOTEL}.`);
  }
  moment = now;
}
