import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { boolean, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import {
  accountIdColumn,
  businessPremisesIdColumn,
  cashRegisterIdColumn,
  legalEntityIdColumn,
} from '../branded-ids.js';

/**
 * `app.cash_registers` — a till inside a business premises. See
 * migration 0018 for the constraints and docs/domain-model.md
 * "CashRegister" for the prose model.
 *
 * `legal_entity_id` is denormalized from the premises; the composite
 * foreign key in the migration keeps the two in step.
 *
 * `code` and `currency` are plain `text`; the row to domain mapper
 * parses both.
 */
export const cashRegisters = appSchema.table('cash_registers', {
  id: cashRegisterIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  legalEntityId: legalEntityIdColumn('legal_entity_id').notNull(),
  businessPremisesId: businessPremisesIdColumn('business_premises_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  currency: text('currency').notNull(),
  linkedAccountId: accountIdColumn('linked_account_id'),
  isActive: boolean('is_active').notNull().default(true),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
