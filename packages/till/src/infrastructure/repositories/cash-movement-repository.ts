import {
  type BusinessUnitId,
  type Currency,
  type LegalEntityId,
  type StaffMemberId,
  type TillCashMovementId,
  type TillRegisterId,
  type TillShiftId,
  type TransactionId,
  unsafeTillCashMovementId,
} from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type SQL, and, desc, eq, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  type CashMovement,
  type CashMovementKind,
  rowToCashMovement,
} from '../../domain/cash-movement.js';
import { tillCashMovements } from '../db/tables/till-cash-movements.js';

export const DEFAULT_CASH_MOVEMENT_LIST_LIMIT = 50;
export const MAX_CASH_MOVEMENT_LIST_LIMIT = 200;

/**
 * Ask the database for the id of a movement that is about to be
 * recorded. Its ledger entry is posted before its row is inserted and
 * names it as the cause, so the id has to exist first; it still comes
 * from Postgres' `gen_random_uuid()`, as every entity id does.
 */
export async function newCashMovementId(tx: TenantTx): Promise<TillCashMovementId> {
  const rows = await tx.execute(sql`select gen_random_uuid()::text as id`);
  const id = (rows[0] as { id?: unknown } | undefined)?.id;
  if (typeof id !== 'string') {
    throw new Error('newCashMovementId: the database returned no id');
  }
  return unsafeTillCashMovementId(id);
}

export type CashMovementInsertData = {
  id: TillCashMovementId;
  tenantId: string;
  businessUnitId: BusinessUnitId;
  legalEntityId: LegalEntityId;
  tillRegisterId: TillRegisterId;
  /** The register's open shift. The database refuses a closed one. */
  shiftId: TillShiftId;
  kind: CashMovementKind;
  currency: Currency;
  /** Positive on a movement, negative on a reversal. */
  amount: bigint;
  description: string | null;
  occurredAt: Date;
  staffMemberId: StaffMemberId;
  staffName: string;
  clientRequestId: string;
  transactionId: TransactionId;
  reversesMovementId: TillCashMovementId | null;
  reversalReason: string | null;
};

/**
 * Insert a movement or a reversal. Throws on
 * `till_cash_movements_unit_client_request_unique` (two copies of one
 * request that raced) and on `till_cash_movements_reverses_unique` (two
 * reversals of one movement that raced); the services run the request
 * once more, and its own checks then find what is there.
 */
export async function insertCashMovement(
  tx: TenantTx,
  data: CashMovementInsertData,
): Promise<void> {
  await tx.insert(tillCashMovements).values(data);
}

/** True for the two unique violations a racing copy of a request can meet. */
export function isCashMovementRaceViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return (
    r.code === '23505' &&
    (r.constraint_name === 'till_cash_movements_unit_client_request_unique' ||
      r.constraint_name === 'till_cash_movements_reverses_unique')
  );
}

// ---------------------------------------------------------------------------
// Reads. A movement's row never changes when it is reversed, so "was
// this reversed, and by what?" is answered by one left join to the
// reversal that names it; the unique index
// `till_cash_movements_reverses_unique` means there is at most one.
// ---------------------------------------------------------------------------

const reversal = alias(tillCashMovements, 'reversal');

function selectCashMovements(tx: TenantTx) {
  return tx
    .select({ row: tillCashMovements, reversedByMovementId: reversal.id })
    .from(tillCashMovements)
    .leftJoin(reversal, eq(reversal.reversesMovementId, tillCashMovements.id));
}

type SelectedCashMovement = Awaited<ReturnType<typeof selectCashMovements>>[number];

function toCashMovement(selected: SelectedCashMovement): CashMovement {
  return rowToCashMovement(selected.row, selected.reversedByMovementId);
}

/**
 * The movement with this id **in this business unit**. A movement of
 * another business unit is not found.
 */
export async function findCashMovementById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: TillCashMovementId,
): Promise<CashMovement | null> {
  const rows = await selectCashMovements(tx)
    .where(and(eq(tillCashMovements.id, id), eq(tillCashMovements.businessUnitId, businessUnitId)))
    .limit(1);
  const row = rows[0];
  return row ? toCashMovement(row) : null;
}

/** The movement this business unit recorded for a client request id, if it recorded one. */
export async function findCashMovementByClientRequestId(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  clientRequestId: string,
): Promise<CashMovement | null> {
  const rows = await selectCashMovements(tx)
    .where(
      and(
        eq(tillCashMovements.businessUnitId, businessUnitId),
        eq(tillCashMovements.clientRequestId, clientRequestId),
      ),
    )
    .limit(1);
  const row = rows[0];
  return row ? toCashMovement(row) : null;
}

export type CashMovementListFilters = {
  shiftId?: TillShiftId;
  tillRegisterId?: TillRegisterId;
  kind?: CashMovementKind;
};

export type CashMovementCursor = {
  /** ISO timestamp of the last movement. */
  occurredAt: string;
  id: TillCashMovementId;
};

export type CashMovementPage = {
  cashMovements: readonly CashMovement[];
  nextCursor: CashMovementCursor | null;
};

/**
 * The cash movements of one business unit, newest first,
 * forward-paginated per ADR 0014 on `(occurred_at, id)` descending.
 * Movements and their reversals are both listed; a reversed movement
 * says by what.
 */
export async function listCashMovements(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  filters: CashMovementListFilters,
  cursor: CashMovementCursor | null,
  limit: number,
): Promise<CashMovementPage> {
  if (limit < 1 || limit > MAX_CASH_MOVEMENT_LIST_LIMIT) {
    throw new Error(
      `listCashMovements: limit must be in [1, ${MAX_CASH_MOVEMENT_LIST_LIMIT}]; got ${limit}`,
    );
  }

  const conditions: SQL[] = [eq(tillCashMovements.businessUnitId, businessUnitId)];
  if (filters.shiftId !== undefined) {
    conditions.push(eq(tillCashMovements.shiftId, filters.shiftId));
  }
  if (filters.tillRegisterId !== undefined) {
    conditions.push(eq(tillCashMovements.tillRegisterId, filters.tillRegisterId));
  }
  if (filters.kind !== undefined) {
    conditions.push(eq(tillCashMovements.kind, filters.kind));
  }
  if (cursor !== null) {
    conditions.push(
      sql`(${tillCashMovements.occurredAt}, ${tillCashMovements.id}) < (${cursor.occurredAt}::timestamptz, ${cursor.id})`,
    );
  }

  const rows = await selectCashMovements(tx)
    .where(and(...conditions))
    .orderBy(desc(tillCashMovements.occurredAt), desc(tillCashMovements.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const hydrated = pageRows.map(toCashMovement);

  const last = hydrated[hydrated.length - 1];
  if (!hasMore || !last) {
    return { cashMovements: hydrated, nextCursor: null };
  }
  return {
    cashMovements: hydrated,
    nextCursor: { occurredAt: last.occurredAt.toISOString(), id: last.id },
  };
}
