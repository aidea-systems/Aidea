import type { AccountId, BankAccountId, Currency, Iban, LegalEntityId, PartyId } from '@bi/core';
import { type SQL, and, eq, ilike, or, sql } from 'drizzle-orm';
import { type BankAccount, rowToBankAccount } from '../../domain/bank-account.js';
import { bankAccounts } from '../db/tables/bank-accounts.js';
import type { TenantTx } from '../db/with-tenant-tx.js';
import { escapeIlikePattern } from './search-helpers.js';

export const SEARCH_MIN_LENGTH = 2;
export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;

/**
 * Single insert payload for `insertBankAccount`. The repository does no
 * cross-row validation — pre-checks (LE/Party/Account existence,
 * currency coupling) live in `createBankAccount`. Composite-FK
 * violations from the DB layer are the safety net.
 */
export type BankAccountInsertData = {
  tenantId: string;
  legalEntityId: LegalEntityId;
  partyId: PartyId;
  iban: Iban;
  swift: string | null;
  bankName: string;
  currency: Currency;
  linkedAccountId: AccountId | null;
  adapterConfig: Record<string, unknown>;
  openingBalance: bigint;
  metadata: Record<string, unknown>;
};

/**
 * Insert a BankAccount row, letting the DB generate the `id` via
 * `gen_random_uuid()`. Returns the hydrated domain BankAccount.
 *
 * Throws on:
 *   - `bank_accounts_tenant_iban_unique` (duplicate IBAN within tenant)
 *   - `bank_accounts_party_in_legal_entity_fk` (party not in same LE,
 *     or party not found at all)
 *   - `bank_accounts_linked_account_in_legal_entity_fk` (linked account
 *     not in same LE, or not found)
 *   - `bank_accounts_currency_check` (unsupported currency code — only
 *     reachable if a caller bypasses the Currency brand)
 *
 * Callers wrap with try/catch and translate via the
 * `is*UniqueViolation` / `is*FkViolation` helpers below.
 */
export async function insertBankAccount(
  tx: TenantTx,
  data: BankAccountInsertData,
): Promise<BankAccount> {
  const inserted = await tx
    .insert(bankAccounts)
    .values({
      tenantId: data.tenantId,
      legalEntityId: data.legalEntityId,
      partyId: data.partyId,
      iban: data.iban,
      swift: data.swift,
      bankName: data.bankName,
      currency: data.currency,
      linkedAccountId: data.linkedAccountId,
      adapterConfig: data.adapterConfig,
      openingBalance: data.openingBalance,
      metadata: data.metadata,
    })
    .returning();
  const row = inserted[0];
  if (!row) {
    throw new Error('insertBankAccount: returning() yielded no row');
  }
  return rowToBankAccount(row);
}

/**
 * The exact set of fields the repository will write through
 * `updateBankAccountFields`. Mirrors `UpdatableBankAccountFields` from
 * the domain module but with each key as `?` (Drizzle-friendly partial).
 */
export type UpdatableBankAccountRowFields = {
  bankName?: string;
  swift?: string | null;
  linkedAccountId?: AccountId | null;
  adapterConfig?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
};

/**
 * Apply a partial update over the mutable subset of BankAccount fields
 * per ADR 0013. Empty `fields` is a true no-op (no UPDATE issued,
 * `updated_at` preserved).
 */
export async function updateBankAccountFields(
  tx: TenantTx,
  id: BankAccountId,
  fields: UpdatableBankAccountRowFields,
): Promise<void> {
  const set: Record<string, unknown> = {};
  if (fields.bankName !== undefined) set.bankName = fields.bankName;
  if (fields.swift !== undefined) set.swift = fields.swift;
  if (fields.linkedAccountId !== undefined) set.linkedAccountId = fields.linkedAccountId;
  if (fields.adapterConfig !== undefined) set.adapterConfig = fields.adapterConfig;
  if (fields.metadata !== undefined) set.metadata = fields.metadata;

  if (Object.keys(set).length === 0) return;
  set.updatedAt = sql`now()`;

  await tx.update(bankAccounts).set(set).where(eq(bankAccounts.id, id));
}

/**
 * Replace `bank_accounts.metadata` wholesale. Used by the lifecycle
 * services for the already-in-target-state idempotent case (where
 * `is_active` / `deactivated_at` shouldn't move).
 */
export async function replaceBankAccountMetadata(
  tx: TenantTx,
  id: BankAccountId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(bankAccounts)
    .set({ metadata, updatedAt: sql`now()` })
    .where(eq(bankAccounts.id, id));
}

/**
 * Set `is_active = false`, `deactivated_at = now()`, and replace metadata
 * with the provided object (caller appended the new lifecycle_history
 * entry already). Mirrors `deactivateAccountRow` / `deactivatePartyRow`.
 */
export async function deactivateBankAccountRow(
  tx: TenantTx,
  id: BankAccountId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(bankAccounts)
    .set({
      isActive: false,
      deactivatedAt: sql`now()`,
      metadata,
      updatedAt: sql`now()`,
    })
    .where(eq(bankAccounts.id, id));
}

export async function reactivateBankAccountRow(
  tx: TenantTx,
  id: BankAccountId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(bankAccounts)
    .set({
      isActive: true,
      deactivatedAt: null,
      metadata,
      updatedAt: sql`now()`,
    })
    .where(eq(bankAccounts.id, id));
}

// ---------------------------------------------------------------------------
// PG error → tagged error translators.
//
// Each helper checks postgres error code + constraint name. The named
// constraints in migration 0011 make the discrimination reliable.
// ---------------------------------------------------------------------------

export function isBankAccountIbanUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'bank_accounts_tenant_iban_unique';
}

export function isBankAccountPartyInLegalEntityFkViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23503' && r.constraint_name === 'bank_accounts_party_in_legal_entity_fk';
}

export function isBankAccountLinkedAccountInLegalEntityFkViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return (
    r.code === '23503' && r.constraint_name === 'bank_accounts_linked_account_in_legal_entity_fk'
  );
}

// ---------------------------------------------------------------------------
// Reads.
// ---------------------------------------------------------------------------

export async function findBankAccountById(
  tx: TenantTx,
  id: BankAccountId,
): Promise<BankAccount | null> {
  const rows = await tx.select().from(bankAccounts).where(eq(bankAccounts.id, id)).limit(1);
  const row = rows[0];
  return row ? rowToBankAccount(row) : null;
}

export async function findBankAccountByIban(tx: TenantTx, iban: Iban): Promise<BankAccount | null> {
  const rows = await tx.select().from(bankAccounts).where(eq(bankAccounts.iban, iban)).limit(1);
  const row = rows[0];
  return row ? rowToBankAccount(row) : null;
}

/**
 * Filter set for `listBankAccounts`. AND'd into the WHERE clause.
 * Search matches `iban LIKE 'q%'` (prefix) OR `bank_name ILIKE '%q%'`
 * (substring), backed by the `bank_accounts_search_trgm` GIN index.
 */
export type BankAccountListFilters = {
  legalEntityId?: LegalEntityId;
  currency?: Currency;
  search?: string;
  includeInactive?: boolean;
};

export type BankAccountCursor = {
  iban: string;
  id: BankAccountId;
};

export type BankAccountPage = {
  bankAccounts: readonly BankAccount[];
  nextCursor: BankAccountCursor | null;
};

/**
 * Forward-paginated, filterable, searchable BankAccount listing per ADR
 * 0014. Composite cursor `(iban, id)` — IBAN is the natural display
 * ordering and reasonably unique on its own; `id` is the disambiguator.
 */
export async function listBankAccounts(
  tx: TenantTx,
  filters: BankAccountListFilters,
  cursor: BankAccountCursor | null,
  limit: number,
): Promise<BankAccountPage> {
  if (filters.search !== undefined && filters.search.length < SEARCH_MIN_LENGTH) {
    throw new Error(
      `listBankAccounts: search must be at least ${SEARCH_MIN_LENGTH} characters; got ${filters.search.length}`,
    );
  }
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`listBankAccounts: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }

  const conditions: SQL[] = [];

  if (filters.legalEntityId !== undefined) {
    conditions.push(eq(bankAccounts.legalEntityId, filters.legalEntityId));
  }
  if (filters.currency !== undefined) {
    conditions.push(eq(bankAccounts.currency, filters.currency));
  }
  if (!filters.includeInactive) {
    conditions.push(eq(bankAccounts.isActive, true));
  }
  if (filters.search !== undefined) {
    const escaped = escapeIlikePattern(filters.search);
    const ibanPrefix = `${escaped}%`;
    const namePattern = `%${escaped}%`;
    const searchClause = or(
      ilike(bankAccounts.iban, ibanPrefix),
      ilike(bankAccounts.bankName, namePattern),
    );
    if (searchClause !== undefined) conditions.push(searchClause);
  }
  if (cursor !== null) {
    conditions.push(
      sql`(${bankAccounts.iban}, ${bankAccounts.id}) > (${cursor.iban}, ${cursor.id})`,
    );
  }

  const rows = await tx
    .select()
    .from(bankAccounts)
    .where(and(...conditions))
    .orderBy(bankAccounts.iban, bankAccounts.id)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const hydrated = pageRows.map(rowToBankAccount);

  if (!hasMore) {
    return { bankAccounts: hydrated, nextCursor: null };
  }
  const lastRow = pageRows[pageRows.length - 1];
  if (!lastRow) {
    return { bankAccounts: hydrated, nextCursor: null };
  }
  return {
    bankAccounts: hydrated,
    nextCursor: { iban: lastRow.iban, id: lastRow.id },
  };
}
