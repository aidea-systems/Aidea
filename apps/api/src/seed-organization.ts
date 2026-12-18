import {
  type BusinessUnitId,
  type LegalEntityId,
  SYSTEM_ACTOR_ID,
  isOk,
  runWithTenantContext,
} from '@bi/core';
import {
  type Database,
  getServiceModeDb,
  getUserModeDb,
  tenants,
  withExplicitTenant,
} from '@bi/db';
import { legalEntityLookup, listActiveLegalEntities } from '@bi/financial';
import {
  type CreateBusinessUnitDeps,
  type CreateBusinessUnitInput,
  type GrantPlace,
  MAX_LIST_LIMIT,
  createBusinessUnit,
  enableModule,
  listBusinessUnits,
  staffDirectory,
  updateUserProfile,
} from '@bi/org';
import type { RoleId } from './access.js';
import { moduleRegistry, presets } from './modules.js';
import { seedAccommodationDemo } from './seed-accommodation-demo.js';
import { seedTasksDemo } from './seed-tasks-demo.js';
import { seedTillDemo } from './seed-till-demo.js';
import { seedTillHistory } from './seed-till-history.js';
import { allowIntoTenant, describeUser, ensureSignInUser, giveRole } from './sign-in-accounts.js';

/**
 * Development data for the web app: people to sign in as (an owner, a
 * receptionist, a housekeeper and a till's tablet; see `ACCOUNTS`), an
 * organization to see, and two venues whose tills are ready to sell
 * (`./seed-till-demo.ts`). Run after `pnpm db:seed`, which creates the
 * dev tenant's legal entity and its chart of accounts.
 *
 * It lives in `apps/api` because it spans modules (`financial` for the legal
 * entity, `org` for the business units) and the control plane (who may
 * sign in to the tenant), which only the composition root may do.
 *
 * Local only. It gives a known password access to a tenant, so it refuses
 * to run unless SUPABASE_URL points at this machine.
 *
 * Idempotent, record by record: a business unit whose name exists is left
 * as it is, except that the modules of its industry's preset are switched
 * on if they are not (a unit seeded before a module joined its preset does
 * not gain it by itself); each sign-in account is created once and
 * afterwards only has its password set to the configured one, and a
 * role it already holds is left as it is.
 *
 * Business units go through `createBusinessUnit` on the user-mode
 * connection, like a request would, so RLS and the same checks apply. The
 * service-mode connection is used only for the two control-plane tables.
 */

type UnitSeed = Omit<CreateBusinessUnitInput, 'legalEntityId' | 'parentUnitId'> & {
  /** Name of the unit this one is an outlet of. */
  inside?: string;
};

// Invented venues. Parents are listed before their outlets.
const UNITS: readonly UnitSeed[] = [
  { name: 'Hotel Dunav', industry: 'hotel', city: 'Osijek', address: 'Šetalište 4' },
  { name: 'Restoran Dunav', industry: 'restaurant', inside: 'Hotel Dunav' },
  { name: 'Lobby bar', industry: 'cafe', businessDayStartHour: 6, inside: 'Hotel Dunav' },
  { name: 'Caffe bar Centar', industry: 'cafe', city: 'Osijek', address: 'Trg slobode 2' },
  {
    name: 'Klub Aurora',
    industry: 'nightclub',
    city: 'Osijek',
    address: 'Županijska 12',
    businessDayStartHour: 18,
  },
];

/**
 * Who can sign in after a seed, and as what. `tag` is what goes after
 * the plus sign in the address; `at` is the venue's name, or `null` for
 * the group.
 */
const ACCOUNTS: readonly {
  tag: string | null;
  name: string;
  role: RoleId;
  at: string | null;
  /** The demo staff member this account is, when the seed made one (it needs the PIN). */
  staff?: string;
}[] = [
  { tag: null, name: 'Olga (demo owner)', role: 'owner', at: null },
  {
    tag: 'reception',
    name: 'Marta (demo)',
    role: 'front-office',
    at: 'Hotel Dunav',
    staff: 'Marta (demo)',
  },
  {
    tag: 'housekeeping',
    name: 'Jasna (demo)',
    role: 'housekeeping',
    at: 'Hotel Dunav',
    staff: 'Jasna (demo)',
  },
  {
    tag: 'maintenance',
    name: 'Stjepan (demo)',
    role: 'maintenance',
    at: 'Hotel Dunav',
    staff: 'Stjepan (demo)',
  },
  { tag: 'till', name: 'Till at Caffe bar Centar', role: 'till-device', at: 'Caffe bar Centar' },
];

/**
 * Say which staff member an account is, when a staff member of that name
 * works at the venue and is nobody's yet. Without the staff PIN the seed
 * makes no staff, and there is nothing to link.
 */
async function linkToStaff(
  userDb: Database,
  tenantId: string,
  userId: string,
  businessUnitId: BusinessUnitId | undefined,
  staffName: string,
): Promise<void> {
  if (businessUnitId === undefined) return;
  const staff = await withExplicitTenant(userDb, tenantId, SYSTEM_ACTOR_ID, (tx) =>
    staffDirectory.listStaffAtUnit(tx, businessUnitId),
  );
  const member = staff.find((entry) => entry.name === staffName);
  if (member === undefined) return;
  const result = await runWithTenantContext({ tenantId, userId: SYSTEM_ACTOR_ID, roles: [] }, () =>
    updateUserProfile(userDb, userId, { staffMemberId: member.id }),
  );
  // Already someone else's: left as it is. Anything else is a broken seed.
  if (!isOk(result) && result.error.kind !== 'StaffMemberAlreadyLinked') {
    throw new Error(`Seed: linking "${staffName}" failed: ${result.error.kind}`);
  }
}

/** `ana@example.com` with the tag `till` is `ana+till@example.com`. */
function taggedAddress(email: string, tag: string): string {
  const at = email.lastIndexOf('@');
  if (at <= 0) throw new Error('BI_DEV_USER_EMAIL is not an email address.');
  return `${email.slice(0, at)}+${tag}${email.slice(at)}`;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required (see .env.example).`);
  return value;
}

function assertLocal(supabaseUrl: string): void {
  const host = new URL(supabaseUrl).hostname;
  if (host !== 'localhost' && host !== '127.0.0.1') {
    throw new Error(
      `Refusing to run: SUPABASE_URL points at "${host}". This seed creates a sign-in user with a known password and is for a local stack only.`,
    );
  }
}

async function unitIdsByName(
  userDb: Database,
  tenantId: string,
): Promise<Map<string, BusinessUnitId>> {
  const page = await withExplicitTenant(userDb, tenantId, SYSTEM_ACTOR_ID, (tx) =>
    listBusinessUnits(tx, { includeInactive: true }, null, MAX_LIST_LIMIT),
  );
  return new Map(page.businessUnits.map((unit) => [unit.name, unit.id]));
}

async function seedBusinessUnits(
  userDb: Database,
  tenantId: string,
  legalEntityId: LegalEntityId,
): Promise<void> {
  const deps: CreateBusinessUnitDeps = {
    legalEntities: legalEntityLookup,
    modules: moduleRegistry,
    presets,
  };
  const ids = await unitIdsByName(userDb, tenantId);

  for (const { inside, ...unit } of UNITS) {
    const existingId = ids.get(unit.name);
    if (existingId !== undefined) {
      console.info(`Seed: business unit "${unit.name}" exists; left as it is.`);
      await enablePresetModules(userDb, tenantId, existingId, unit.industry);
      continue;
    }
    const input: CreateBusinessUnitInput = { ...unit, legalEntityId };
    if (inside !== undefined) {
      const parentUnitId = ids.get(inside);
      if (parentUnitId === undefined) {
        throw new Error(`Seed: "${unit.name}" is inside "${inside}", which does not exist.`);
      }
      input.parentUnitId = parentUnitId;
    }
    const result = await runWithTenantContext(
      { tenantId, userId: SYSTEM_ACTOR_ID, roles: [] },
      () => createBusinessUnit(userDb, deps, input),
    );
    if (!isOk(result)) {
      throw new Error(`Seed: creating "${unit.name}" failed: ${JSON.stringify(result.error)}`);
    }
    ids.set(unit.name, result.value.id);
    console.info(`Seed: created business unit "${unit.name}" (${unit.industry}).`);
  }
}

/**
 * Switch on, for a unit that already exists, the modules its industry's
 * preset holds today. Each call is a no-op for a module that is on.
 */
async function enablePresetModules(
  userDb: Database,
  tenantId: string,
  unitId: BusinessUnitId,
  industry: CreateBusinessUnitInput['industry'],
): Promise<void> {
  const preset = presets.find((p) => p.key === industry);
  // In dependency order, so that a module's dependencies are on before it.
  const keys = moduleRegistry.ordered
    .map((m) => m.key)
    .filter((key) => preset?.modules.includes(key));
  for (const moduleKey of keys) {
    const result = await runWithTenantContext(
      { tenantId, userId: SYSTEM_ACTOR_ID, roles: [] },
      () => enableModule(userDb, { modules: moduleRegistry }, unitId, moduleKey),
    );
    if (!isOk(result)) {
      throw new Error(`Seed: switching on "${moduleKey}" failed: ${JSON.stringify(result.error)}`);
    }
  }
}

async function main(): Promise<void> {
  const tenantId = required('BI_DEV_TENANT_ID');
  const supabaseUrl = required('SUPABASE_URL');
  const serviceRoleKey = required('SUPABASE_SERVICE_ROLE_KEY');
  const email = required('BI_DEV_USER_EMAIL');
  const password = required('BI_DEV_USER_PASSWORD');
  assertLocal(supabaseUrl);

  const serviceDb = getServiceModeDb({ databaseUrl: required('SUPABASE_SERVICE_MODE_DB_URL') });
  const userDb = getUserModeDb({ databaseUrl: required('SUPABASE_USER_MODE_DB_URL') });

  // Control plane: the tenant (the same row `pnpm db:seed` ensures).
  await serviceDb
    .insert(tenants)
    .values({ id: tenantId, name: 'Adria Group' })
    .onConflictDoNothing();

  const companies = await withExplicitTenant(userDb, tenantId, SYSTEM_ACTOR_ID, (tx) =>
    listActiveLegalEntities(tx),
  );
  const company = companies[0];
  if (company === undefined) {
    throw new Error('Seed: the dev tenant has no legal entity. Run `pnpm db:seed` first.');
  }

  await seedBusinessUnits(userDb, tenantId, company.id);

  // Two venues made ready to sell. The PIN of their demo waiters comes from
  // the environment and is never printed.
  await seedTillDemo(
    userDb,
    tenantId,
    company.id,
    await unitIdsByName(userDb, tenantId),
    process.env.BI_DEV_STAFF_PIN,
  );

  // Eight weeks of sales at each of those venues, up to yesterday, for the
  // screens that compare with last week or with the four weeks before.
  // Only on a register that has issued nothing.
  await seedTillHistory(
    userDb,
    tenantId,
    await unitIdsByName(userDb, tenantId),
    process.env.BI_DEV_STAFF_PIN,
    new Date(),
  );

  // The hotel's rooms, rate plans and, once, a spread of reservations
  // around today; its stays walked forward to today, each one that has
  // ended paid at the reception's register when the PIN is set.
  await seedAccommodationDemo(
    userDb,
    tenantId,
    await unitIdsByName(userDb, tenantId),
    process.env.BI_DEV_STAFF_PIN,
    new Date(),
  );

  // The hotel's kinds of request, a handful of requests around now, a
  // technician and two faults, after the stays were walked forward: a
  // request is for a guest who is in the house.
  await seedTasksDemo(
    userDb,
    tenantId,
    await unitIdsByName(userDb, tenantId),
    process.env.BI_DEV_STAFF_PIN,
    new Date(),
  );

  // Who may sign in, and what each may do (ADR 0026). The account in
  // .env is the owner. Three more stand for the people and the device
  // that hold narrower roles, so that a role can be seen at work: their
  // addresses are the owner's with a tag after a plus sign, and they
  // share its password.
  const service = { supabaseUrl, serviceRoleKey };
  const units = await unitIdsByName(userDb, tenantId);
  for (const account of ACCOUNTS) {
    const address = account.tag === null ? email : taggedAddress(email, account.tag);
    const { userId, created } = await ensureSignInUser(service, address, password, {
      resetPassword: true,
    });
    await allowIntoTenant(serviceDb, userId, tenantId);
    let place: GrantPlace = { kind: 'group' };
    if (account.at !== null) {
      const businessUnitId = units.get(account.at);
      if (businessUnitId === undefined) {
        throw new Error(`Seed: "${account.at}" does not exist, so nobody can hold a role there.`);
      }
      place = { kind: 'unit', businessUnitId, withOutlets: false };
    }
    await describeUser(userDb, tenantId, userId, { displayName: account.name, email: address });
    await giveRole(userDb, tenantId, userId, account.role, place);
    if (account.staff !== undefined && account.at !== null) {
      await linkToStaff(userDb, tenantId, userId, units.get(account.at), account.staff);
    }
    console.info(
      `Seed: ${address} ${created ? 'created' : 'exists'}; holds "${account.role}" at ${account.at ?? 'the group'}.`,
    );
  }
}

main()
  .then(() => process.exit(0))
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
