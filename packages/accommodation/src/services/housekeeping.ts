import {
  type BusinessUnitId,
  type HousekeepingTaskId,
  type Result,
  type StaffMemberId,
  err,
  getCurrentTenantContext,
  isOk,
  localCalendarDateOf,
  ok,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import type { BusinessUnitSummary } from '@bi/org-api';
import {
  HOUSEKEEPING_ISSUE_MAX_LENGTH,
  type HousekeepingTask,
  type HousekeepingTaskStatus,
  isOpenTask,
  tasksOnBoard,
} from '../domain/housekeeping-task.js';
import { type RoomBoardEntry, buildRoomBoard } from '../domain/room-board.js';
import type { RoomStatus } from '../domain/room.js';
import {
  findHousekeepingTaskById,
  listBoardCandidates,
  lockHousekeepingTaskById,
  writeHousekeepingTaskProgress,
} from '../infrastructure/repositories/housekeeping-repository.js';
import {
  listHoldsFrom,
  lockBooking,
} from '../infrastructure/repositories/reservation-repository.js';
import {
  findRoomById,
  listRoomsOfUnit,
  writeRoomHousekeepingStatus,
} from '../infrastructure/repositories/room-repository.js';
import { listRoomTypesOfUnit } from '../infrastructure/repositories/room-type-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

/** How far back a finished task is looked for. A task older than this is history, not housekeeping's day. */
const BOARD_REACH_MS = 30 * 24 * 60 * 60 * 1000;

/** A task as the board shows it: with its room, who has it, and whether someone is waiting for the room. */
export type HousekeepingBoardTask = {
  readonly task: HousekeepingTask;
  readonly roomNumber: string;
  readonly floor: number;
  readonly roomTypeName: string;
  /** The one status a screen shows for the room: see `roomStatusOf`. */
  readonly roomStatus: RoomStatus;
  /** The staff member it is given to, if they still work at the venue. */
  readonly assigneeName: string | null;
  /** A guest is due into the room today, or was due earlier and has not come. Worked out, stored nowhere. */
  readonly priority: boolean;
};

/** Someone who works at the venue, with their rooms of today. */
export type HousekeepingStaff = {
  readonly id: StaffMemberId;
  readonly name: string;
  /** Tasks given to them that are still to do. */
  readonly open: number;
  /** Tasks given to them that were finished today. */
  readonly finished: number;
};

export type HousekeepingBoard = {
  /** The venue's own calendar date the board is for. */
  readonly today: Date;
  /** Oldest first. */
  readonly tasks: readonly HousekeepingBoardTask[];
  readonly staff: readonly HousekeepingStaff[];
};

/**
 * What housekeeping looks at (docs/modules/accommodation.md,
 * "HousekeepingTask", "The board"): the tasks still to do, those
 * finished or inspected today, those still waiting for an inspection,
 * and the venue's staff with their rooms. Stores nothing. `null` when
 * the unit is not in the caller's tenant.
 *
 * No guest's name is in it.
 */
export async function readHousekeepingBoard(
  tx: TenantTx,
  deps: Pick<AccommodationDeps, 'clock' | 'businessUnits' | 'staff'>,
  businessUnitId: BusinessUnitId,
): Promise<HousekeepingBoard | null> {
  const unit = await deps.businessUnits.findBusinessUnit(tx, businessUnitId);
  if (unit === null) return null;
  const now = deps.clock();
  const today = localCalendarDateOf(now, unit.timeZone);
  const dateOf = (moment: Date) => localCalendarDateOf(moment, unit.timeZone);

  const rooms = await roomEntriesOf(tx, businessUnitId, today);
  const candidates = await listBoardCandidates(
    tx,
    businessUnitId,
    new Date(now.getTime() - BOARD_REACH_MS),
  );
  const shown = tasksOnBoard(
    candidates,
    today,
    dateOf,
    // Clean and empty: once a guest is in the room, or it is out of
    // order, nobody is going to look at how it was left.
    (roomId) => rooms.get(roomId)?.status === 'clean',
  );
  const people = await deps.staff.listStaffAtUnit(tx, businessUnitId);
  const nameOf = new Map(people.map((person) => [person.id, person.name]));

  const finishedToday = (task: HousekeepingTask) =>
    task.completedAt !== null && dateOf(task.completedAt).getTime() === today.getTime();
  return {
    today,
    tasks: shown.flatMap((task) => {
      const entry = rooms.get(task.roomId);
      // A task's room is a room of the venue (a foreign key says so).
      if (entry === undefined) throw new Error(`housekeeping task ${task.id}: its room is missing`);
      return [boardTaskOf(task, entry, today, nameOf)];
    }),
    staff: people.map((person) => ({
      id: person.id,
      name: person.name,
      open: shown.filter((task) => task.assigneeStaffMemberId === person.id && isOpenTask(task))
        .length,
      finished: shown.filter(
        (task) => task.assigneeStaffMemberId === person.id && finishedToday(task),
      ).length,
    })),
  };
}

/** The rooms of one staff member, as "My rooms" shows them. */
export type MyHousekeepingTasks = {
  /** The venue's own calendar date. */
  readonly today: Date;
  /** The staff member, or `null` when they do not work at the venue (then there are no tasks). */
  readonly staffMember: { readonly id: StaffMemberId; readonly name: string } | null;
  /** Still to do, oldest first, then finished today. */
  readonly tasks: readonly HousekeepingBoardTask[];
};

/**
 * The rooms given to one staff member (docs/modules/accommodation.md,
 * "Someone's own rooms"; ADR 0026, decision 17): of the board's tasks,
 * those still to do and those finished today by the venue's date.
 * Which staff member a signed-in user is, the caller says. Stores
 * nothing; `null` when the unit is not in the caller's tenant.
 */
export async function readMyHousekeepingTasks(
  tx: TenantTx,
  deps: Pick<AccommodationDeps, 'clock' | 'businessUnits' | 'staff'>,
  businessUnitId: BusinessUnitId,
  staffMemberId: StaffMemberId,
): Promise<MyHousekeepingTasks | null> {
  const unit = await deps.businessUnits.findBusinessUnit(tx, businessUnitId);
  if (unit === null) return null;
  const board = await readHousekeepingBoard(tx, deps, businessUnitId);
  if (board === null) return null;
  const person = board.staff.find((entry) => entry.id === staffMemberId);
  if (person === undefined) return { today: board.today, staffMember: null, tasks: [] };
  const mine = board.tasks.filter((entry) => entry.task.assigneeStaffMemberId === staffMemberId);
  const finishedToday = (task: HousekeepingTask) =>
    task.completedAt !== null &&
    localCalendarDateOf(task.completedAt, unit.timeZone).getTime() === board.today.getTime();
  return {
    today: board.today,
    staffMember: { id: person.id, name: person.name },
    tasks: [
      ...mine.filter((entry) => isOpenTask(entry.task)),
      ...mine.filter((entry) => !isOpenTask(entry.task) && finishedToday(entry.task)),
    ],
  };
}

/**
 * With `assignedTo`, a task is someone's own only if it is given to
 * that staff member and they still work at the venue; anything else is
 * not found to them (ADR 0026, decision 17).
 */
async function isTheirs(
  tx: TenantTx,
  deps: Pick<AccommodationDeps, 'staff'>,
  businessUnitId: BusinessUnitId,
  task: HousekeepingTask,
  assignedTo: StaffMemberId | undefined,
): Promise<boolean> {
  if (assignedTo === undefined) return true;
  if (task.assigneeStaffMemberId !== assignedTo) return false;
  const people = await deps.staff.listStaffAtUnit(tx, businessUnitId);
  return people.some((person) => person.id === assignedTo);
}

/** Every room of the venue, in use or not, as the reception sees it. */
async function roomEntriesOf(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  today: Date,
): Promise<Map<string, RoomBoardEntry>> {
  const entries = buildRoomBoard(
    await listRoomsOfUnit(tx, businessUnitId),
    await listRoomTypesOfUnit(tx, businessUnitId),
    await listHoldsFrom(tx, businessUnitId, today),
  );
  return new Map(entries.map((entry) => [entry.room.id, entry]));
}

function boardTaskOf(
  task: HousekeepingTask,
  entry: RoomBoardEntry,
  today: Date,
  nameOf: ReadonlyMap<StaffMemberId, string>,
): HousekeepingBoardTask {
  return {
    task,
    roomNumber: entry.room.number,
    floor: entry.room.floor,
    roomTypeName: entry.roomTypeName,
    roomStatus: entry.status,
    assigneeName:
      task.assigneeStaffMemberId === null ? null : (nameOf.get(task.assigneeStaffMemberId) ?? null),
    priority: entry.next !== null && entry.next.arrival.getTime() <= today.getTime(),
  };
}

/** One task as the board shows it, read inside the caller's transaction. */
async function readBoardTask(
  tx: TenantTx,
  deps: Pick<AccommodationDeps, 'clock' | 'staff'>,
  unit: BusinessUnitSummary,
  task: HousekeepingTask,
): Promise<HousekeepingBoardTask> {
  const today = localCalendarDateOf(deps.clock(), unit.timeZone);
  const entry = (await roomEntriesOf(tx, unit.id, today)).get(task.roomId);
  if (entry === undefined) throw new Error(`housekeeping task ${task.id}: its room is missing`);
  const people = await deps.staff.listStaffAtUnit(tx, unit.id);
  return boardTaskOf(task, entry, today, new Map(people.map((person) => [person.id, person.name])));
}

export type HousekeepingTaskNotFoundError = {
  kind: 'HousekeepingTaskNotFound';
  id: HousekeepingTaskId;
};

/** The task is finished: it can no longer be given to someone or started. */
export type HousekeepingTaskNotOpenError = {
  kind: 'HousekeepingTaskNotOpen';
  id: HousekeepingTaskId;
  status: HousekeepingTaskStatus;
};

/**
 *   - `StaffMemberNotAtVenue`: the person named does not work at this
 *     venue, or not any more.
 */
export type AssignHousekeepingTaskError =
  | BusinessUnitGateError
  | HousekeepingTaskNotFoundError
  | HousekeepingTaskNotOpenError
  | { kind: 'StaffMemberNotAtVenue'; staffMemberId: StaffMemberId };

type Deps = Pick<AccommodationDeps, 'clock' | 'businessUnits' | 'staff'>;

/**
 * Give a task to a staff member of the venue, or with `null` to nobody.
 * Only while it is still to do. The assignment is a name on the board:
 * a staff member is not a sign-in account (ADR 0024, "Who cleans, and
 * who says so").
 *
 * Tenant context required.
 */
export async function assignHousekeepingTask(
  db: Database,
  deps: Deps,
  input: {
    businessUnitId: BusinessUnitId;
    taskId: HousekeepingTaskId;
    staffMemberId: StaffMemberId | null;
  },
): Promise<Result<HousekeepingBoardTask, AssignHousekeepingTaskError>> {
  const { businessUnitId, taskId, staffMemberId } = input;
  type Outcome = Result<HousekeepingBoardTask, AssignHousekeepingTaskError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(gate)) return err(gate.error);
    const task = await lockHousekeepingTaskById(tx, businessUnitId, taskId);
    if (task === null) return err({ kind: 'HousekeepingTaskNotFound', id: taskId });
    if (!isOpenTask(task)) {
      return err({ kind: 'HousekeepingTaskNotOpen', id: taskId, status: task.status });
    }
    if (staffMemberId !== null) {
      // Also what keeps the assignee in the tenant: the foreign key does not go through RLS.
      const people = await deps.staff.listStaffAtUnit(tx, businessUnitId);
      if (!people.some((person) => person.id === staffMemberId)) {
        return err({ kind: 'StaffMemberNotAtVenue', staffMemberId });
      }
    }
    const assigned =
      task.assigneeStaffMemberId === staffMemberId
        ? task
        : await writeHousekeepingTaskProgress(tx, taskId, { assigneeStaffMemberId: staffMemberId });
    return ok(await readBoardTask(tx, deps, gate.value, assigned));
  });
}

export type StartHousekeepingTaskError =
  | BusinessUnitGateError
  | HousekeepingTaskNotFoundError
  | HousekeepingTaskNotOpenError;

/**
 * Say that a clean has begun: `pending` becomes `in-progress`. Asked
 * again, nothing changes. The room is still dirty. With `assignedTo`,
 * only a task given to that staff member (see `isTheirs`).
 *
 * Tenant context required.
 */
export async function startHousekeepingTask(
  db: Database,
  deps: Deps,
  input: {
    businessUnitId: BusinessUnitId;
    taskId: HousekeepingTaskId;
    assignedTo?: StaffMemberId;
  },
): Promise<Result<HousekeepingBoardTask, StartHousekeepingTaskError>> {
  const { businessUnitId, taskId } = input;
  type Outcome = Result<HousekeepingBoardTask, StartHousekeepingTaskError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(gate)) return err(gate.error);
    const task = await lockHousekeepingTaskById(tx, businessUnitId, taskId);
    if (task === null || !(await isTheirs(tx, deps, businessUnitId, task, input.assignedTo))) {
      return err({ kind: 'HousekeepingTaskNotFound', id: taskId });
    }
    if (!isOpenTask(task)) {
      return err({ kind: 'HousekeepingTaskNotOpen', id: taskId, status: task.status });
    }
    const started =
      task.status === 'in-progress'
        ? task
        : await writeHousekeepingTaskProgress(tx, taskId, {
            status: 'in-progress',
            startedAt: deps.clock(),
          });
    return ok(await readBoardTask(tx, deps, gate.value, started));
  });
}

/** `InvalidIssue`: the note is empty, padded or too long. */
export type CompleteHousekeepingTaskError =
  | BusinessUnitGateError
  | HousekeepingTaskNotFoundError
  | { kind: 'InvalidIssue' };

/**
 * Say that a room has been cleaned: the task becomes `done` and **the
 * room becomes `clean`**, so a guest can be checked in to it. `issue`
 * is something the clean found, 1 to `HOUSEKEEPING_ISSUE_MAX_LENGTH`
 * characters, already trimmed.
 *
 * A task that is finished already is returned as it is: a second tap
 * changes nothing, and overwrites no issue.
 *
 * Under the venue's booking lock, like every change of a room's state,
 * and then the task's row. Who said so is the signed-in user. With
 * `assignedTo`, only a task given to that staff member (see
 * `isTheirs`). Tenant context required.
 */
export async function completeHousekeepingTask(
  db: Database,
  deps: Deps,
  input: {
    businessUnitId: BusinessUnitId;
    taskId: HousekeepingTaskId;
    issue?: string;
    assignedTo?: StaffMemberId;
  },
): Promise<Result<HousekeepingBoardTask, CompleteHousekeepingTaskError>> {
  const { businessUnitId, taskId } = input;
  const issue = input.issue ?? null;
  if (
    issue !== null &&
    (issue.length === 0 || issue.length > HOUSEKEEPING_ISSUE_MAX_LENGTH || issue !== issue.trim())
  ) {
    return err({ kind: 'InvalidIssue' });
  }
  type Outcome = Result<HousekeepingBoardTask, CompleteHousekeepingTaskError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const ctx = getCurrentTenantContext();
    const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(gate)) return err(gate.error);
    await lockBooking(tx, businessUnitId);
    const task = await lockHousekeepingTaskById(tx, businessUnitId, taskId);
    if (task === null || !(await isTheirs(tx, deps, businessUnitId, task, input.assignedTo))) {
      return err({ kind: 'HousekeepingTaskNotFound', id: taskId });
    }
    if (!isOpenTask(task)) return ok(await readBoardTask(tx, deps, gate.value, task));

    // Two servers' clocks need not agree: a clean is never finished before it began.
    const now = deps.clock();
    const at =
      task.startedAt !== null && now.getTime() < task.startedAt.getTime() ? task.startedAt : now;
    const done = await writeHousekeepingTaskProgress(tx, taskId, {
      status: 'done',
      completedAt: at,
      completedBy: ctx.userId,
      issue,
    });
    await writeRoomHousekeepingStatus(tx, task.roomId, 'clean');
    return ok(await readBoardTask(tx, deps, gate.value, done));
  });
}

/** `HousekeepingTaskNotFinished`: a room is inspected after it is cleaned. */
export type InspectHousekeepingTaskError =
  | BusinessUnitGateError
  | HousekeepingTaskNotFoundError
  | { kind: 'HousekeepingTaskNotFinished'; id: HousekeepingTaskId; status: HousekeepingTaskStatus };

/**
 * Say that a cleaned room has been looked at: `done` becomes
 * `inspected`. Asked again, nothing changes.
 *
 * **The room becomes `inspected` only if it is still as that clean
 * left it**, `clean`. If a guest has come and gone since, the room is
 * dirty again with a task of its own, and this is a record of the old
 * clean and nothing more.
 *
 * Under the venue's booking lock, then the task's row. Tenant context
 * required.
 */
export async function inspectHousekeepingTask(
  db: Database,
  deps: Deps,
  input: { businessUnitId: BusinessUnitId; taskId: HousekeepingTaskId },
): Promise<Result<HousekeepingBoardTask, InspectHousekeepingTaskError>> {
  const { businessUnitId, taskId } = input;
  type Outcome = Result<HousekeepingBoardTask, InspectHousekeepingTaskError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const ctx = getCurrentTenantContext();
    const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(gate)) return err(gate.error);
    await lockBooking(tx, businessUnitId);
    const task = await lockHousekeepingTaskById(tx, businessUnitId, taskId);
    if (task === null) return err({ kind: 'HousekeepingTaskNotFound', id: taskId });
    if (task.status === 'inspected') return ok(await readBoardTask(tx, deps, gate.value, task));
    if (task.status !== 'done' || task.completedAt === null) {
      return err({ kind: 'HousekeepingTaskNotFinished', id: taskId, status: task.status });
    }

    const now = deps.clock();
    const at = now.getTime() < task.completedAt.getTime() ? task.completedAt : now;
    const inspected = await writeHousekeepingTaskProgress(tx, taskId, {
      status: 'inspected',
      inspectedAt: at,
      inspectedBy: ctx.userId,
    });
    const room = await findRoomById(tx, businessUnitId, task.roomId);
    if (room?.housekeepingStatus === 'clean') {
      await writeRoomHousekeepingStatus(tx, task.roomId, 'inspected');
    }
    return ok(await readBoardTask(tx, deps, gate.value, inspected));
  });
}

/** A task of a venue by its id, as the board shows it, or `null`. */
export async function readHousekeepingTask(
  tx: TenantTx,
  deps: Deps,
  businessUnitId: BusinessUnitId,
  id: HousekeepingTaskId,
): Promise<HousekeepingBoardTask | null> {
  const unit = await deps.businessUnits.findBusinessUnit(tx, businessUnitId);
  if (unit === null) return null;
  const task = await findHousekeepingTaskById(tx, businessUnitId, id);
  return task === null ? null : readBoardTask(tx, deps, unit, task);
}
