import type { BusinessUnitId, FoundItemId, RoomId, RoomReservationId } from '@bi/core';
import { FOUND_ITEM_STATUSES, type foundItems } from '../infrastructure/db/tables/found-items.js';

export { FOUND_ITEM_STATUSES };
export type FoundItemStatus = (typeof FOUND_ITEM_STATUSES)[number];

/**
 * The three ways an item stops being kept: given back to its owner,
 * handed over to the police, or disposed of (ADR 0024, "Lost and
 * found"). Each is also the status the item then has.
 */
export const FOUND_ITEM_OUTCOMES = [
  'returned',
  'handed-over',
  'disposed',
] as const satisfies readonly FoundItemStatus[];
export type FoundItemOutcome = (typeof FOUND_ITEM_OUTCOMES)[number];

/**
 * The bounds of an item's words. Paired with the DB CHECKs
 * `found_items_description_check`, `found_items_storage_check` and
 * `found_items_closing_note_check` in migration 0012.
 */
export const FOUND_ITEM_DESCRIPTION_MAX_LENGTH = 200;
export const FOUND_ITEM_STORAGE_MAX_LENGTH = 100;
export const FOUND_ITEM_CLOSING_NOTE_MAX_LENGTH = 300;

/** How long an item that has ended stays on the venue's list. */
export const FOUND_ITEMS_CLOSED_REACH_DAYS = 90;

/** How an item ended: when, which signed-in user said so, and to whom it went or how. */
export type FoundItemClosing = {
  readonly at: Date;
  readonly by: string;
  /** Can name a person: personal data. */
  readonly note: string | null;
};

/**
 * Domain shape of a FoundItem row: something found at the venue that is
 * not the venue's (docs/modules/accommodation.md, "FoundItem").
 *
 * `closing` is `null` exactly while the item is `stored`. An item that
 * has ended never changes again.
 *
 * `reservationId` is the stay that last left the room when the item
 * was registered: a fact about the room, not a verdict about whose the
 * thing is.
 *
 * `description` and a closing note can name a person. Never log either.
 */
export type FoundItem = {
  readonly id: FoundItemId;
  readonly tenantId: string;
  readonly businessUnitId: BusinessUnitId;
  readonly description: string;
  /** The room it was found in; `null` for a public area. */
  readonly roomId: RoomId | null;
  readonly reservationId: RoomReservationId | null;
  /** Where it is kept. */
  readonly storage: string;
  readonly status: FoundItemStatus;
  readonly foundAt: Date;
  /** The signed-in user who registered it. */
  readonly foundBy: string;
  readonly closing: FoundItemClosing | null;
  readonly clientRequestId: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/** What of an item can be corrected, while it is kept (ADR 0013). Everything else is fixed. */
export type UpdatableFoundItemFields = {
  description: string;
  storage: string;
};

/** An item that went to someone says to whom; one that was thrown away need not say more. */
export const needsClosingNote = (outcome: FoundItemOutcome): boolean => outcome !== 'disposed';

export function rowToFoundItem(row: typeof foundItems.$inferSelect): FoundItem {
  const status = FOUND_ITEM_STATUSES.find((s) => s === row.status);
  const closed = row.closedAt !== null && row.closedBy !== null;
  if (status === undefined || closed !== (status !== 'stored')) {
    // The table's CHECKs say otherwise. Nothing of the item's words is put into the message.
    throw new Error(`found item ${row.id}: a column holds a value its CHECK should have refused`);
  }
  return {
    id: row.id,
    tenantId: row.tenantId,
    businessUnitId: row.businessUnitId,
    description: row.description,
    roomId: row.roomId,
    reservationId: row.reservationId,
    storage: row.storage,
    status,
    foundAt: row.foundAt,
    foundBy: row.foundBy,
    closing:
      row.closedAt !== null && row.closedBy !== null
        ? { at: row.closedAt, by: row.closedBy, note: row.closingNote }
        : null,
    clientRequestId: row.clientRequestId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
