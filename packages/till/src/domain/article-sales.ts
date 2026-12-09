import {
  type ArticleId,
  type BasisPoints,
  type Currency,
  type Money,
  add,
  isOk,
  money,
  splitTaxInclusive,
} from '@bi/core';

/**
 * Sales by article over a range of business days. See
 * docs/modules/till.md, "Sales by article".
 */

/** What one article sold in the range, in one currency. */
export type ArticleSales = {
  readonly articleId: ArticleId;
  readonly currency: Currency;
  /** Pieces; a cancellation's are negative. */
  readonly quantity: number;
  /** Without VAT and consumption tax. */
  readonly sales: Money;
};

/** The lines of one article at one pair of tax rates, added up, as the repository reads them. */
export type ArticleSalesRow = {
  readonly articleId: ArticleId;
  readonly currency: Currency;
  readonly vatRateBp: BasisPoints;
  readonly consumptionTaxRateBp: BasisPoints;
  readonly quantity: number;
  /** Sum of the lines' totals, tax included. */
  readonly gross: bigint;
};

/**
 * Takes the tax out of each article's total per pair of rates, once
 * (ADR 0020), and adds the pairs up per article and currency. Ordered
 * by pieces sold, most first, then by id so the order is the same every
 * time.
 */
export function buildArticleSales(rows: readonly ArticleSalesRow[]): ArticleSales[] {
  const byKey = new Map<string, ArticleSales>();
  for (const row of rows) {
    const net = splitTaxInclusive(money(row.gross, row.currency), row).net;
    const key = `${row.articleId} ${row.currency}`;
    const sofar = byKey.get(key);
    if (sofar === undefined) {
      byKey.set(key, {
        articleId: row.articleId,
        currency: row.currency,
        quantity: row.quantity,
        sales: net,
      });
      continue;
    }
    byKey.set(key, {
      ...sofar,
      quantity: sofar.quantity + row.quantity,
      sales: plus(sofar.sales, net),
    });
  }
  return [...byKey.values()].sort(
    (a, b) => b.quantity - a.quantity || a.articleId.localeCompare(b.articleId),
  );
}

function plus(a: Money, b: Money): Money {
  const sum = add(a, b);
  // Both belong to one key, which holds the currency.
  if (!isOk(sum)) throw new Error('buildArticleSales: amounts of two currencies were added');
  return sum.value;
}
