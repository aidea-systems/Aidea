import {
  type AccountId,
  type Currency,
  type LegalEntityId,
  unsafeAccountId,
  unsafeLegalEntityId,
} from '@bi/core';
import type { TenantTx } from '@bi/db';
import { type SQL, and, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { type Account, parseAccountType, parseNormalBalance } from '../../domain/account.js';
import { parseCurrencyFromDb } from '../../domain/currency.js';
import { type AccountType, type NormalBalance, accounts } from '../db/tables/accounts.js';
import { escapeIlikePattern } from './search-helpers.js';

export const SEARCH_MIN_LENGTH = 2;
export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;

type AccountRow = typeof accounts.$inferSelect;

/**
 * Single insert payload for `insertAccount`.
 *
 * Callers (notably `createAccount`) derive `normalBalance` from
 * `accountType` via `normalBalanceFor`. The repository accepts both
 * fields as explicit input — rather than deriving inside `insertAccount`
 * — so repository-level tests can exercise the DB-layer cross-field
 * CHECK (`accounts_type_balance_coupling_check`) directly with
 * deliberately mismatched pairs. The asymmetry is intentional: the
 * service layer is the enforcement point for the coupling, and the
 * DB CHECK is the schema-layer backstop; the repository is the
 * lowest-level write path and stays mechanical.
 */
export type AccountInsertData = {
  tenantId: string;
  legalEntityId: LegalEntityId;
  code: string;
  name: string;
  parentId: AccountId | null;
  accountType: AccountType;
  normalBalance: NormalBalance;
  isPostable: boolean;
  currency: Currency | null;
  description: string | null;
};

/**
 * Insert an Account row, letting the DB generate the `id` via
 * `gen_random_uuid()`. Returns the hydrated domain Account. The repository
 * is the single construction site for the domain shape; callers receive
 * the parsed value and never see the raw row.
 *
 * Throws on unique-constraint violations (`accounts_legal_entity_code_unique`,
 * `accounts_id_legal_entity_unique`); callers wrap with try/catch and
 * translate via `isAccountCodeUniqueViolation`.
 */
export async function insertAccount(tx: TenantTx, data: AccountInsertData): Promise<Account> {
  const inserted = await tx
    .insert(accounts)
    .values({
      tenantId: data.tenantId,
      legalEntityId: data.legalEntityId,
      code: data.code,
      name: data.name,
      parentId: data.parentId,
      accountType: data.accountType,
      normalBalance: data.normalBalance,
      isPostable: data.isPostable,
      currency: data.currency,
      description: data.description,
    })
    .returning();
  const row = inserted[0];
  if (!row) {
    throw new Error('insertAccount: returning() yielded no row');
  }
  return rowToAccount(row);
}

/**
 * Apply a partial update over the mutable subset of Account fields per
 * ADR 0013. Only keys present in `fields` are written; absent keys are
 * left untouched. jsonb fields replace wholesale (no merge).
 *
 * Empty `fields` is a true no-op: no UPDATE is issued and `updated_at`
 * is preserved. Mirrors `updatePartyFields`.
 */
export type UpdatableAccountRowFields = {
  name?: string;
  description?: string | null;
  metadata?: Record<string, unknown>;
};

export async function updateAccountFields(
  tx: TenantTx,
  id: AccountId,
  fields: UpdatableAccountRowFields,
): Promise<void> {
  const set: Record<string, unknown> = {};
  if (fields.name !== undefined) set.name = fields.name;
  if (fields.description !== undefined) set.description = fields.description;
  if (fields.metadata !== undefined) set.metadata = fields.metadata;

  if (Object.keys(set).length === 0) return;
  set.updatedAt = sql`now()`;

  await tx.update(accounts).set(set).where(eq(accounts.id, id));
}

/**
 * Replace `accounts.metadata` wholesale. Used by the lifecycle services
 * which read-modify-write `metadata.lifecycle_history` for the
 * already-in-target-state idempotent case (where `is_active` /
 * `deactivated_at` shouldn't move).
 */
export async function replaceAccountMetadata(
  tx: TenantTx,
  id: AccountId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx.update(accounts).set({ metadata, updatedAt: sql`now()` }).where(eq(accounts.id, id));
}

/**
 * Set `is_active = false`, `deactivated_at = now()`, and replace metadata
 * with the provided object (caller has already appended the new
 * lifecycle_history entry). Single UPDATE so the three columns advance
 * together. Mirrors `deactivatePartyRow`.
 */
export async function deactivateAccountRow(
  tx: TenantTx,
  id: AccountId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(accounts)
    .set({
      isActive: false,
      deactivatedAt: sql`now()`,
      metadata,
      updatedAt: sql`now()`,
    })
    .where(eq(accounts.id, id));
}

/**
 * Symmetric counterpart. Sets `is_active = true`, clears `deactivated_at`,
 * replaces metadata with the caller-supplied value.
 */
export async function reactivateAccountRow(
  tx: TenantTx,
  id: AccountId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(accounts)
    .set({
      isActive: true,
      deactivatedAt: null,
      metadata,
      updatedAt: sql`now()`,
    })
    .where(eq(accounts.id, id));
}

/**
 * The constraint `accounts_legal_entity_code_unique` enforces "code unique
 * within a LegalEntity". Callers run unique-violation errors through this
 * helper to translate into a typed domain error.
 */
export function isAccountCodeUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const record = e as Record<string, unknown>;
  return record.code === '23505' && record.constraint_name === 'accounts_legal_entity_code_unique';
}

export async function findAccountById(tx: TenantTx, id: AccountId): Promise<Account | null> {
  const rows = await tx.select().from(accounts).where(eq(accounts.id, id)).limit(1);
  const row = rows[0];
  return row ? rowToAccount(row) : null;
}

/**
 * The Accounts with these ids that are visible to the tenant, active or
 * not, in no particular order. Ids that match nothing are simply absent
 * from the result. Used by posting to check all of a Transaction's
 * accounts in one query.
 */
export async function findAccountsByIdsIncludingInactive(
  tx: TenantTx,
  ids: readonly AccountId[],
): Promise<readonly Account[]> {
  if (ids.length === 0) return [];
  const rows = await tx
    .select()
    .from(accounts)
    .where(inArray(accounts.id, [...ids]));
  return rows.map(rowToAccount);
}

/**
 * Find an Account by `(legal_entity_id, code)`. Matches the unique index
 * `accounts_legal_entity_code_unique`. Cross-LE lookups by code intentionally
 * are not supported — chart-of-accounts codes are per-LegalEntity.
 */
export async function findAccountByCode(
  tx: TenantTx,
  legalEntityId: LegalEntityId,
  code: string,
): Promise<Account | null> {
  const rows = await tx
    .select()
    .from(accounts)
    .where(and(eq(accounts.legalEntityId, legalEntityId), eq(accounts.code, code)))
    .limit(1);
  const row = rows[0];
  return row ? rowToAccount(row) : null;
}

/**
 * Filter set for `listAccounts`. Each field is independent and AND'd into
 * the WHERE clause.
 *
 * `parentId` is tri-state but with an asymmetric meaning compared to the
 * party-side relationship booleans:
 *   - `parentId: undefined` (key absent) — apply no parent filter.
 *   - `parentId: null` — `WHERE parent_id IS NULL` (top-level accounts only).
 *   - `parentId: <AccountId>` — `WHERE parent_id = <AccountId>` (children
 *     of that account).
 *
 * The asymmetry is because `null` carries semantic meaning here ("no parent")
 * rather than "explicit false." The route-layer query parser maps the magic
 * literal `'null'` (or absence of the param + a sentinel flag) onto the
 * `null` value here.
 *
 * `search` matches `code LIKE 'q%'` (prefix) OR `name ILIKE '%q%'`
 * (substring). No pg_trgm GIN index — chart-of-accounts is small (typically
 * a few hundred accounts per LegalEntity) so ILIKE without the index is
 * fast enough. If listings get slow at scale, a backlog entry covers
 * adding the index.
 */
export type AccountListFilters = {
  legalEntityId?: LegalEntityId;
  accountType?: AccountType;
  isPostable?: boolean;
  parentId?: AccountId | null;
  search?: string;
  includeInactive?: boolean;
};

export type AccountCursor = {
  code: string;
  id: AccountId;
};

export type AccountPage = {
  accounts: readonly Account[];
  nextCursor: AccountCursor | null;
};

/**
 * Forward-paginated, filterable, searchable Account listing per ADR 0014.
 * Composite cursor `(code, id)` — `code` is the natural ordering of a
 * chart of accounts, `id` is the disambiguator.
 *
 * Self-construct exclusion is not applicable yet (no system Accounts in
 * 1.3a; closing accounts and similar land in later sessions).
 */
export async function listAccounts(
  tx: TenantTx,
  filters: AccountListFilters,
  cursor: AccountCursor | null,
  limit: number,
): Promise<AccountPage> {
  if (filters.search !== undefined && filters.search.length < SEARCH_MIN_LENGTH) {
    throw new Error(
      `listAccounts: search must be at least ${SEARCH_MIN_LENGTH} characters; got ${filters.search.length}`,
    );
  }
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`listAccounts: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }

  const conditions: SQL[] = [];

  if (filters.legalEntityId !== undefined) {
    conditions.push(eq(accounts.legalEntityId, filters.legalEntityId));
  }
  if (filters.accountType !== undefined) {
    conditions.push(eq(accounts.accountType, filters.accountType));
  }
  if (filters.isPostable !== undefined) {
    conditions.push(eq(accounts.isPostable, filters.isPostable));
  }
  // `'parentId' in filters` distinguishes the explicit-null case from the
  // absent case (since `filters.parentId` would read as `undefined` for
  // both under exactOptionalPropertyTypes).
  if ('parentId' in filters) {
    if (filters.parentId === null) {
      conditions.push(isNull(accounts.parentId));
    } else if (filters.parentId !== undefined) {
      conditions.push(eq(accounts.parentId, filters.parentId));
    }
  }
  if (!filters.includeInactive) {
    conditions.push(eq(accounts.isActive, true));
  }
  if (filters.search !== undefined) {
    const escaped = escapeIlikePattern(filters.search);
    const codePrefix = `${escaped}%`;
    const namePattern = `%${escaped}%`;
    const searchClause = or(ilike(accounts.code, codePrefix), ilike(accounts.name, namePattern));
    if (searchClause !== undefined) conditions.push(searchClause);
  }
  if (cursor !== null) {
    conditions.push(sql`(${accounts.code}, ${accounts.id}) > (${cursor.code}, ${cursor.id})`);
  }

  const rows = await tx
    .select()
    .from(accounts)
    .where(and(...conditions))
    .orderBy(accounts.code, accounts.id)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const hydrated = pageRows.map(rowToAccount);

  if (!hasMore) {
    return { accounts: hydrated, nextCursor: null };
  }
  const lastRow = pageRows[pageRows.length - 1];
  if (!lastRow) {
    return { accounts: hydrated, nextCursor: null };
  }
  return {
    accounts: hydrated,
    nextCursor: { code: lastRow.code, id: lastRow.id },
  };
}

/**
 * Row → domain mapper. Closed-enum text columns are parsed (not cast) per
 * ADR 0014; failure throws because the DB CHECK should have caught it.
 *
 * `currency` is nullable. Null surfaces as `null` directly (multi-currency
 * account); a non-null value goes through `parseCurrencyFromDb`.
 */
function rowToAccount(row: AccountRow): Account {
  return {
    id: row.id,
    tenantId: row.tenantId,
    legalEntityId: row.legalEntityId,
    code: row.code,
    name: row.name,
    parentId: row.parentId,
    accountType: parseAccountType(row.accountType),
    normalBalance: parseNormalBalance(row.normalBalance),
    isPostable: row.isPostable,
    currency:
      row.currency === null ? null : parseCurrencyFromDb(row.currency, 'accounts.currency', row.id),
    description: row.description,
    metadata: parseAccountMetadata(row.metadata),
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function parseAccountMetadata(raw: unknown): Record<string, unknown> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`accounts.metadata: not a plain object, got ${JSON.stringify(raw)}`);
  }
  return raw as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Tree query operations
//
// Drizzle 0.36 has no native `WITH RECURSIVE` builder, so the four tree
// queries below issue raw SQL via `tx.execute(sql\`...\`)`. The result
// rows come back from postgres-js with snake_case column names (the SQL
// `SELECT *` projection); `rawRowToAccount` maps them to the typed domain
// shape, applying the branded-ID `as`-cast equivalents (`unsafe<Entity>Id`)
// that ADR 0012 sanctions for raw-SQL bypass paths.
//
// Each query bounds recursion at `depth < 1000` as defense-in-depth even
// though the schema cannot represent cycles (the FK is one-parent-only,
// so the parent_id graph is structurally a tree). Croatian charts of
// accounts go 4-5 levels deep in practice; 1000 is generous.
//
// RLS is preserved by Postgres at every CTE iteration — the policy on
// `app.accounts` filters cross-tenant rows out of both anchor and
// recursive members. A test confirms this with cross-tenant fixtures.
// ---------------------------------------------------------------------------

const MAX_TREE_DEPTH = 1000;

/**
 * Map a raw `SELECT * FROM app.accounts` row (snake_case keys from the
 * postgres-js driver) into a typed domain `Account`. Applies the
 * `unsafe<Entity>Id` brand to FK columns — sanctioned by ADR 0012 for
 * raw-SQL bypass paths where Drizzle's `customType.fromDriver` doesn't
 * run. The closed-enum and currency columns go through the same parsers
 * as the typed-row mapper.
 */
function rawRowToAccount(raw: Record<string, unknown>): Account {
  // Narrow primitive shape with explicit checks. A miss here is an
  // infrastructure bug (driver returned an unexpected shape), not a
  // domain outcome — throw rather than wrap in Result.
  const requireString = (key: string): string => {
    const v = raw[key];
    if (typeof v !== 'string') {
      throw new Error(`accounts row: ${key} expected string, got ${JSON.stringify(v)}`);
    }
    return v;
  };
  const optionalString = (key: string): string | null => {
    const v = raw[key];
    if (v === null || v === undefined) return null;
    if (typeof v !== 'string') {
      throw new Error(`accounts row: ${key} expected string|null, got ${JSON.stringify(v)}`);
    }
    return v;
  };
  const requireBoolean = (key: string): boolean => {
    const v = raw[key];
    if (typeof v !== 'boolean') {
      throw new Error(`accounts row: ${key} expected boolean, got ${JSON.stringify(v)}`);
    }
    return v;
  };
  // Raw `tx.execute` bypasses Drizzle's column-type bridge, so timestamptz
  // columns arrive as the postgres-js wire format (a string like
  // "2026-05-05 12:24:34.29596+00") rather than a `Date`. Typed selects
  // get Date conversion via the schema's `timestamp({ withTimezone: true })`
  // — that path is unavailable here. Accept either shape and coerce to
  // Date; reject anything else.
  const coerceDate = (v: unknown, key: string): Date => {
    if (v instanceof Date) return v;
    if (typeof v === 'string') {
      const d = new Date(v);
      if (Number.isNaN(d.getTime())) {
        throw new Error(`accounts row: ${key} unparseable date string ${JSON.stringify(v)}`);
      }
      return d;
    }
    throw new Error(`accounts row: ${key} expected Date|string, got ${JSON.stringify(v)}`);
  };
  const requireDate = (key: string): Date => coerceDate(raw[key], key);
  const optionalDate = (key: string): Date | null => {
    const v = raw[key];
    if (v === null || v === undefined) return null;
    return coerceDate(v, key);
  };

  const id = unsafeAccountId(requireString('id'));
  const parentRaw = optionalString('parent_id');
  const currencyRaw = optionalString('currency');
  return {
    id,
    tenantId: requireString('tenant_id'),
    legalEntityId: unsafeLegalEntityId(requireString('legal_entity_id')),
    code: requireString('code'),
    name: requireString('name'),
    parentId: parentRaw === null ? null : unsafeAccountId(parentRaw),
    accountType: parseAccountType(raw.account_type),
    normalBalance: parseNormalBalance(raw.normal_balance),
    isPostable: requireBoolean('is_postable'),
    currency:
      currencyRaw === null ? null : parseCurrencyFromDb(currencyRaw, 'accounts.currency', id),
    description: optionalString('description'),
    metadata: parseAccountMetadata(raw.metadata),
    isActive: requireBoolean('is_active'),
    deactivatedAt: optionalDate('deactivated_at'),
    createdAt: requireDate('created_at'),
    updatedAt: requireDate('updated_at'),
  };
}

/**
 * Returns all accounts under `rootId`, NOT including the root itself.
 * Result is ordered by depth (root's children first, then grandchildren,
 * etc.) with `code` as the secondary sort within each depth level.
 *
 * Returns an empty array if the root has no children or doesn't exist.
 * Cross-tenant rows are invisible (RLS).
 */
export async function getAccountDescendants(
  tx: TenantTx,
  rootId: AccountId,
): Promise<readonly Account[]> {
  const result = await tx.execute(sql`
    WITH RECURSIVE descendants AS (
      SELECT a.*, 1 AS depth
      FROM app.accounts a
      WHERE a.parent_id = ${rootId}

      UNION ALL

      SELECT a.*, d.depth + 1 AS depth
      FROM app.accounts a
      INNER JOIN descendants d ON a.parent_id = d.id
      WHERE d.depth < ${MAX_TREE_DEPTH}
    )
    SELECT * FROM descendants ORDER BY depth, code
  `);
  return rowsFromResult(result).map(rawRowToAccount);
}

/**
 * Returns all ancestors of `accountId` up to the root, NOT including
 * the account itself. Result is ordered from immediate parent up to
 * root.
 *
 * Returns an empty array if the account has no parent (top-level) or
 * doesn't exist. Cross-tenant rows are invisible (RLS).
 */
export async function getAccountAncestors(
  tx: TenantTx,
  accountId: AccountId,
): Promise<readonly Account[]> {
  const result = await tx.execute(sql`
    WITH RECURSIVE ancestors AS (
      SELECT a.*, 1 AS depth
      FROM app.accounts a
      WHERE a.id = (SELECT parent_id FROM app.accounts WHERE id = ${accountId})

      UNION ALL

      SELECT a.*, an.depth + 1 AS depth
      FROM app.accounts a
      INNER JOIN ancestors an ON an.parent_id = a.id
      WHERE an.depth < ${MAX_TREE_DEPTH}
    )
    SELECT * FROM ancestors ORDER BY depth
  `);
  return rowsFromResult(result).map(rawRowToAccount);
}

/**
 * Returns the path from the root of the tree down to (and including)
 * `accountId`. Result is ordered root-first, account-last.
 *
 * For a top-level account, returns a single-element array with just
 * that account. Returns empty if the account doesn't exist.
 */
export async function getAccountRootPath(
  tx: TenantTx,
  accountId: AccountId,
): Promise<readonly Account[]> {
  // Implemented as ancestors-then-self in JS rather than a separate
  // recursive CTE; the queries are independent and the assembly cost
  // is trivial (path length is at most tree depth, typically 4-5).
  const self = await findAccountById(tx, accountId);
  if (self === null) return [];
  const ancestors = await getAccountAncestors(tx, accountId);
  // ancestors is ordered immediate-parent-up-to-root; reverse for
  // root-down then append self.
  return [...[...ancestors].reverse(), self];
}

/**
 * Returns `rootId` plus all its descendants — the entire subtree
 * rooted at this account. Result is ordered root-first, then by depth
 * and code (same as `getAccountDescendants` with the root prepended).
 *
 * Returns an empty array if the root doesn't exist. Cross-tenant rows
 * are invisible (RLS).
 */
export async function getAccountSubtree(
  tx: TenantTx,
  rootId: AccountId,
): Promise<readonly Account[]> {
  const result = await tx.execute(sql`
    WITH RECURSIVE subtree AS (
      SELECT a.*, 0 AS depth
      FROM app.accounts a
      WHERE a.id = ${rootId}

      UNION ALL

      SELECT a.*, s.depth + 1 AS depth
      FROM app.accounts a
      INNER JOIN subtree s ON a.parent_id = s.id
      WHERE s.depth < ${MAX_TREE_DEPTH}
    )
    SELECT * FROM subtree ORDER BY depth, code
  `);
  return rowsFromResult(result).map(rawRowToAccount);
}

/**
 * postgres-js (via Drizzle) returns `tx.execute(sql)` results with
 * the rows on the result object itself (it's array-like). Accept either
 * shape — the result object with a `rows` property or a plain array —
 * to insulate callers from driver-internal changes.
 */
function rowsFromResult(result: unknown): readonly Record<string, unknown>[] {
  if (Array.isArray(result)) return result as Record<string, unknown>[];
  if (result !== null && typeof result === 'object' && 'rows' in result) {
    const rows = (result as { rows: unknown }).rows;
    if (Array.isArray(rows)) return rows as Record<string, unknown>[];
  }
  throw new Error(
    `tx.execute: unexpected result shape ${JSON.stringify(result, null, 2).slice(0, 200)}`,
  );
}
