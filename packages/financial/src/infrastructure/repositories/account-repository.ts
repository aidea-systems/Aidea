import type { AccountId, Currency, LegalEntityId } from '@bi/core';
import { type SQL, and, eq, ilike, isNull, or, sql } from 'drizzle-orm';
import { type Account, parseAccountType, parseNormalBalance } from '../../domain/account.js';
import { parseCurrencyFromDb } from '../../domain/currency.js';
import { type AccountType, type NormalBalance, accounts } from '../db/tables/accounts.js';
import type { TenantTx } from '../db/with-tenant-tx.js';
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
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
