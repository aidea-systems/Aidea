import type { LegalEntityId, PartyId } from '@bi/core';
import { customType } from 'drizzle-orm/pg-core';

/**
 * Drizzle column type bridge for `LegalEntityId` (ADR 0012).
 *
 * Reads from the database type as `LegalEntityId` directly — no helper
 * call at the call site. The `as LegalEntityId` cast inside `fromDriver`
 * is the second sanctioned `as` cast in the codebase (the first is in
 * `parseOib`; the matching `partyIdColumn` below is the third). It is
 * safe because the column is `uuid` at the DB layer, Drizzle has already
 * narrowed driver output to `string`, and the values originate from
 * `gen_random_uuid()` defaults.
 *
 * No further `as` casts may be added elsewhere in the codebase. The
 * escape hatch for branding strings outside the DB read path is
 * `unsafeLegalEntityId` from `@bi/core`.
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
