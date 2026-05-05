import {
  type AccountId,
  type LegalEntityId,
  SYSTEM_ACTOR_ID,
  isErr,
  isOk,
  parseOib,
  runWithTenantContext,
} from '@bi/core';
import { eq } from 'drizzle-orm';
import { createAccount } from '../../services/create-account.js';
import { createLegalEntity } from '../../services/create-legal-entity.js';
import { createParty } from '../../services/create-party.js';
import { findAccountByCode } from '../repositories/account-repository.js';
import { type Database, getServiceModeDb } from './client.js';
import { KONTNI_PLAN_SKELETON } from './seed-data/kontni-plan-skeleton.js';
import { legalEntities } from './tables/legal-entities.js';
import { tenants } from './tables/tenants.js';
import { withTenantTx } from './with-tenant-tx.js';

/**
 * Development data seeder.
 *
 * Idempotent — safe to re-run. Uses deterministic IDs from .env so other
 * dev commands (the API's BI_DEV_AUTH_BYPASS path, integration scripts)
 * can reference the seeded data without further configuration.
 *
 * Goes through `createLegalEntity` and `createParty` (the same paths
 * production HTTP requests take) rather than raw INSERTs so the seed
 * exercises the same atomicity, validation, and tenant-context guarantees
 * as runtime traffic. Per-record idempotency: each Party is checked by
 * its OIB; `createParty` returning `PartyTaxIdAlreadyExists` is treated
 * as a successful no-op outcome by the seed.
 */

async function main() {
  const tenantId = process.env.BI_DEV_TENANT_ID;
  if (!tenantId) {
    throw new Error('BI_DEV_TENANT_ID is required for seeding (see .env).');
  }
  const serviceDbUrl = process.env.SUPABASE_SERVICE_MODE_DB_URL;
  if (!serviceDbUrl) {
    throw new Error('SUPABASE_SERVICE_MODE_DB_URL is required for seeding.');
  }
  const seedOibRaw = process.env.DEV_LEGAL_ENTITY_OIB ?? '18683136487';
  const seedOib = parseOib(seedOibRaw);
  if (!isOk(seedOib)) {
    throw new Error(`DEV_LEGAL_ENTITY_OIB ${seedOibRaw} failed parseOib`);
  }

  const db = getServiceModeDb({ databaseUrl: serviceDbUrl });

  // Ensure the dev tenant exists.
  await db.insert(tenants).values({ id: tenantId, name: 'Dev Tenant' }).onConflictDoNothing();

  // Idempotency: re-use the existing LegalEntity if there is one. The sample
  // counterparty Parties below idempotency-check by their OIB so re-running
  // the seed is safe even when only those rows are missing.
  const existing = await db
    .select({ id: legalEntities.id })
    .from(legalEntities)
    .where(eq(legalEntities.tenantId, tenantId))
    .limit(1);

  let legalEntityId: LegalEntityId;
  if (existing[0]) {
    legalEntityId = existing[0].id;
    console.info(
      `Seed: dev tenant already has LegalEntity id=${legalEntityId}; reusing for counterparty seeding.`,
    );
  } else {
    const result = await runWithTenantContext(
      { tenantId, userId: SYSTEM_ACTOR_ID, roles: [] },
      () => createLegalEntity(db, { name: 'Dev Coffee Shop', oib: seedOib.value }),
    );
    if (!isOk(result)) {
      throw new Error(
        `Seed failed: createLegalEntity returned err: ${JSON.stringify(result.error)}`,
      );
    }
    legalEntityId = result.value.id;
    console.info(
      `Seed: created LegalEntity id=${result.value.id} basePartyId=${result.value.basePartyId}`,
    );
  }

  await seedSampleParty(db, {
    tenantId,
    legalEntityId,
    legalName: 'ABC Coffee Supplier d.o.o.',
    displayName: 'ABC Coffee Supplier',
    isSupplier: true,
    oibRaw: '12345678903',
  });
  await seedSampleParty(db, {
    tenantId,
    legalEntityId,
    legalName: 'XYZ Restaurant Group d.o.o.',
    displayName: 'XYZ Restaurants',
    isCustomer: true,
    oibRaw: '98765432106',
  });

  await seedKontniPlanSkeleton(db, { tenantId, legalEntityId });
}

async function seedSampleParty(
  db: Database,
  opts: {
    tenantId: string;
    legalEntityId: LegalEntityId;
    legalName: string;
    displayName: string;
    isCustomer?: boolean;
    isSupplier?: boolean;
    oibRaw: string;
  },
): Promise<void> {
  const oibResult = parseOib(opts.oibRaw);
  if (!isOk(oibResult)) {
    throw new Error(`Seed: invalid OIB fixture ${opts.oibRaw}`);
  }
  const result = await runWithTenantContext(
    { tenantId: opts.tenantId, userId: SYSTEM_ACTOR_ID, roles: [] },
    () =>
      createParty(db, {
        legalEntityId: opts.legalEntityId,
        type: 'company',
        legalName: opts.legalName,
        displayName: opts.displayName,
        taxIds: [{ kind: 'oib', value: oibResult.value, country: 'HR' }],
        relationships: {
          is_customer: opts.isCustomer ?? false,
          is_supplier: opts.isSupplier ?? false,
        },
      }),
  );
  if (isOk(result)) {
    console.info(`Seed: created party "${opts.legalName}" (id=${result.value.id}).`);
    return;
  }
  // Per-record idempotency: a duplicate OIB is a successful no-op outcome
  // for the seed. Other errors propagate.
  if (isErr(result) && result.error.kind === 'PartyTaxIdAlreadyExists') {
    console.info(`Seed: party "${opts.legalName}" already present (OIB ${opts.oibRaw}); skipping.`);
    return;
  }
  throw new Error(
    `Seed: createParty for "${opts.legalName}" failed: ${JSON.stringify(result.error)}`,
  );
}

/**
 * Seeds a small representative subset of the Croatian Kontni plan
 * (chart of accounts) onto the dev LegalEntity. Two-pass:
 *   1. parents (entries with `parent === null`) — create top-level rollups.
 *   2. children — resolve each entry's `parent` (a code) to the AccountId
 *      via the in-memory map populated during pass 1, falling back to
 *      `findAccountByCode` for parents that already existed before the
 *      seed run.
 *
 * Per-record idempotency: `AccountCodeAlreadyExists` is treated as a
 * successful no-op outcome — re-runs after partial failure self-heal.
 * Other errors propagate. The seed goes through `createAccount` (the
 * production service path) under `runWithTenantContext` so it exercises
 * the same atomicity, validation, and tenant-context guarantees as
 * runtime traffic.
 */
async function seedKontniPlanSkeleton(
  db: Database,
  opts: { tenantId: string; legalEntityId: LegalEntityId },
): Promise<void> {
  const codeToId = new Map<string, AccountId>();

  for (const entry of KONTNI_PLAN_SKELETON.filter((e) => e.parent === null)) {
    const id = await seedKontniPlanEntry(db, opts, entry, null);
    if (id !== null) codeToId.set(entry.code, id);
  }

  for (const entry of KONTNI_PLAN_SKELETON.filter((e) => e.parent !== null)) {
    const parentCode = entry.parent;
    if (parentCode === null) continue; // unreachable; type-narrowing for TS
    let parentId = codeToId.get(parentCode);
    if (parentId === undefined) {
      const existingParent = await runWithTenantContext(
        { tenantId: opts.tenantId, userId: SYSTEM_ACTOR_ID, roles: [] },
        () => withTenantTx(db, (tx) => findAccountByCode(tx, opts.legalEntityId, parentCode)),
      );
      if (existingParent === null) {
        throw new Error(
          `Seed: parent account ${parentCode} not found for child ${entry.code} (LegalEntity ${opts.legalEntityId})`,
        );
      }
      parentId = existingParent.id;
      codeToId.set(parentCode, parentId);
    }
    const id = await seedKontniPlanEntry(db, opts, entry, parentId);
    if (id !== null) codeToId.set(entry.code, id);
  }
}

async function seedKontniPlanEntry(
  db: Database,
  opts: { tenantId: string; legalEntityId: LegalEntityId },
  entry: (typeof KONTNI_PLAN_SKELETON)[number],
  parentId: AccountId | null,
): Promise<AccountId | null> {
  const result = await runWithTenantContext(
    { tenantId: opts.tenantId, userId: SYSTEM_ACTOR_ID, roles: [] },
    () =>
      createAccount(db, {
        legalEntityId: opts.legalEntityId,
        code: entry.code,
        name: entry.name,
        accountType: entry.accountType,
        isPostable: entry.isPostable,
        ...(parentId !== null ? { parentId } : {}),
      }),
  );
  if (isOk(result)) {
    console.info(`Seed: created account ${entry.code} ${entry.name} (id=${result.value.id}).`);
    return result.value.id;
  }
  if (isErr(result) && result.error.kind === 'AccountCodeAlreadyExists') {
    // Look up the existing row's id so subsequent children can resolve
    // their parent via the in-memory map without an extra round-trip.
    const existing = await runWithTenantContext(
      { tenantId: opts.tenantId, userId: SYSTEM_ACTOR_ID, roles: [] },
      () => withTenantTx(db, (tx) => findAccountByCode(tx, opts.legalEntityId, entry.code)),
    );
    if (existing === null) {
      throw new Error(`Seed: account ${entry.code} reported as duplicate but not found on lookup`);
    }
    console.info(`Seed: account ${entry.code} ${entry.name} already present; skipping.`);
    return existing.id;
  }
  throw new Error(
    `Seed: createAccount for ${entry.code} ${entry.name} failed: ${JSON.stringify(result.error)}`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  });
