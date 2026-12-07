import {
  type ArticleGroupId,
  type BusinessUnitId,
  type LifecycleHistoryEntry,
  type Result,
  buildMetadataWithLifecycleEntry,
  err,
  isOk,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { ArticleGroup } from '../domain/article-group.js';
import {
  findArticleGroupById,
  writeArticleGroupLifecycle,
} from '../infrastructure/repositories/article-group-repository.js';
import type { ArticleGroupDeps } from './create-article-group.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

export type DeactivateArticleGroupError =
  | BusinessUnitGateError
  | { kind: 'ArticleGroupNotFound'; id: ArticleGroupId };

/**
 * Deactivate an article group per ADR 0013.
 *
 * Idempotent: when the article group is already inactive, nothing about its
 * state changes and the original `deactivated_at` is kept. A `reason`,
 * when given, is appended to `metadata.lifecycle_history` either way;
 * without one, a repeated call issues no UPDATE at all.
 *
 * The article group is looked up within `businessUnitId`, and the business
 * unit must be active, like for every catalog write.
 *
 * Its articles are not deactivated and stay in it. No new article can
 * be created in it or moved into it while it is inactive.
 */
export async function deactivateArticleGroup(
  db: Database,
  deps: ArticleGroupDeps,
  businessUnitId: BusinessUnitId,
  id: ArticleGroupId,
  reason?: string,
): Promise<Result<ArticleGroup, DeactivateArticleGroupError>> {
  type Outcome = Result<ArticleGroup, DeactivateArticleGroupError>;
  return withTenantTx(db, async (tx): Promise<Outcome> => {
    const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, businessUnitId);
    if (!isOk(unit)) return err(unit.error);

    const current = await findArticleGroupById(tx, businessUnitId, id);
    if (current === null) {
      return err({ kind: 'ArticleGroupNotFound', id });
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
    await writeArticleGroupLifecycle(tx, id, stateChange ? false : null, metadata);

    const refreshed = await findArticleGroupById(tx, businessUnitId, id);
    if (refreshed === null) {
      throw new Error(`deactivateArticleGroup: article group ${id} disappeared mid-transaction`);
    }
    return ok(refreshed);
  });
}
