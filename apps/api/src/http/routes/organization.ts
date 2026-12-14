import { getCurrentTenantContext } from '@bi/core';
import { type Database, tenants, withTenantTx } from '@bi/db';
import { type LegalEntity, findLegalEntityById, listActiveLegalEntities } from '@bi/financial';
import type { BusinessUnit } from '@bi/org';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { mayAtCompany, mayAtUnit } from '../../access.js';
import { callerAccess } from '../lib/access-guard.js';
import { buildOrganization, organizationUnits, reachedUnits } from '../lib/build-organization.js';
import { listAllBusinessUnits } from '../lib/list-all-business-units.js';

/**
 * The whole organization in one answer, for the frontend's context
 * switcher and its Administration screen (ADR 0021). See
 * docs/modules/org.md, "HTTP".
 *
 *   GET /v1/organization
 *
 * This route belongs to no module. It reads the tenant's name from the
 * control plane, legal entities from `financial` and business units
 * from `org`, which only the composition root may do.
 *
 * The answer:
 *   - `group`: the tenant, as `{ id, name }`. The top of the tree.
 *   - `legalEntities`: the companies, sorted by name.
 *   - `businessUnits`: in tree order - legal entity by legal entity,
 *     each top-level unit by name, and directly after it its outlets
 *     (the units whose `parentUnitId` names it).
 *
 * Only what the caller reaches is listed (ADR 0026): the venues a
 * grant of theirs reaches, the companies those belong to, and the
 * group. A venue reached as an outlet brings the unit it is inside,
 * as a name to stand under.
 *
 * Of that, what is listed: everything active. Something inactive appears only
 * where a listed node refers to it - a closed unit that still has an
 * open outlet, a legal entity that still has a listed unit - so that
 * every `legalEntityId` and `parentUnitId` in the answer names a node
 * that is also in it. Each node carries `isActive`. Deactivated units
 * are otherwise found through `GET /v1/business-units?includeInactive=true`.
 *
 * No parameters and no paging: a tenant has a handful of companies and
 * venues, and a client needs all of them to draw the tree.
 */
export interface OrganizationRoutesOptions {
  userDb: Database;
  /** For the tenant's name: `app.tenants` is readable in service mode only. */
  serviceDb: Database;
}

export const organizationRoutes: FastifyPluginAsync<OrganizationRoutesOptions> = async (
  app,
  opts,
) => {
  app.get('/v1/organization', async (request, reply) => {
    const { tenantId } = getCurrentTenantContext();
    const access = callerAccess(request);

    // Service mode bypasses RLS, so the tenant is named explicitly. The
    // table is the control plane's registry: one row, looked up by its id.
    const tenantRows = await opts.serviceDb
      .select({ id: tenants.id, name: tenants.name })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    const tenant = tenantRows[0];
    if (tenant === undefined) {
      // The auth middleware resolved this tenant from a row that references
      // app.tenants, so this is a broken invariant, not a client error.
      throw new Error(`GET /v1/organization: tenant ${tenantId} is not in app.tenants`);
    }

    const { legalEntities, units } = await withTenantTx(opts.userDb, async (tx) => {
      // Only what the caller reaches (ADR 0026): the venues a grant of
      // theirs opens, and the companies those belong to. A company with
      // no venue to show is listed for a caller who reaches it as a whole.
      const units = reachedUnits(organizationUnits(await listAllBusinessUnits(tx, null)), (unit) =>
        mayAtUnit(access, 'unit.open', unit),
      );
      const legalEntities: LegalEntity[] = (await listActiveLegalEntities(tx)).filter(
        (legalEntity) =>
          mayAtCompany(access, 'unit.open', legalEntity.id) ||
          units.some((unit) => unit.legalEntityId === legalEntity.id),
      );

      // An inactive legal entity is listed only if a listed unit belongs to it.
      const listed = new Set<string>(legalEntities.map((le) => le.id));
      for (const unit of units) {
        if (listed.has(unit.legalEntityId)) continue;
        const legalEntity = await findLegalEntityById(tx, unit.legalEntityId);
        if (legalEntity === null) {
          throw new Error(
            `GET /v1/organization: legal entity ${unit.legalEntityId} of business unit ${unit.id} not found`,
          );
        }
        legalEntities.push(legalEntity);
        listed.add(legalEntity.id);
      }
      return { legalEntities, units };
    });

    const organization = buildOrganization(legalEntities, units);

    return reply.code(200).send({
      group: { id: tenant.id, name: tenant.name },
      legalEntities: organization.legalEntities.map(serializeLegalEntity),
      businessUnits: organization.businessUnits.map(serializeBusinessUnit),
    });
  });
};

function serializeLegalEntity(legalEntity: LegalEntity): Record<string, unknown> {
  return {
    id: legalEntity.id,
    name: legalEntity.name,
    oib: legalEntity.oib,
    isActive: legalEntity.isActive,
  };
}

function serializeBusinessUnit(unit: BusinessUnit): Record<string, unknown> {
  return {
    id: unit.id,
    legalEntityId: unit.legalEntityId,
    parentUnitId: unit.parentUnitId,
    name: unit.name,
    industry: unit.industry,
    city: unit.city,
    address: unit.address,
    businessDayStartHour: unit.businessDayStartHour,
    isActive: unit.isActive,
  };
}
