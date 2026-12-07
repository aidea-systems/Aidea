import type { BasisPoints, LegalEntityId, TaxClassId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type SQL, and, eq, sql } from 'drizzle-orm';
import { type TaxClass, rowToTaxClass } from '../../domain/tax-class.js';
import { taxClasses } from '../db/tables/tax-classes.js';

const MAX_LIST_LIMIT = 200;

export type TaxClassInsertData = {
  tenantId: string;
  legalEntityId: LegalEntityId;
  name: string;
  vatRateBp: BasisPoints;
  consumptionTaxRateBp: BasisPoints;
  metadata: Record<string, unknown>;
};

/**
 * Insert a TaxClass row; the database generates the id. Returns the
 * hydrated domain object.
 *
 * Throws on `tax_classes_legal_entity_name_unique` (name taken in this
 * legal entity), `tax_classes_legal_entity_fk` (no such legal entity)
 * and `tax_classes_name_check` (name not trimmed, empty or too long).
 * The service translates the first; the other two cannot happen after
 * its checks and are left to propagate.
 */
export async function insertTaxClass(tx: TenantTx, data: TaxClassInsertData): Promise<TaxClass> {
  const inserted = await tx
    .insert(taxClasses)
    .values({
      tenantId: data.tenantId,
      legalEntityId: data.legalEntityId,
      name: data.name,
      vatRateBp: data.vatRateBp,
      consumptionTaxRateBp: data.consumptionTaxRateBp,
      metadata: data.metadata,
    })
    .returning();
  const row = inserted[0];
  if (!row) {
    throw new Error('insertTaxClass: returning() yielded no row');
  }
  return rowToTaxClass(row);
}

/** Active or not: callers that care check `isActive`. */
export async function findTaxClassById(tx: TenantTx, id: TaxClassId): Promise<TaxClass | null> {
  const rows = await tx.select().from(taxClasses).where(eq(taxClasses.id, id)).limit(1);
  const row = rows[0];
  return row ? rowToTaxClass(row) : null;
}

/**
 * Like `findTaxClassById`, but takes a row lock (`FOR UPDATE`) held
 * until the transaction ends. `updateTaxClass` starts with this: it
 * reads the current rates and writes a history entry derived from them,
 * and two edits of the same class must not both read the old state.
 */
export async function lockTaxClassById(tx: TenantTx, id: TaxClassId): Promise<TaxClass | null> {
  const rows = await tx
    .select()
    .from(taxClasses)
    .where(eq(taxClasses.id, id))
    .limit(1)
    .for('update');
  const row = rows[0];
  return row ? rowToTaxClass(row) : null;
}

export type UpdatableTaxClassRowFields = {
  name?: string;
  vatRateBp?: BasisPoints;
  consumptionTaxRateBp?: BasisPoints;
  metadata?: Record<string, unknown>;
};

/** Partial update over the mutable fields (ADR 0013). Empty input issues no UPDATE. */
export async function updateTaxClassFields(
  tx: TenantTx,
  id: TaxClassId,
  fields: UpdatableTaxClassRowFields,
): Promise<void> {
  const set: Record<string, unknown> = {};
  if (fields.name !== undefined) set.name = fields.name;
  if (fields.vatRateBp !== undefined) set.vatRateBp = fields.vatRateBp;
  if (fields.consumptionTaxRateBp !== undefined) {
    set.consumptionTaxRateBp = fields.consumptionTaxRateBp;
  }
  if (fields.metadata !== undefined) set.metadata = fields.metadata;

  if (Object.keys(set).length === 0) return;
  set.updatedAt = sql`now()`;

  await tx.update(taxClasses).set(set).where(eq(taxClasses.id, id));
}

/**
 * Replace `metadata` wholesale without touching the lifecycle columns.
 * Used when a lifecycle call finds the class already in the target
 * state but carries a reason worth recording.
 */
export async function replaceTaxClassMetadata(
  tx: TenantTx,
  id: TaxClassId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx.update(taxClasses).set({ metadata, updatedAt: sql`now()` }).where(eq(taxClasses.id, id));
}

export async function deactivateTaxClassRow(
  tx: TenantTx,
  id: TaxClassId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(taxClasses)
    .set({ isActive: false, deactivatedAt: sql`now()`, metadata, updatedAt: sql`now()` })
    .where(eq(taxClasses.id, id));
}

export async function reactivateTaxClassRow(
  tx: TenantTx,
  id: TaxClassId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(taxClasses)
    .set({ isActive: true, deactivatedAt: null, metadata, updatedAt: sql`now()` })
    .where(eq(taxClasses.id, id));
}

/**
 * PG error translator. The constraint is named in migration 0017, which
 * makes matching on code + constraint name reliable.
 */
export function isTaxClassNameUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'tax_classes_legal_entity_name_unique';
}

// ---------------------------------------------------------------------------
// Listing.
// ---------------------------------------------------------------------------

export type TaxClassListFilters = {
  legalEntityId?: LegalEntityId;
  includeInactive?: boolean;
};

export type TaxClassCursor = {
  name: string;
  id: TaxClassId;
};

export type TaxClassPage = {
  taxClasses: readonly TaxClass[];
  nextCursor: TaxClassCursor | null;
};

/**
 * Forward-paginated listing per ADR 0014, ordered by `(name, id)`.
 * Inactive classes are left out unless `includeInactive` is set.
 *
 * No search filter: a legal entity has a handful of tax classes, and
 * the caller can filter that list itself.
 */
export async function listTaxClasses(
  tx: TenantTx,
  filters: TaxClassListFilters,
  cursor: TaxClassCursor | null,
  limit: number,
): Promise<TaxClassPage> {
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`listTaxClasses: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }

  const conditions: SQL[] = [];
  if (filters.legalEntityId !== undefined) {
    conditions.push(eq(taxClasses.legalEntityId, filters.legalEntityId));
  }
  if (!filters.includeInactive) {
    conditions.push(eq(taxClasses.isActive, true));
  }
  if (cursor !== null) {
    conditions.push(sql`(${taxClasses.name}, ${taxClasses.id}) > (${cursor.name}, ${cursor.id})`);
  }

  const rows = await tx
    .select()
    .from(taxClasses)
    .where(and(...conditions))
    .orderBy(taxClasses.name, taxClasses.id)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const hydrated = pageRows.map(rowToTaxClass);

  const lastRow = pageRows[pageRows.length - 1];
  if (!hasMore || !lastRow) {
    return { taxClasses: hydrated, nextCursor: null };
  }
  return { taxClasses: hydrated, nextCursor: { name: lastRow.name, id: lastRow.id } };
}
