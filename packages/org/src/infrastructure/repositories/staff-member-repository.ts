import type { BusinessUnitId, Oib, StaffMemberId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import type { StaffPermission } from '@bi/org-api';
import { type SQL, and, eq, inArray, sql } from 'drizzle-orm';
import { type StaffMember, rowToStaffMember } from '../../domain/staff-member.js';
import { staffBusinessUnits } from '../db/tables/staff-business-units.js';
import { staffMembers } from '../db/tables/staff-members.js';
import { MAX_LIST_LIMIT } from './business-unit-repository.js';

type StaffMemberRow = typeof staffMembers.$inferSelect;

// ---------------------------------------------------------------------------
// Assignments.
// ---------------------------------------------------------------------------

/** The active assignments of each given staff member. Members without any are absent from the map. */
async function findActiveUnitIds(
  tx: TenantTx,
  staffMemberIds: readonly StaffMemberId[],
): Promise<Map<StaffMemberId, BusinessUnitId[]>> {
  const byStaff = new Map<StaffMemberId, BusinessUnitId[]>();
  if (staffMemberIds.length === 0) return byStaff;

  const rows = await tx
    .select({
      staffMemberId: staffBusinessUnits.staffMemberId,
      businessUnitId: staffBusinessUnits.businessUnitId,
    })
    .from(staffBusinessUnits)
    .where(
      and(
        inArray(staffBusinessUnits.staffMemberId, [...staffMemberIds]),
        eq(staffBusinessUnits.isActive, true),
      ),
    )
    .orderBy(staffBusinessUnits.businessUnitId);

  for (const row of rows) {
    const list = byStaff.get(row.staffMemberId);
    if (list === undefined) byStaff.set(row.staffMemberId, [row.businessUnitId]);
    else list.push(row.businessUnitId);
  }
  return byStaff;
}

async function hydrate(tx: TenantTx, rows: readonly StaffMemberRow[]): Promise<StaffMember[]> {
  const units = await findActiveUnitIds(
    tx,
    rows.map((row) => row.id),
  );
  return rows.map((row) => rowToStaffMember(row, units.get(row.id) ?? []));
}

/** Whether the staff member is currently assigned to the business unit. */
export async function hasActiveAssignment(
  tx: TenantTx,
  staffMemberId: StaffMemberId,
  businessUnitId: BusinessUnitId,
): Promise<boolean> {
  const rows = await tx
    .select({ id: staffBusinessUnits.id })
    .from(staffBusinessUnits)
    .where(
      and(
        eq(staffBusinessUnits.staffMemberId, staffMemberId),
        eq(staffBusinessUnits.businessUnitId, businessUnitId),
        eq(staffBusinessUnits.isActive, true),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Make the staff member's active assignments exactly `wanted`: activate
 * or insert what is missing, deactivate what is no longer wanted. Rows
 * are never removed, so a pair that was assigned before is switched
 * back on rather than duplicated.
 */
export async function replaceStaffAssignments(
  tx: TenantTx,
  tenantId: string,
  staffMemberId: StaffMemberId,
  wanted: readonly BusinessUnitId[],
): Promise<void> {
  const existing = await tx
    .select()
    .from(staffBusinessUnits)
    .where(eq(staffBusinessUnits.staffMemberId, staffMemberId));
  const existingByUnit = new Map(existing.map((row) => [row.businessUnitId, row]));
  const wantedSet = new Set(wanted);

  for (const businessUnitId of wantedSet) {
    const row = existingByUnit.get(businessUnitId);
    if (row === undefined) {
      await tx.insert(staffBusinessUnits).values({ tenantId, staffMemberId, businessUnitId });
    } else if (!row.isActive) {
      await tx
        .update(staffBusinessUnits)
        .set({ isActive: true, deactivatedAt: null, updatedAt: sql`now()` })
        .where(eq(staffBusinessUnits.id, row.id));
    }
  }
  for (const row of existing) {
    if (row.isActive && !wantedSet.has(row.businessUnitId)) {
      await tx
        .update(staffBusinessUnits)
        .set({ isActive: false, deactivatedAt: sql`now()`, updatedAt: sql`now()` })
        .where(eq(staffBusinessUnits.id, row.id));
    }
  }
}

// ---------------------------------------------------------------------------
// Staff members.
// ---------------------------------------------------------------------------

export type StaffMemberInsertData = {
  tenantId: string;
  name: string;
  oib: Oib | null;
  pinHash: string;
  permissions: readonly StaffPermission[];
  metadata: Record<string, unknown>;
};

/**
 * Insert a staff member; the database generates the id. Returns only
 * the id: the caller adds the assignments and then reads the member
 * back whole. Throws on the name and OIB unique indexes, which the
 * services translate.
 */
export async function insertStaffMember(
  tx: TenantTx,
  data: StaffMemberInsertData,
): Promise<StaffMemberId> {
  const inserted = await tx
    .insert(staffMembers)
    .values({ ...data, permissions: [...new Set(data.permissions)] })
    .returning({ id: staffMembers.id });
  const row = inserted[0];
  if (!row) {
    throw new Error('insertStaffMember: returning() yielded no row');
  }
  return row.id;
}

/** Active or not: callers that care check `isActive`. */
export async function findStaffMemberById(
  tx: TenantTx,
  id: StaffMemberId,
): Promise<StaffMember | null> {
  const rows = await tx.select().from(staffMembers).where(eq(staffMembers.id, id)).limit(1);
  const [member] = await hydrate(tx, rows);
  return member ?? null;
}

/** What the PIN check needs beyond the public shape. Never leaves the package. */
export type StaffMemberPinState = {
  member: StaffMember;
  pinHash: string;
  failedPinAttempts: number;
};

/**
 * Fetch a staff member together with their PIN state, and lock the row
 * (`FOR UPDATE`) until the transaction ends. `verifyStaffPin` starts
 * with this so that two checks for one person run one after the other:
 * otherwise parallel guesses could each read "four wrong so far" and
 * the lockout would never trigger.
 */
export async function lockStaffMemberPinState(
  tx: TenantTx,
  id: StaffMemberId,
): Promise<StaffMemberPinState | null> {
  const rows = await tx
    .select()
    .from(staffMembers)
    .where(eq(staffMembers.id, id))
    .limit(1)
    .for('update');
  const row = rows[0];
  if (!row) return null;
  const [member] = await hydrate(tx, [row]);
  if (member === undefined) return null;
  return { member, pinHash: row.pinHash, failedPinAttempts: row.failedPinAttempts };
}

export type UpdatableStaffMemberRowFields = {
  name?: string;
  oib?: Oib | null;
  permissions?: readonly StaffPermission[];
  metadata?: Record<string, unknown>;
};

/** Partial update over the mutable columns (ADR 0013). Empty input issues no UPDATE. */
export async function updateStaffMemberFields(
  tx: TenantTx,
  id: StaffMemberId,
  fields: UpdatableStaffMemberRowFields,
): Promise<void> {
  const set: Record<string, unknown> = {};
  if (fields.name !== undefined) set.name = fields.name;
  if (fields.oib !== undefined) set.oib = fields.oib;
  if (fields.permissions !== undefined) set.permissions = [...new Set(fields.permissions)];
  if (fields.metadata !== undefined) set.metadata = fields.metadata;

  if (Object.keys(set).length === 0) return;
  set.updatedAt = sql`now()`;

  await tx.update(staffMembers).set(set).where(eq(staffMembers.id, id));
}

/**
 * Move the lifecycle state and replace `metadata` in one UPDATE.
 * `isActive: null` leaves the state alone and only records `metadata`.
 */
export async function writeStaffMemberLifecycle(
  tx: TenantTx,
  id: StaffMemberId,
  isActive: boolean | null,
  metadata: Record<string, unknown>,
): Promise<void> {
  const set: Record<string, unknown> = { metadata, updatedAt: sql`now()` };
  if (isActive !== null) {
    set.isActive = isActive;
    set.deactivatedAt = isActive ? null : sql`now()`;
  }
  await tx.update(staffMembers).set(set).where(eq(staffMembers.id, id));
}

/**
 * Write the outcome of a PIN check, or a new PIN. One statement for all
 * of it, so the count, the lockout and the hash can never disagree.
 * `pinHash` is only given when the PIN itself changes.
 */
export async function writeStaffPinState(
  tx: TenantTx,
  id: StaffMemberId,
  state: { failedPinAttempts: number; pinLockedUntil: Date | null; pinHash?: string },
): Promise<void> {
  const set: Record<string, unknown> = {
    failedPinAttempts: state.failedPinAttempts,
    pinLockedUntil: state.pinLockedUntil,
    updatedAt: sql`now()`,
  };
  if (state.pinHash !== undefined) set.pinHash = state.pinHash;
  await tx.update(staffMembers).set(set).where(eq(staffMembers.id, id));
}

export function isStaffNameUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'staff_members_tenant_name_unique';
}

export function isStaffOibUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const r = e as Record<string, unknown>;
  return r.code === '23505' && r.constraint_name === 'staff_members_tenant_oib_unique';
}

// ---------------------------------------------------------------------------
// Listing.
// ---------------------------------------------------------------------------

/** `businessUnitId` keeps only staff currently assigned to that unit. */
export type StaffMemberListFilters = {
  businessUnitId?: BusinessUnitId;
  includeInactive?: boolean;
};

export type StaffMemberCursor = {
  name: string;
  id: StaffMemberId;
};

export type StaffMemberPage = {
  staffMembers: readonly StaffMember[];
  nextCursor: StaffMemberCursor | null;
};

/**
 * Forward-paginated listing per ADR 0014, ordered by `(name, id)`.
 * Inactive staff are left out unless `includeInactive` is set. With
 * `businessUnitId` it is the pick list of a venue.
 */
export async function listStaffMembers(
  tx: TenantTx,
  filters: StaffMemberListFilters,
  cursor: StaffMemberCursor | null,
  limit: number,
): Promise<StaffMemberPage> {
  if (limit < 1 || limit > MAX_LIST_LIMIT) {
    throw new Error(`listStaffMembers: limit must be in [1, ${MAX_LIST_LIMIT}]; got ${limit}`);
  }

  const conditions: SQL[] = [];
  if (!filters.includeInactive) {
    conditions.push(eq(staffMembers.isActive, true));
  }
  if (filters.businessUnitId !== undefined) {
    conditions.push(
      sql`exists (
        select 1 from ${staffBusinessUnits}
        where ${staffBusinessUnits.staffMemberId} = ${staffMembers.id}
          and ${staffBusinessUnits.businessUnitId} = ${filters.businessUnitId}
          and ${staffBusinessUnits.isActive}
      )`,
    );
  }
  if (cursor !== null) {
    conditions.push(
      sql`(${staffMembers.name}, ${staffMembers.id}) > (${cursor.name}, ${cursor.id})`,
    );
  }

  const rows = await tx
    .select()
    .from(staffMembers)
    .where(and(...conditions))
    .orderBy(staffMembers.name, staffMembers.id)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const hydrated = await hydrate(tx, pageRows);

  const lastRow = pageRows[pageRows.length - 1];
  if (!hasMore || !lastRow) {
    return { staffMembers: hydrated, nextCursor: null };
  }
  return { staffMembers: hydrated, nextCursor: { name: lastRow.name, id: lastRow.id } };
}
