import { type BusinessUnitId, isOk, parseBasisPoints, parseCurrency } from '@bi/core';
import type { TenantTx } from '@bi/db';
import { and, eq, gte, isNotNull, lte, sql } from 'drizzle-orm';
import {
  type ArticleSales,
  type ArticleSalesRow,
  buildArticleSales,
} from '../../domain/article-sales.js';
import { receiptLines } from '../db/tables/receipt-lines.js';
import { receipts } from '../db/tables/receipts.js';

/** The longest range a caller may ask for, in days. */
export const ARTICLE_SALES_MAX_DAYS = 366;

/** Business dates at UTC midnight, both ends included. */
export type ArticleSalesRange = { from: Date; to: Date };

/**
 * What each article of a business unit sold over a range of business
 * days: pieces, and sales without tax (docs/modules/till.md, "Sales by
 * article"). Cancellations count with their negative lines on their own
 * business day. Read-only; runs on the caller's transaction.
 *
 * Sums cross the driver as text and become `bigint`.
 */
export async function readArticleSales(
  tx: TenantTx,
  businessUnitId: BusinessUnitId,
  range: ArticleSalesRange,
): Promise<ArticleSales[]> {
  const rows = await tx
    .select({
      articleId: receiptLines.articleId,
      currency: receipts.currency,
      vatRateBp: receiptLines.vatRateBp,
      consumptionTaxRateBp: receiptLines.consumptionTaxRateBp,
      quantity: sql<number>`sum(${receiptLines.quantity})::int`,
      gross: sql<string>`sum(${receiptLines.lineTotal})::text`,
    })
    .from(receiptLines)
    .innerJoin(receipts, eq(receipts.id, receiptLines.receiptId))
    .where(
      and(
        eq(receipts.businessUnitId, businessUnitId),
        gte(receipts.businessDate, range.from),
        lte(receipts.businessDate, range.to),
        // A line of a receipt for another module's document belongs to no article.
        isNotNull(receiptLines.articleId),
      ),
    )
    .groupBy(
      receiptLines.articleId,
      receipts.currency,
      receiptLines.vatRateBp,
      receiptLines.consumptionTaxRateBp,
    );

  return buildArticleSales(
    rows.map((row): ArticleSalesRow => {
      const currency = parseCurrency(row.currency);
      const vat = parseBasisPoints(row.vatRateBp);
      const consumptionTax = parseBasisPoints(row.consumptionTaxRateBp);
      if (!isOk(currency) || !isOk(vat) || !isOk(consumptionTax)) {
        // The receipts' own CHECK constraints say these are what they claim.
        throw new Error(
          `readArticleSales: a receipt line of article ${row.articleId} is malformed`,
        );
      }
      if (row.articleId === null) {
        throw new Error('readArticleSales: a line without an article passed the filter');
      }
      return {
        articleId: row.articleId,
        currency: currency.value,
        vatRateBp: vat.value,
        consumptionTaxRateBp: consumptionTax.value,
        quantity: row.quantity,
        gross: BigInt(row.gross),
      };
    }),
  );
}
