import { type ArticleGroupId, type BusinessUnitId, type Result, err, isOk, ok } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { ArticleGroup, UpdatableArticleGroupFields } from '../domain/article-group.js';
import {
  findArticleGroupById,
  isArticleGroupNameUniqueViolation,
  updateArticleGroupFields,
} from '../infrastructure/repositories/article-group-repository.js';
import type { ArticleGroupDeps } from './create-article-group.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

export type UpdateArticleGroupError =
  | BusinessUnitGateError
  | { kind: 'ArticleGroupNotFound'; id: ArticleGroupId }
  | { kind: 'CannotUpdateInactiveArticleGroup'; id: ArticleGroupId }
  | { kind: 'ArticleGroupNameAlreadyExists'; name: string };

/**
 * Apply a partial update to an article group per ADR 0013: `name`,
 * `sortOrder` and/or `metadata`. `name` must already be trimmed;
 * `metadata` replaces wholesale.
 *
 * The group is looked up within `businessUnitId`; a group of another
 * unit is not found. An inactive group is rejected; reactivate it
 * first. An empty `fields` object returns the current state.
 */
export async function updateArticleGroup(
  db: Database,
  deps: ArticleGroupDeps,
  businessUnitId: BusinessUnitId,
  id: ArticleGroupId,
  fields: Partial<UpdatableArticleGroupFields>,
): Promise<Result<ArticleGroup, UpdateArticleGroupError>> {
  try {
    type Outcome = Result<ArticleGroup, UpdateArticleGroupError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
      if (!isOk(unit)) return err(unit.error);

      const group = await findArticleGroupById(tx, businessUnitId, id);
      if (group === null) {
        return err({ kind: 'ArticleGroupNotFound', id });
      }
      if (!group.isActive) {
        return err({ kind: 'CannotUpdateInactiveArticleGroup', id });
      }

      await updateArticleGroupFields(tx, id, fields);

      const refreshed = await findArticleGroupById(tx, businessUnitId, id);
      if (refreshed === null) {
        throw new Error(`updateArticleGroup: group ${id} disappeared mid-transaction`);
      }
      return ok(refreshed);
    });
  } catch (e: unknown) {
    if (isArticleGroupNameUniqueViolation(e) && fields.name !== undefined) {
      return err({ kind: 'ArticleGroupNameAlreadyExists', name: fields.name });
    }
    throw e;
  }
}
