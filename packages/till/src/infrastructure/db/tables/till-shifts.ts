import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { bigint, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import {
  businessUnitIdColumn,
  staffMemberIdColumn,
  tillRegisterIdColumn,
  tillShiftIdColumn,
} from '../branded-ids.js';

/**
 * `app.till_shifts` — from counting the cash in a register's drawer in,
 * to counting it out. See migration 0002 for the constraints, the
 * grants (the application roles can write only the closing columns
 * after the insert) and the trigger that makes a closed shift
 * unchangeable, and docs/modules/till.md, "TillShift", for the prose
 * model.
 *
 * Amounts are bigint minor units of `currency`; the row to domain
 * mapper joins them into `Money`.
 *
 * The foreign keys to `app.till_registers` (composite, with the
 * business unit) and `app.staff_members` (org) are declared in the
 * migration only.
 */
export const tillShifts = appSchema.table('till_shifts', {
  id: tillShiftIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  tillRegisterId: tillRegisterIdColumn('till_register_id').notNull(),
  currency: text('currency').notNull(),
  openedAt: timestamp('opened_at', { withTimezone: true }).notNull(),
  openedByStaffMemberId: staffMemberIdColumn('opened_by_staff_member_id').notNull(),
  openedByName: text('opened_by_name').notNull(),
  openingFloat: bigint('opening_float', { mode: 'bigint' }).notNull(),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  closedByStaffMemberId: staffMemberIdColumn('closed_by_staff_member_id'),
  closedByName: text('closed_by_name'),
  expectedCash: bigint('expected_cash', { mode: 'bigint' }),
  countedCash: bigint('counted_cash', { mode: 'bigint' }),
  closingNote: text('closing_note'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
