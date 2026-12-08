import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { boolean, jsonb, timestamp, uuid } from 'drizzle-orm/pg-core';
import {
  businessUnitIdColumn,
  cashRegisterIdColumn,
  legalEntityIdColumn,
  tillRegisterIdColumn,
} from '../branded-ids.js';

/**
 * `app.till_registers` — a cash register a business unit sells from.
 * See migration 0000 for the constraints and docs/modules/till.md for
 * the prose model.
 *
 * The foreign keys to `app.business_units` (org) and
 * `app.cash_registers` (financial) are declared in the migration only.
 */
export const tillRegisters = appSchema.table('till_registers', {
  id: tillRegisterIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  legalEntityId: legalEntityIdColumn('legal_entity_id').notNull(),
  cashRegisterId: cashRegisterIdColumn('cash_register_id').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
