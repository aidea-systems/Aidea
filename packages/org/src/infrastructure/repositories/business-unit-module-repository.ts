import type { BusinessUnitId } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { and, eq, sql } from 'drizzle-orm';
import type { ModuleSwitch } from '../../domain/module-switch.js';
import { businessUnitModules } from '../db/tables/business-unit-modules.js';

function rowToModuleSwitch(row: typeof businessUnitModules.$inferSelect): ModuleSwitch {
  return { moduleKey: row.moduleKey, isEnabled: row.isEnabled, metadata: row.metadata };
}

/** Every switch row of a business unit, on or off. */
export async function findModuleSwitches(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
): Promise<ModuleSwitch[]> {
  const rows = await tx
    .select()
    .from(businessUnitModules)
    .where(eq(businessUnitModules.businessUnitId, businessUnitId));
  return rows.map(rowToModuleSwitch);
}

/** One switch row, or `null` when the module was never switched for the unit. */
export async function findModuleSwitch(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  moduleKey: string,
): Promise<ModuleSwitch | null> {
  const rows = await tx
    .select()
    .from(businessUnitModules)
    .where(
      and(
        eq(businessUnitModules.businessUnitId, businessUnitId),
        eq(businessUnitModules.moduleKey, moduleKey),
      ),
    )
    .limit(1);
  const row = rows[0];
  return row ? rowToModuleSwitch(row) : null;
}

export type ModuleSwitchWriteData = {
  tenantId: string;
  businessUnitId: BusinessUnitId;
  moduleKey: string;
  isEnabled: boolean;
  metadata: Record<string, unknown>;
};

/**
 * Create the switch row, or set `is_enabled` and replace `metadata` on
 * the existing one. Rows are never deleted (ADR 0009).
 *
 * Callers hold the business unit's row lock (`lockBusinessUnitById`), so
 * the dependency rules they checked still hold when this runs.
 */
export async function writeModuleSwitch(tx: TenantTx, data: ModuleSwitchWriteData): Promise<void> {
  await tx
    .insert(businessUnitModules)
    .values({
      tenantId: data.tenantId,
      businessUnitId: data.businessUnitId,
      moduleKey: data.moduleKey,
      isEnabled: data.isEnabled,
      metadata: data.metadata,
    })
    .onConflictDoUpdate({
      target: [businessUnitModules.businessUnitId, businessUnitModules.moduleKey],
      set: { isEnabled: data.isEnabled, metadata: data.metadata, updatedAt: sql`now()` },
    });
}
