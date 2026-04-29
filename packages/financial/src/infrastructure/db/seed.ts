import { SYSTEM_ACTOR_ID, isOk, parseOib, runWithTenantContext } from '@bi/core';
import { and, eq } from 'drizzle-orm';
import { createLegalEntity } from '../../services/create-legal-entity.js';
import { getServiceModeDb } from './client.js';
import { legalEntities } from './tables/legal-entities.js';
import { parties } from './tables/parties.js';
import { partyTaxIds } from './tables/party-tax-ids.js';
import { tenants } from './tables/tenants.js';

/**
 * Development data seeder.
 *
 * Idempotent — safe to re-run. Uses deterministic IDs from .env so other
 * dev commands (the API's BI_DEV_AUTH_BYPASS path, integration scripts)
 * can reference the seeded data without further configuration.
 *
 * Goes through `createLegalEntity` (the same path production HTTP requests
 * take) rather than raw INSERTs so the seed exercises the same atomicity
 * guarantee as runtime traffic.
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
  // counterparty Parties below idempotency-check by (legal_entity_id,
  // legal_name) so re-running the seed is safe even when only those rows
  // are missing.
  const existing = await db
    .select({ id: legalEntities.id })
    .from(legalEntities)
    .where(eq(legalEntities.tenantId, tenantId))
    .limit(1);

  let legalEntityId: string;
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

  // Sample counterparty Parties so subsequent sessions have realistic test
  // data. These go through service-mode raw inserts because no `createParty`
  // service exists yet (lands in Session 1.2c). When that service lands,
  // migrate this code to use it so the seed exercises the same atomicity
  // guarantees as runtime traffic — see the LegalEntity precedent above.
  // TODO(1.2c): replace direct inserts with `createParty` calls.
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
}

async function seedSampleParty(
  db: ReturnType<typeof getServiceModeDb>,
  opts: {
    tenantId: string;
    legalEntityId: string;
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
  // Idempotency: skip if this Party already exists in this LegalEntity.
  const existing = await db
    .select({ id: parties.id })
    .from(parties)
    .where(
      and(
        eq(parties.tenantId, opts.tenantId),
        // legalEntityId is a string for seed convenience; the schema's
        // branded column type narrows at the DB layer.
        eq(parties.legalEntityId, opts.legalEntityId as never),
        eq(parties.legalName, opts.legalName),
      ),
    )
    .limit(1);
  if (existing[0]) {
    console.info(
      `Seed: party "${opts.legalName}" already exists (id=${existing[0].id}); skipping.`,
    );
    return;
  }
  const inserted = await db
    .insert(parties)
    .values({
      tenantId: opts.tenantId,
      legalEntityId: opts.legalEntityId as never,
      type: 'company',
      legalName: opts.legalName,
      displayName: opts.displayName,
      relationships: {
        is_customer: opts.isCustomer ?? false,
        is_supplier: opts.isSupplier ?? false,
        is_employee: false,
        is_tax_authority: false,
        is_bank: false,
        is_self: false,
      },
    })
    .returning({ id: parties.id });
  const partyRow = inserted[0];
  if (!partyRow) {
    throw new Error('Seed: party insert returning() yielded no row');
  }
  await db.insert(partyTaxIds).values({
    tenantId: opts.tenantId,
    legalEntityId: opts.legalEntityId as never,
    partyId: partyRow.id,
    partyType: 'company',
    kind: 'oib',
    value: oibResult.value,
    country: 'HR',
  });
  console.info(`Seed: created party "${opts.legalName}" (id=${partyRow.id}).`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  });
