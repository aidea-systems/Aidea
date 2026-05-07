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
import { createPeriod } from '../../services/create-period.js';
import { type KontniPlanEntry, importKontniPlan } from '../../services/import-kontni-plan.js';
import { ingestManualSourceRecord } from '../../services/ingest-manual-source-record.js';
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

  await seedPeriods(db, { tenantId, legalEntityId });

  await seedSourceRecords(db, { tenantId, legalEntityId });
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

/**
 * Seeds calendar-year-2026 Periods (1 yearly + 4 quarterly + 12 monthly =
 * 17 periods) for the dev LegalEntity, all in `status='open'`.
 *
 * Per-record idempotency via the natural key `(tenant_id, legal_entity_id,
 * period_kind, daterange(start_date, end_date, '[]'))` enforced by the
 * `periods_no_same_kind_overlap` exclusion constraint: re-running the
 * seed against an already-seeded LE produces a `PeriodOverlap` (the
 * row overlaps with itself), which the seed treats as a successful
 * no-op.
 *
 * The 12 monthly entries are listed explicitly rather than computed in a
 * loop. Calendar dates are surprisingly easy to mis-derive (Feb leap
 * years, the alternating 30/31-day months, year boundaries); listing
 * every record makes off-by-one bugs impossible to introduce silently
 * for a 17-element seed.
 */
async function seedPeriods(
  db: Database,
  opts: { tenantId: string; legalEntityId: LegalEntityId },
): Promise<void> {
  type Spec = { kind: 'month' | 'quarter' | 'year'; start: string; end: string; label: string };
  const specs: readonly Spec[] = [
    { kind: 'year', start: '2026-01-01', end: '2026-12-31', label: '2026' },
    { kind: 'quarter', start: '2026-01-01', end: '2026-03-31', label: '2026 Q1' },
    { kind: 'quarter', start: '2026-04-01', end: '2026-06-30', label: '2026 Q2' },
    { kind: 'quarter', start: '2026-07-01', end: '2026-09-30', label: '2026 Q3' },
    { kind: 'quarter', start: '2026-10-01', end: '2026-12-31', label: '2026 Q4' },
    { kind: 'month', start: '2026-01-01', end: '2026-01-31', label: '2026-01 January' },
    { kind: 'month', start: '2026-02-01', end: '2026-02-28', label: '2026-02 February' },
    { kind: 'month', start: '2026-03-01', end: '2026-03-31', label: '2026-03 March' },
    { kind: 'month', start: '2026-04-01', end: '2026-04-30', label: '2026-04 April' },
    { kind: 'month', start: '2026-05-01', end: '2026-05-31', label: '2026-05 May' },
    { kind: 'month', start: '2026-06-01', end: '2026-06-30', label: '2026-06 June' },
    { kind: 'month', start: '2026-07-01', end: '2026-07-31', label: '2026-07 July' },
    { kind: 'month', start: '2026-08-01', end: '2026-08-31', label: '2026-08 August' },
    { kind: 'month', start: '2026-09-01', end: '2026-09-30', label: '2026-09 September' },
    { kind: 'month', start: '2026-10-01', end: '2026-10-31', label: '2026-10 October' },
    { kind: 'month', start: '2026-11-01', end: '2026-11-30', label: '2026-11 November' },
    { kind: 'month', start: '2026-12-01', end: '2026-12-31', label: '2026-12 December' },
  ];

  let created = 0;
  let skipped = 0;
  for (const spec of specs) {
    const result = await runWithTenantContext(
      { tenantId: opts.tenantId, userId: SYSTEM_ACTOR_ID, roles: [] },
      () =>
        createPeriod(db, {
          legalEntityId: opts.legalEntityId,
          periodKind: spec.kind,
          startDate: new Date(`${spec.start}T00:00:00.000Z`),
          endDate: new Date(`${spec.end}T00:00:00.000Z`),
        }),
    );
    if (isOk(result)) {
      created += 1;
      continue;
    }
    if (isErr(result) && result.error.kind === 'PeriodOverlap') {
      skipped += 1;
      continue;
    }
    throw new Error(`Seed: createPeriod for ${spec.label} failed: ${JSON.stringify(result.error)}`);
  }
  console.info(
    `Seed: periods complete — created=${created} skipped=${skipped} total=${specs.length}`,
  );
}

/**
 * Seeds 3 sample SourceRecords on the dev LegalEntity exercising the
 * three rawPayload shapes the system accepts: object, array,
 * primitive-bearing object. All `source_system` values are
 * 'manual_entry' (the only one allowed in 1.6); future adapter values
 * land when the adapters do.
 *
 * Per-record idempotency by the natural key
 * `(tenant_id, source_system, external_id)`: re-running the seed yields
 * `DuplicateExternalId` for each existing row, treated as a successful
 * no-op (mirrors the kontni-plan / bank-account / period seed pattern).
 *
 * Goes through `ingestManualSourceRecord` rather than raw INSERTs so
 * the seed exercises the same atomicity, validation, and tenant-context
 * guarantees as runtime traffic. `created_by` will be `SYSTEM_ACTOR_ID`
 * because the seed runs under `runWithTenantContext({ ..., userId:
 * SYSTEM_ACTOR_ID, ... })`.
 */
async function seedSourceRecords(
  db: Database,
  opts: { tenantId: string; legalEntityId: LegalEntityId },
): Promise<void> {
  type Spec = {
    sourceRecordType: string;
    externalId: string;
    rawPayload: unknown;
  };
  const specs: readonly Spec[] = [
    {
      sourceRecordType: 'paper_receipt',
      externalId: 'PR-2026-001',
      rawPayload: {
        vendor: 'Local Cafe Supplies d.o.o.',
        amount_eur: 142.5,
        date: '2026-04-12',
        items: ['coffee beans 5kg', 'paper cups 1000pc'],
      },
    },
    {
      sourceRecordType: 'bank_transaction',
      externalId: 'STMT-2026-Q1-0042',
      rawPayload: {
        accountIban: 'HR1210010051863000160',
        valueDate: '2026-03-31',
        amountMinor: 50000,
        currency: 'EUR',
        payerName: 'XYZ Restaurant Group d.o.o.',
        reference: 'HR00 2026-1-001',
      },
    },
    {
      sourceRecordType: 'pos_receipt',
      externalId: 'POS-2026-04-30-007',
      rawPayload: [
        { sku: 'ESPRESSO', qty: 2, unitPriceMinor: 200 },
        { sku: 'CROISSANT', qty: 1, unitPriceMinor: 350 },
      ],
    },
  ];

  let created = 0;
  let skipped = 0;
  for (const spec of specs) {
    const result = await runWithTenantContext(
      { tenantId: opts.tenantId, userId: SYSTEM_ACTOR_ID, roles: [] },
      () =>
        ingestManualSourceRecord(db, {
          legalEntityId: opts.legalEntityId,
          sourceRecordType: spec.sourceRecordType,
          externalId: spec.externalId,
          rawPayload: spec.rawPayload,
        }),
    );
    if (isOk(result)) {
      created += 1;
      continue;
    }
    if (isErr(result) && result.error.kind === 'DuplicateExternalId') {
      skipped += 1;
      continue;
    }
    throw new Error(
      `Seed: ingestManualSourceRecord for ${spec.externalId} failed: ${JSON.stringify(result.error)}`,
    );
  }
  console.info(
    `Seed: source_records complete — created=${created} skipped=${skipped} total=${specs.length}`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  });
