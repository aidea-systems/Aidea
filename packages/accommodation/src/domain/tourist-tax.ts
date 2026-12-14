import { type Money, add, isOk, money, multiply } from '@bi/core';
import { type StayGuest, type TaxExemption, ageOn } from './stay-guest.js';

/**
 * Tourist tax per person (docs/modules/accommodation.md, "Tourist tax
 * per person"; ADR 0027, decision 4). Pure.
 *
 * The Act (Zakon o turističkoj pristojbi): children up to 12 pay
 * nothing (čl. 5 st. 1 t. 1), nor do the persons with a basis of
 * exemption; persons "od navršenih 12 do 18 godina" pay half (čl. 6).
 */

/** From this age a person pays half; below it, nothing. */
export const HALF_TAX_FROM_AGE = 12;
/** From this age a person pays the whole amount. */
export const FULL_TAX_FROM_AGE = 18;

/** Why a person pays nothing: a basis chosen at the reception, or their age. */
export type ExemptionBasis = TaxExemption | 'child-under-12';

/** What the tax needs to know of a guest. */
export type TaxPerson = Pick<StayGuest, 'dateOfBirth' | 'taxExemption'>;

/**
 * Half of an amount, a half of the smallest unit rounded up: half of
 * 1.33 is 0.67. Our own rule (ADR 0027, "Not verified"): the Act says
 * "umanjenu za 50 %" and not how. It lives here because it is this
 * module's rounding; `@bi/core` has no division, on purpose. Never
 * negative amounts.
 */
export function halfOf(amount: Money): Money {
  if (amount.amount < 0n) throw new Error('halfOf: a negative amount');
  return money((amount.amount + 1n) / 2n, amount.currency);
}

/** What one person pays for one night, and why not when they do not. */
export type PersonTax =
  | { readonly pays: 'full' }
  | { readonly pays: 'half' }
  | { readonly pays: 'nothing'; readonly basis: ExemptionBasis };

/**
 * What a guest pays. **Age is counted on the stay's arrival date**
 * (ours; the Act names no day), so a stay is charged one way from its
 * first night to its last. A basis chosen at the reception comes before
 * age: it is what the invoice must show.
 */
export function taxOfGuest(guest: TaxPerson, arrival: Date): PersonTax {
  if (guest.taxExemption !== null) return { pays: 'nothing', basis: guest.taxExemption };
  const age = ageOn(guest.dateOfBirth, arrival);
  if (age < HALF_TAX_FROM_AGE) return { pays: 'nothing', basis: 'child-under-12' };
  return age < FULL_TAX_FROM_AGE ? { pays: 'half' } : { pays: 'full' };
}

/** The tourist tax of a stay for one night, with what it is made of. */
export type TouristTaxOfNight = {
  /** The night's whole tax. */
  readonly amount: Money;
  /** Who pays: how many people at which amount. Nobody at an amount, no entry. Full before half. */
  readonly parts: readonly {
    readonly unitAmount: Money;
    readonly persons: number;
    readonly reduced: boolean;
  }[];
  /** Who pays nothing, by basis, in the order the bases first appear among the guests. */
  readonly exempt: readonly { readonly basis: ExemptionBasis; readonly persons: number }[];
};

/**
 * A stay's tourist tax for one night.
 *
 *   - Each guest entered pays by `taxOfGuest`.
 *   - **People not entered are charged as before guests existed**: the
 *     whole amount for each booked adult not accounted for by an
 *     entered guest of 12 or more. Booked children not entered pay
 *     nothing and are named in no exemption, because nobody knows who
 *     they are yet.
 *
 * So a bill is never lower because the reception has not typed the
 * guests in, and comes out right once it has.
 */
export function touristTaxOfNight(input: {
  perPerson: Money;
  arrival: Date;
  adults: number;
  guests: readonly TaxPerson[];
}): TouristTaxOfNight {
  const { perPerson, arrival, adults, guests } = input;
  let full = 0;
  let half = 0;
  let accountedAdults = 0;
  const exempt = new Map<ExemptionBasis, number>();
  for (const guest of guests) {
    if (ageOn(guest.dateOfBirth, arrival) >= HALF_TAX_FROM_AGE) accountedAdults += 1;
    const tax = taxOfGuest(guest, arrival);
    if (tax.pays === 'full') full += 1;
    else if (tax.pays === 'half') half += 1;
    else exempt.set(tax.basis, (exempt.get(tax.basis) ?? 0) + 1);
  }
  full += Math.max(0, adults - accountedAdults);

  const reducedAmount = halfOf(perPerson);
  const parts = [
    { unitAmount: perPerson, persons: full, reduced: false },
    { unitAmount: reducedAmount, persons: half, reduced: true },
  ].filter((part) => part.persons > 0);
  const total = add(multiply(perPerson, BigInt(full)), multiply(reducedAmount, BigInt(half)));
  if (!isOk(total)) throw new Error('touristTaxOfNight: one amount in two currencies');
  return {
    amount: total.value,
    parts,
    exempt: [...exempt.entries()].map(([basis, persons]) => ({ basis, persons })),
  };
}
