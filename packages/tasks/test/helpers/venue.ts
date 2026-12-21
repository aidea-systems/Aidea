import {
  type BusinessUnitId,
  type StaffMemberId,
  createModuleRegistry,
  parseOib,
  runWithTenantContext,
} from '@bi/core';
import type { Database } from '@bi/db';
import { createLegalEntity, financialModule, legalEntityLookup } from '@bi/financial';
import {
  INDUSTRIES,
  type Preset,
  businessUnitLookup,
  createBusinessUnit,
  createStaffMember,
  orgModule,
  parsePin,
  staffDirectory,
} from '@bi/org';
import { type TasksDeps, tasksModule } from '../../src/index.js';
import {
  TASKS_TENANT_A,
  TASKS_TENANT_B,
  TASKS_USER_A,
  TASKS_USER_A2,
  TASKS_USER_B,
} from './test-tenants.js';

/**
 * Fixtures for the tasks integration tests: `financial` and `org` wired
 * in the way the composition root wires them, and a venue with staff
 * built through their services. That is why both are devDependencies
 * of this package while its production code imports only `@bi/org-api`.
 */

export const UNKNOWN_ID = '00000000-0000-0000-0000-000000099999';

export type As = <T>(fn: () => Promise<T>) => Promise<T>;
export const asA: As = (fn) =>
  runWithTenantContext({ tenantId: TASKS_TENANT_A, userId: TASKS_USER_A, roles: [] }, fn);
/** A colleague of `asA` in the same tenant. */
export const asA2: As = (fn) =>
  runWithTenantContext({ tenantId: TASKS_TENANT_A, userId: TASKS_USER_A2, roles: [] }, fn);
export const asB: As = (fn) =>
  runWithTenantContext({ tenantId: TASKS_TENANT_B, userId: TASKS_USER_B, roles: [] }, fn);

const registry = createModuleRegistry([financialModule, orgModule, tasksModule]);
// The services under test never look at a unit's module switches (the
// API guard does), so every industry gets an empty preset here.
const presets: readonly Preset[] = INDUSTRIES.map((key) => ({ key, name: key, modules: [] }));

/** A clock the test moves by hand. Every service under test reads this one. */
export type TestClock = { now: Date; read: () => Date };
export function testClock(start: string): TestClock {
  const clock: TestClock = { now: new Date(start), read: () => clock.now };
  return clock;
}

/** The module's dependencies as `apps/api` supplies them, with the test's clock. */
export function tasksDeps(clock: TestClock): TasksDeps {
  return { clock: clock.read, businessUnits: businessUnitLookup, staff: staffDirectory };
}

export function must<T, E>(
  what: string,
  r: { kind: 'ok'; value: T } | { kind: 'err'; error: E },
): T {
  if (r.kind !== 'ok') throw new Error(`fixture ${what}: ${JSON.stringify(r.error)}`);
  return r.value;
}

/** A company with one venue, a hotel. */
export async function venue(
  db: Database,
  as: As,
  oib: string,
  name: string,
): Promise<BusinessUnitId> {
  const company = must(
    'legal entity',
    await as(() =>
      createLegalEntity(db, { name: `${name} d.o.o.`, oib: must('OIB', parseOib(oib)) }),
    ),
  ).id;
  return must(
    `venue ${name}`,
    await as(() =>
      createBusinessUnit(
        db,
        { legalEntities: legalEntityLookup, modules: registry, presets },
        { legalEntityId: company, name, industry: 'hotel' },
      ),
    ),
  ).id;
}

/** A staff member assigned to the given units. */
export async function staffMember(
  db: Database,
  as: As,
  name: string,
  businessUnitIds: readonly BusinessUnitId[],
): Promise<StaffMemberId> {
  const pin = must('PIN', parsePin('4821'));
  const created = await as(() =>
    createStaffMember(db, { name, pin, businessUnitIds, permissions: [] }),
  );
  return must(`staff member ${name}`, created).id;
}
