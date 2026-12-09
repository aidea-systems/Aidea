import { type BasisPoints, isOk, money, parseBasisPoints, unsafeArticleId } from '@bi/core';
import { describe, expect, it } from 'vitest';
import { type ArticleSalesRow, buildArticleSales } from './article-sales.js';

const bp = (value: number): BasisPoints => {
  const parsed = parseBasisPoints(value);
  if (!isOk(parsed)) throw new Error('fixture');
  return parsed.value;
};
const ESPRESSO = unsafeArticleId('00000000-0000-0000-0000-00000000a001');
const SANDWICH = unsafeArticleId('00000000-0000-0000-0000-00000000a002');
const eur = (cents: bigint) => money(cents, 'EUR');

const row = (
  articleId: typeof ESPRESSO,
  quantity: number,
  gross: bigint,
  rates: [number, number] = [2500, 300],
  currency: ArticleSalesRow['currency'] = 'EUR',
): ArticleSalesRow => ({
  articleId,
  currency,
  vatRateBp: bp(rates[0]),
  consumptionTaxRateBp: bp(rates[1]),
  quantity,
  gross,
});

describe('buildArticleSales', () => {
  it('takes the tax out of an article’s total once, by its rates', () => {
    // 100 espressos at 1.80: 180.00 with VAT 25 % and consumption tax 3 %.
    // VAT 18000 × 2500 / 12800 = 3515.6 → 3516; consumption tax 421.9 → 422.
    const [espresso] = buildArticleSales([row(ESPRESSO, 100, 18000n)]);
    expect(espresso).toEqual({
      articleId: ESPRESSO,
      currency: 'EUR',
      quantity: 100,
      sales: eur(18000n - 3516n - 422n),
    });
  });

  it('adds up an article sold under two pairs of rates, each split by its own', () => {
    // The rate of an article changed in the period.
    const [espresso] = buildArticleSales([
      row(ESPRESSO, 10, 1800n, [2500, 300]),
      row(ESPRESSO, 10, 1800n, [1300, 0]),
    ]);
    // 1800 − 352 − 42 = 1406, and 1800 − 207 = 1593.
    expect(espresso?.quantity).toBe(20);
    expect(espresso?.sales).toEqual(eur(1406n + 1593n));
  });

  it('counts cancellations as they come, down to nothing', () => {
    const sales = buildArticleSales([row(ESPRESSO, 0, 0n), row(SANDWICH, -1, -450n, [1300, 0])]);
    expect(sales.find((s) => s.articleId === ESPRESSO)).toMatchObject({
      quantity: 0,
      sales: eur(0n),
    });
    // 450 × 1300 / 11300 = 51.8 → 52, away from zero on the negative side too.
    expect(sales.find((s) => s.articleId === SANDWICH)).toMatchObject({
      quantity: -1,
      sales: eur(-398n),
    });
  });

  it('lists the most sold first and keeps currencies apart', () => {
    const sales = buildArticleSales([
      row(SANDWICH, 3, 1350n, [1300, 0]),
      row(ESPRESSO, 7, 1260n),
      row(ESPRESSO, 2, 400n, [2500, 300], 'USD'),
    ]);
    expect(sales.map((s) => [s.articleId, s.currency, s.quantity])).toEqual([
      [ESPRESSO, 'EUR', 7],
      [SANDWICH, 'EUR', 3],
      [ESPRESSO, 'USD', 2],
    ]);
  });

  it('has nothing for nothing', () => {
    expect(buildArticleSales([])).toEqual([]);
  });
});
