import type {
  BusinessUnitId,
  LegalEntityId,
  RatePlanId,
  RoomId,
  RoomReservationId,
  RoomTypeId,
  StayChargeId,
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
export const roomTypeIdColumn = brandedIdColumn<RoomTypeId>();
export const roomIdColumn = brandedIdColumn<RoomId>();
export const ratePlanIdColumn = brandedIdColumn<RatePlanId>();
export const roomReservationIdColumn = brandedIdColumn<RoomReservationId>();
export const stayChargeIdColumn = brandedIdColumn<StayChargeId>();
export const businessUnitIdColumn = brandedIdColumn<BusinessUnitId>();
export const legalEntityIdColumn = brandedIdColumn<LegalEntityId>();
export const taxClassIdColumn = brandedIdColumn<TaxClassId>();
