import type { AccessGrantId, BusinessUnitId, LegalEntityId } from '@bi/core';
import type { accessGrants } from '../infrastructure/db/tables/access-grants.js';

/**
 * The shape of a role's id: lower-case kebab-case, like a module key.
 * Paired with the DB CHECK `access_grants_role_id_format_check`
 * (migration 0007). Which ids name a role is not decided here; see
 * `AccessRoles`.
 */
export const ROLE_ID_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

export function isRoleId(value: string): boolean {
  return ROLE_ID_PATTERN.test(value);
}

/**
 * The kinds of place a role is held at. Paired with the DB CHECK
 * `access_grants_place_kind_check` (migration 0007); see the comment
 * there for what adding a kind involves (ADR 0012).
 */
export const GRANT_PLACE_KINDS = ['group', 'company', 'unit'] as const;
export type GrantPlaceKind = (typeof GRANT_PLACE_KINDS)[number];

/**
 * Where a role is held: the whole organisation, one company, or one
 * venue. `withOutlets` says whether a grant at a venue also reaches the
 * venue's outlets.
 */
export type GrantPlace =
  | { readonly kind: 'group' }
  | { readonly kind: 'company'; readonly legalEntityId: LegalEntityId }
  | {
      readonly kind: 'unit';
      readonly businessUnitId: BusinessUnitId;
      readonly withOutlets: boolean;
    };

/**
 * A role a signed-in user holds at a place. See docs/modules/org.md
 * "AccessGrant" and ADR 0026.
 *
 * `roleId` is a string: `org` stores it and checks its shape, and does
 * not know which roles exist.
 */
export type AccessGrant = {
  readonly id: AccessGrantId;
  readonly tenantId: string;
  readonly userId: string;
  readonly roleId: string;
  readonly place: GrantPlace;
  readonly grantedAt: Date;
  readonly grantedBy: string;
  readonly revokedAt: Date | null;
  readonly revokedBy: string | null;
};

/**
 * What `org` is told about roles by the composition root (ADR 0026,
 * decision 2). The list itself names permissions in modules that depend
 * on `org`, so it cannot live here; it is handed over like the presets.
 */
export type AccessRoles = {
  /** Whether this id names a role. */
  has(roleId: string): boolean;
  /**
   * Whether a holder of this role may hand out and take back roles.
   * The last grant at the group of such a role cannot be taken back.
   */
  managesAccess(roleId: string): boolean;
};

/** Where a venue stands in the organisation: what the reach rule needs to know of it. */
export type UnitPlace = {
  readonly id: BusinessUnitId;
  readonly legalEntityId: LegalEntityId;
  /** The venue this one is an outlet of, or `null`. */
  readonly parentUnitId: BusinessUnitId | null;
};

/**
 * Does a grant reach this venue?
 *
 * At the group: yes. At a company: when the venue is the company's. At
 * a venue: that venue, and its outlets only when the grant says so.
 *
 * This is the frontend's `grantApplies` (apps/web/src/core/access/can.ts).
 * The screens decide what to show by that function and the server what
 * to allow by this one: keep the two alike.
 */
export function grantReachesUnit(place: GrantPlace, unit: UnitPlace): boolean {
  switch (place.kind) {
    case 'group':
      return true;
    case 'company':
      return place.legalEntityId === unit.legalEntityId;
    case 'unit':
      return (
        place.businessUnitId === unit.id ||
        (place.withOutlets && place.businessUnitId === unit.parentUnitId)
      );
  }
}

/**
 * Does a grant reach this company as a whole? Only a grant at the group
 * or at the company does. A grant at a venue reaches the venue, not the
 * company it belongs to: what belongs to a company and to none of its
 * venues is out of its reach.
 */
export function grantReachesCompany(place: GrantPlace, legalEntityId: LegalEntityId): boolean {
  switch (place.kind) {
    case 'group':
      return true;
    case 'company':
      return place.legalEntityId === legalEntityId;
    case 'unit':
      return false;
  }
}

/** Is the grant held at the group itself? */
export function grantIsAtGroup(place: GrantPlace): boolean {
  return place.kind === 'group';
}

/** Are these the same place? `withOutlets` is part of how far a grant reaches, not of where it is. */
export function isSamePlace(a: GrantPlace, b: GrantPlace): boolean {
  switch (a.kind) {
    case 'group':
      return b.kind === 'group';
    case 'company':
      return b.kind === 'company' && a.legalEntityId === b.legalEntityId;
    case 'unit':
      return b.kind === 'unit' && a.businessUnitId === b.businessUnitId;
  }
}

/**
 * Row to domain. The CHECKs of migration 0007 make every branch but the
 * three below impossible; a row that fits none is a broken invariant
 * and throws.
 */
export function rowToAccessGrant(row: typeof accessGrants.$inferSelect): AccessGrant {
  return {
    id: row.id,
    tenantId: row.tenantId,
    userId: row.userId,
    roleId: row.roleId,
    place: placeFromRow(row),
    grantedAt: row.grantedAt,
    grantedBy: row.grantedBy,
    revokedAt: row.revokedAt,
    revokedBy: row.revokedBy,
  };
}

function placeFromRow(row: typeof accessGrants.$inferSelect): GrantPlace {
  if (row.placeKind === 'group') {
    return { kind: 'group' };
  }
  if (row.placeKind === 'company' && row.legalEntityId !== null) {
    return { kind: 'company', legalEntityId: row.legalEntityId };
  }
  if (row.placeKind === 'unit' && row.businessUnitId !== null) {
    return { kind: 'unit', businessUnitId: row.businessUnitId, withOutlets: row.withOutlets };
  }
  throw new Error(
    `rowToAccessGrant: access grant ${row.id} has place kind "${row.placeKind}" without the place it needs`,
  );
}
