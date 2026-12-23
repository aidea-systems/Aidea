/**
 * What is wrong with an OIB as typed, in a sentence, or `null` when it can
 * be one. Spaces, hyphens and a leading "HR" are let through, as the server
 * lets them through.
 *
 * The server checks the OIB again and is the one that decides: this only
 * saves the person at the desk a refused payment over a mistyped digit.
 * The check digit is ISO 7064, MOD 11,10, the rule of every OIB.
 */
export function oibProblem(typed: string): string | null {
  const digits = typed.replace(/[\s-]/g, '').replace(/^hr/i, '')
  if (!/^\d{11}$/.test(digits)) return 'An OIB is eleven digits.'
  let remainder = 10
  for (const digit of digits.slice(0, 10)) {
    remainder = (remainder + Number(digit)) % 10
    if (remainder === 0) remainder = 10
    remainder = (remainder * 2) % 11
  }
  const check = (11 - remainder) % 10
  return check === Number(digits[10]) ? null : 'The check digit does not fit: one of the digits is mistyped.'
}

/** The most a company's name and address may be, as the server takes them. */
export const BUYER_NAME_MAX = 200
export const BUYER_ADDRESS_MAX = 300
