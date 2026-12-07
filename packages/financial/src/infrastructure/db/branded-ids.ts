import type {
  AccountId,
  BankAccountId,
  BusinessPremisesId,
  CashRegisterId,
  LegalEntityId,
  PartyId,
  PartyTaxIdId,
  PeriodId,
  SourceRecordId,
  TaxClassId,
  TransactionId,
  TransactionLegId,
} from '@bi/core';
import { brandedIdColumn } from '@bi/db';

/**
 * Drizzle column type bridge for `LegalEntityId` (ADR 0012).
 *
 * Reads from the database type as `LegalEntityId` directly — no helper
 * call at the call site. Every bridge in this file is built from
 * `brandedIdColumn` in `@bi/db`, which holds the one `as` cast they all
 * share.
 *
 * Sanctioned `as`-cast inventory:
 *   1. `parseOib` tail-attach (`@bi/core/values/oib.ts`).
 *   2. `parseCurrency` tail-attach (`@bi/core/values/currency.ts`).
 *   3. The single `customType.fromDriver` cast inside `brandedIdColumn`
 *      (`@bi/db`), from which every branded ID column type is built
 *      (`legalEntityIdColumn`, `partyIdColumn`, `partyTaxIdIdColumn`,
 *      `accountIdColumn`, `bankAccountIdColumn`, `periodIdColumn`,
 *      `sourceRecordIdColumn`, `transactionIdColumn`,
 *      `transactionLegIdColumn`, `taxClassIdColumn`,
 *      `businessPremisesIdColumn`, `cashRegisterIdColumn`, and other
 *      modules' equivalents).
 *   4. One `parse<Entity>Id` tail-attach per branded ID type
 *      (`parseLegalEntityId`, `parsePartyId`, `parsePartyTaxIdId`,
 *      `parseAccountId`, `parseBankAccountId`, `parsePeriodId`,
 *      `parseSourceRecordId`, `parseTransactionId`,
 *      `parseTransactionLegId`, `parseTaxClassId`,
 *      `parseBusinessPremisesId`, `parseCashRegisterId`).
 *   5. One `unsafe<Entity>Id` per branded ID type — the documented
 *      escape hatch.
 *   6. Structural-parser tail-attaches inside
 *      `repositories/party-mappers.ts` — one per `parse*` over a closed
 *      union (`parseAddressKind`, `parsePartyType`,
 *      `parsePartyTaxIdKind`, `parsePartyTaxIdPartyType`). Per ADR 0014,
 *      jsonb hydration parses-not-casts, and the brand-attach happens at
 *      the validated-membership boundary inside each parser.
 *   7. `parseBasisPoints` tail-attach (`@bi/core/values/basis-points.ts`),
 *      after the integer and range checks.
 *   8. `parseBusinessPremisesCode` and `parseCashRegisterCode`
 *      tail-attaches (`@bi/core/values/`), after their format checks.
 *   9. `parsePin` tail-attach (`@bi/org/domain/pin.ts`), after its length
 *      and digit checks.
 *
 * Each `as` is safe because validation precedes it: the column is
 * `uuid` (Drizzle narrows driver output to `string`; values originate
 * from `gen_random_uuid()`); the parser tail-attaches sit immediately
 * after `includes(...)` membership checks against the closed enum.
 *
 * No further `as` casts may be added elsewhere in the codebase. The
 * escape hatch for branding strings outside these patterns is
 * `unsafe<Entity>Id` from `@bi/core`.
 */
export const legalEntityIdColumn = brandedIdColumn<LegalEntityId>();

/**
 * Drizzle column type bridge for `PartyId`. See `legalEntityIdColumn`
 * for the rationale; the contract is identical.
 */
export const partyIdColumn = brandedIdColumn<PartyId>();

/**
 * Drizzle column type bridge for `PartyTaxIdId`. See `legalEntityIdColumn`
 * for the rationale; the contract is identical.
 */
export const partyTaxIdIdColumn = brandedIdColumn<PartyTaxIdId>();

/**
 * Drizzle column type bridge for `AccountId`. See `legalEntityIdColumn`
 * for the rationale; the contract is identical. Used for both the
 * primary `accounts.id` column and the self-referencing `accounts.parent_id`
 * column (the latter is nullable; Drizzle's column nullability is what
 * surfaces `AccountId | null` at the call site).
 */
export const accountIdColumn = brandedIdColumn<AccountId>();

/**
 * Drizzle column type bridge for `BankAccountId`. See `legalEntityIdColumn`
 * for the rationale; the contract is identical.
 */
export const bankAccountIdColumn = brandedIdColumn<BankAccountId>();

/**
 * Drizzle column type bridge for `PeriodId`. See `legalEntityIdColumn`
 * for the rationale; the contract is identical.
 */
export const periodIdColumn = brandedIdColumn<PeriodId>();

/**
 * Drizzle column type bridge for `SourceRecordId`. See `legalEntityIdColumn`
 * for the rationale; the contract is identical.
 */
export const sourceRecordIdColumn = brandedIdColumn<SourceRecordId>();

/**
 * Drizzle column type bridge for `TransactionId`. See `legalEntityIdColumn`
 * for the rationale; the contract is identical. Used for both the primary
 * `transactions.id` column and the self-referencing
 * `transactions.reverses_transaction_id` /
 * `transactions.reversed_by_transaction_id` columns (the latter two are
 * nullable; Drizzle's column nullability surfaces `TransactionId | null`).
 */
export const transactionIdColumn = brandedIdColumn<TransactionId>();

/**
 * Drizzle column type bridge for `TransactionLegId`. See
 * `legalEntityIdColumn` for the rationale; the contract is identical.
 */
export const transactionLegIdColumn = brandedIdColumn<TransactionLegId>();

/**
 * Drizzle column type bridge for `TaxClassId`. See `legalEntityIdColumn`
 * for the rationale; the contract is identical.
 */
export const taxClassIdColumn = brandedIdColumn<TaxClassId>();

/**
 * Drizzle column type bridge for `BusinessPremisesId`. See
 * `legalEntityIdColumn` for the rationale; the contract is identical.
 */
export const businessPremisesIdColumn = brandedIdColumn<BusinessPremisesId>();

/**
 * Drizzle column type bridge for `CashRegisterId`. Used for
 * `cash_registers.id` and for the nullable
 * `transaction_legs.cash_register_id`.
 */
export const cashRegisterIdColumn = brandedIdColumn<CashRegisterId>();
