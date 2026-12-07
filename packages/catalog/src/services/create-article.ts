import {
  type ArticleGroupId,
  type BusinessUnitId,
  type LegalEntityId,
  type Money,
  type Result,
  type TaxClassId,
  err,
  getCurrentTenantContext,
  isNegative,
  isOk,
  ok,
} from '@bi/core';
import { type Database, type TenantTx, withTenantTx } from '@bi/db';
import type { TaxClassLookup } from '@bi/financial-api';
import type { BusinessUnitLookup } from '@bi/org-api';
import type { Article } from '../domain/article.js';
import { findArticleGroupById } from '../infrastructure/repositories/article-group-repository.js';
import {
  insertArticle,
  isArticleNameUniqueViolation,
} from '../infrastructure/repositories/article-repository.js';
import {
  type BusinessUnitGateError,
  requireActiveBusinessUnit,
} from './require-active-business-unit.js';

/** What the article services need from outside this module (ADR 0018). */
export type ArticleDeps = {
  businessUnits: BusinessUnitLookup;
  taxClasses: TaxClassLookup;
};

/**
 * `name` must already be trimmed. `price` is for one piece and includes
 * tax. There is no `legalEntityId`: it is the business unit's.
 * `sortOrder` defaults to 0, `metadata` to `{}`.
 */
export type CreateArticleInput = {
  businessUnitId: BusinessUnitId;
  articleGroupId: ArticleGroupId;
  name: string;
  price: Money;
  taxClassId: TaxClassId;
  sortOrder?: number;
  metadata?: Record<string, unknown>;
};

/**
 * What can be wrong with an article's group, tax class or price. Shared
 * by create and update.
 *
 * `ArticleGroupNotFound` also covers a group of another business unit,
 * and `TaxClassNotFound` a tax class of another legal entity.
 */
export type ArticleReferenceError =
  | { kind: 'ArticleGroupNotFound'; articleGroupId: ArticleGroupId }
  | { kind: 'ArticleGroupInactive'; articleGroupId: ArticleGroupId }
  | { kind: 'TaxClassNotFound'; taxClassId: TaxClassId }
  | { kind: 'TaxClassInactive'; taxClassId: TaxClassId }
  | { kind: 'NegativePrice'; price: Money };

export type CreateArticleError =
  | BusinessUnitGateError
  | ArticleReferenceError
  | { kind: 'ArticleNameAlreadyExists'; name: string };

/**
 * The checks on what an article points at, each run only for the value
 * given, so that update can pass just the fields being changed:
 *
 *   - the group exists in this business unit and is active;
 *   - the tax class exists in this unit's legal entity and is active;
 *   - the price is not negative.
 *
 * Returns the error to report, or `null`.
 */
export async function checkArticleReferences(
  tx: TenantTx,
  taxClasses: TaxClassLookup,
  unit: { id: BusinessUnitId; legalEntityId: LegalEntityId },
  values: { articleGroupId?: ArticleGroupId; taxClassId?: TaxClassId; price?: Money },
): Promise<ArticleReferenceError | null> {
  if (values.price !== undefined && isNegative(values.price)) {
    return { kind: 'NegativePrice', price: values.price };
  }

  if (values.articleGroupId !== undefined) {
    const group = await findArticleGroupById(tx, unit.id, values.articleGroupId);
    if (group === null) {
      return { kind: 'ArticleGroupNotFound', articleGroupId: values.articleGroupId };
    }
    if (!group.isActive) {
      return { kind: 'ArticleGroupInactive', articleGroupId: values.articleGroupId };
    }
  }

  if (values.taxClassId !== undefined) {
    const taxClass = await taxClasses.findTaxClass(tx, values.taxClassId);
    if (taxClass === null || taxClass.legalEntityId !== unit.legalEntityId) {
      return { kind: 'TaxClassNotFound', taxClassId: values.taxClassId };
    }
    if (!taxClass.isActive) {
      return { kind: 'TaxClassInactive', taxClassId: values.taxClassId };
    }
  }

  return null;
}

/**
 * Create an article in a business unit. See docs/modules/catalog.md,
 * "What is checked when an article is created or edited".
 *
 * The article's legal entity is taken from the business unit, and the
 * tax class must belong to that same legal entity: a venue sells under
 * its own company's tax rates. The database holds the same rule with
 * composite foreign keys.
 */
export async function createArticle(
  db: Database,
  deps: ArticleDeps,
  input: CreateArticleInput,
): Promise<Result<Article, CreateArticleError>> {
  try {
    type Outcome = Result<Article, CreateArticleError>;
    return await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();

      const unit = await requireActiveBusinessUnit(tx, deps.businessUnits, input.businessUnitId);
      if (!isOk(unit)) return err(unit.error);

      const referenceError = await checkArticleReferences(tx, deps.taxClasses, unit.value, {
        articleGroupId: input.articleGroupId,
        taxClassId: input.taxClassId,
        price: input.price,
      });
      if (referenceError !== null) return err(referenceError);

      const article = await insertArticle(tx, {
        tenantId: ctx.tenantId,
        businessUnitId: unit.value.id,
        legalEntityId: unit.value.legalEntityId,
        articleGroupId: input.articleGroupId,
        name: input.name,
        price: input.price,
        taxClassId: input.taxClassId,
        sortOrder: input.sortOrder ?? 0,
        metadata: input.metadata ?? {},
      });
      return ok(article);
    });
  } catch (e: unknown) {
    if (isArticleNameUniqueViolation(e)) {
      return err({ kind: 'ArticleNameAlreadyExists', name: input.name });
    }
    throw e;
  }
}
