import { type BasisPoints, type Money, splitTaxInclusive } from '@bi/core';
import { sumOf } from './money-sum.js';

/** One night of a hotel in figures (docs/modules/accommodation.md, "The hotel's day"). */
export type NightFigures = {
  /** Rooms with a stay that night. */
  readonly roomsSold: number;
  /** Rooms there were to sell that night. */
  readonly available: number;
  /** The night's prices added up, without VAT; `null` when it cannot be said. */
  readonly roomRevenue: Money | null;
};

/**
 * A night's figures from the prices of the stays that hold a room that
 * night (each a room night at its reservation's fixed price, VAT
 * included) and the room's tax rates. Pure.
 *
 * The prices are added up and the total is split once with the room's
 * rates (`splitTaxInclusive`), as a bill splits its lines, so the
 * revenue is without VAT and consumption tax. `roomRevenue` is `null`
 * when the room's rates are not known (no bill settings) or the prices
 * are in more than one currency; the counts stand either way. A night
 * with no stays has a revenue of zero in no currency, so also `null`.
 */
export function nightFigures(input: {
  readonly prices: readonly Money[];
  readonly available: number;
  readonly roomRates: {
    readonly vatRateBp: BasisPoints;
    readonly consumptionTaxRateBp: BasisPoints;
  } | null;
}): NightFigures {
  const { prices, available, roomRates } = input;
  const first = prices[0];
  const oneCurrency =
    first !== undefined && prices.every((price) => price.currency === first.currency);
  return {
    roomsSold: prices.length,
    available,
    roomRevenue:
      roomRates === null || first === undefined || !oneCurrency
        ? null
        : splitTaxInclusive(sumOf(first.currency, prices), roomRates).net,
  };
}
