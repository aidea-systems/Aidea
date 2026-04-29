/**
 * Contact person on a Party. Stored inside the `parties.contacts` jsonb
 * array. Not used for accounting logic; essential for any workflow
 * reaching out to the party (invoice reminders, document requests, etc.).
 *
 * `email` and `phone` are nullable independently — some contacts are
 * email-only, some phone-only. `role` is free-form text (e.g.,
 * "Accounts Payable", "CEO") because formal role taxonomies don't survive
 * cross-customer reuse.
 */
export type Contact = {
  readonly name: string;
  readonly email: string | null;
  readonly phone: string | null;
  readonly role: string | null;
};
