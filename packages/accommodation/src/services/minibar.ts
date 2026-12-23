import {
  type BusinessUnitId,
  type MinibarItemId,
  type Result,
  type RoomId,
  type RoomReservationId,
  err,
  getCurrentTenantContext,
  isOk,
  isValidUuid,
  localCalendarDateOf,
  multiply,
  ok,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import {
  MINIBAR_LATE_DAYS,
  MINIBAR_QUANTITY_MAX,
  type MinibarCheck,
  type MinibarItem,
  minibarChargeDescription,
} from '../domain/minibar.js';
import type { Reservation } from '../domain/reservation.js';
import type { Room } from '../domain/room.js';
import { isStanding } from '../domain/stay-invoice.js';
import {
  findBillSettings,
  listStayInvoices,
  newStayChargeRequestId,
} from '../infrastructure/repositories/bill-repository.js';
import { findLastStayThatLeftRoom } from '../infrastructure/repositories/found-item-repository.js';
import {
  findMinibarCheckByClientRequestId,
  insertMinibarCheck,
  isMinibarCheckRequestRaceViolation,
  listMinibarChecksOfStays,
  listMinibarItemRows,
} from '../infrastructure/repositories/minibar-repository.js';
import {
  listHoldsFrom,
  lockReservationById,
} from '../infrastructure/repositories/reservation-repository.js';
import { findRoomById, listRoomsOfUnit } from '../infrastructure/repositories/room-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import {
  type BillAlreadyInvoicedError,
  type BillNotSetUpError,
  putChargeOnBill,
} from './guest-bill.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

/**
 * Recording what was used of a minibar (docs/modules/accommodation.md,
 * "The minibar"; ADR 0025, "The minibar, from the housekeeper's
 * phone"). Whoever records it is told no guest, no bill and no amount.
 */

type Deps = Pick<AccommodationDeps, 'clock' | 'businessUnits'>;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A room whose guest leaves today, or was due out earlier. */
export type MinibarRoom = {
  readonly room: Pick<Room, 'id' | 'number' | 'floor'>;
  /** When this stay's minibar was last checked today; `null` when it was not. */
  readonly checkedAt: Date | null;
};

/** The rooms to check today, by number, and what the minibar offers. `null` for a unit that is not the tenant's. */
export async function readMinibarRooms(
  tx: TenantTx,
  deps: Deps,
  businessUnitId: BusinessUnitId,
): Promise<{ rooms: MinibarRoom[]; items: MinibarItem[] } | null> {
  const unit = await deps.businessUnits.findBusinessUnit(tx, businessUnitId);
  if (unit === null) return null;
  const today = localCalendarDateOf(deps.clock(), unit.timeZone);
  const leaving = new Map(
    (await listHoldsFrom(tx, businessUnitId, today))
      .filter((stay) => leavesBy(stay, today))
      .map((stay) => [stay.roomId, stay.id]),
  );
  const checks = await listMinibarChecksOfStays(tx, businessUnitId, [...leaving.values()]);
  const rooms = (await listRoomsOfUnit(tx, businessUnitId)).flatMap((room): MinibarRoom[] => {
    const stay = leaving.get(room.id);
    if (stay === undefined) return [];
    const check = checks.find(
      (entry) =>
        entry.reservationId === stay &&
        entry.roomId === room.id &&
        localCalendarDateOf(entry.checkedAt, unit.timeZone).getTime() === today.getTime(),
    );
    return [
      {
        room: { id: room.id, number: room.number, floor: room.floor },
        checkedAt: check?.checkedAt ?? null,
      },
    ];
  });
  return { rooms, items: await listMinibarItemRows(tx, businessUnitId) };
}

const leavesBy = (stay: Reservation, today: Date): boolean =>
  stay.status === 'in-house' && stay.departure.getTime() <= today.getTime();

/** A stay's last check, or `null`; and whether the venue has a minibar list at all. */
export async function readLastMinibarCheck(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  reservationId: RoomReservationId,
): Promise<{ offered: boolean; lastCheck: MinibarCheck | null }> {
  const items = await listMinibarItemRows(tx, businessUnitId);
  const [last] = await listMinibarChecksOfStays(tx, businessUnitId, [reservationId]);
  return { offered: items.length > 0, lastCheck: last ?? null };
}

/**
 *   - `NoStayForMinibar`: the guest in the room does not leave today,
 *     or nobody left it lately. Nothing is charged to a guess.
 *   - `MinibarItemNotOffered`: not an item of the venue, or switched off.
 */
export type RecordMinibarCheckError =
  | BusinessUnitGateError
  | BillNotSetUpError
  | BillAlreadyInvoicedError
  | { kind: 'RoomNotFound'; id: RoomId }
  | { kind: 'NoStayForMinibar'; roomId: RoomId; roomNumber: string }
  | { kind: 'MinibarItemNotOffered'; id: MinibarItemId }
  | { kind: 'DepartmentNotSetUp'; department: 'minibar' };

export type RecordedMinibarCheck = {
  readonly check: MinibarCheck;
  readonly roomNumber: string;
  readonly repeated: boolean;
};

/**
 * Record what was used of a room's minibar, or with an empty `used`
 * that nothing was. The server finds the stay and works out the
 * amounts. One transaction: the check and a charge per item, or
 * neither.
 *
 * Under the reservation's row, so that it and a payment of the same
 * stay happen in turn. Safe to repeat by `clientRequestId`, also for
 * two copies that race.
 *
 * A `clientRequestId` that is no UUID, a quantity that is not a whole
 * number from 1 to `MINIBAR_QUANTITY_MAX`, and an item named twice are
 * programming errors and throw. Tenant context required.
 */
export async function recordMinibarCheck(
  db: Database,
  deps: Deps,
  input: {
    businessUnitId: BusinessUnitId;
    roomId: RoomId;
    clientRequestId: string;
    used: readonly { itemId: MinibarItemId; quantity: number }[];
  },
): Promise<Result<RecordedMinibarCheck, RecordMinibarCheckError>> {
  const { businessUnitId, roomId, clientRequestId, used } = input;
  if (
    !isValidUuid(clientRequestId) ||
    new Set(used.map((line) => line.itemId)).size !== used.length ||
    used.some(({ quantity: q }) => !Number.isInteger(q) || q < 1 || q > MINIBAR_QUANTITY_MAX)
  ) {
    throw new Error('recordMinibarCheck: the request is malformed');
  }
  type Outcome = Result<RecordedMinibarCheck, RecordMinibarCheckError>;
  const inTx = async (tx: TenantTx): Promise<Outcome> => {
    const ctx = getCurrentTenantContext();
    const gate = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(gate)) return err(gate.error);
    const unit = gate.value;
    const room = await findRoomById(tx, businessUnitId, roomId);
    if (room === null) return err({ kind: 'RoomNotFound', id: roomId });

    const existing = await findMinibarCheckByClientRequestId(tx, businessUnitId, clientRequestId);
    if (existing !== null) return ok({ check: existing, roomNumber: room.number, repeated: true });

    const now = deps.clock();
    const today = localCalendarDateOf(now, unit.timeZone);
    const none = err({ kind: 'NoStayForMinibar' as const, roomId, roomNumber: room.number });
    const inRoom = (await listHoldsFrom(tx, businessUnitId, today, roomId)).find(
      (stay) => stay.status === 'in-house',
    );
    const stayId = inRoom?.id ?? (await findLastStayThatLeftRoom(tx, businessUnitId, roomId));
    if (stayId === null) return none;
    const stay = await lockReservationById(tx, businessUnitId, stayId);
    if (stay === null) throw new Error(`reservation ${stayId} disappeared mid-transaction`);
    // Judged by the locked row: a guest may have left, or stayed on, a moment ago.
    if (stay.status === 'in-house' && stay.roomId === roomId && !leavesBy(stay, today)) return none;
    if (
      stay.checkedOutAt !== null &&
      now.getTime() - stay.checkedOutAt.getTime() > MINIBAR_LATE_DAYS * DAY_MS
    ) {
      return none;
    }

    if (used.length > 0) {
      const settings = await findBillSettings(tx, businessUnitId);
      if (settings === null) {
        return err({ kind: 'BillNotSetUp', businessUnitId, reason: 'no_settings' });
      }
      const standing = (await listStayInvoices(tx, businessUnitId, stay.id)).filter(isStanding);
      const invoiceOf = (bill: 1 | 2) => standing.find((invoice) => invoice.bill === bill);
      const second = invoiceOf(2);
      const bill = invoiceOf(1) === undefined ? 1 : 2;
      if (bill === 2 && second !== undefined) {
        return err({
          kind: 'BillAlreadyInvoiced',
          id: stay.id,
          bill: 2,
          receiptId: second.receiptId,
        });
      }

      const offered = await listMinibarItemRows(tx, businessUnitId, {
        ids: used.map((line) => line.itemId),
      });
      // Everything is checked before the first charge is written: a refusal leaves nothing behind.
      const charges = [];
      for (const { itemId, quantity } of used) {
        const item = offered.find((candidate) => candidate.id === itemId);
        if (item === undefined) return err({ kind: 'MinibarItemNotOffered', id: itemId });
        const taxClassId = item.taxClassId ?? settings.departmentTaxClasses.minibar;
        if (taxClassId === null) return err({ kind: 'DepartmentNotSetUp', department: 'minibar' });
        if (item.price.currency !== stay.rate.currency) {
          return err({ kind: 'BillNotSetUp', businessUnitId, reason: 'other_currency' });
        }
        charges.push({
          description: minibarChargeDescription(item.name, quantity),
          taxClassId,
          amount: multiply(item.price, BigInt(quantity)),
        });
      }
      for (const charge of charges) {
        await putChargeOnBill(tx, deps, unit, stay, {
          ...charge,
          department: 'minibar',
          bill,
          // A charge names its request; what makes this one safe to repeat is the check's.
          clientRequestId: await newStayChargeRequestId(tx),
        });
      }
    }
    const check = await insertMinibarCheck(tx, {
      tenantId: ctx.tenantId,
      businessUnitId,
      roomId,
      reservationId: stay.id,
      pieces: used.reduce((sum, line) => sum + line.quantity, 0),
      checkedAt: now,
      checkedBy: ctx.userId,
      clientRequestId,
    });
    return ok({ check, roomNumber: room.number, repeated: false });
  };

  try {
    return await withTenantTx(db, inTx);
  } catch (e: unknown) {
    // A racing copy of this request got there first; it is committed and the repeat check finds it.
    if (!isMinibarCheckRequestRaceViolation(e)) throw e;
    return withTenantTx(db, inTx);
  }
}
