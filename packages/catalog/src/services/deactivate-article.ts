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

export type DeactivateArticleError =
  | BusinessUnitGateError
  | { kind: 'ArticleNotFound'; id: ArticleId };

/**
 * Deactivate an article per ADR 0013.
 *
 * Idempotent: when the article is already inactive, nothing about its
 * state changes and the original `deactivated_at` is kept. A `reason`,
 * when given, is appended to `metadata.lifecycle_history` either way;
 * without one, a repeated call issues no UPDATE at all.
 *
 * The article is looked up within `businessUnitId`, and the business
 * unit must be active, like for every catalog write.
 *
 * A deactivated article no longer appears in the default listing, so
 * the till stops offering it. Receipts that sold it are unaffected.
 */
export async function deactivateArticle(
  db: Database,
  deps: ArticleGroupDeps,
  businessUnitId: BusinessUnitId,
  id: ArticleId,
  reason?: string,
): Promise<Result<Article, DeactivateArticleError>> {
  type Outcome = Result<Article, DeactivateArticleError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(unit)) return err(unit.error);

    const current = await findArticleById(tx, businessUnitId, id);
    if (current === null) {
      return err({ kind: 'ArticleNotFound', id });
    }

    const reasonValue: string | null = reason ?? null;
    const stateChange = current.isActive === true;
    if (!stateChange && reasonValue === null) {
      return ok(current);
    }

    const historyEntry: LifecycleHistoryEntry = {
      event: 'deactivate',
      reason: reasonValue,
      occurredAt: new Date().toISOString(),
    };
    const metadata = buildMetadataWithLifecycleEntry(current.metadata, historyEntry);
    await writeArticleLifecycle(tx, id, stateChange ? false : null, metadata);

    const refreshed = await findArticleById(tx, businessUnitId, id);
    if (refreshed === null) {
      throw new Error(`deactivateArticle: article ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
