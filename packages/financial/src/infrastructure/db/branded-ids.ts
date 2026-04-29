import type { LegalEntityId, PartyId, PartyTaxIdId } from '@bi/core';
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
 *      (`legalEntityIdColumn`, `partyIdColumn`, `partyTaxIdIdColumn`).
 *   4. Structural-parser tail-attaches inside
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
