import type { BusinessUnitId, RatePlanId, RoomId, RoomReservationId, RoomTypeId } from '@bi/core';
import { brandedIdColumn } from '@bi/db';

/**
 * Drizzle column types for the branded IDs this module's tables use
 * (ADR 0012). Built from `brandedIdColumn` in `@bi/db`, which holds the
 * one cast they share. The last belongs to another module; each module
 * declares the column types it needs rather than importing another
 * module's internals.
 */
export const roomTypeIdColumn = brandedIdColumn<RoomTypeId>();
export const roomIdColumn = brandedIdColumn<RoomId>();
export const ratePlanIdColumn = brandedIdColumn<RatePlanId>();
export const roomReservationIdColumn = brandedIdColumn<RoomReservationId>();
export const businessUnitIdColumn = brandedIdColumn<BusinessUnitId>();
