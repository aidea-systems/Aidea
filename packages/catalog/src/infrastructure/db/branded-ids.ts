import type {
  ArticleGroupId,
  ArticleId,
  BusinessUnitId,
  LegalEntityId,
  TaxClassId,
} from '@bi/core';
import { brandedIdColumn } from '@bi/db';

/**
 * Drizzle column types for the branded IDs this module's tables use
 * (ADR 0012). Built from `brandedIdColumn` in `@bi/db`, which holds the
 * one cast they share. The last three belong to other modules; each
 * module declares the column types it needs rather than importing
 * another module's internals.
 */
export const articleGroupIdColumn = brandedIdColumn<ArticleGroupId>();
export const articleIdColumn = brandedIdColumn<ArticleId>();
export const businessUnitIdColumn = brandedIdColumn<BusinessUnitId>();
export const legalEntityIdColumn = brandedIdColumn<LegalEntityId>();
export const taxClassIdColumn = brandedIdColumn<TaxClassId>();
