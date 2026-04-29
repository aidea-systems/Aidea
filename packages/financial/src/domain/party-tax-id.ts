import type { LegalEntityId, PartyId, PartyTaxIdId } from '@bi/core';
import type { PartyTaxIdKind } from '../infrastructure/db/tables/party-tax-ids.js';

/**
 * One tax identifier row on a Party. Materialized from the normalized
 * `app.party_tax_ids` table (extracted from jsonb in migration 0005 per
 * ADR 0013). The `value` is stored as raw text — branded types like
 * `Oib` are applied at boundaries (HTTP validation, adapter ingestion,
 * specific lookups) rather than carried on the row, because the brand
 * only makes sense once `kind` has been narrowed.
 *
 * `legalEntityId` is denormalized from the parent Party for query
 * convenience; it equals `parties.legal_entity_id` for the same row.
 *
 * Per the schema, self-Parties cannot have tax_id rows — the OIB lives
 * on the parent LegalEntity. The `party_type` excluded set is enforced
 * by the DB CHECK on `party_tax_ids.party_type` and reflected in the
 * `PartyTaxIdPartyType` type.
 */
export type PartyTaxId = {
  readonly id: PartyTaxIdId;
  readonly partyId: PartyId;
  readonly legalEntityId: LegalEntityId;
  readonly kind: PartyTaxIdKind;
  readonly value: string;
  readonly country: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type { PartyTaxIdKind };
