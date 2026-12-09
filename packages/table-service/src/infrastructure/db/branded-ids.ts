import type {
  ArticleId,
  BusinessUnitId,
  DiningAreaId,
  DiningTableId,
  ReceiptId,
  StaffMemberId,
  TabId,
  TabLineId,
} from '@bi/core';
import { brandedIdColumn } from '@bi/db';

/**
 * Drizzle column types for the branded IDs this module's tables use
 * (ADR 0012). Built from `brandedIdColumn` in `@bi/db`, which holds the
 * one cast they share. The last four belong to other modules; each
 * module declares the column types it needs rather than importing
 * another module's internals.
 */
export const diningAreaIdColumn = brandedIdColumn<DiningAreaId>();
export const diningTableIdColumn = brandedIdColumn<DiningTableId>();
export const tabIdColumn = brandedIdColumn<TabId>();
export const tabLineIdColumn = brandedIdColumn<TabLineId>();
export const businessUnitIdColumn = brandedIdColumn<BusinessUnitId>();
export const staffMemberIdColumn = brandedIdColumn<StaffMemberId>();
export const articleIdColumn = brandedIdColumn<ArticleId>();
export const receiptIdColumn = brandedIdColumn<ReceiptId>();
