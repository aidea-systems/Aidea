import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { bigint, date, integer, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import {
  businessUnitIdColumn,
  ratePlanIdColumn,
  roomIdColumn,
  roomReservationIdColumn,
  roomTypeIdColumn,
} from '../branded-ids.js';

/**
 * The statuses of a reservation, in the frontend's own strings. Paired
 * with the DB CHECK `room_reservations_status_check`, last written by
 * migration 0001 (ADR 0012).
 */
export const RESERVATION_STATUSES = [
  'booked',
  'confirmed',
  'in-house',
  'checked-out',
  'cancelled',
  'no-show',
] as const;

/**
 * `app.room_reservations` — a room held for a guest for some nights. See
 * migrations 0000 and 0001 for the constraints and docs/modules/accommodation.md
 * for the prose model.
 *
 * `arrival` and `departure` are calendar dates: `Date` values at UTC
 * midnight, as on `app.periods`. `status` and `rate_currency` are plain
 * `text`; the row mapper lifts them.
 */
export const roomReservations = appSchema.table('room_reservations', {
  id: roomReservationIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  number: integer('number').notNull(),
  guestName: text('guest_name').notNull(),
  guestEmail: text('guest_email'),
  guestPhone: text('guest_phone'),
  adults: integer('adults').notNull(),
  children: integer('children').notNull().default(0),
  roomTypeId: roomTypeIdColumn('room_type_id').notNull(),
  roomId: roomIdColumn('room_id').notNull(),
  arrival: date('arrival', { mode: 'date' }).notNull(),
  departure: date('departure', { mode: 'date' }).notNull(),
  ratePlanId: ratePlanIdColumn('rate_plan_id').notNull(),
  rateAmount: bigint('rate_amount', { mode: 'bigint' }).notNull(),
  rateCurrency: text('rate_currency').notNull(),
  channel: text('channel').notNull(),
  requests: text('requests'),
  status: text('status').notNull().default('booked'),
  checkedInAt: timestamp('checked_in_at', { withTimezone: true }),
  checkedOutAt: timestamp('checked_out_at', { withTimezone: true }),
  clientRequestId: uuid('client_request_id').notNull(),
  createdBy: uuid('created_by').notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
