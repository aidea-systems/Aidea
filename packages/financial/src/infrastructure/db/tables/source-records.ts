import { sql } from 'drizzle-orm';
import { jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { appSchema } from '../app-schema.js';
import { legalEntityIdColumn, sourceRecordIdColumn } from '../branded-ids.js';
import { tenants } from './tenants.js';

/**
 * Closed enum values for `source_records.source_system`. Single source
 * of truth for the adapter discriminator at the application layer;
 * mirrored by the DB CHECK `source_records_source_system_check`
 * (migration 0013). Re-exported by `@bi/financial/domain/source-record.ts`
 * for downstream consumers.
 *
 * Currently used: 'manual_entry' (the human-mediated ingestion path).
 *
 * Reserved for future adapters per ADR 0008 / docs/domain-model.md:
 *   - 'erste_bank'      — bank statement / PSD2 ingestion
 *   - 'pantheon_erp'    — ERP invoice / payment exports
 *   - 'fiskalizacija'   — Croatian tax-authority fiscal records
 *   - a future POS vendor (Remaris vs Mikrocop unresolved at time of
 *     writing — see backlog "POS vendor naming reconciliation")
 *
 * Adding a new value requires the full ADR 0012 migration-coupling
 * dance (see migration 0013 inline rationale): update both TS files,
 * new migration that drops and recreates the CHECK, and the adapter's
 * first-action-write-SourceRecord code path lands in the same change
 * set per ADR 0008.
 */
export const SOURCE_SYSTEMS = ['manual_entry'] as const;
export type SourceSystem = (typeof SOURCE_SYSTEMS)[number];

/**
 * `app.source_records` — append-only audit table for every external
 * record entering the system. Carve-out from ADR 0009 (no is_active /
 * deactivated_at): SourceRecords are never deleted or deactivated,
 * even unlinked operator typos. Correction is via ingesting a fresh
 * record. See ADR 0008's "Field-set clarifications" amendment.
 *
 * `source_record_type` is plain `text` (no `$type<...>`) — it's the
 * codebase's first OPEN-text discriminator. The DB CHECK
 * `source_records_record_type_format_check` enforces the
 * lowercase-snake convention; the domain model treats it as a
 * pass-through string.
 *
 * `payload_hash` is the SHA-256 hex over canonical-JSON-stringified
 * `raw_payload`. Indexed for duplicate-detection queries via
 * `source_records_tenant_payload_hash_idx`.
 *
 * `processing_errors` is `jsonb not null default '[]'::jsonb`. Manual
 * entries always store the empty array; future adapters with deferred
 * normalization will write entries.
 *
 * `created_by` is non-null and accepts `SYSTEM_ACTOR_ID` for system-
 * originated ingestion (mirrors the periods.created_by precedent).
 * No FK; see migration 0013 inline rationale.
 *
 * The matching/reconciliation cluster (matched_entity_type,
 * matched_entity_id, match_confidence, reconciliation_status) is
 * deferred to Phase 4 and lands in a future migration.
 */
export const sourceRecords = appSchema.table('source_records', {
  id: sourceRecordIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  legalEntityId: legalEntityIdColumn('legal_entity_id').notNull(),
  sourceSystem: text('source_system').$type<SourceSystem>().notNull(),
  sourceRecordType: text('source_record_type').notNull(),
  externalId: text('external_id').notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  sourceTimestamp: timestamp('source_timestamp', { withTimezone: true }),
  rawPayload: jsonb('raw_payload').notNull(),
  payloadHash: text('payload_hash').notNull(),
  normalizedData: jsonb('normalized_data'),
  processingErrors: jsonb('processing_errors').notNull().default(sql`'[]'::jsonb`),
  processedAt: timestamp('processed_at', { withTimezone: true }),
  notes: text('notes'),
  metadata: jsonb('metadata').notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  createdBy: uuid('created_by').notNull(),
});
