import { type ArticleId, type BusinessUnitId, type Result, err, isOk, ok } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { Article, UpdatableArticleFields } from '../domain/article.js';
import {
  findArticleById,
  isArticleNameUniqueViolation,
  updateArticleFields,
} from '../infrastructure/repositories/article-repository.js';
import {
  type ArticleDeps,
  type ArticleReferenceError,
  checkArticleReferences,
} from './create-article.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

export type UpdateArticleError =
  | BusinessUnitGateError
  | ArticleReferenceError
  | { kind: 'ArticleNotFound'; id: ArticleId }
  | { kind: 'CannotUpdateInactiveArticle'; id: ArticleId }
  | { kind: 'ArticleNameAlreadyExists'; name: string };

/**
 * Apply a partial update to an article per ADR 0013: `name`,
 * `articleGroupId`, `price`, `taxClassId`, `sortOrder` and/or
 * `metadata`.
 *
 * A group, tax class or price that is being changed is checked like at
 * creation. One that is not being changed is left alone, so an article
 * can keep a tax class or a group that has been deactivated since.
 *
 * A new price or tax class applies to sales made afterwards; receipts
 * already issued keep what they used. No price history is kept here.
 *
 * The article is looked up within `businessUnitId`. An inactive article
 * is rejected; reactivate it first. An empty `fields` object returns
 * the current state.
 */
export async function updateArticle(
  db: Database,
  deps: ArticleDeps,
  businessUnitId: BusinessUnitId,
  id: ArticleId,
  fields: Partial<UpdatableArticleFields>,
): Promise<Result<Article, UpdateArticleError>> {
  try {
    type Outcome = Result<Article, UpdateArticleError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
      if (!isOk(unit)) return err(unit.error);

      const article = await findArticleById(tx, businessUnitId, id);
      if (article === null) {
        return err({ kind: 'ArticleNotFound', id });
      }
      if (!article.isActive) {
        return err({ kind: 'CannotUpdateInactiveArticle', id });
      }

      const referenceError = await checkArticleReferences(tx, deps.taxClasses, unit.value, {
        ...(fields.articleGroupId === undefined ? {} : { articleGroupId: fields.articleGroupId }),
        ...(fields.taxClassId === undefined ? {} : { taxClassId: fields.taxClassId }),
        ...(fields.price === undefined ? {} : { price: fields.price }),
      });
      if (referenceError !== null) return err(referenceError);

      await updateArticleFields(tx, id, fields);

      const refreshed = await findArticleById(tx, businessUnitId, id);
      if (refreshed === null) {
        throw new Error(`updateArticle: article ${id} disappeared mid-transaction`);
      }
      return ok(refreshed);
    });
  } catch (e: unknown) {
    if (isArticleNameUniqueViolation(e) && fields.name !== undefined) {
      return err({ kind: 'ArticleNameAlreadyExists', name: fields.name });
    }
    throw e;
  }
}
