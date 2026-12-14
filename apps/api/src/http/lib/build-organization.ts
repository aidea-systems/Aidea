import type { LegalEntity } from '@bi/financial';
import type { BusinessUnit } from '@bi/org';

/**
 * The organization as one tree: the legal entities of a tenant and the
 * business units under them, outlets under the unit they are inside.
 * Built from two things the composition root can see and no module can:
 * legal entities (`financial`) and business units (`org`). See
 * docs/modules/org.md, "HTTP".
 *
 * Pure: no database. The route does the reading.
 */

/**
 * The business units the organization shows, out of every unit of the
 * tenant: each active one, and an inactive one only when an active
 * outlet is inside it. Without that exception an outlet that is still
 * open would name a parent the answer does not contain.
 *
 * Keeps the order of `units`.
 */
export function organizationUnits(units: readonly BusinessUnit[]): BusinessUnit[] {
  const parentsOfActiveOutlets = new Set<string>();
  for (const unit of units) {
    if (unit.isActive && unit.parentUnitId !== null) {
      parentsOfActiveOutlets.add(unit.parentUnitId);
    }
  }
  return units.filter((unit) => unit.isActive || parentsOfActiveOutlets.has(unit.id));
}

/**
 * The units a caller is shown (ADR 0026): of the units the tree would
 * list, the ones the caller reaches, and for each outlet among them the
 * unit it is inside. That parent is there as a name to stand under, so
 * that no `parentUnitId` in the answer dangles; listing it opens
 * nothing of it.
 *
 * The order of `units` is kept.
 */
export function reachedUnits(
  units: readonly BusinessUnit[],
  reaches: (unit: BusinessUnit) => boolean,
): BusinessUnit[] {
  const shown = new Set<string>();
  for (const unit of units) {
    if (!reaches(unit)) continue;
    shown.add(unit.id);
    if (unit.parentUnitId !== null) shown.add(unit.parentUnitId);
  }
  return units.filter((unit) => shown.has(unit.id));
}

export type Organization = {
  /** Sorted by name. */
  readonly legalEntities: readonly LegalEntity[];
  /**
   * In reading order for a tree: legal entity by legal entity (in the
   * order above), each top-level unit by name, and directly after it
   * its outlets by name. A parent always comes before its outlets.
   */
  readonly businessUnits: readonly BusinessUnit[];
};

/**
 * Put legal entities and business units in tree order.
 *
 * `units` is what `organizationUnits` returned. `legalEntities` must
 * contain the legal entity of every one of them, and every outlet's
 * parent must be among `units`; anything else is a mistake of the
 * caller and throws, because the answer would name a node it does not
 * contain.
 */
export function buildOrganization(
  legalEntities: readonly LegalEntity[],
  units: readonly BusinessUnit[],
): Organization {
  const byName = <T extends { name: string; id: string }>(a: T, b: T): number =>
    a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

  const sortedLegalEntities = [...legalEntities].sort(byName);
  const legalEntityIds = new Set<string>(sortedLegalEntities.map((le) => le.id));
  const unitIds = new Set<string>(units.map((unit) => unit.id));

  const outletsByParent = new Map<string, BusinessUnit[]>();
  for (const unit of units) {
    if (!legalEntityIds.has(unit.legalEntityId)) {
      throw new Error(
        `buildOrganization: business unit ${unit.id} belongs to legal entity ${unit.legalEntityId}, which was not supplied`,
      );
    }
    if (unit.parentUnitId === null) continue;
    if (!unitIds.has(unit.parentUnitId)) {
      throw new Error(
        `buildOrganization: outlet ${unit.id} is inside unit ${unit.parentUnitId}, which was not supplied`,
      );
    }
    const siblings = outletsByParent.get(unit.parentUnitId);
    if (siblings === undefined) {
      outletsByParent.set(unit.parentUnitId, [unit]);
    } else {
      siblings.push(unit);
    }
  }

  const ordered: BusinessUnit[] = [];
  for (const legalEntity of sortedLegalEntities) {
    const topLevel = units
      .filter((unit) => unit.legalEntityId === legalEntity.id && unit.parentUnitId === null)
      .sort(byName);
    for (const unit of topLevel) {
      ordered.push(unit);
      ordered.push(...(outletsByParent.get(unit.id) ?? []).sort(byName));
    }
  }

  return { legalEntities: sortedLegalEntities, businessUnits: ordered };
}
