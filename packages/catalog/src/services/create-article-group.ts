import { type BusinessUnitId, type Result, err, getCurrentTenantContext, isOk, ok } from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { BusinessUnitLookup } from '@bi/org-api';
import type { ArticleGroup } from '../domain/article-group.js';
import {
  insertArticleGroup,
  isArticleGroupNameUniqueViolation,
} from '../infrastructure/repositories/article-group-repository.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

/** What the article-group services need from outside this module (ADR 0018). */
export type ArticleGroupDeps = { businessUnits: BusinessUnitLookup };

/** `name` must already be trimmed. `sortOrder` defaults to 0, `metadata` to `{}`. */
export type CreateArticleGroupInput = {
  businessUnitId: BusinessUnitId;
  name: string;
  sortOrder?: number;
  metadata?: Record<string, unknown>;
};

export type CreateArticleGroupError =
  | BusinessUnitGateError
  | { kind: 'ArticleGroupNameAlreadyExists'; name: string };

/**
 * Create an article group in a business unit. The unit must exist in
 * the caller's tenant and be active; the name must be free in that unit
 * (ignoring letter case, counting deactivated groups).
 */
export async function createArticleGroup(
  db: Database,
  deps: ArticleGroupDeps,
  input: CreateArticleGroupInput,
): Promise<Result<ArticleGroup, CreateArticleGroupError>> {
  try {
    type Outcome = Result<ArticleGroup, CreateArticleGroupError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();

      const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, input.businessUnitId);
      if (!isOk(unit)) return err(unit.error);

      const group = await insertArticleGroup(tx, {
        tenantId: ctx.tenantId,
        businessUnitId: unit.value.id,
        name: input.name,
        sortOrder: input.sortOrder ?? 0,
        metadata: input.metadata ?? {},
      });
      return ok(group);
    });
  } catch (e: unknown) {
    if (isArticleGroupNameUniqueViolation(e)) {
      return err({ kind: 'ArticleGroupNameAlreadyExists', name: input.name });
    }
    throw e;
  }
}
