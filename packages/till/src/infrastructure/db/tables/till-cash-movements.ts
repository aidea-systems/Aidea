import { appSchema, tenants } from '@bi/db';
import { sql } from 'drizzle-orm';
import { bigint, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import {
  businessUnitIdColumn,
  legalEntityIdColumn,
  staffMemberIdColumn,
  tillCashMovementIdColumn,
  tillRegisterIdColumn,
  tillShiftIdColumn,
  transactionIdColumn,
} from '../branded-ids.js';

/**
 * `app.till_cash_movements` — cash put into or taken out of a register's
 * drawer during a shift, without a sale. Insert-only. See migration
 * 0003 for the constraints and the trigger (only into an open shift; a
 * reversal is the opposite of a movement), and docs/modules/till.md,
 * "CashMovement", for the prose model.
 *
 * `kind` and `currency` are plain `text()`; the row to domain mapper
 * parses them. `amount` is bigint minor units of `currency`, positive
 * on a movement and negative on its reversal.
 *
 * `reverses_movement_id` points at another row of this table. That and
 * the foreign keys to tables of other modules are declared in the
 * migration only.
 */
export const tillCashMovements = appSchema.table('till_cash_movements', {
  id: tillCashMovementIdColumn('id').primaryKey().default(sql`gen_random_uuid()`),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  businessUnitId: businessUnitIdColumn('business_unit_id').notNull(),
  legalEntityId: legalEntityIdColumn('legal_entity_id').notNull(),
  tillRegisterId: tillRegisterIdColumn('till_register_id').notNull(),
  shiftId: tillShiftIdColumn('shift_id').notNull(),
  kind: text('kind').notNull(),
  currency: text('currency').notNull(),
  amount: bigint('amount', { mode: 'bigint' }).notNull(),
  description: text('description'),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  staffMemberId: staffMemberIdColumn('staff_member_id').notNull(),
  staffName: text('staff_name').notNull(),
  clientRequestId: uuid('client_request_id').notNull(),
  transactionId: transactionIdColumn('transaction_id').notNull(),
  reversesMovementId: tillCashMovementIdColumn('reverses_movement_id'),
  reversalReason: text('reversal_reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
