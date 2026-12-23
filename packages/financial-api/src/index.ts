/**
 * Public API of the financial module.
 *
 * This package contains only types and interfaces - no implementation.
 * Other modules import from here. The implementation in @bi/financial is
 * wired in at the composition root (apps/api).
 *
 * This separation is load-bearing: it prevents accidental imports into
 * financial internals and keeps the module boundary machine-enforced.
 *
 * Entries are added when another module needs them.
 */

export type { LegalEntityLookup, LegalEntitySummary } from './legal-entity-lookup.js';
export type { AccountLookup, AccountSummary } from './account-lookup.js';
export type {
  CashRegisterLookup,
  CashRegisterSummary,
  PremisesAddressSummary,
} from './cash-register-lookup.js';
export type { TaxClassLookup, TaxClassSummary } from './tax-class-lookup.js';
export type {
  LedgerPosting,
  PeriodNotOpenError,
  PostTransactionSource,
  PostableSourceKind,
  PostedTransactionRef,
  PostTransactionError,
  PostTransactionInput,
  PostTransactionLegInput,
  ReverseTransactionError,
  ReverseTransactionInput,
} from './ledger-posting.js';
