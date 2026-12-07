import {
  type BusinessPremisesCode,
  type BusinessPremisesId,
  type LegalEntityId,
  isOk,
  parseBusinessPremisesCode,
} from '@bi/core';
import type { businessPremises } from '../infrastructure/db/tables/business-premises.js';

/**
 * Length limits, paired with the DB CHECKs `business_premises_name_check`
 * and `business_premises_address_check` in migration 0018. Changing one
 * (per ADR 0012) means updating the constant and a new migration that
 * drops and recreates the CHECK.
 */
export const BUSINESS_PREMISES_NAME_MAX_LENGTH = 120;
export const ADDRESS_STREET_MAX_LENGTH = 200;
export const ADDRESS_POSTAL_CODE_MAX_LENGTH = 20;
export const ADDRESS_CITY_MAX_LENGTH = 100;

/**
 * The address of a premises, as printed on receipts. `street` includes
 * the house number. `country` is ISO 3166-1 alpha-2 in upper case. All
 * four parts are required and stored trimmed.
 */
export type PremisesAddress = {
  readonly street: string;
  readonly postalCode: string;
  readonly city: string;
  readonly country: string;
};

/**
 * Domain shape of a BusinessPremises row: a place of business registered
 * with the tax authority. See docs/domain-model.md "BusinessPremises".
 *
 * `code` and `legalEntityId` are create-only: both are absent from
 * `UpdatableBusinessPremisesFields`, because issued receipts carry the
 * code and belong to the legal entity.
 */
export type BusinessPremises = {
  readonly id: BusinessPremisesId;
  readonly tenantId: string;
  readonly legalEntityId: LegalEntityId;
  readonly code: BusinessPremisesCode;
  readonly name: string;
  readonly address: PremisesAddress;
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/**
 * The exact set of fields `updateBusinessPremises` may change, per ADR
 * 0013. `address` is replaced as a whole, and so is `metadata`.
 */
export type UpdatableBusinessPremisesFields = {
  name: string;
  address: PremisesAddress;
  metadata: Record<string, unknown>;
};

/**
 * Row to domain mapper. The code column is plain text guarded by a DB
 * CHECK, so a value the parser refuses is a broken invariant: throw.
 */
export function rowToBusinessPremises(row: typeof businessPremises.$inferSelect): BusinessPremises {
  const code = parseBusinessPremisesCode(row.code);
  if (!isOk(code)) {
    throw new Error(`business_premises.code: invalid code ${row.code} on row ${row.id}`);
  }
  return {
    id: row.id,
    tenantId: row.tenantId,
    legalEntityId: row.legalEntityId,
    code: code.value,
    name: row.name,
    address: {
      street: row.addressStreet,
      postalCode: row.addressPostalCode,
      city: row.addressCity,
      country: row.addressCountry,
    },
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
