import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { bigint, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import {
  accountIdColumn,
  businessUnitIdColumn,
  legalEntityIdColumn,
  taxClassIdColumn,
} from '../branded-ids.js';

/**
 * `app.accommodation_bill_settings` — what a venue's bills need to
 * know: the tourist tax and the tax class of each department. One row
 * per business unit, keyed by it. See migration 0002 for the
 * constraints and docs/modules/accommodation.md, "BillSettings".
 */
export const accommodationBillSettings = appSchema.table('accommodation_bill_settings', {
  businessUnitId: businessUnitIdColumn('business_unit_id').primaryKey(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  legalEntityId: legalEntityIdColumn('legal_entity_id').notNull(),
  roomTaxClassId: taxClassIdColumn('room_tax_class_id').notNull(),
  minibarTaxClassId: taxClassIdColumn('minibar_tax_class_id'),
  restaurantTaxClassId: taxClassIdColumn('restaurant_tax_class_id'),
  barTaxClassId: taxClassIdColumn('bar_tax_class_id'),
  laundryTaxClassId: taxClassIdColumn('laundry_tax_class_id'),
  otherTaxClassId: taxClassIdColumn('other_tax_class_id'),
  touristTaxSummerAmount: bigint('tourist_tax_summer_amount', { mode: 'bigint' }).notNull(),
  touristTaxWinterAmount: bigint('tourist_tax_winter_amount', { mode: 'bigint' }).notNull(),
  currency: text('currency').notNull(),
  // Migration 0003: the liability account the tourist tax is owed to.
  touristTaxAccountId: accountIdColumn('tourist_tax_account_id'),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
