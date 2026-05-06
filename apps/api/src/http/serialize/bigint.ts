/**
 * Convert a `bigint` to a JSON-safe `number`, throwing if the value
 * exceeds `Number.MAX_SAFE_INTEGER` (or falls below
 * `Number.MIN_SAFE_INTEGER`). Used by HTTP serializers to surface
 * domain `bigint` fields as JSON numbers without silent precision loss.
 *
 * `fieldName` is interpolated into the thrown error so the call site
 * names the offending field; surfacing this as a 500 with a specific
 * message is preferable to silently truncating a balance.
 *
 * BankAccount.openingBalance is the first consumer in 1.4. Phase 2
 * Transaction amounts will reuse this helper.
 */
export function bigintToSafeNumber(value: bigint, fieldName: string): number {
  const MAX = BigInt(Number.MAX_SAFE_INTEGER);
  const MIN = BigInt(Number.MIN_SAFE_INTEGER);
  if (value > MAX || value < MIN) {
    throw new Error(
      `bigintToSafeNumber: ${fieldName}=${value.toString()} is outside the JS safe-integer range`,
    );
  }
  return Number(value);
}
