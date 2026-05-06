import {
  type AccountId,
  type BankAccountId,
  type Currency,
  type Iban,
  type LegalEntityId,
  type PartyId,
  isErr,
  parseIban,
} from '@bi/core';
import type { bankAccounts } from '../infrastructure/db/tables/bank-accounts.js';
import { parseCurrencyFromDb } from './currency.js';

/**
 * Domain shape of a BankAccount row.
 *
 * Distinct from `BankAccountInfo` (a counterparty-info jsonb on Party).
 * `BankAccount` represents *our own* bank accounts where money sits;
 * `BankAccountInfo` represents counterparty bank account details.
 *
 * `iban` is the structurally-validated Iban brand. The repository row
 * mapper parses the column via `parseIban` and throws on failure — the
 * DB CHECK and adapter ingestion are responsible for guaranteeing
 * structural validity at write time, so a parse failure on read is a
 * programmer error.
 *
 * `partyId` is **create-only** — changing the owning Party is a transfer
 * with audit semantics, not a field edit, and is handled by a future
 * `transferBankAccountOwnership` operation. This is enforced at the
 * application layer by `partyId`'s absence from `UpdatableBankAccountFields`.
 *
 * `linkedAccountId` is `AccountId | null` and DOES appear in
 * `UpdatableBankAccountFields`, but with a constraint: only `null → set`
 * and `set → null` transitions are permitted through `updateBankAccount`.
 * True rebinds (`set → different non-null`) are rejected with
 * `LinkedAccountAlreadySet` and routed to a future `relinkBankAccount`
 * operation, which will have audit semantics once Phase 2 posting
 * history exists.
 *
 * `openingBalance` is `bigint` minor units. Negative values are valid
 * (overdraft accounts). Posting this as an opening Transaction is
 * deferred to Phase 2.
 */
export type BankAccount = {
  readonly id: BankAccountId;
  readonly tenantId: string;
  readonly legalEntityId: LegalEntityId;
  readonly partyId: PartyId;
  readonly iban: Iban;
  readonly swift: string | null;
  readonly bankName: string;
  readonly currency: Currency;
  readonly linkedAccountId: AccountId | null;
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly adapterConfig: Record<string, unknown>;
  readonly openingBalance: bigint;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/**
 * The exact set of fields `updateBankAccount` may mutate, per ADR 0013.
 * Notably narrow — every absence is intentional:
 *
 * - `id`, `tenantId`, `legalEntityId`, `createdAt`, `updatedAt`,
 *   `isActive`, `deactivatedAt` are structural / lifecycle / audit
 *   fields and never user-mutable via this operation. Lifecycle is
 *   owned by `deactivateBankAccount` / `reactivateBankAccount`.
 * - `partyId` is the owning Party. Changing it is a transfer (shared-
 *   account / trust-account scenarios) with audit semantics, not a
 *   field edit. Future `transferBankAccountOwnership` operation. See
 *   backlog.
 * - `iban` is the natural key on `(tenant_id, iban)`. A future
 *   `changeBankAccountIban` operation handles the rare correction case.
 * - `currency` would invalidate historical postings once Phase 2 lands.
 *   Future `changeBankAccountCurrency` operation. See backlog.
 * - `openingBalance` is set at create time and locked in for accounting
 *   integrity once postings exist.
 *
 * `linkedAccountId` IS in this set, with a `null → set` / `set → null`
 * constraint enforced by `updateBankAccount`. The set→different rebind
 * case is rejected; it goes through `relinkBankAccount` (backlog).
 *
 * jsonb fields (`adapterConfig`, `metadata`) replace wholesale on update,
 * not merged — see ADR 0013.
 */
export type UpdatableBankAccountFields = {
  bankName: string;
  swift: string | null;
  linkedAccountId: AccountId | null;
  adapterConfig: Record<string, unknown>;
  metadata: Record<string, unknown>;
};

/**
 * Row → domain mapper. Drizzle's branded customType.fromDriver brands the
 * IDs (`id`, `legalEntityId`, `partyId`, `linkedAccountId`); we still
 * need to:
 *   - parse `iban` to the Iban brand (`parseIban`, throw on err — DB
 *     invariant guaranteed by ingestion, structural failure is a bug).
 *   - parse `currency` to the Currency brand (`parseCurrencyFromDb`,
 *     throws on err — DB CHECK guarantee).
 *
 * Drizzle hands us `Record<string, unknown>` for jsonb columns; we
 * cast both jsonb fields to `Record<string, unknown>` (no parsing —
 * structural shape is the consumer's contract, mirroring how Account
 * does not validate `metadata` shape at the read boundary).
 */
export function rowToBankAccount(row: typeof bankAccounts.$inferSelect): BankAccount {
  const ibanResult = parseIban(row.iban);
  if (isErr(ibanResult)) {
    throw new Error(
      `bank_accounts.iban (row ${row.id}): parseIban failed (kind=${ibanResult.error.kind}, input=${JSON.stringify(row.iban)})`,
    );
  }
  return {
    id: row.id,
    tenantId: row.tenantId,
    legalEntityId: row.legalEntityId,
    partyId: row.partyId,
    iban: ibanResult.value,
    swift: row.swift,
    bankName: row.bankName,
    currency: parseCurrencyFromDb(row.currency, 'bank_accounts.currency', row.id),
    linkedAccountId: row.linkedAccountId,
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    adapterConfig: row.adapterConfig as Record<string, unknown>,
    openingBalance: row.openingBalance,
    metadata: row.metadata as Record<string, unknown>,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
