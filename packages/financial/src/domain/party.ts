import type { LegalEntityId, PartyId } from '@bi/core';
import type { PartyRelationships, PartyType } from '../infrastructure/db/tables/parties.js';
import type { Address } from './address.js';
import type { BankAccountInfo } from './bank-account-info.js';
import type { Contact } from './contact.js';
import type { PartyTaxId } from './party-tax-id.js';

/**
 * Domain shape of a Party covering every column on the schema plus the
 * normalized child rows from `party_tax_ids`. The `taxIds` array is
 * hydrated by the repository from the child table (a join or follow-up
 * select); for the bootstrap/self-Party case the array is empty because
 * self-Parties cannot have tax_id rows (DB CHECK).
 *
 * Session 1.2a wires the type but no service operation touches the
 * jsonb fields yet. The repository row→domain mapper returns sensible
 * defaults for `addresses`, `contacts`, `bankAccounts`, and `metadata`
 * until 1.2b lands the real hydration.
 *
 * `tenantId` is a plain string; the TenantId brand is deferred to a
 * future session (see docs/backlog.md).
 */
export type Party = {
  readonly id: PartyId;
  readonly tenantId: string;
  readonly legalEntityId: LegalEntityId;
  readonly type: PartyType;
  readonly legalName: string;
  readonly displayName: string;
  readonly taxIds: readonly PartyTaxId[];
  readonly addresses: readonly Address[];
  readonly contacts: readonly Contact[];
  readonly bankAccounts: readonly BankAccountInfo[];
  readonly relationships: PartyRelationships;
  readonly metadata: Record<string, unknown>;
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};
