/**
 * Discriminator for the kind of address. `registered` is legally
 * significant (the registered address of the party); `billing` and
 * `shipping` are operational. Mirrors `docs/domain-model.md` Party
 * section.
 */
export type AddressKind = 'billing' | 'shipping' | 'registered';

/**
 * One address record on a Party. Stored inside the `parties.addresses`
 * jsonb array; the array carries multiple kinds because real parties
 * have distinct billing / shipping / registered addresses.
 *
 * `country` is documented as ISO 3166-1 alpha-2 in the domain model.
 * Not branded yet — a CountryCode brand lands when a second motivator
 * appears (BankAccount onboarding, currency-region matching, etc.).
 */
export type Address = {
  readonly kind: AddressKind;
  readonly street: string;
  readonly city: string;
  readonly postalCode: string;
  readonly country: string;
};
