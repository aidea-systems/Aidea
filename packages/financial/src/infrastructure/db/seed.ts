import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type LegalEntityId,
  type PartyId,
  SYSTEM_ACTOR_ID,
  isErr,
  isOk,
  parseIban,
  parseOib,
  runWithTenantContext,
} from '@bi/core';
import { eq } from 'drizzle-orm';
import { createBankAccount } from '../../services/create-bank-account.js';
import { createLegalEntity } from '../../services/create-legal-entity.js';
import { createParty } from '../../services/create-party.js';
import { type KontniPlanEntry, importKontniPlan } from '../../services/import-kontni-plan.js';
import { findAccountByCode } from '../repositories/account-repository.js';
import { type Database, getServiceModeDb } from './client.js';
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
    .select({ id: legalEntities.id, basePartyId: legalEntities.basePartyId })
    .from(legalEntities)
    .where(eq(legalEntities.tenantId, tenantId))
    .limit(1);

  let legalEntityId: LegalEntityId;
  let basePartyId: PartyId;
  if (existing[0]) {
    legalEntityId = existing[0].id;
    basePartyId = existing[0].basePartyId;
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
    basePartyId = result.value.basePartyId;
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

  await seedKontniPlan(db, { tenantId, legalEntityId });

  await seedBankAccounts(db, { tenantId, legalEntityId, selfPartyId: basePartyId });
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
 * Seeds a curated subset of the Croatian Kontni plan via
 * `importKontniPlan`. The JSON file at
 * `packages/financial/src/seed-data/kontni-plan.json` is the canonical
 * source going forward; the older 12-account skeleton (deleted in
 * Session 1.3b) was superseded by this importer.
 *
 * First-run: every account in the JSON is missing → all created in
 * one transaction (all-or-nothing). Re-run: every account is present →
 * all skipped (`created=0, skipped=total`).
 */
async function seedKontniPlan(
  db: Database,
  opts: { tenantId: string; legalEntityId: LegalEntityId },
): Promise<void> {
  const accounts = loadKontniPlanFromJson();
  const result = await runWithTenantContext(
    { tenantId: opts.tenantId, userId: SYSTEM_ACTOR_ID, roles: [] },
    () => importKontniPlan(db, { legalEntityId: opts.legalEntityId, accounts }),
  );
  if (isOk(result)) {
    console.info(
      `Seed: importKontniPlan complete — created=${result.value.created} skipped=${result.value.skipped} total=${result.value.total}`,
    );
    return;
  }
  if (isErr(result)) {
    throw new Error(`Seed: importKontniPlan failed: ${JSON.stringify(result.error)}`);
  }
}

/**
 * Loads `seed-data/kontni-plan.json` relative to this module's location.
 * Uses `import.meta.url` + `fileURLToPath` for portability across
 * tsx-watch (dev) and the compiled `dist/` output if the seed is ever
 * run from a built artifact. Validates the top-level shape (must be an
 * array); per-entry validation is the importer's job (pre-validation
 * pass).
 */
function loadKontniPlanFromJson(): KontniPlanEntry[] {
  // From src/infrastructure/db/seed.ts go up to src/, then into seed-data/.
  const here = dirname(fileURLToPath(import.meta.url));
  const jsonPath = join(here, '..', '..', 'seed-data', 'kontni-plan.json');
  const raw = readFileSync(jsonPath, 'utf-8');
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error(`Seed: kontni-plan.json must be a top-level array, got ${typeof parsed}`);
  }
  return parsed as KontniPlanEntry[];
}

/**
 * Seeds a sample BankAccount for the dev LegalEntity, linked (when
 * possible) to the Kontni-plan account `1020 — Žiro račun`. Idempotent
 * per natural key `(tenant_id, iban)`: a duplicate-IBAN error from
 * `createBankAccount` is treated as a successful no-op outcome.
 *
 * Currency is EUR (Croatia is on EUR since 2023). The 1020 entry in the
 * shipped `kontni-plan.json` has no `currency` field → the linked
 * Account has `currency = null` (multi-currency) → no currency-coupling
 * constraint applies. If the seed JSON is later changed to pin 1020 to
 * EUR, this stays consistent.
 */
async function seedBankAccounts(
  db: Database,
  opts: { tenantId: string; legalEntityId: LegalEntityId; selfPartyId: PartyId },
): Promise<void> {
  const ibanRaw = 'HR1210010051863000160';
  const ibanResult = parseIban(ibanRaw);
  if (!isOk(ibanResult)) {
    throw new Error(`Seed: invalid IBAN fixture ${ibanRaw}`);
  }

  // Look up the linked Account by code. The Kontni-plan importer ran
  // earlier in this seed pass, so 1020 should be present. If absent
  // (e.g., the JSON has been narrowed), the bank account creates without
  // a link; the link can be added later via PATCH.
  const linkedAccount = await runWithTenantContext(
    { tenantId: opts.tenantId, userId: SYSTEM_ACTOR_ID, roles: [] },
    () => withTenantTx(db, (tx) => findAccountByCode(tx, opts.legalEntityId, '1020')),
  );

  const result = await runWithTenantContext(
    { tenantId: opts.tenantId, userId: SYSTEM_ACTOR_ID, roles: [] },
    () =>
      createBankAccount(db, {
        legalEntityId: opts.legalEntityId,
        partyId: opts.selfPartyId,
        iban: ibanResult.value,
        swift: 'PBZGHR2X',
        bankName: 'Privredna Banka Zagreb',
        currency: 'EUR',
        ...(linkedAccount !== null ? { linkedAccountId: linkedAccount.id } : {}),
      }),
  );

  if (isOk(result)) {
    console.info(`Seed: created BankAccount id=${result.value.id} iban=${result.value.iban}.`);
    return;
  }
  if (isErr(result) && result.error.kind === 'BankAccountIbanAlreadyExists') {
    console.info(`Seed: bank account with IBAN ${ibanRaw} already present; skipping.`);
    return;
  }
  throw new Error(`Seed: createBankAccount failed: ${JSON.stringify(result.error)}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  });
