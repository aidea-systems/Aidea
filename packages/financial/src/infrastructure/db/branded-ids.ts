import type {
  AccountId,
  BankAccountId,
  LegalEntityId,
  PartyId,
  PartyTaxIdId,
  PeriodId,
  SourceRecordId,
  TransactionId,
  TransactionLegId,
} from '@bi/core';
import { customType } from 'drizzle-orm/pg-core';

/**
 * Drizzle column type bridge for `LegalEntityId` (ADR 0012).
 *
 * Reads from the database type as `LegalEntityId` directly — no helper
 * call at the call site. The `as LegalEntityId` cast inside `fromDriver`
 * is one of the sanctioned `as` casts in the codebase.
 *
 * Sanctioned `as`-cast inventory:
 *   1. `parseOib` tail-attach (`@bi/core/values/oib.ts`).
 *   2. `parseCurrency` tail-attach (`@bi/core/values/currency.ts`).
 *   3. One `customType.fromDriver` per branded ID column type
 *      (`legalEntityIdColumn`, `partyIdColumn`, `partyTaxIdIdColumn`,
 *      `accountIdColumn`, `bankAccountIdColumn`, `periodIdColumn`,
 *      `sourceRecordIdColumn`, `transactionIdColumn`,
 *      `transactionLegIdColumn`).
 *   4. One `parse<Entity>Id` tail-attach per branded ID type
 *      (`parseLegalEntityId`, `parsePartyId`, `parsePartyTaxIdId`,
 *      `parseAccountId`, `parseBankAccountId`, `parsePeriodId`,
 *      `parseSourceRecordId`, `parseTransactionId`,
 *      `parseTransactionLegId`).
 *   5. One `unsafe<Entity>Id` per branded ID type — the documented
 *      escape hatch.
 *   6. Structural-parser tail-attaches inside
 *      `repositories/party-mappers.ts` — one per `parse*` over a closed
 *      union (`parseAddressKind`, `parsePartyType`,
 *      `parsePartyTaxIdKind`, `parsePartyTaxIdPartyType`). Per ADR 0014,
 *      jsonb hydration parses-not-casts, and the brand-attach happens at
 *      the validated-membership boundary inside each parser.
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
export const legalEntityIdColumn = customType<{ data: LegalEntityId; driverData: string }>({
  dataType() {
    return 'uuid';
  },
  toDriver(value) {
    return value;
  },
  fromDriver(value) {
    return value as LegalEntityId;
  },
});

/**
 * Drizzle column type bridge for `PartyId`. See `legalEntityIdColumn`
 * for the rationale; the contract is identical.
 */
export const partyIdColumn = customType<{ data: PartyId; driverData: string }>({
  dataType() {
    return 'uuid';
  },
  toDriver(value) {
    return value;
  },
  fromDriver(value) {
    return value as PartyId;
  },
});

/**
 * Drizzle column type bridge for `PartyTaxIdId`. See `legalEntityIdColumn`
 * for the rationale; the contract is identical.
 */
export const partyTaxIdIdColumn = customType<{ data: PartyTaxIdId; driverData: string }>({
  dataType() {
    return 'uuid';
  },
  toDriver(value) {
    return value;
  },
  fromDriver(value) {
    return value as PartyTaxIdId;
  },
});

/**
 * Drizzle column type bridge for `AccountId`. See `legalEntityIdColumn`
 * for the rationale; the contract is identical. Used for both the
 * primary `accounts.id` column and the self-referencing `accounts.parent_id`
 * column (the latter is nullable; Drizzle's column nullability is what
 * surfaces `AccountId | null` at the call site).
 */
export const accountIdColumn = customType<{ data: AccountId; driverData: string }>({
  dataType() {
    return 'uuid';
  },
  toDriver(value) {
    return value;
  },
  fromDriver(value) {
    return value as AccountId;
  },
});

/**
 * Drizzle column type bridge for `BankAccountId`. See `legalEntityIdColumn`
 * for the rationale; the contract is identical.
 */
export const bankAccountIdColumn = customType<{ data: BankAccountId; driverData: string }>({
  dataType() {
    return 'uuid';
  },
  toDriver(value) {
    return value;
  },
  fromDriver(value) {
    return value as BankAccountId;
  },
});

/**
 * Drizzle column type bridge for `PeriodId`. See `legalEntityIdColumn`
 * for the rationale; the contract is identical.
 */
export const periodIdColumn = customType<{ data: PeriodId; driverData: string }>({
  dataType() {
    return 'uuid';
  },
  toDriver(value) {
    return value;
  },
  fromDriver(value) {
    return value as PeriodId;
  },
});

/**
 * Drizzle column type bridge for `SourceRecordId`. See `legalEntityIdColumn`
 * for the rationale; the contract is identical.
 */
export const sourceRecordIdColumn = customType<{
  data: SourceRecordId;
  driverData: string;
}>({
  dataType() {
    return 'uuid';
  },
  toDriver(value) {
    return value;
  },
  fromDriver(value) {
    return value as SourceRecordId;
  },
});

/**
 * Drizzle column type bridge for `TransactionId`. See `legalEntityIdColumn`
 * for the rationale; the contract is identical. Used for both the primary
 * `transactions.id` column and the self-referencing
 * `transactions.reverses_transaction_id` /
 * `transactions.reversed_by_transaction_id` columns (the latter two are
 * nullable; Drizzle's column nullability surfaces `TransactionId | null`).
 */
export const transactionIdColumn = customType<{
  data: TransactionId;
  driverData: string;
}>({
  dataType() {
    return 'uuid';
  },
  toDriver(value) {
    return value;
  },
  fromDriver(value) {
    return value as TransactionId;
  },
});

/**
 * Drizzle column type bridge for `TransactionLegId`. See
 * `legalEntityIdColumn` for the rationale; the contract is identical.
 */
export const transactionLegIdColumn = customType<{
  data: TransactionLegId;
  driverData: string;
}>({
  dataType() {
    return 'uuid';
  },
  toDriver(value) {
    return value;
  },
  fromDriver(value) {
    return value as TransactionLegId;
  },
});
