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

/**
 * The exact set of fields `updateParty` may mutate, per ADR 0013. Anything
 * not listed here is immutable after creation:
 *   - `id`, `tenantId`, `legalEntityId`, `type`, `createdAt`, `updatedAt`
 *     are structural / audit fields and never user-mutable.
 *   - `taxIds` has its own dedicated operations (`addPartyTaxId`,
 *     `removePartyTaxId`) because of OIB validation and uniqueness
 *     consequences (ADR 0013's "operations get dedicated services when
 *     they have unique semantics" carve-out).
 *   - `isActive` and `deactivatedAt` are owned by `deactivateParty` /
 *     `reactivateParty` (lifecycle is a separate concern from field
 *     updates per ADR 0013).
 *   - `legalName` is intentionally absent — for self-Parties it mirrors
 *     the parent LegalEntity name and isn't user-editable, and for
 *     non-self Parties a legal-name change reflects a real
 *     re-registration that warrants a dedicated `renameParty` service
 *     with its own audit semantics. See backlog.
 *
 * jsonb fields (`addresses`, `contacts`, `bankAccounts`, `metadata`) are
 * replaced wholesale on update, not merged. `relationships` is the full
 * record (not `Partial`) for the same reason — callers wanting to flip
 * one boolean read-modify-write client-side. See ADR 0013.
 */
export type UpdatablePartyFields = {
  displayName: string;
  addresses: readonly Address[];
  contacts: readonly Contact[];
  bankAccounts: readonly BankAccountInfo[];
  relationships: PartyRelationships;
  metadata: Record<string, unknown>;
};

/**
 * One entry in `Party.metadata.lifecycle_history`. The array is appended
 * to by `deactivateParty` / `reactivateParty`; `occurredAt` is the ISO
 * timestamp of the operation. Stopgap until the dedicated audit-log
 * entity lands — see backlog.
 */
export type LifecycleHistoryEntry = {
  readonly event: 'deactivate' | 'reactivate';
  readonly reason: string | null;
  readonly occurredAt: string;
};
