import {
  findReservationById,
  findRoomById,
  formatReservationCode,
  holdsRoom,
} from '@bi/accommodation';
import {
  type InvalidIdError,
  type ModuleRegistry,
  type Result,
  type RoomId,
  err,
  isOk,
  ok,
  parseRoomId,
  parseRoomReservationId,
} from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type BusinessUnit, type UnitPlace, checkModuleAccess } from '@bi/org';
import type { TaskLink, TaskSubject } from '@bi/tasks';
import { type CallerAccess, type Permission, mayAtUnit } from '../../access.js';

/**
 * What a task can be about (ADR 0028, decision 3).
 *
 * The `tasks` module does not depend on the modules whose things a task
 * names, and they do not depend on it. This file is where the two meet:
 * `apps/api` is the composition root and the only place that may know
 * both. For each kind it says which module owns the thing, what more
 * than the task's own permission the caller needs to link it, whether a
 * task about it was asked by a guest, and whether a person doing the
 * work may see the link. `resolveAbout` finds the thing through the
 * owning module's exported reads and gives the link its label.
 *
 * **This file checks and labels a link. It writes nothing**: only
 * `tasks` writes.
 *
 * Adding a kind is a line in `TASK_SUBJECTS` and a branch in
 * `resolveAbout`.
 */
export const TASK_SUBJECT_KINDS = ['room', 'reservation'] as const;
export type TaskSubjectKind = (typeof TASK_SUBJECT_KINDS)[number];

type SubjectDefinition = {
  /** The module that owns the thing. It must be switched on for the venue. */
  readonly moduleKey: string;
  /** What the caller needs, beyond the task's own permission, to link it or to ask for its tasks. */
  readonly permission: Permission | null;
  /** A task about it is one a guest asked for. */
  readonly forGuest: boolean;
  /** A person who does the work, and does not manage it, may see the link. */
  readonly shownToWorker: boolean;
};

export const TASK_SUBJECTS: Readonly<Record<TaskSubjectKind, SubjectDefinition>> = {
  // A room's number is what the person doing the work goes by.
  room: { moduleKey: 'accommodation', permission: null, forGuest: false, shownToWorker: true },
  // A stay leads to a guest: only for those who may read reservations,
  // and never for the person doing the work (ADR 0028, decision 6).
  reservation: {
    moduleKey: 'accommodation',
    permission: 'reception.read',
    forGuest: true,
    shownToWorker: false,
  },
};

/** One thing a request says a task is about. */
export type AboutInput = { readonly kind: TaskSubjectKind; readonly id: string };

/**
 *   - `DuplicateAboutKind`: two things of one kind; a task has one.
 *   - `InvalidAboutId`: the id is not one.
 *   - `ModuleNotEnabled`: the module that owns the thing is off here.
 *   - `NotPermitted`: the caller may not link a thing of this kind.
 *   - `AboutNotFound`: no such thing in this venue (a room that was
 *     deactivated counts as not there).
 *   - `ReservationNotCurrent`: the stay is over, cancelled or never
 *     came; nothing can be asked for it any more.
 *   - `ReservationNotInRoom`: a room and a stay were named, and the
 *     stay holds another room.
 */
export type ResolveAboutError =
  | { kind: 'DuplicateAboutKind'; aboutKind: TaskSubjectKind }
  | { kind: 'InvalidAboutId'; aboutKind: TaskSubjectKind; details: InvalidIdError }
  | { kind: 'ModuleNotEnabled'; moduleKey: string }
  | { kind: 'NotPermitted'; permission: Permission }
  | { kind: 'AboutNotFound'; aboutKind: TaskSubjectKind; id: string }
  | { kind: 'ReservationNotCurrent'; id: string; status: string }
  | { kind: 'ReservationNotInRoom'; id: string };

export type ResolvedAbout = {
  /** The links to write with the task, each with its label. */
  readonly links: readonly TaskLink[];
  /** Whether the task was asked by a guest. */
  readonly forGuest: boolean;
};

export type AboutContext = {
  readonly modules: ModuleRegistry;
  readonly unit: BusinessUnit;
  readonly access: CallerAccess;
};

/** Who is asking, and at which venue: all that deciding what they may see needs. */
export type AboutReader = { readonly unit: UnitPlace; readonly access: CallerAccess };

/** May the caller name a thing of this kind, and is its module on here? */
async function gate(
  tx: TenantTx,
  ctx: AboutContext,
  kind: TaskSubjectKind,
): Promise<Result<SubjectDefinition, ResolveAboutError>> {
  const definition = TASK_SUBJECTS[kind];
  if (definition.permission !== null && !mayAtUnit(ctx.access, definition.permission, ctx.unit)) {
    return err({ kind: 'NotPermitted', permission: definition.permission });
  }
  const on = await checkModuleAccess(
    tx,
    { modules: ctx.modules },
    ctx.unit.id,
    definition.moduleKey,
  );
  if (!isOk(on)) return err({ kind: 'ModuleNotEnabled', moduleKey: definition.moduleKey });
  return ok(definition);
}

/**
 * Check what a new task is said to be about, and label it. `err` means
 * nothing may be written.
 */
export async function resolveAbout(
  tx: TenantTx,
  ctx: AboutContext,
  about: readonly AboutInput[],
): Promise<Result<ResolvedAbout, ResolveAboutError>> {
  const seen = new Set<TaskSubjectKind>();
  for (const entry of about) {
    if (seen.has(entry.kind)) return err({ kind: 'DuplicateAboutKind', aboutKind: entry.kind });
    seen.add(entry.kind);
  }

  const links: TaskLink[] = [];
  let roomId: RoomId | null = null;

  const room = about.find((entry) => entry.kind === 'room');
  if (room !== undefined) {
    const allowed = await gate(tx, ctx, 'room');
    if (!isOk(allowed)) return err(allowed.error);
    const id = parseRoomId(room.id);
    if (!isOk(id)) return err({ kind: 'InvalidAboutId', aboutKind: 'room', details: id.error });
    const found = await findRoomById(tx, ctx.unit.id, id.value);
    if (found === null || !found.isActive) {
      return err({ kind: 'AboutNotFound', aboutKind: 'room', id: room.id });
    }
    roomId = found.id;
    links.push({
      moduleKey: allowed.value.moduleKey,
      kind: 'room',
      refId: found.id,
      label: found.number,
    });
  }

  const reservation = about.find((entry) => entry.kind === 'reservation');
  if (reservation !== undefined) {
    const allowed = await gate(tx, ctx, 'reservation');
    if (!isOk(allowed)) return err(allowed.error);
    const id = parseRoomReservationId(reservation.id);
    if (!isOk(id)) {
      return err({ kind: 'InvalidAboutId', aboutKind: 'reservation', details: id.error });
    }
    const found = await findReservationById(tx, ctx.unit.id, id.value);
    if (found === null) {
      return err({ kind: 'AboutNotFound', aboutKind: 'reservation', id: reservation.id });
    }
    // Booked, confirmed or in the house: the stays that hold a room.
    if (!holdsRoom(found.status)) {
      return err({ kind: 'ReservationNotCurrent', id: reservation.id, status: found.status });
    }
    if (roomId !== null && found.roomId !== roomId) {
      return err({ kind: 'ReservationNotInRoom', id: reservation.id });
    }
    links.push({
      moduleKey: allowed.value.moduleKey,
      kind: 'reservation',
      refId: found.id,
      label: formatReservationCode(found.number),
    });
  }

  return ok({
    links,
    forGuest: about.some((entry) => TASK_SUBJECTS[entry.kind].forGuest),
  });
}

/**
 * The thing a list of tasks is asked about, if the caller may ask: the
 * same permission that linking it needs. The id's shape is checked; that
 * the thing exists is not, because a list about nothing is empty.
 */
export function subjectToListBy(
  ctx: AboutReader,
  about: AboutInput,
): Result<TaskSubject, ResolveAboutError> {
  const definition = TASK_SUBJECTS[about.kind];
  if (definition.permission !== null && !mayAtUnit(ctx.access, definition.permission, ctx.unit)) {
    return err({ kind: 'NotPermitted', permission: definition.permission });
  }
  // Each kind's own parser; from here on the id is only compared, so its brand is dropped.
  const id: Result<string, InvalidIdError> =
    about.kind === 'room' ? parseRoomId(about.id) : parseRoomReservationId(about.id);
  if (!isOk(id)) return err({ kind: 'InvalidAboutId', aboutKind: about.kind, details: id.error });
  return ok({ moduleKey: definition.moduleKey, kind: about.kind, refId: id.value });
}

/** The kind's definition behind a stored link, or `undefined` for a link this file no longer knows. */
function definitionOf(link: TaskLink): SubjectDefinition | undefined {
  const kind = TASK_SUBJECT_KINDS.find((k) => k === link.kind);
  if (kind === undefined) return undefined;
  const definition = TASK_SUBJECTS[kind];
  return definition.moduleKey === link.moduleKey ? definition : undefined;
}

/**
 * Of a task's links, those a person doing the work may see (a room,
 * never a stay). A link of a kind this file does not know is left out.
 */
export function linksShownToWorker(links: readonly TaskLink[]): TaskLink[] {
  return links.filter((link) => definitionOf(link)?.shownToWorker === true);
}

/**
 * Of a task's links, those this caller may see: every link whose kind
 * needs no further permission, and the others only with it. So a
 * manager without the reception's permission reads a guest's request
 * with its room and without its stay.
 */
export function linksShownTo(ctx: AboutReader, links: readonly TaskLink[]): TaskLink[] {
  return links.filter((link) => {
    const definition = definitionOf(link);
    if (definition === undefined) return false;
    return definition.permission === null || mayAtUnit(ctx.access, definition.permission, ctx.unit);
  });
}
