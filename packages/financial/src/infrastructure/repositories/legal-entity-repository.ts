import {
  type Currency,
  type LegalEntityId,
  type Oib,
  isErr,
  parseCurrency,
  parseOib,
} from '@bi/core';
import { eq, sql } from 'drizzle-orm';
import type { LegalEntity } from '../../domain/legal-entity.js';
import {
  type LegalEntityFiscalYearStart,
  type LegalEntityVatId,
  legalEntities,
} from '../db/tables/legal-entities.js';
import type { TenantTx } from '../db/with-tenant-tx.js';

export type LegalEntityInsertData = {
  tenantId: string;
  name: string;
  oib: Oib;
  vatId: LegalEntityVatId | null;
  fiscalYearStart: LegalEntityFiscalYearStart;
  defaultCurrency: Currency;
};

/**
 * Inserts a LegalEntity row, generating its `base_party_id` at the SQL
 * layer via `gen_random_uuid()`. The caller MUST insert the matching
 * Party row (with `id = returnedLegalEntity.basePartyId`) inside the same
 * transaction; otherwise the deferred FK will fail at COMMIT.
 *
 * The unusual name signals "this is the bootstrap variant — do not call
 * directly outside `createLegalEntity`." A future Session 1.2 may add
 * a separate insert path for non-bootstrap creations, at which point
 * this name forces the contract conversation.
 *
 * Application code MUST NOT generate UUIDs (per CLAUDE.md). The DB owns
 * UUID generation via `gen_random_uuid()` defaults; this function is the
 * one place where `base_party_id` (which has no DB default) gets a
 * fresh value via the same SQL function.
 */
export async function insertLegalEntityWithGeneratedBasePartyId(
  tx: TenantTx,
  data: LegalEntityInsertData,
): Promise<LegalEntity> {
  const inserted = await tx
    .insert(legalEntities)
    .values({
      tenantId: data.tenantId,
      name: data.name,
      oib: data.oib,
      vatId: data.vatId,
      fiscalYearStart: data.fiscalYearStart,
      defaultCurrency: data.defaultCurrency,
      basePartyId: sql`gen_random_uuid()`,
    })
    .returning();
  const row = inserted[0];
  if (!row) {
    throw new Error('insertLegalEntity: returning() yielded no row');
  }
  return rowToLegalEntity(row);
}

export async function findLegalEntityById(
  tx: TenantTx,
  id: LegalEntityId,
): Promise<LegalEntity | null> {
  const rows = await tx.select().from(legalEntities).where(eq(legalEntities.id, id)).limit(1);
  const row = rows[0];
  return row ? rowToLegalEntity(row) : null;
}

export async function findLegalEntityByOib(tx: TenantTx, oib: Oib): Promise<LegalEntity | null> {
  const rows = await tx.select().from(legalEntities).where(eq(legalEntities.oib, oib)).limit(1);
  const row = rows[0];
  return row ? rowToLegalEntity(row) : null;
}

export async function listActiveLegalEntities(tx: TenantTx): Promise<readonly LegalEntity[]> {
  const rows = await tx
    .select()
    .from(legalEntities)
    .where(eq(legalEntities.isActive, true))
    .orderBy(legalEntities.createdAt);
  return rows.map(rowToLegalEntity);
}

function rowToLegalEntity(row: typeof legalEntities.$inferSelect): LegalEntity {
  // The DB CHECK constraints guarantee that `oib` is 11 chars and
  // `default_currency` is in the closed Currency set. A parse failure here
  // means the DB invariants were violated by something outside our
  // application code (manual INSERT, logical replication, schema drift).
  // Throw rather than returning Result — this is an infrastructure bug,
  // not a domain error.
  const oibResult = parseOib(row.oib);
  if (isErr(oibResult)) {
    throw new Error(
      `legal_entities row ${row.id}: oib violates CHECK (kind=${oibResult.error.kind})`,
    );
  }
  const currencyResult = parseCurrency(row.defaultCurrency);
  if (isErr(currencyResult)) {
    throw new Error(
      `legal_entities row ${row.id}: default_currency violates CHECK (input=${row.defaultCurrency})`,
    );
  }
  return {
    id: row.id,
    tenantId: row.tenantId,
    name: row.name,
    oib: oibResult.value,
    vatId: row.vatId,
    fiscalYearStart: row.fiscalYearStart,
    defaultCurrency: currencyResult.value,
    basePartyId: row.basePartyId,
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
