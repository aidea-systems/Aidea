import {
  type BusinessUnitId,
  type LegalEntityId,
  type ModuleRegistry,
  type Result,
  type TimeZone,
  err,
  getCurrentTenantContext,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { LegalEntityLookup } from '@bi/financial-api';
import { type BusinessUnit, DEFAULT_BUSINESS_UNIT_TIME_ZONE } from '../domain/business-unit.js';
import type { Industry } from '../domain/industry.js';
import { type SwitchHistoryEntry, buildMetadataWithSwitchEntry } from '../domain/module-switch.js';
import { type Preset, presetModulesInOrder } from '../domain/preset.js';
import { writeModuleSwitch } from '../infrastructure/repositories/business-unit-module-repository.js';
import {
  findBusinessUnitById,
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
 *   - `presets`: the preset list, already checked with `validatePresets`,
 *     which guarantees one preset per industry.
 */
export type CreateBusinessUnitDeps = {
  legalEntities: LegalEntityLookup;
  modules: ModuleRegistry;
  presets: readonly Preset[];
};

/**
 * `name`, `city` and `address` must already be trimmed. `industry` is
 * required and also decides which preset of modules is switched on.
 * `parentUnitId` makes the new unit an outlet of that unit.
 * `businessDayStartHour` defaults to 0 (midnight), `timeZone` to
 * `DEFAULT_BUSINESS_UNIT_TIME_ZONE`, `metadata` to `{}`.
 */
export type CreateBusinessUnitInput = {
  legalEntityId: LegalEntityId;
  name: string;
  industry: Industry;
  parentUnitId?: BusinessUnitId;
  city?: string;
  address?: string;
  businessDayStartHour?: number;
  timeZone?: TimeZone;
  metadata?: Record<string, unknown>;
};

/**
 * `ParentUnitNotFound` also covers a parent in another tenant. The
 * other three say what is wrong with a parent that does exist.
 */
export type CreateBusinessUnitError =
  | { kind: 'LegalEntityNotFound'; legalEntityId: LegalEntityId }
  | { kind: 'BusinessUnitNameAlreadyExists'; name: string }
  | { kind: 'ParentUnitNotFound'; parentUnitId: BusinessUnitId }
  | { kind: 'ParentUnitInactive'; parentUnitId: BusinessUnitId }
  | { kind: 'ParentUnitInAnotherLegalEntity'; parentUnitId: BusinessUnitId }
  | { kind: 'ParentUnitIsAnOutlet'; parentUnitId: BusinessUnitId };

/**
 * Sole sanctioned entry point for creating business units. The flow:
 *
 *   1. Look the legal entity up through `deps.legalEntities`, on this
 *      transaction, so RLS limits it to the caller's tenant. A legal
 *      entity that is missing, inactive or in another tenant is reported
 *      as `LegalEntityNotFound` alike, so the response does not reveal
 *      that it exists. This lookup is also what enforces "same tenant":
 *      the foreign key alone does not, because FK checks bypass RLS.
 *   2. If a parent is named (the new unit is an outlet): it must exist
 *      in the caller's tenant, be active, belong to the same legal
 *      entity, and not be an outlet itself. A parent is only ever
 *      checked here, because `parentUnitId` cannot change afterwards: a
 *      unit created without a parent stays without one, so outlets
 *      remain one level deep.
 *   3. Insert the row. A name already used in this tenant (ignoring
 *      letter case, counting deactivated units) surfaces as
 *      `BusinessUnitNameAlreadyExists`.
 *   4. Switch on the modules of the industry's preset, in dependency
 *      order, in this same transaction. The list was validated at
 *      startup, so this cannot fail on a dependency; the unit and its
 *      switches are created together or not at all.
 *
 * Tenant context required.
 */
export async function createBusinessUnit(
  db: Database,
  deps: CreateBusinessUnitDeps,
  input: CreateBusinessUnitInput,
): Promise<Result<BusinessUnit, CreateBusinessUnitError>> {
  // One preset per industry is a startup guarantee (validatePresets). A
  // list without one is a wiring mistake, not something a request causes.
  const preset = deps.presets.find((p) => p.key === input.industry);
  if (preset === undefined) {
    throw new Error(`createBusinessUnit: no preset for industry "${input.industry}"`);
  }

  try {
    type Outcome = Result<BusinessUnit, CreateBusinessUnitError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();

      const legalEntity = await deps.legalEntities.findLegalEntity(tx, input.legalEntityId);
      if (legalEntity === null || !legalEntity.isActive) {
        return err({ kind: 'LegalEntityNotFound', legalEntityId: input.legalEntityId });
      }

      if (input.parentUnitId !== undefined) {
        const parentUnitId = input.parentUnitId;
        const parent = await findBusinessUnitById(tx, parentUnitId);
        if (parent === null) {
          return err({ kind: 'ParentUnitNotFound', parentUnitId });
        }
        if (!parent.isActive) {
          return err({ kind: 'ParentUnitInactive', parentUnitId });
        }
        if (parent.legalEntityId !== input.legalEntityId) {
          return err({ kind: 'ParentUnitInAnotherLegalEntity', parentUnitId });
        }
        if (parent.parentUnitId !== null) {
          return err({ kind: 'ParentUnitIsAnOutlet', parentUnitId });
        }
      }

      const businessUnit = await insertBusinessUnit(tx, {
        tenantId: ctx.tenantId,
        legalEntityId: input.legalEntityId,
        name: input.name,
        industry: input.industry,
        parentUnitId: input.parentUnitId ?? null,
        city: input.city ?? null,
        address: input.address ?? null,
        businessDayStartHour: input.businessDayStartHour ?? 0,
        timeZone: input.timeZone ?? DEFAULT_BUSINESS_UNIT_TIME_ZONE,
        metadata: input.metadata ?? {},
      });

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
