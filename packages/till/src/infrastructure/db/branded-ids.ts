import type {
  AccountId,
  ArticleId,
  BusinessUnitId,
  CashRegisterId,
  LegalEntityId,
  ReceiptId,
  StaffMemberId,
  TaxClassId,
  TillCashMovementId,
  TillRegisterId,
  TillShiftId,
  TransactionId,
} from '@bi/core';
import { brandedIdColumn } from '@bi/db';

/**
 * Drizzle column types for the branded IDs this module's tables use
 * (ADR 0012). Built from `brandedIdColumn` in `@bi/db`, which holds the
 * one cast they share. Only the first four are the till's own; each
 * module declares the column types it needs rather than importing
 * another module's internals.
 */
export const tillRegisterIdColumn = brandedIdColumn<TillRegisterId>();
export const tillShiftIdColumn = brandedIdColumn<TillShiftId>();
export const tillCashMovementIdColumn = brandedIdColumn<TillCashMovementId>();
export const receiptIdColumn = brandedIdColumn<ReceiptId>();
export const accountIdColumn = brandedIdColumn<AccountId>();
export const articleIdColumn = brandedIdColumn<ArticleId>();
export const businessUnitIdColumn = brandedIdColumn<BusinessUnitId>();
export const cashRegisterIdColumn = brandedIdColumn<CashRegisterId>();
export const legalEntityIdColumn = brandedIdColumn<LegalEntityId>();
export const staffMemberIdColumn = brandedIdColumn<StaffMemberId>();
export const taxClassIdColumn = brandedIdColumn<TaxClassId>();
export const transactionIdColumn = brandedIdColumn<TransactionId>();
