import {
  type ArticleId,
  type BusinessUnitId,
  type LifecycleHistoryEntry,
  type Result,
  buildMetadataWithLifecycleEntry,
  err,
  isOk,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { Article } from '../domain/article.js';
import {
  findArticleById,
  writeArticleLifecycle,
} from '../infrastructure/repositories/article-repository.js';
import type { ArticleGroupDeps } from './create-article-group.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

export type ReactivateArticleError =
  | BusinessUnitGateError
  | { kind: 'ArticleNotFound'; id: ArticleId };

/**
 * Reactivate an article per ADR 0013.
 *
 * Idempotent: when the article is already active, nothing about its
 * state changes and the original `deactivated_at` is kept. A `reason`,
 * when given, is appended to `metadata.lifecycle_history` either way;
 * without one, a repeated call issues no UPDATE at all.
 *
 * The article is looked up within `businessUnitId`, and the business
 * unit must be active, like for every catalog write.
 *
 * The name cannot collide on the way back: the unique index counts
 * deactivated articles. The group and the tax class are not
 * re-checked; an article may come back in a group or under a tax class
 * that has itself been deactivated since.
 */
export async function reactivateArticle(
  db: Database,
  deps: ArticleGroupDeps,
  businessUnitId: BusinessUnitId,
  id: ArticleId,
  reason?: string,
): Promise<Result<Article, ReactivateArticleError>> {
  type Outcome = Result<Article, ReactivateArticleError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(unit)) return err(unit.error);

    const current = await findArticleById(tx, businessUnitId, id);
    if (current === null) {
      return err({ kind: 'ArticleNotFound', id });
    }

    const reasonValue: string | null = reason ?? null;
    const stateChange = current.isActive === false;
    if (!stateChange && reasonValue === null) {
      return ok(current);
    }

    const historyEntry: LifecycleHistoryEntry = {
      event: 'reactivate',
      reason: reasonValue,
      occurredAt: new Date().toISOString(),
    };
    const metadata = buildMetadataWithLifecycleEntry(current.metadata, historyEntry);
    await writeArticleLifecycle(tx, id, stateChange ? true : null, metadata);

    const refreshed = await findArticleById(tx, businessUnitId, id);
    if (refreshed === null) {
      throw new Error(`reactivateArticle: article ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
