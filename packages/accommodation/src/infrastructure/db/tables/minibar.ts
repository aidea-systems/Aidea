import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { bigint, boolean, integer, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import {
  businessUnitIdColumn,
  legalEntityIdColumn,
  minibarCheckIdColumn,
  minibarItemIdColumn,
  roomIdColumn,
  roomReservationIdColumn,
  taxClassIdColumn,
} from '../branded-ids.js';

/**
 * `app.minibar_items` — what a venue's minibar offers. See migration
 * 0013 and docs/modules/accommodation.md, "The minibar".
 */
export const minibarItems = appSchema.table('minibar_items', {
  id: minibarItemIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  legalEntityId: legalEntityIdColumn('legal_entity_id').notNull(),
  name: text('name').notNull(),
  priceAmount: bigint('price_amount', { mode: 'bigint' }).notNull(),
  priceCurrency: text('price_currency').notNull(),
  taxClassId: taxClassIdColumn('tax_class_id'),
  sortOrder: integer('sort_order').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** `app.minibar_checks` — that someone looked, and how many pieces were used. Insert-only. */
export const minibarChecks = appSchema.table('minibar_checks', {
  id: minibarCheckIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  roomId: roomIdColumn('room_id').notNull(),
  reservationId: roomReservationIdColumn('reservation_id').notNull(),
  pieces: integer('pieces').notNull(),
  checkedAt: timestamp('checked_at', { withTimezone: true }).notNull(),
  checkedBy: uuid('checked_by').notNull(),
  clientRequestId: uuid('client_request_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
