import type { BusinessUnitId, CashRegisterId, LegalEntityId, TillRegisterId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { and, eq, sql } from 'drizzle-orm';
import {
  type RegisterYear,
  type TillRegister,
  rowToTillRegister,
} from '../../domain/till-register.js';
import { tillRegisterYears } from '../db/tables/till-register-years.js';
import { tillRegisters } from '../db/tables/till-registers.js';

export type TillRegisterInsertData = {
  tenantId: string;
  businessUnitId: BusinessUnitId;
  legalEntityId: LegalEntityId;
  cashRegisterId: CashRegisterId;
  metadata: Record<string, unknown>;
};

/**
 * Insert a TillRegister row; the database generates the id. Throws on
 * `till_registers_cash_register_unique`, which the service translates.
 */
export async function insertTillRegister(
  tx: TenantTx,
  data: TillRegisterInsertData,
): Promise<TillRegister> {
  const inserted = await tx.insert(tillRegisters).values(data).returning();
  const row = inserted[0];
  if (!row) {
    throw new Error('insertTillRegister: returning() yielded no row');
  }
  return rowToTillRegister(row);
}

/**
 * The till register with this id **in this business unit**, active or
 * not. A register of another business unit is not found.
 */
export async function findTillRegisterById(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  id: TillRegisterId,
): Promise<TillRegister | null> {
  const rows = await tx
    .select()
    .from(tillRegisters)
    .where(and(eq(tillRegisters.id, id), eq(tillRegisters.businessUnitId, businessUnitId)))
    .limit(1);
  const row = rows[0];
  return row ? rowToTillRegister(row) : null;
}

/**
 * The registers of one business unit, oldest first. Inactive ones are
 * left out unless asked for. Not paginated: a venue has a handful.
 */
export async function listTillRegisters(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  options: { includeInactive: boolean },
): Promise<TillRegister[]> {
  const conditions = [eq(tillRegisters.businessUnitId, businessUnitId)];
  if (!options.includeInactive) {
    conditions.push(eq(tillRegisters.isActive, true));
  }
  const rows = await tx
    .select()
    .from(tillRegisters)
    .where(and(...conditions))
    .orderBy(tillRegisters.createdAt, tillRegisters.id);
  return rows.map(rowToTillRegister);
}

/**
 * Move the lifecycle state and replace `metadata` in one UPDATE.
 * `isActive: null` leaves the state alone and only records `metadata`.
 */
export async function writeTillRegisterLifecycle(
  tx: TenantTx,
  id: TillRegisterId,
  isActive: boolean | null,
  metadata: Record<string, unknown>,
): Promise<void> {
  const set: Record<string, unknown> = { metadata, updatedAt: sql`now()` };
  if (isActive !== null) {
    set.isActive = isActive;
    set.deactivatedAt = isActive ? null : sql`now()`;
  }
  await tx.update(tillRegisters).set(set).where(eq(tillRegisters.id, id));
}

export function isTillRegisterCashRegisterUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'till_registers_cash_register_unique';
}

// ---------------------------------------------------------------------------
// The first number of a year.
// ---------------------------------------------------------------------------

/** The first number set for this register and year, or `null` when none was (it is then 1). */
export async function findRegisterYear(
  tx: TenantTx,
  tillRegisterId: TillRegisterId,
  year: number,
): Promise<RegisterYear | null> {
  const rows = await tx
    .select()
    .from(tillRegisterYears)
    .where(
      and(
        eq(tillRegisterYears.tillRegisterId, tillRegisterId),
        eq(tillRegisterYears.numberYear, year),
      ),
    )
    .limit(1);
  const row = rows[0];
  return row
    ? { tillRegisterId: row.tillRegisterId, year: row.numberYear, firstNumber: row.firstNumber }
    : null;
}

/** Every first number set for the registers of one business unit, by register and year. */
export async function listRegisterYearsOfUnit(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<RegisterYear[]> {
  const rows = await tx
    .select({
      tillRegisterId: tillRegisterYears.tillRegisterId,
      year: tillRegisterYears.numberYear,
      firstNumber: tillRegisterYears.firstNumber,
    })
    .from(tillRegisterYears)
    .innerJoin(tillRegisters, eq(tillRegisters.id, tillRegisterYears.tillRegisterId))
    .where(eq(tillRegisters.businessUnitId, businessUnitId))
    .orderBy(tillRegisterYears.tillRegisterId, tillRegisterYears.numberYear);
  return rows;
}

/** Set the first number of a register's year, whether or not one was set before. */
export async function writeRegisterYear(
  tx: TenantTx,
  data: { tenantId: string; tillRegisterId: TillRegisterId; year: number; firstNumber: number },
): Promise<RegisterYear> {
  const written = await tx
    .insert(tillRegisterYears)
    .values({
      tenantId: data.tenantId,
      tillRegisterId: data.tillRegisterId,
      numberYear: data.year,
      firstNumber: data.firstNumber,
    })
    .onConflictDoUpdate({
      target: [
        tillRegisterYears.tenantId,
        tillRegisterYears.tillRegisterId,
        tillRegisterYears.numberYear,
      ],
      set: { firstNumber: data.firstNumber, updatedAt: sql`now()` },
    })
    .returning();
  const row = written[0];
  if (!row) {
    throw new Error('writeRegisterYear: returning() yielded no row');
  }
  return { tillRegisterId: row.tillRegisterId, year: row.numberYear, firstNumber: row.firstNumber };
}
