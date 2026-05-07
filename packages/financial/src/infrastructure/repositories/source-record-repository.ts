import type { LegalEntityId, SourceRecordId } from '@bi/core';
import { type SQL, and, eq, gte, lte, sql } from 'drizzle-orm';
import { type SourceRecord, rowToSourceRecord } from '../../domain/source-record.js';
import { type SourceSystem, sourceRecords } from '../db/tables/source-records.js';
import type { TenantTx } from '../db/with-tenant-tx.js';

export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;

/**
 * Insert payload for `insertSourceRecord`. The repository does no
 * cross-row validation — pre-checks (LE existence, format validation,
 * raw-payload serializability) live in the calling service. The DB
 * CHECKs and unique constraints are the safety net.
 *
 * `processedAt` is set by the caller. For manual entries, the calling
 * service uses the same `now()` for both `receivedAt` and
 * `processedAt` (preservation = processing).
 */
export type SourceRecordInsertData = {
  tenantId: string;
  legalEntityId: LegalEntityId;
  sourceSystem: SourceSystem;
  sourceRecordType: string;
  externalId: string;
  receivedAt: Date;
  sourceTimestamp: Date | null;
  rawPayload: unknown;
  payloadHash: string;
  normalizedData: unknown | null;
  processingErrors: readonly Record<string, unknown>[];
  processedAt: Date | null;
  notes: string | null;
  metadata: Record<string, unknown>;
  createdBy: string;
};

/**
 * Insert a SourceRecord row. Throws on DB-level violations:
 *   - `source_records_tenant_system_external_unique` (duplicate
 *     `(tenant_id, source_system, external_id)`)
 *   - `source_records_source_system_check` (unsupported source_system —
 *     only reachable if a caller bypasses the closed enum)
 *   - `source_records_record_type_format_check` (bad
 *     `source_record_type` format — only reachable if the service-layer
 *     pre-check is bypassed)
 *
 * Callers wrap with try/catch and translate via the helpers below.
 *
 * `raw_payload` is `jsonb not null`. JS `null` is not the same as JSON
 * `null` here: postgres-js binds JS `null` as SQL NULL, which would
 * violate the NOT-NULL constraint. When the caller-supplied value is
 * `null`, we substitute the SQL literal `'null'::jsonb` so the JSON
 * value `null` lands in the column. `normalizedData` is nullable, so
 * JS null → SQL NULL is correct there and we don't transform it.
 */
export async function insertSourceRecord(
  tx: TenantTx,
  data: SourceRecordInsertData,
): Promise<SourceRecord> {
  const rawPayloadValue = data.rawPayload === null ? sql`'null'::jsonb` : data.rawPayload;
  const inserted = await tx
    .insert(sourceRecords)
    .values({
      tenantId: data.tenantId,
      legalEntityId: data.legalEntityId,
      sourceSystem: data.sourceSystem,
      sourceRecordType: data.sourceRecordType,
      externalId: data.externalId,
      receivedAt: data.receivedAt,
      sourceTimestamp: data.sourceTimestamp,
      rawPayload: rawPayloadValue,
      payloadHash: data.payloadHash,
      normalizedData: data.normalizedData,
      processingErrors: data.processingErrors as unknown[],
      processedAt: data.processedAt,
      notes: data.notes,
      metadata: data.metadata,
      createdBy: data.createdBy,
    })
    .returning();
  const row = inserted[0];
  if (!row) {
    throw new Error('insertSourceRecord: returning() yielded no row');
  }
  return rowToSourceRecord(row);
}

export async function findSourceRecordById(
  tx: TenantTx,
  id: SourceRecordId,
): Promise<SourceRecord | null> {
  const rows = await tx.select().from(sourceRecords).where(eq(sourceRecords.id, id)).limit(1);
  const row = rows[0];
  return row ? rowToSourceRecord(row) : null;
}

/**
 * Look up a SourceRecord by its source-system natural key. Tenant-scoped
 * via RLS (the `tenant_id` filter is implicit in user-mode); cross-tenant
 * duplicates do not collide.
 */
export async function findSourceRecordByExternalId(
  tx: TenantTx,
  sourceSystem: SourceSystem,
  externalId: string,
): Promise<SourceRecord | null> {
  const rows = await tx
    .select()
    .from(sourceRecords)
    .where(
      and(eq(sourceRecords.sourceSystem, sourceSystem), eq(sourceRecords.externalId, externalId)),
    )
    .limit(1);
  const row = rows[0];
  return row ? rowToSourceRecord(row) : null;
}

/**
 * Filter set for `listSourceRecords`. AND-combined per ADR 0014.
 *
 * `sourceRecordType` is exact match — typo'd values get rejected at
 * the HTTP boundary by the format regex, so no substring search is
 * needed for the common admin-tooling use case (filter by a known
 * canonical value).
 *
 * `payloadHash` enables duplicate-detection lookups (find all records
 * with the same hash, possibly across `external_id`s).
 *
 * `receivedAfter` / `receivedBefore` are inclusive.
 */
export type SourceRecordListFilters = {
  legalEntityId?: LegalEntityId;
  sourceSystem?: SourceSystem;
  sourceRecordType?: string;
  receivedAfter?: Date;
  receivedBefore?: Date;
  payloadHash?: string;
};

/**
 * Cursor for forward pagination. Composite `(received_at, id)` —
 * received_at is the natural ordering of an audit log, id is the
 * disambiguator. Mirrors the AccountCursor / BankAccountCursor /
 * PeriodCursor pattern.
 */
export type SourceRecordCursor = {
  receivedAt: string;
  id: SourceRecordId;
};

export type SourceRecordPage = {
  sourceRecords: readonly SourceRecord[];
  nextCursor: SourceRecordCursor | null;
};

export async function listSourceRecords(
  tx: TenantTx,
  filters: SourceRecordListFilters,
  cursor: SourceRecordCursor | null,
  limit: number,
): Promise<SourceRecordPage> {
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`listSourceRecords: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }

  const conditions: SQL[] = [];

  if (filters.legalEntityId !== undefined) {
    conditions.push(eq(sourceRecords.legalEntityId, filters.legalEntityId));
  }
  if (filters.sourceSystem !== undefined) {
    conditions.push(eq(sourceRecords.sourceSystem, filters.sourceSystem));
  }
  if (filters.sourceRecordType !== undefined) {
    conditions.push(eq(sourceRecords.sourceRecordType, filters.sourceRecordType));
  }
  if (filters.receivedAfter !== undefined) {
    conditions.push(gte(sourceRecords.receivedAt, filters.receivedAfter));
  }
  if (filters.receivedBefore !== undefined) {
    conditions.push(lte(sourceRecords.receivedAt, filters.receivedBefore));
  }
  if (filters.payloadHash !== undefined) {
    conditions.push(eq(sourceRecords.payloadHash, filters.payloadHash));
  }
  if (cursor !== null) {
    // Composite cursor compares against (received_at, id) row-value.
    // The cursor's receivedAt is an ISO timestamp string; postgres
    // promotes the literal back to timestamptz for the comparison.
    conditions.push(
      sql`(${sourceRecords.receivedAt}, ${sourceRecords.id}) > (${cursor.receivedAt}::timestamptz, ${cursor.id})`,
    );
  }

  const rows = await tx
    .select()
    .from(sourceRecords)
    .where(and(...conditions))
    .orderBy(sourceRecords.receivedAt, sourceRecords.id)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const hydrated = pageRows.map(rowToSourceRecord);

  if (!hasMore) {
    return { sourceRecords: hydrated, nextCursor: null };
  }
  const lastRow = pageRows[pageRows.length - 1];
  if (!lastRow) {
    return { sourceRecords: hydrated, nextCursor: null };
  }
  return {
    sourceRecords: hydrated,
    nextCursor: {
      receivedAt: lastRow.receivedAt.toISOString(),
      id: lastRow.id,
    },
  };
}

/**
 * Update `notes` only. Empty string and null are stored distinctly per
 * the design note in the SourceRecord domain JSDoc — no normalization
 * happens here. Notes are operator annotations, not external data;
 * editing them does not violate ADR 0008's preservation rule.
 */
export async function updateSourceRecordNotesField(
  tx: TenantTx,
  id: SourceRecordId,
  notes: string | null,
): Promise<void> {
  await tx
    .update(sourceRecords)
    .set({ notes, updatedAt: sql`now()` })
    .where(eq(sourceRecords.id, id));
}

/**
 * Replace `source_records.metadata` wholesale. Provided for symmetry
 * with the other entities; no 1.6 service uses it directly. Future
 * Phase 4 matching code may.
 */
export async function replaceSourceRecordMetadata(
  tx: TenantTx,
  id: SourceRecordId,
  metadata: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(sourceRecords)
    .set({ metadata, updatedAt: sql`now()` })
    .where(eq(sourceRecords.id, id));
}

// ---------------------------------------------------------------------------
// PG error → tagged error translators.
//
// Each helper checks postgres error code + constraint name. The named
// constraints in migration 0013 make the discrimination reliable.
// ---------------------------------------------------------------------------

export function isSourceRecordExternalIdUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'source_records_tenant_system_external_unique';
}

/**
 * Defense-in-depth — unreachable from `ingestManualSourceRecord` because
 * that service hard-codes `source_system='manual_entry'`. Future adapter
 * services may need to translate this error if they accept caller-
 * supplied source_system values.
 */
export function isSourceRecordSourceSystemCheckViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23514' && r.constraint_name === 'source_records_source_system_check';
}

/**
 * Defense-in-depth — the service layer pre-validates `sourceRecordType`
 * against the same regex, so this only fires if pre-validation is
 * bypassed (e.g., a future caller path not going through
 * `ingestManualSourceRecord`).
 */
export function isSourceRecordRecordTypeFormatCheckViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23514' && r.constraint_name === 'source_records_record_type_format_check';
}
