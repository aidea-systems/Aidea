import { customType } from 'drizzle-orm/pg-core';

/**
 * Builds the Drizzle column type for a `uuid` column whose values carry a
 * branded ID type from `@bi/core` (ADR 0012).
 *
 * Rows read through a column built here come back typed as the branded ID
 * directly, with no helper call at the call site. Each module declares its
 * own named column types from this one helper:
 *
 *   export const legalEntityIdColumn = brandedIdColumn<LegalEntityId>();
 *   ...
 *   id: legalEntityIdColumn('id').primaryKey(),
 *
 * The `as TId` cast in `fromDriver` is the single sanctioned cast behind
 * every branded ID column in the codebase. It is safe because the column
 * is `uuid` (Drizzle narrows driver output to `string`) and the values
 * originate from `gen_random_uuid()`. The full inventory of sanctioned
 * casts is documented in
 * `packages/financial/src/infrastructure/db/branded-ids.ts`.
 */
export function brandedIdColumn<TId extends string>() {
  return customType<{ data: TId; driverData: string }>({
    dataType() {
      return 'uuid';
    },
    toDriver(value) {
      return value;
    },
    fromDriver(value) {
      return value as TId;
    },
  });
}
