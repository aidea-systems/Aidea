import { SYSTEM_ACTOR_ID, isOk, parseOib, runWithTenantContext } from '@bi/core';
import { eq } from 'drizzle-orm';
import { createLegalEntity } from '../../services/create-legal-entity.js';
import { getServiceModeDb } from './client.js';
import { legalEntities } from './tables/legal-entities.js';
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

  // Idempotency: check if any LegalEntity already exists for this tenant.
  const existing = await db
    .select({ id: legalEntities.id })
    .from(legalEntities)
    .where(eq(legalEntities.tenantId, tenantId))
    .limit(1);
  if (existing.length > 0) {
    console.info(`Seed: dev tenant already has a LegalEntity (id=${existing[0]?.id}), skipping.`);
    return;
  }

  const result = await runWithTenantContext({ tenantId, userId: SYSTEM_ACTOR_ID, roles: [] }, () =>
    createLegalEntity(db, { name: 'Dev Coffee Shop', oib: seedOib.value }),
  );
  if (!isOk(result)) {
    throw new Error(`Seed failed: createLegalEntity returned err: ${JSON.stringify(result.error)}`);
  }
  console.info(
    `Seed: created LegalEntity id=${result.value.id} basePartyId=${result.value.basePartyId}`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  });
