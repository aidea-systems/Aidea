import type {
  AccountId,
  BusinessUnitId,
  FoundItemId,
  HousekeepingTaskId,
  LegalEntityId,
  MinibarCheckId,
  MinibarItemId,
  RatePlanId,
  ReceiptId,
  RoomId,
  RoomReservationId,
  RoomTypeId,
  StaffMemberId,
  StayChargeId,
  StayGuestId,
  StayInvoiceId,
  TaxClassId,
} from '@bi/core';
import { brandedIdColumn } from '@bi/db';

/**
 * Drizzle column types for the branded IDs this module's tables use
 * (ADR 0012). Built from `brandedIdColumn` in `@bi/db`, which holds the
 * one cast they share. Several belong to other modules (business unit,
 * legal entity, tax class, account, receipt, staff member); each module
 * declares the column types it needs rather than importing another
 * module's internals.
 */
export const roomTypeIdColumn = brandedIdColumn<RoomTypeId>();
export const roomIdColumn = brandedIdColumn<RoomId>();
export const ratePlanIdColumn = brandedIdColumn<RatePlanId>();
export const roomReservationIdColumn = brandedIdColumn<RoomReservationId>();
export const stayChargeIdColumn = brandedIdColumn<StayChargeId>();
export const housekeepingTaskIdColumn = brandedIdColumn<HousekeepingTaskId>();
export const businessUnitIdColumn = brandedIdColumn<BusinessUnitId>();
export const legalEntityIdColumn = brandedIdColumn<LegalEntityId>();
export const stayInvoiceIdColumn = brandedIdColumn<StayInvoiceId>();
export const taxClassIdColumn = brandedIdColumn<TaxClassId>();
export const accountIdColumn = brandedIdColumn<AccountId>();
export const receiptIdColumn = brandedIdColumn<ReceiptId>();
export const staffMemberIdColumn = brandedIdColumn<StaffMemberId>();
export const stayGuestIdColumn = brandedIdColumn<StayGuestId>();
export const foundItemIdColumn = brandedIdColumn<FoundItemId>();
export const minibarItemIdColumn = brandedIdColumn<MinibarItemId>();
export const minibarCheckIdColumn = brandedIdColumn<MinibarCheckId>();
