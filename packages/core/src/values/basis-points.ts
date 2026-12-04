import { type Result, err, ok } from './result.js';

/**
 * A rate as a whole number of basis points: one basis point is 0.01%,
 * so 2500 is 25% and 150 is 1.5%. The only representation of a tax rate
 * on the platform (ADR 0020). Never a float, never a percent.
 *
 * Construct with `parseBasisPoints`. Once a value carries the brand,
 * downstream code trusts it.
 */
export type BasisPoints = number & { readonly __brand: 'BasisPoints' };

/**
 * The highest rate accepted: 100%. Paired with the DB CHECKs on rate
 * columns (`tax_classes_vat_rate_bp_check`,
 * `tax_classes_consumption_tax_rate_bp_check`); changing it means a
 * migration that recreates them (ADR 0012).
 */
export const BASIS_POINTS_MAX = 10_000;

export type InvalidBasisPointsError = {
  kind: 'InvalidBasisPoints';
  input: number;
};

/**
 * Strict parser: a whole number from 0 to `BASIS_POINTS_MAX`. No
 * rounding and no conversion from percent.
 *
 * It cannot tell a percent from basis points: `25` is a valid rate
 * (0.25%). What keeps the unit visible is naming at the call site
 * (`vatRateBp`), which is why every field that holds one ends in `Bp`.
 */
export function parseBasisPoints(input: number): Result<BasisPoints, InvalidBasisPointsError> {
  if (!Number.isInteger(input) || input < 0 || input > BASIS_POINTS_MAX) {
    return err({ kind: 'InvalidBasisPoints', input });
  }
  return ok(input as BasisPoints);
}
