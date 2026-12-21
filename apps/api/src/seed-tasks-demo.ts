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
  acknowledgeHandoverNote,
  cancelTask,
  completeTask,
  createTask,
  createTaskTemplate,
  isAcknowledged,
  isOpenTask,
  listHandoverNotes,
  listTaskTemplates,
  listTasks,
  reportFault,
  startTask,
  writeHandoverNote,
} from '@bi/tasks';
import { ownerOfEverything } from './access.js';
import { type AboutInput, resolveAbout } from './http/lib/task-subjects.js';
import { moduleRegistry } from './modules.js';

/**
 * Sample tasks for the demo hotel (docs/modules/tasks.md): the kinds of
 * request its reception picks from, a handful of requests around now,
 * two faults and three handover notes, so that the Tasks and
 * Maintenance screens and the lists of a housekeeper and a technician
 * have something on them.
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
const HOUR_MS = 60 * MINUTE_MS;

/**
 * The seed's handover notes. They name rooms and never a guest, and say
 * nothing that depends on the hour. Each is dated so many minutes
 * before the last change of shift.
 *
 * One was read when the shift began, so that both states are on the
 * screen. The others wait to be read, one per department: the seed
 * writes a department's next one whenever none of its own is waiting
 * there, so that the Front desk has a note to show again after someone
 * has read the last (a rehearsal does), and so does housekeeping.
 */
const READ_HANDOVER_NOTE = {
  department: 'front-office',
  minutesBefore: 25,
  text: 'The card terminal at the desk froze twice and was restarted. It works again; call the bank if it happens a third time.',
} as const satisfies { department: Department; minutesBefore: number; text: string };

const UNREAD_HANDOVER_NOTES: readonly {
  department: Department;
  minutesBefore: number;
  /** In the order they are used: the first that is not on the list yet. */
  texts: readonly [string, ...string[]];
}[] = [
  {
    department: 'front-office',
    minutesBefore: 10,
    texts: [
      'Room 305 is waiting for a parcel by courier. When it comes, call the room; do not leave it at the desk.',
      'Room 210 asked for a quieter room if one comes free. Nothing was promised; look again after the departures.',
      'The airport transfer company has a new phone number. It is on the board behind the desk.',
    ],
  },
  {
    department: 'housekeeping',
    minutesBefore: 15,
    texts: [
      'The linen delivery came ten sheets short. Floors 1 and 2 are done; floor 3 waits for the next delivery.',
      'Trolley 2 has a loose wheel and stands by the lift on floor 2. Use trolley 4 until it is fixed.',
    ],
  },
];

/**
 * When a hotel's shifts change, by the venue's own clock, and which
 * shift ends then: the three the hotel's screens offer. The night is
 * the evening shift's. Placeholders, like the kinds of request.
 */
const SHIFT_CHANGES: readonly { hour: number; ended: string }[] = [
  { hour: 6, ended: 'Evening' },
  { hour: 14, ended: 'Morning' },
  { hour: 22, ended: 'Afternoon' },
];

/**
 * The last change of shift at the venue that is at least half an hour
 * past, and the shift that ended then: what the seed's notes are dated
 * by, so that they read as left by the shift before the one now on.
 * Worked out from the venue's hour and minute; on the two days a year
 * the clocks change it can be an hour off, which sample data can bear.
 */
export function lastShiftChange(now: Date, timeZone: string): { at: Date; ended: string } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
    timeZone,
  }).formatToParts(now);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const minutesToday = part('hour') * 60 + part('minute');
  let last = { ago: Number.POSITIVE_INFINITY, ended: '' };
  for (const change of SHIFT_CHANGES) {
    const sinceToday = (minutesToday - change.hour * 60 + 24 * 60) % (24 * 60);
    // A change of the last half hour is too fresh to have been read: yesterday's counts.
    const ago = sinceToday < 30 ? sinceToday + 24 * 60 : sinceToday;
    if (ago < last.ago) last = { ago, ended: change.ended };
  }
  return { at: new Date(now.getTime() - last.ago * MINUTE_MS), ended: last.ended };
}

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
  // By title: each of the two sample faults is reported again when it is no longer there.
  const faultsToDo = new Set<string>();
  for (const { task } of ours) {
    if (localCalendarDateOf(task.dueAt, unit.timeZone).getTime() >= today) {
      if (task.source === 'maintenance') faultsToDo.add(task.title);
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
  //    someone, one the technician is working on. Each only while the
  //    seed's own fault of that title is not still to do: a fault is
  //    due days after it is reported, so on a later day one of the two
  //    can have gone stale while the other stands.
  const LAMP = 'Lamp by the bed does not work';
  const DRAIN = 'Shower drains slowly';
  if (faultsToDo.has(LAMP) && faultsToDo.has(DRAIN)) {
    console.info(`Seed: ${HOTEL} has both sample faults still to do; none added.`);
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
    if (first !== undefined && !faultsToDo.has(LAMP)) {
      await fault(LAMP, 'normal', 35, first);
      reported += 1;
    }
    if (second !== undefined && !faultsToDo.has(DRAIN)) {
      // Reported three hours ago; the technician has been on it for two.
      const drain = await fault(DRAIN, 'high', 180, second, 'Water stands in the tray');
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

  // 6. Handover notes. A note cannot be taken back, and one nobody has
  //    read stays on the list for good: so the seed's own unread notes
  //    of an earlier run are marked as read first. Then each department
  //    gets a note to read while none of the seed's own is waiting
  //    there. A note someone wrote by hand is never touched.
  moment = now;
  const ownNotes = (
    await read((tx) => listHandoverNotes(tx, deps, unitId, { reach: 'all' }))
  ).filter((note) => note.writtenBy === SYSTEM_ACTOR_ID);
  const waitingIn = new Set<Department>();
  for (const note of ownNotes) {
    if (isAcknowledged(note)) continue;
    if (now.getTime() - note.writtenAt.getTime() < 20 * HOUR_MS) {
      waitingIn.add(note.department);
      continue;
    }
    const marked = await asSystem(() =>
      acknowledgeHandoverNote(userDb, deps, {
        businessUnitId: unitId,
        noteId: note.id,
        reach: 'all',
      }),
    );
    if (!isOk(marked)) {
      throw new Error(`Seed: marking a sample handover note failed: ${marked.error.kind}`);
    }
  }

  const change = lastShiftChange(now, unit.timeZone);
  /** Write one of the seed's notes as the shift that ended would have, so long before it ended. */
  const leave = async (department: Department, minutesBefore: number, text: string) => {
    moment = new Date(change.at.getTime() - minutesBefore * MINUTE_MS);
    const made = await asSystem(() =>
      writeHandoverNote(userDb, deps, {
        businessUnitId: unitId,
        clientRequestId: randomUUID(),
        department,
        shift: change.ended,
        text,
      }),
    );
    // The kind only: an error never carries a note's text, and neither does this line.
    if (!isOk(made)) throw new Error(`Seed: a sample handover note failed: ${made.error.kind}`);
    return made.value.note;
  };
  // What is on the list already: unread, or of the last seven days.
  const listed = new Set(ownNotes.map((note) => note.text));
  let left = 0;
  if (!listed.has(READ_HANDOVER_NOTE.text)) {
    const note = await leave(
      READ_HANDOVER_NOTE.department,
      READ_HANDOVER_NOTE.minutesBefore,
      READ_HANDOVER_NOTE.text,
    );
    // Read half an hour later, by the shift that came on.
    moment = new Date(note.writtenAt.getTime() + 30 * MINUTE_MS);
    const marked = await asSystem(() =>
      acknowledgeHandoverNote(userDb, deps, {
        businessUnitId: unitId,
        noteId: note.id,
        reach: 'all',
      }),
    );
    if (!isOk(marked)) {
      throw new Error(`Seed: marking a sample handover note failed: ${marked.error.kind}`);
    }
    left += 1;
  }
  for (const samples of UNREAD_HANDOVER_NOTES) {
    if (waitingIn.has(samples.department)) continue;
    const text = samples.texts.find((candidate) => !listed.has(candidate)) ?? samples.texts[0];
    await leave(samples.department, samples.minutesBefore, text);
    left += 1;
  }
  console.info(
    left === 0
      ? `Seed: ${HOTEL} has a sample handover note to read in each department; none added.`
      : `Seed: ${left} sample handover notes written at ${HOTEL}.`,
  );
  moment = now;
}
