import {
  type LegalEntityId,
  type ModuleRegistry,
  type Result,
  err,
  getCurrentTenantContext,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { LegalEntityLookup } from '@bi/financial-api';
import type { BusinessUnit } from '../domain/business-unit.js';
import { type SwitchHistoryEntry, buildMetadataWithSwitchEntry } from '../domain/module-switch.js';
import { type Preset, presetModulesInOrder } from '../domain/preset.js';
import { writeModuleSwitch } from '../infrastructure/repositories/business-unit-module-repository.js';
import {
  insertBusinessUnit,
  isBusinessUnitLegalEntityFkViolation,
  isBusinessUnitNameUniqueViolation,
} from '../infrastructure/repositories/business-unit-repository.js';

/**
 * What `createBusinessUnit` needs from outside this module, supplied by
 * the composition root (ADR 0018):
 *   - `legalEntities`: the financial module's implementation of the
 *     interface from `@bi/financial-api`;
 *   - `modules`: the registry of every module;
 *   - `presets`: the preset list, already checked with `validatePresets`.
 */
export type CreateBusinessUnitDeps = {
  legalEntities: LegalEntityLookup;
  modules: ModuleRegistry;
  presets: readonly Preset[];
};

/**
 * `name` must already be trimmed; `metadata` defaults to `{}`.
 * `presetKey`, when given, switches that preset's modules on for the new
 * unit.
 */
export type CreateBusinessUnitInput = {
  legalEntityId: LegalEntityId;
  name: string;
  metadata?: Record<string, unknown>;
  presetKey?: string;
};

export type CreateBusinessUnitError =
  | { kind: 'LegalEntityNotFound'; legalEntityId: LegalEntityId }
  | { kind: 'BusinessUnitNameAlreadyExists'; name: string }
  | { kind: 'UnknownPreset'; presetKey: string };

/**
 * Sole sanctioned entry point for creating business units. The flow:
 *
 *   1. Look the legal entity up through `deps.legalEntities`, on this
 *      transaction, so RLS limits it to the caller's tenant. A legal
 *      entity that is missing, inactive or in another tenant is reported
 *      as `LegalEntityNotFound` alike, so the response does not reveal
 *      that it exists. This lookup is also what enforces "same tenant":
 *      the foreign key alone does not, because FK checks bypass RLS.
 *   2. Insert the row. A name already used in this tenant (ignoring
 *      letter case, counting deactivated units) surfaces as
 *      `BusinessUnitNameAlreadyExists`.
 *   3. If a preset was named, switch its modules on, in dependency
 *      order, in this same transaction. The list was validated at
 *      startup, so this cannot fail on a dependency; the unit and its
 *      switches are created together or not at all. The unit does not
 *      remember the preset afterwards.
 *
 * Tenant context required.
 */
export async function createBusinessUnit(
  db: Database,
  deps: CreateBusinessUnitDeps,
  input: CreateBusinessUnitInput,
): Promise<Result<BusinessUnit, CreateBusinessUnitError>> {
  try {
    type Outcome = Result<BusinessUnit, CreateBusinessUnitError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();

      let preset: Preset | undefined;
      if (input.presetKey !== undefined) {
        preset = deps.presets.find((p) => p.key === input.presetKey);
        if (preset === undefined) {
          return err({ kind: 'UnknownPreset', presetKey: input.presetKey });
        }
      }

      const legalEntity = await deps.legalEntities.findLegalEntity(tx, input.legalEntityId);
      if (legalEntity === null || !legalEntity.isActive) {
        return err({ kind: 'LegalEntityNotFound', legalEntityId: input.legalEntityId });
      }

      const businessUnit = await insertBusinessUnit(tx, {
        tenantId: ctx.tenantId,
        legalEntityId: input.legalEntityId,
        name: input.name,
        metadata: input.metadata ?? {},
      });

      if (preset !== undefined) {
        const entry: SwitchHistoryEntry = {
          event: 'enable',
          reason: `preset:${preset.key}`,
          by: ctx.userId,
          occurredAt: new Date().toISOString(),
        };
        for (const moduleKey of presetModulesInOrder(deps.modules, preset)) {
          await writeModuleSwitch(tx, {
            tenantId: ctx.tenantId,
            businessUnitId: businessUnit.id,
            moduleKey,
            isEnabled: true,
            metadata: buildMetadataWithSwitchEntry({}, entry),
          });
        }
      }
      return ok(businessUnit);
    });
  } catch (e: unknown) {
    if (isBusinessUnitNameUniqueViolation(e)) {
      return err({ kind: 'BusinessUnitNameAlreadyExists', name: input.name });
    }
    if (isBusinessUnitLegalEntityFkViolation(e)) {
      // The lookup above covers the normal case. Legal entities are never
      // deleted, so this is not expected to fire; it is here so that a
      // foreign-key failure still reads as a typed error.
      return err({ kind: 'LegalEntityNotFound', legalEntityId: input.legalEntityId });
    }
    throw e;
  }
}
