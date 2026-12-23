import {
  type BusinessUnitId,
  type FoundItemId,
  type Result,
  type RoomId,
  type RoomReservationId,
  err,
  getCurrentTenantContext,
  isOk,
  isValidUuid,
  ok,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import {
  FOUND_ITEMS_CLOSED_REACH_DAYS,
  type FoundItem,
  type FoundItemOutcome,
  type FoundItemStatus,
  type UpdatableFoundItemFields,
  needsClosingNote,
} from '../domain/found-item.js';
import { formatReservationCode } from '../domain/reservation.js';
import {
  type FoundItemRow,
  findFoundItemByClientRequestId,
  findFoundItemRow,
  findLastStayThatLeftRoom,
  insertFoundItem,
  isFoundItemRequestRaceViolation,
  listFoundItemRows,
  listFoundItemRowsOfStay,
  lockFoundItemById,
  writeFoundItemClosing,
  writeFoundItemWords,
} from '../infrastructure/repositories/found-item-repository.js';
import { findRoomById } from '../infrastructure/repositories/room-repository.js';
import type { AccommodationDeps } from './accommodation-deps.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

/**
 * Lost and found (docs/modules/accommodation.md, "FoundItem"; ADR 0024,
 * "Lost and found", with what the Property Act asks of a finder).
 *
 * An item's description and its closing note can name a person. Nothing
 * here logs either, and no error carries either.
 */

type Deps = Pick<AccommodationDeps, 'clock' | 'businessUnits'>;

/** The stay that last left the room an item was found in, as a list names it. */
export type FoundItemStay = {
  readonly reservationId: RoomReservationId;
  /** As a screen shows it: `R-00042`. */
  readonly code: string;
  /** When its guest checked out; `null` for a guest who was moved to another room and is still in the house. */
  readonly checkedOutAt: Date | null;
};

/** An item as a list shows it: with its room's number and the stay that last left that room. */
export type FoundItemEntry = {
  readonly item: FoundItem;
  readonly roomNumber: string | null;
  readonly lastStay: FoundItemStay | null;
};

const entryOf = (row: FoundItemRow): FoundItemEntry => ({
  item: row.item,
  roomNumber: row.roomNumber,
  lastStay:
    row.item.reservationId === null || row.stay === null
      ? null
      : {
          reservationId: row.item.reservationId,
          code: formatReservationCode(row.stay.number),
          checkedOutAt: row.stay.checkedOutAt,
        },
});

async function entryById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: FoundItemId,
): Promise<FoundItemEntry> {
  const row = await findFoundItemRow(tx, businessUnitId, id);
  if (row === null) throw new Error(`found item ${id}: written a moment ago and not there`);
  return entryOf(row);
}

export type FoundItemNotFoundError = { kind: 'FoundItemNotFound'; id: FoundItemId };
/** The item has ended; `status` says how. */
export type FoundItemClosedError = {
  kind: 'FoundItemClosed';
  id: FoundItemId;
  status: FoundItemStatus;
};

export type RegisterFoundItemError = BusinessUnitGateError | { kind: 'RoomNotFound'; id: RoomId };

/**
 * Say that something was found. `description` and `storage` must be
 * trimmed and within their limits. With `roomId`, a room of the venue
 * (one out of use too); without, a public area.
 *
 * The module names the stay that last left the room, if one has (ADR
 * 0024, "The stay that last left the room"). The caller cannot.
 *
 * Safe to repeat: a request with a `clientRequestId` the venue has seen
 * registers nothing and answers with the item it made and
 * `repeated: true`, also for two copies that race.
 *
 * Tenant context required.
 */
export async function registerFoundItem(
  db: Database,
  deps: Deps,
  input: {
    businessUnitId: BusinessUnitId;
    clientRequestId: string;
    description: string;
    storage: string;
    roomId?: RoomId;
  },
): Promise<Result<FoundItemEntry & { repeated: boolean }, RegisterFoundItemError>> {
  if (!isValidUuid(input.clientRequestId)) {
    throw new Error('registerFoundItem: clientRequestId must be a UUID');
  }
  const { businessUnitId, clientRequestId } = input;
  type Outcome = Result<FoundItemEntry & { repeated: boolean }, RegisterFoundItemError>;
  const inTx = async (tx: TenantTx): Promise<Outcome> => {
    const ctx = getCurrentTenantContext();
    const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(unit)) return err(unit.error);

    const existing = await findFoundItemByClientRequestId(tx, businessUnitId, clientRequestId);
    if (existing !== null) {
      return ok({ ...(await entryById(tx, businessUnitId, existing.id)), repeated: true });
    }

    let reservationId: RoomReservationId | null = null;
    if (input.roomId !== undefined) {
      const room = await findRoomById(tx, businessUnitId, input.roomId);
      if (room === null) return err({ kind: 'RoomNotFound', id: input.roomId });
      reservationId = await findLastStayThatLeftRoom(tx, businessUnitId, room.id);
    }
    const item = await insertFoundItem(tx, {
      tenantId: ctx.tenantId,
      businessUnitId,
      description: input.description,
      roomId: input.roomId ?? null,
      reservationId,
      storage: input.storage,
      foundAt: deps.clock(),
      foundBy: ctx.userId,
      clientRequestId,
    });
    return ok({ ...(await entryById(tx, businessUnitId, item.id)), repeated: false });
  };

  try {
    return await withTenantTx(db, inTx);
  } catch (e: unknown) {
    // A racing copy of this request got there first; it is committed and the repeat check finds it.
    if (!isFoundItemRequestRaceViolation(e)) throw e;
    return withTenantTx(db, inTx);
  }
}

export type UpdateFoundItemError =
  | BusinessUnitGateError
  | FoundItemNotFoundError
  | FoundItemClosedError;

/**
 * Correct what an item is called or where it is kept (ADR 0013), while
 * it is kept. The values must be trimmed and within their limits.
 * Nothing given, or nothing that differs, changes nothing.
 *
 * Tenant context required.
 */
export async function updateFoundItem(
  db: Database,
  deps: Deps,
  input: {
    businessUnitId: BusinessUnitId;
    id: FoundItemId;
    fields: Partial<UpdatableFoundItemFields>;
  },
): Promise<Result<FoundItemEntry, UpdateFoundItemError>> {
  const { businessUnitId, id, fields } = input;
  return withTenantTx(db, async (tx) => {
    const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(unit)) return err(unit.error);
    const item = await lockFoundItemById(tx, businessUnitId, id);
    if (item === null) return err({ kind: 'FoundItemNotFound', id });
    if (item.status !== 'stored') return err({ kind: 'FoundItemClosed', id, status: item.status });

    const changed: Partial<UpdatableFoundItemFields> = {};
    if (fields.description !== undefined && fields.description !== item.description) {
      changed.description = fields.description;
    }
    if (fields.storage !== undefined && fields.storage !== item.storage) {
      changed.storage = fields.storage;
    }
    if (Object.keys(changed).length > 0) await writeFoundItemWords(tx, id, changed);
    return ok(await entryById(tx, businessUnitId, id));
  });
}

export type CloseFoundItemError =
  | BusinessUnitGateError
  | FoundItemNotFoundError
  | FoundItemClosedError
  | { kind: 'ClosingNoteRequired'; outcome: FoundItemOutcome };

/**
 * End an item: it was returned to its owner, handed over to the police,
 * or disposed of. Final. `note` says to whom it went or how; returning
 * and handing over require one, and it must be trimmed and within its
 * limit.
 *
 * An item that already ended the same way is answered as it is, with
 * the note it has, so that a request sent twice ends it once. One that
 * ended another way is `FoundItemClosed`.
 *
 * Tenant context required.
 */
export async function closeFoundItem(
  db: Database,
  deps: Deps,
  input: {
    businessUnitId: BusinessUnitId;
    id: FoundItemId;
    outcome: FoundItemOutcome;
    note?: string;
  },
): Promise<Result<FoundItemEntry, CloseFoundItemError>> {
  const { businessUnitId, id, outcome } = input;
  const note = input.note === undefined || input.note === '' ? null : input.note;
  return withTenantTx(db, async (tx) => {
    const ctx = getCurrentTenantContext();
    const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(unit)) return err(unit.error);
    const item = await lockFoundItemById(tx, businessUnitId, id);
    if (item === null) return err({ kind: 'FoundItemNotFound', id });
    if (item.status === outcome) return ok(await entryById(tx, businessUnitId, id));
    if (item.status !== 'stored') return err({ kind: 'FoundItemClosed', id, status: item.status });
    if (note === null && needsClosingNote(outcome)) {
      return err({ kind: 'ClosingNoteRequired', outcome });
    }
    await writeFoundItemClosing(tx, id, { outcome, at: deps.clock(), by: ctx.userId, note });
    return ok(await entryById(tx, businessUnitId, id));
  });
}

/**
 * A venue's lost and found: every item still kept, whatever its age,
 * and those that ended in the last `FOUND_ITEMS_CLOSED_REACH_DAYS`
 * days, the newest found first. With `reservationId`, every item that
 * names that stay, whatever its age. Stores nothing.
 *
 * **It names stays, and a closing note can name a person**: for readers
 * who may see guests.
 */
export async function listFoundItems(
  tx: TenantTx,
  deps: Pick<AccommodationDeps, 'clock'>,
  businessUnitId: BusinessUnitId,
  filter: { reservationId?: RoomReservationId } = {},
): Promise<FoundItemEntry[]> {
  if (filter.reservationId !== undefined) {
    return (await listFoundItemRowsOfStay(tx, businessUnitId, filter.reservationId)).map(entryOf);
  }
  const since = new Date(
    deps.clock().getTime() - FOUND_ITEMS_CLOSED_REACH_DAYS * 24 * 60 * 60 * 1000,
  );
  return (await listFoundItemRows(tx, businessUnitId, since)).map(entryOf);
}
