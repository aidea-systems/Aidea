import type { LegalEntityId, PartyId } from '@bi/core';
import type { PartyRelationships, PartyType } from '../infrastructure/db/tables/parties.js';

/**
 * Minimal Party shape for Session 1.1's bootstrap. The full Party domain
 * (tax_ids, addresses, bank_accounts, contacts, metadata, sub-entities)
 * lands in Session 1.2.
 */
export type Party = {
  readonly id: PartyId;
  readonly tenantId: string;
  readonly legalEntityId: LegalEntityId;
  readonly type: PartyType;
  readonly legalName: string;
  readonly displayName: string;
  readonly relationships: PartyRelationships;
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};
