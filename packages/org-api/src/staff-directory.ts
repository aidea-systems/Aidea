import type { BusinessUnitId, StaffMemberId } from '@bi/core';
import type { TenantTx } from '@bi/db';

/**
 * A person who works at a venue, as much of them as another module may
 * know: who they are called. No OIB, nothing about their PIN.
 */
export type StaffAtUnit = {
  readonly id: StaffMemberId;
  readonly name: string;
};

/**
 * How a module that depends on `org` learns who works at a business
 * unit: to offer a list of people to give a piece of work to, and to
 * check that the person named for it is one of them.
 *
 * It runs on the caller's open tenant transaction and writes nothing.
 *
 * The implementation lives in `@bi/org` and is supplied by the
 * composition root.
 */
export type StaffDirectory = {
  /**
   * The active staff members assigned to this business unit, by name.
   * Empty for a unit that has none, or that is not in the tenant.
   */
  listStaffAtUnit(tx: TenantTx, businessUnitId: BusinessUnitId): Promise<StaffAtUnit[]>;
};
