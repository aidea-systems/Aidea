import type { LegalEntityId, SourceRecordId } from '@bi/core';
import {
  SOURCE_SYSTEMS,
  type SourceSystem,
  type sourceRecords,
} from '../infrastructure/db/tables/source-records.js';

export { SOURCE_SYSTEMS };
export type { SourceSystem };

/**
 * Per-leg shape of the `processing_errors` jsonb array. No DB-level
 * shape constraint; the contract is at the application layer. Manual
 * entries always store `[]`; Phase 4 adapters with deferred
 * normalization will write entries.
 *
 * 1.6 trusts the DB and casts `processing_errors` to
 * `ProcessingErrorEntry[]` in the row mapper without structural
 * validation — manual entries always write `[]`, so the risk of a
 * malformed entry is theoretical. When the first real adapter writes
 * non-empty entries, validate at the row-mapper boundary (see backlog
 * "Validate processing_errors shape at row-mapper boundary").
 */
export type ProcessingErrorEntry = {
  readonly stage: 'normalization' | 'matching';
  readonly message: string;
  readonly occurredAt: string;
  readonly details?: Record<string, unknown>;
};

/**
 * Domain shape of a SourceRecord row, with the closed-enum text column
 * (`source_system`) parsed into the typed union and the brand applied
 * to IDs. The repository's row→domain mapper is the only construction
 * site outside this file's tests; downstream code receives
 * `SourceRecord` and trusts the typed values (per CLAUDE.md
 * "Validation happens at the boundary").
 *
 * SourceRecord is the carve-out from ADR 0009: no `is_active` /
 * `deactivatedAt` columns. The append-only audit semantics mean every
 * record (including operator typos) stays. Correction is via
 * ingesting a fresh record; the typo'd record is preserved per
 * ADR 0008.
 *
 * `sourceRecordType` is OPEN text — passed through as a `string` with
 * format validated at the DB CHECK and at the HTTP boundary, but no
 * closed-enum parser. Recommended values per ADR 0008 prose:
 * `bank_transaction`, `pos_receipt`, `erp_invoice_export`,
 * `erp_payment_export`. Future adapter-specific types are
 * adapter-decided.
 *
 * `rawPayload` and `normalizedData` are typed as `unknown` — they're
 * arbitrary JSON values (object, array, primitive, null). Callers that
 * need structure must parse downstream.
 *
 * `payloadHash` is hex SHA-256 of canonical-JSON-stringified
 * `rawPayload`. Stable across input key permutations.
 *
 * `processedAt` for manual entries equals `receivedAt` (preservation =
 * processing; no async normalization). Future adapters may set this
 * later when normalization completes.
 *
 * `createdBy` accepts `SYSTEM_ACTOR_ID` for system-originated
 * ingestion (seed, future scheduled adapters).
 */
export type SourceRecord = {
  readonly id: SourceRecordId;
  readonly tenantId: string;
  readonly legalEntityId: LegalEntityId;
  readonly sourceSystem: SourceSystem;
  readonly sourceRecordType: string;
  readonly externalId: string;
  readonly receivedAt: Date;
  readonly sourceTimestamp: Date | null;
  readonly rawPayload: unknown;
  readonly payloadHash: string;
  readonly normalizedData: unknown | null;
  readonly processingErrors: readonly ProcessingErrorEntry[];
  readonly processedAt: Date | null;
  readonly notes: string | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly createdBy: string;
};

/**
 * Closed-enum parser for the `source_system` column. Used by the
 * row→domain mapper. Failure throws — by ADR 0014, closed-enum
 * violations from the DB are programmer errors (the CHECK should have
 * caught them).
 *
 * There is no equivalent parser for `source_record_type`: that column
 * is OPEN text. The DB CHECK only enforces format
 * (`^[a-z][a-z0-9_]*$`); rows surface as raw strings into the domain
 * type with no closed-enum throw path.
 */
export function parseSourceSystem(raw: unknown): SourceSystem {
  if (typeof raw !== 'string' || !SOURCE_SYSTEMS.includes(raw as SourceSystem)) {
    throw new Error(
      `SourceRecord.source_system: expected one of ${SOURCE_SYSTEMS.join('|')}, got ${JSON.stringify(raw)}`,
    );
  }
  return raw as SourceSystem;
}

/**
 * Row → domain mapper. Drizzle's branded `customType.fromDriver`
 * brands `id` and `legalEntityId`; we still need to:
 *   - Parse `source_system` into the closed-enum union.
 *   - Cast `processing_errors` to `ProcessingErrorEntry[]` without
 *     structural validation (1.6 trust-the-DB; see
 *     `ProcessingErrorEntry` JSDoc and the backlog item for when this
 *     should change).
 *   - Cast `metadata` to `Record<string, unknown>` (no shape parsing,
 *     same convention as other entities).
 *   - Pass `rawPayload` and `normalizedData` through as-is — they're
 *     `unknown` JSON values.
 */
export function rowToSourceRecord(row: typeof sourceRecords.$inferSelect): SourceRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    legalEntityId: row.legalEntityId,
    sourceSystem: parseSourceSystem(row.sourceSystem),
    sourceRecordType: row.sourceRecordType,
    externalId: row.externalId,
    receivedAt: row.receivedAt,
    sourceTimestamp: row.sourceTimestamp,
    rawPayload: row.rawPayload,
    payloadHash: row.payloadHash,
    normalizedData: row.normalizedData,
    processingErrors: row.processingErrors as readonly ProcessingErrorEntry[],
    processedAt: row.processedAt,
    notes: row.notes,
    metadata: row.metadata as Record<string, unknown>,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    createdBy: row.createdBy,
  };
}
