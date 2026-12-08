import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { integer, timestamp, uuid } from 'drizzle-orm/pg-core';
import { tillRegisterIdColumn } from '../branded-ids.js';
import { tillRegisters } from './till-registers.js';

/**
 * `app.till_register_years` — the first receipt number of a register in
 * a calendar year, when it is not 1. See migration 0000.
 */
export const tillRegisterYears = appSchema.table('till_register_years', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  tillRegisterId: tillRegisterIdColumn('till_register_id')
    .notNull()
    .references(() => tillRegisters.id),
  numberYear: integer('number_year').notNull(),
  firstNumber: integer('first_number').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
