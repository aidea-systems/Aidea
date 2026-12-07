import type { ArticleGroupId, BusinessUnitId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type SQL, and, eq, sql } from 'drizzle-orm';
import { type ArticleGroup, rowToArticleGroup } from '../../domain/article-group.js';
import { articleGroups } from '../db/tables/article-groups.js';

export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;

export type ArticleGroupInsertData = {
  tenantId: string;
  businessUnitId: BusinessUnitId;
  name: string;
  sortOrder: number;
  metadata: Record<string, unknown>;
};

/**
 * Insert an ArticleGroup row; the database generates the id. Throws on
 * `article_groups_unit_name_unique`, which the service translates.
 */
export async function insertArticleGroup(
  tx: TenantTx,
  data: ArticleGroupInsertData,
): Promise<ArticleGroup> {
  const inserted = await tx.insert(articleGroups).values(data).returning();
  const row = inserted[0];
  if (!row) {
    throw new Error('insertArticleGroup: returning() yielded no row');
  }
  return rowToArticleGroup(row);
}

/**
 * The group with this id **in this business unit**, active or not. A
 * group of another business unit is not found: every catalog read is
 * scoped to the unit named in the request path.
 */
export async function findArticleGroupById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: ArticleGroupId,
): Promise<ArticleGroup | null> {
  const rows = await tx
    .select()
    .from(articleGroups)
    .where(and(eq(articleGroups.id, id), eq(articleGroups.businessUnitId, businessUnitId)))
    .limit(1);
  const row = rows[0];
  return row ? rowToArticleGroup(row) : null;
}

export type UpdatableArticleGroupRowFields = {
  name?: string;
  sortOrder?: number;
  metadata?: Record<string, unknown>;
};

/** Partial update over the mutable fields (ADR 0013). Empty input issues no UPDATE. */
export async function updateArticleGroupFields(
  tx: TenantTx,
  id: ArticleGroupId,
  fields: UpdatableArticleGroupRowFields,
): Promise<void> {
  const set: Record<string, unknown> = {};
  if (fields.name !== undefined) set.name = fields.name;
  if (fields.sortOrder !== undefined) set.sortOrder = fields.sortOrder;
  if (fields.metadata !== undefined) set.metadata = fields.metadata;

  if (Object.keys(set).length === 0) return;
  set.updatedAt = sql`now()`;

  await tx.update(articleGroups).set(set).where(eq(articleGroups.id, id));
}

/**
 * Move the lifecycle state and replace `metadata` in one UPDATE.
 * `isActive: null` leaves the state alone and only records `metadata`
 * (a repeated call that carried a reason).
 */
export async function writeArticleGroupLifecycle(
  tx: TenantTx,
  id: ArticleGroupId,
  isActive: boolean | null,
  metadata: Record<string, unknown>,
): Promise<void> {
  const set: Record<string, unknown> = { metadata, updatedAt: sql`now()` };
  if (isActive !== null) {
    set.isActive = isActive;
    set.deactivatedAt = isActive ? null : sql`now()`;
  }
  await tx.update(articleGroups).set(set).where(eq(articleGroups.id, id));
}

export function isArticleGroupNameUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'article_groups_unit_name_unique';
}

// ---------------------------------------------------------------------------
// Listing.
// ---------------------------------------------------------------------------

export type ArticleGroupListFilters = {
  includeInactive?: boolean;
};

export type ArticleGroupCursor = {
  name: string;
  id: ArticleGroupId;
};

export type ArticleGroupPage = {
  articleGroups: readonly ArticleGroup[];
  nextCursor: ArticleGroupCursor | null;
};

/**
 * The groups of one business unit, forward-paginated per ADR 0014 and
 * ordered by `(name, id)`. Inactive groups are left out unless
 * `includeInactive` is set. `sortOrder` is returned for the client to
 * order by; the cursor stays on the name so paging is stable when
 * someone reorders groups between pages.
 */
export async function listArticleGroups(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  filters: ArticleGroupListFilters,
  cursor: ArticleGroupCursor | null,
  limit: number,
): Promise<ArticleGroupPage> {
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`listArticleGroups: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }

  const conditions: SQL[] = [eq(articleGroups.businessUnitId, businessUnitId)];
  if (!filters.includeInactive) {
    conditions.push(eq(articleGroups.isActive, true));
  }
  if (cursor !== null) {
    conditions.push(
      sql`(${articleGroups.name}, ${articleGroups.id}) > (${cursor.name}, ${cursor.id})`,
    );
  }

  const rows = await tx
    .select()
    .from(articleGroups)
    .where(and(...conditions))
    .orderBy(articleGroups.name, articleGroups.id)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const hydrated = pageRows.map(rowToArticleGroup);

  const lastRow = pageRows[pageRows.length - 1];
  if (!hasMore || !lastRow) {
    return { articleGroups: hydrated, nextCursor: null };
  }
  return { articleGroups: hydrated, nextCursor: { name: lastRow.name, id: lastRow.id } };
}
