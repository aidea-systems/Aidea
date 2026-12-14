import type {
  AccessGrantId,
  BusinessUnitId,
  LegalEntityId,
  StaffMemberId,
  StaffSessionId,
} from '@bi/core';
import { brandedIdColumn } from '@bi/db';

/**
 * Drizzle column types for the branded IDs this module's tables use
 * (ADR 0012). Built from `brandedIdColumn` in `@bi/db`, which holds the
 * one cast they share.
 */
export const businessUnitIdColumn = brandedIdColumn<BusinessUnitId>();

/**
 * For `business_units.legal_entity_id`. The financial module has its own
 * column type for the same ID; each module declares the ones it needs
 * rather than importing another module's internals.
 */
export const legalEntityIdColumn = brandedIdColumn<LegalEntityId>();

export const staffMemberIdColumn = brandedIdColumn<StaffMemberId>();

export const staffSessionIdColumn = brandedIdColumn<StaffSessionId>();

export const accessGrantIdColumn = brandedIdColumn<AccessGrantId>();
