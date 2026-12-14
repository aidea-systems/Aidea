import type { BusinessUnitId, RoomId, RoomReservationId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import type { HousekeepingTask } from '../domain/housekeeping-task.js';
import {
  insertHousekeepingTask,
  lockNewestTaskOfRoom,
  lockOpenTaskOfRoom,
  writeHousekeepingTaskProgress,
} from '../infrastructure/repositories/housekeeping-repository.js';

/**
 * What keeps a room's cleaning state and its housekeeping task in step
 * (docs/modules/accommodation.md, "HousekeepingTask"): **a room is
 * dirty exactly when it has a task that is still to do.** Every place
 * that changes a room's cleaning state other than through a task calls
 * one of these two, in the same transaction.
 *
 * Both are called **under the venue's booking lock**, which everything
 * that changes a room's state holds.
 */

type Actor = { tenantId: string; userId: string };

/**
 * A room has just become dirty: a guest left it, it came back into
 * service, or someone said so. It gets a task, unless it has one that
 * is still to do. `reservationId` is the stay that left it, if one did.
 */
export async function roomNeedsCleaning(
  tx: TenantTx,
  actor: Actor,
  room: { businessUnitId: BusinessUnitId; roomId: RoomId; reservationId: RoomReservationId | null },
): Promise<HousekeepingTask> {
  const waiting = await lockOpenTaskOfRoom(tx, room.roomId);
  if (waiting !== null) return waiting;
  return insertHousekeepingTask(tx, {
    tenantId: actor.tenantId,
    businessUnitId: room.businessUnitId,
    roomId: room.roomId,
    kind: 'checkout',
    reservationId: room.reservationId,
    createdBy: actor.userId,
  });
}

/**
 * A room was said to be clean, or inspected, by hand and not through
 * its task: the task that was still to do moves with it. `clean`
 * finishes it; `inspected` finishes and inspects it.
 *
 * A room with no such task had nothing to clean. If it is said to be
 * inspected and its last clean still waits for its inspection, that
 * clean is inspected; otherwise nothing is written.
 */
export async function roomCleanedByHand(
  tx: TenantTx,
  actor: Actor,
  roomId: RoomId,
  state: 'clean' | 'inspected',
  now: Date,
): Promise<void> {
  const waiting = await lockOpenTaskOfRoom(tx, roomId);
  if (waiting === null) {
    if (state !== 'inspected') return;
    const last = await lockNewestTaskOfRoom(tx, roomId);
    if (last === null || last.status !== 'done' || last.completedAt === null) return;
    await writeHousekeepingTaskProgress(tx, last.id, {
      status: 'inspected',
      inspectedAt: now.getTime() < last.completedAt.getTime() ? last.completedAt : now,
      inspectedBy: actor.userId,
    });
    return;
  }
  // Two servers' clocks need not agree: a clean is never finished before it began.
  const at =
    waiting.startedAt !== null && now.getTime() < waiting.startedAt.getTime()
      ? waiting.startedAt
      : now;
  await writeHousekeepingTaskProgress(tx, waiting.id, {
    status: state === 'clean' ? 'done' : 'inspected',
    completedAt: at,
    completedBy: actor.userId,
    ...(state === 'inspected' ? { inspectedAt: at, inspectedBy: actor.userId } : {}),
  });
}
