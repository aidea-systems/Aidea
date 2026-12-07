import {
  type BasisPoints,
  type LegalEntityId,
  type TaxClassId,
  isOk,
  parseBasisPoints,
} from '@bi/core';
import type { taxClasses } from '../infrastructure/db/tables/tax-classes.js';

/**
 * Longest allowed tax class name. Paired with the DB CHECK
 * `tax_classes_name_check` in migration 0017; see the comment there for
 * what changing it involves (ADR 0012).
 */
export const TAX_CLASS_NAME_MAX_LENGTH = 120;

/**
 * Domain shape of a TaxClass row: a named combination of the tax rates
 * that can sit inside a selling price. See docs/domain-model.md
 * "TaxClass" and ADR 0020.
 *
 * `vatRateBp` and `consumptionTaxRateBp` are `BasisPoints` (2500 is
 * 25%); 0 means the tax is not charged. The two field names match
 * `InclusiveTaxRates` in `@bi/core`, so a TaxClass can be handed to
 * `splitTaxInclusive` as it is.
 *
 * `legalEntityId` is create-only: it is absent from
 * `UpdatableTaxClassFields`, so the type system keeps `updateTaxClass`
 * from changing it.
 *
 * `name` is stored trimmed. Callers trim at their boundary (the HTTP
 * layer does); the DB CHECK rejects a name that still has surrounding
 * whitespace.
 */
export type TaxClass = {
  readonly id: TaxClassId;
  readonly tenantId: string;
  readonly legalEntityId: LegalEntityId;
  readonly name: string;
  readonly vatRateBp: BasisPoints;
  readonly consumptionTaxRateBp: BasisPoints;
  readonly isActive: boolean;
  readonly deactivatedAt: Date | null;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/**
 * The exact set of fields `updateTaxClass` may change, per ADR 0013.
 * `metadata` replaces wholesale; it is not merged.
 *
 * The rates are here on purpose (decided 2026-12-04): a rate change is
 * an edit, and every issued document keeps the rates it used, so
 * history stays correct without versioned rates.
 */
export type UpdatableTaxClassFields = {
  name: string;
  vatRateBp: BasisPoints;
  consumptionTaxRateBp: BasisPoints;
  metadata: Record<string, unknown>;
};

/**
 * One change of a class's rates, stored in `metadata.rate_history`.
 * Both rates are recorded with their old and new value even when only
 * one moved, so an entry reads on its own. `by` is the acting user and
 * `occurredAt` an ISO timestamp.
 *
 * Same stopgap as `lifecycle_history`: it moves to the audit-log entity
 * when that exists.
 */
export type RateHistoryEntry = {
  readonly vatRateBp: { readonly from: number; readonly to: number };
  readonly consumptionTaxRateBp: { readonly from: number; readonly to: number };
  readonly by: string;
  readonly occurredAt: string;
};

/**
 * Pure helper: a new `metadata` object with `entry` appended to
 * `metadata.rate_history`. Mirrors `buildMetadataWithLifecycleEntry`.
 */
export function buildMetadataWithRateChange(
  metadata: Record<string, unknown>,
  entry: RateHistoryEntry,
): Record<string, unknown> {
  const existing = metadata.rate_history;
  const history = Array.isArray(existing) ? existing : [];
  return { ...metadata, rate_history: [...history, entry] };
}

/**
 * Lift a rate column into `BasisPoints`. The DB CHECKs keep the column
 * a whole number from 0 to 10000, so a failure here is a broken
 * invariant, not bad input: throw.
 */
function parseRateFromDb(value: number, column: string, id: TaxClassId): BasisPoints {
  const parsed = parseBasisPoints(value);
  if (!isOk(parsed)) {
    throw new Error(`tax_classes.${column}: invalid rate ${String(value)} on row ${id}`);
  }
  return parsed.value;
}

/**
 * Row to domain mapper. The branded column types already brand `id` and
 * `legalEntityId`; the two rates are parsed.
 */
export function rowToTaxClass(row: typeof taxClasses.$inferSelect): TaxClass {
  return {
    id: row.id,
    tenantId: row.tenantId,
    legalEntityId: row.legalEntityId,
    name: row.name,
    vatRateBp: parseRateFromDb(row.vatRateBp, 'vat_rate_bp', row.id),
    consumptionTaxRateBp: parseRateFromDb(
      row.consumptionTaxRateBp,
      'consumption_tax_rate_bp',
      row.id,
    ),
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt,
    metadata: row.metadata,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
