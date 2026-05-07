import { createHash } from 'node:crypto';
import {
  type LegalEntityId,
  type Result,
  canonicalJsonStringify,
  err,
  getCurrentTenantContext,
  ok,
} from '@bi/core';
import type { SourceRecord } from '../domain/source-record.js';
import type { Database } from '../infrastructure/db/client.js';
import type { SourceSystem } from '../infrastructure/db/tables/source-records.js';
import { withTenantTx } from '../infrastructure/db/with-tenant-tx.js';
import { findLegalEntityById } from '../infrastructure/repositories/legal-entity-repository.js';
import {
  insertSourceRecord,
  isSourceRecordExternalIdUniqueViolation,
} from '../infrastructure/repositories/source-record-repository.js';

/**
 * Input shape for the manual-entry ingestion path. The `source_system`
 * is hard-coded to `'manual_entry'` by the service; callers cannot
 * supply it.
 *
 * `rawPayload` accepts any JSON-serializable value: object, array,
 * string, number, boolean, or null. The service computes
 * `payload_hash` deterministically over canonical-JSON, so two
 * payloads with logically equal content produce the same hash even if
 * key insertion order differs.
 *
 * `sourceTimestamp` is optional — when set, captures the timestamp
 * from the originating system (the human's recollection of when the
 * underlying event happened, distinct from `received_at` which is
 * "when we recorded it").
 */
export type IngestManualSourceRecordInput = {
  legalEntityId: LegalEntityId;
  sourceRecordType: string;
  externalId: string;
  rawPayload: unknown;
  sourceTimestamp?: Date;
  notes?: string;
  metadata?: Record<string, unknown>;
};

export type IngestManualSourceRecordError =
  | { kind: 'LegalEntityNotFound'; legalEntityId: LegalEntityId }
  | { kind: 'InvalidSourceRecordType'; sourceRecordType: string }
  | { kind: 'InvalidRawPayload'; reason: string }
  | { kind: 'DuplicateExternalId'; sourceSystem: SourceSystem; externalId: string };

/**
 * Service-layer mirror of the DB CHECK
 * `source_records_record_type_format_check`. Validating here yields a
 * cleaner typed error than waiting for the PG violation.
 */
const SOURCE_RECORD_TYPE_FORMAT = /^[a-z][a-z0-9_]*$/u;

/**
 * Sole sanctioned manual-entry ingestion path. Manual entries:
 *
 *   - `source_system = 'manual_entry'` (hard-coded; never accept a
 *     caller-supplied value).
 *   - `received_at = now()`; `processed_at = received_at` (preservation
 *     equals processing for manual entries — there is no async
 *     normalization stage).
 *   - `processing_errors = []` always.
 *   - `created_by = ctx.userId` from the active TenantContext (real
 *     user via `withTenantTx`, or `SYSTEM_ACTOR_ID` via
 *     `withExplicitTenant` for seed / system flows).
 *   - `payload_hash = SHA-256` hex of `canonicalJsonStringify(rawPayload)`.
 *
 * Operator typo handling: a typo'd manual entry stays. Correction is
 * achieved by ingesting a fresh corrected record; the typo'd row is
 * preserved per ADR 0008's append-only rule (clarified in the 1.6
 * amendment to extend to all SourceRecords, not only linked ones).
 * There is no `updateSourceRecordRawPayload` service and there will
 * not be one. Phase 4's `reconciliation_status: 'superseded'` is the
 * eventual escape hatch for marking a corrected record as the
 * canonical replacement for an erroneous one.
 *
 * Pre-checks happen in order:
 *   1. `sourceRecordType` matches `^[a-z][a-z0-9_]*$` (service-layer
 *      mirror of the DB CHECK).
 *   2. `rawPayload` is JSON-serializable (`canonicalJsonStringify`
 *      throws on `undefined` / `function` / `Symbol` / `BigInt` /
 *      non-finite numbers).
 *   3. The parent LegalEntity exists. Inactive LE is collapsed into
 *      `LegalEntityNotFound` for consistency with `createBankAccount`
 *      (existence-leak hardening; admin-tooling consumers learn no
 *      more than public-facing services).
 *   4. Insert. `(tenant_id, source_system, external_id)` unique
 *      violation translates to `DuplicateExternalId`.
 *
 * Tenant context required.
 */
export async function ingestManualSourceRecord(
  db: Database,
  input: IngestManualSourceRecordInput,
): Promise<Result<SourceRecord, IngestManualSourceRecordError>> {
  if (!SOURCE_RECORD_TYPE_FORMAT.test(input.sourceRecordType)) {
    return err({ kind: 'InvalidSourceRecordType', sourceRecordType: input.sourceRecordType });
  }

  let canonical: string;
  try {
    canonical = canonicalJsonStringify(input.rawPayload);
  } catch (e) {
    return err({
      kind: 'InvalidRawPayload',
      reason: e instanceof Error ? e.message : String(e),
    });
  }
  const payloadHash = createHash('sha256').update(canonical, 'utf8').digest('hex');

  try {
    type Outcome = Result<SourceRecord, IngestManualSourceRecordError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();

      const legalEntity = await findLegalEntityById(tx, input.legalEntityId);
      if (legalEntity === null || !legalEntity.isActive) {
        return err({ kind: 'LegalEntityNotFound', legalEntityId: input.legalEntityId });
      }

      // Single now() drives both received_at and processed_at so the
      // "preservation = processing" invariant holds with strict
      // equality (verified by the manual-ingest tests).
      const ingestedAt = new Date();

      const sourceTimestamp = input.sourceTimestamp ?? null;
      const record = await insertSourceRecord(tx, {
        tenantId: ctx.tenantId,
        legalEntityId: input.legalEntityId,
        sourceSystem: 'manual_entry',
        sourceRecordType: input.sourceRecordType,
        externalId: input.externalId,
        receivedAt: ingestedAt,
        sourceTimestamp,
        rawPayload: input.rawPayload,
        payloadHash,
        normalizedData: null,
        processingErrors: [],
        processedAt: ingestedAt,
        notes: input.notes ?? null,
        metadata: input.metadata ?? {},
        createdBy: ctx.userId,
      });

      return ok(record);
    });
  } catch (e: unknown) {
    if (isSourceRecordExternalIdUniqueViolation(e)) {
      return err({
        kind: 'DuplicateExternalId',
        sourceSystem: 'manual_entry',
        externalId: input.externalId,
      });
    }
    throw e;
  }
}
