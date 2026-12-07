import type {
  AccountId,
  BusinessPremisesId,
  CashRegisterCode,
  CashRegisterId,
  Currency,
  LegalEntityId,
} from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type SQL, and, eq, sql } from 'drizzle-orm';
import { type CashRegister, rowToCashRegister } from '../../domain/cash-register.js';
import { cashRegisters } from '../db/tables/cash-registers.js';

const MAX_LIST_LIMIT = 200;

export type CashRegisterInsertData = {
  tenantId: string;
  legalEntityId: LegalEntityId;
  businessPremisesId: BusinessPremisesId;
  code: CashRegisterCode;
  name: string;
  currency: Currency;
  linkedAccountId: AccountId | null;
  metadata: Record<string, unknown>;
};

/**
 * Insert a CashRegister row; the database generates the id.
 *
 * Throws on `cash_registers_premises_code_unique` (code taken in this
 * premises), which the service translates. The composite foreign keys
 * (premises and linked account in the same legal entity) are pre-checked
 * by the service; if one fires, a row vanished in between and the error
 * propagates.
 */
export async function insertCashRegister(
  tx: TenantTx,
  data: CashRegisterInsertData,
): Promise<CashRegister> {
  const inserted = await tx
    .insert(cashRegisters)
    .values({
      tenantId: data.tenantId,
      legalEntityId: data.legalEntityId,
      businessPremisesId: data.businessPremisesId,
      code: data.code,
      name: data.name,
      currency: data.currency,
      linkedAccountId: data.linkedAccountId,
      metadata: data.metadata,
    })
    .returning();
  const row = inserted[0];
  if (!row) {
    throw new Error('insertCashRegister: returning() yielded no row');
  }
  return rowToCashRegister(row);
}

/** Active or not: callers that care check `isActive`. */
export async function findCashRegisterById(
  tx: TenantTx,
  id: CashRegisterId,
): Promise<CashRegister | null> {
  const rows = await tx.select().from(cashRegisters).where(eq(cashRegisters.id, id)).limit(1);
  const row = rows[0];
  return row ? rowToCashRegister(row) : null;
}

/**
 * `linkedAccountId` distinguishes "leave as is" (`undefined`) from
 * "unlink" (`null`).
 */
export type UpdatableCashRegisterRowFields = {
  name?: string;
  linkedAccountId?: AccountId | null;
  metadata?: Record<string, unknown>;
};

/** Partial update over the mutable fields (ADR 0013). Empty input issues no UPDATE. */
export async function updateCashRegisterFields(
  tx: TenantTx,
  id: CashRegisterId,
  fields: UpdatableCashRegisterRowFields,
): Promise<void> {
  const set: Record<string, unknown> = {};
  if (fields.name !== undefined) set.name = fields.name;
  if (fields.linkedAccountId !== undefined) set.linkedAccountId = fields.linkedAccountId;
  if (fields.metadata !== undefined) set.metadata = fields.metadata;

  if (Object.keys(set).length === 0) return;
  set.updatedAt = sql`now()`;

  await tx.update(cashRegisters).set(set).where(eq(cashRegisters.id, id));
}

/** Replace `metadata` wholesale without touching the lifecycle columns. */
export async function replaceCashRegisterMetadata(
  tx: TenantTx,
  id: CashRegisterId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(cashRegisters)
    .set({ metadata, updatedAt: sql`now()` })
    .where(eq(cashRegisters.id, id));
}

export async function deactivateCashRegisterRow(
  tx: TenantTx,
  id: CashRegisterId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(cashRegisters)
    .set({ isActive: false, deactivatedAt: sql`now()`, metadata, updatedAt: sql`now()` })
    .where(eq(cashRegisters.id, id));
}

export async function reactivateCashRegisterRow(
  tx: TenantTx,
  id: CashRegisterId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(cashRegisters)
    .set({ isActive: true, deactivatedAt: null, metadata, updatedAt: sql`now()` })
    .where(eq(cashRegisters.id, id));
}

/** PG error translator; the constraint is named in migration 0018. */
export function isCashRegisterCodeUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'cash_registers_premises_code_unique';
}

// ---------------------------------------------------------------------------
// Listing.
// ---------------------------------------------------------------------------

export type CashRegisterListFilters = {
  legalEntityId?: LegalEntityId;
  businessPremisesId?: BusinessPremisesId;
  includeInactive?: boolean;
};

export type CashRegisterCursor = {
  name: string;
  id: CashRegisterId;
};

export type CashRegisterPage = {
  cashRegisters: readonly CashRegister[];
  nextCursor: CashRegisterCursor | null;
};

/**
 * Forward-paginated listing per ADR 0014, ordered by `(name, id)`.
 * Inactive registers are left out unless `includeInactive` is set.
 *
 * Ordered by name, not by code: codes are digit strings, and text order
 * would put "10" before "2".
 */
export async function listCashRegisters(
  tx: TenantTx,
  filters: CashRegisterListFilters,
  cursor: CashRegisterCursor | null,
  limit: number,
): Promise<CashRegisterPage> {
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`listCashRegisters: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }

  const conditions: SQL[] = [];
  if (filters.legalEntityId !== undefined) {
    conditions.push(eq(cashRegisters.legalEntityId, filters.legalEntityId));
  }
  if (filters.businessPremisesId !== undefined) {
    conditions.push(eq(cashRegisters.businessPremisesId, filters.businessPremisesId));
  }
  if (!filters.includeInactive) {
    conditions.push(eq(cashRegisters.isActive, true));
  }
  if (cursor !== null) {
    conditions.push(
      sql`(${cashRegisters.name}, ${cashRegisters.id}) > (${cursor.name}, ${cursor.id})`,
    );
  }

  const rows = await tx
    .select()
    .from(cashRegisters)
    .where(and(...conditions))
    .orderBy(cashRegisters.name, cashRegisters.id)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const hydrated = pageRows.map(rowToCashRegister);

  const lastRow = pageRows[pageRows.length - 1];
  if (!hasMore || !lastRow) {
    return { cashRegisters: hydrated, nextCursor: null };
  }
  return { cashRegisters: hydrated, nextCursor: { name: lastRow.name, id: lastRow.id } };
}
