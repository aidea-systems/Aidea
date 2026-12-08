/**
 * Implementation of the financial module.
 *
 * LOB modules should import from @bi/financial-api, not from here.
 * apps/api imports from here at the composition root to wire up the
 * module registry.
 *
 * Database clients, the tenant-transaction helpers and the control-plane
 * tables are not exported from here; import them from @bi/db (ADR 0018).
 *
 * Exports will be added incrementally.
 */

export { financialModule } from './module.js';
export { legalEntityLookup } from './api/legal-entity-lookup.js';
export { accountLookup } from './api/account-lookup.js';
export { cashRegisterLookup } from './api/cash-register-lookup.js';
export { ledgerPosting } from './api/ledger-posting.js';
export { taxClassLookup } from './api/tax-class-lookup.js';
export { financialMigrations } from './infrastructure/db/module-migrations.js';
export {
  legalEntities,
  type LegalEntityVatId,
  type LegalEntityFiscalYearStart,
} from './infrastructure/db/tables/legal-entities.js';
export {
  parties,
  type PartyType,
  type PartyRelationships,
} from './infrastructure/db/tables/parties.js';
export {
  partyTaxIds,
  type PartyTaxIdKind,
  type PartyTaxIdPartyType,
} from './infrastructure/db/tables/party-tax-ids.js';
export {
  accounts,
  type AccountType,
  type NormalBalance,
} from './infrastructure/db/tables/accounts.js';
export { bankAccounts } from './infrastructure/db/tables/bank-accounts.js';
export {
  periods,
  PERIOD_KINDS,
  PERIOD_STATUSES,
  type PeriodKind,
  type PeriodStatus,
} from './infrastructure/db/tables/periods.js';
export {
  sourceRecords,
  SOURCE_SYSTEMS,
  type SourceSystem,
} from './infrastructure/db/tables/source-records.js';
export {
  transactions,
  SOURCE_KINDS,
  TRANSACTION_STATUSES,
  type SourceKind,
  type TransactionStatus,
} from './infrastructure/db/tables/transactions.js';
export {
  transactionLegs,
  LEG_DIRECTIONS,
  type LegDirection,
} from './infrastructure/db/tables/transaction-legs.js';
export { taxClasses } from './infrastructure/db/tables/tax-classes.js';
export { businessPremises } from './infrastructure/db/tables/business-premises.js';
export { cashRegisters } from './infrastructure/db/tables/cash-registers.js';

// Domain types.
export type { LegalEntity } from './domain/legal-entity.js';
export type { Party, UpdatablePartyFields } from './domain/party.js';
export type { Address, AddressKind } from './domain/address.js';
export type { Contact } from './domain/contact.js';
export type { BankAccountInfo } from './domain/bank-account-info.js';
export type { PartyTaxId } from './domain/party-tax-id.js';
export type { Account, UpdatableAccountFields } from './domain/account.js';
export { parseAccountType, parseNormalBalance, normalBalanceFor } from './domain/account.js';
export type { BankAccount, UpdatableBankAccountFields } from './domain/bank-account.js';
export type {
  Period,
  PeriodStatusHistoryEntry,
  UpdatablePeriodNotesField,
} from './domain/period.js';
export {
  parsePeriodKind,
  parsePeriodStatus,
  comparePeriodKindSpecificity,
  buildMetadataWithStatusHistory,
} from './domain/period.js';
export type { SourceRecord, ProcessingErrorEntry } from './domain/source-record.js';
export { parseSourceSystem, rowToSourceRecord } from './domain/source-record.js';
export type { Transaction } from './domain/transaction.js';
export {
  parseTransactionStatus,
  parseSourceKind,
  rowToTransaction,
  formatTransactionNumber,
} from './domain/transaction.js';
export type { TransactionLeg } from './domain/transaction-leg.js';
export { parseLegDirection, rowToTransactionLeg } from './domain/transaction-leg.js';
export type {
  RateHistoryEntry,
  TaxClass,
  UpdatableTaxClassFields,
} from './domain/tax-class.js';
export { TAX_CLASS_NAME_MAX_LENGTH } from './domain/tax-class.js';
export type {
  BusinessPremises,
  PremisesAddress,
  UpdatableBusinessPremisesFields,
} from './domain/business-premises.js';
export {
  ADDRESS_CITY_MAX_LENGTH,
  ADDRESS_POSTAL_CODE_MAX_LENGTH,
  ADDRESS_STREET_MAX_LENGTH,
  BUSINESS_PREMISES_NAME_MAX_LENGTH,
} from './domain/business-premises.js';
export type { CashRegister, UpdatableCashRegisterFields } from './domain/cash-register.js';
export { CASH_REGISTER_NAME_MAX_LENGTH } from './domain/cash-register.js';

// Repositories.
export {
  type LegalEntityInsertData,
  insertLegalEntityWithGeneratedBasePartyId,
  findLegalEntityById,
  findLegalEntityByOib,
  listActiveLegalEntities,
} from './infrastructure/repositories/legal-entity-repository.js';
export {
  type PartyInsertData,
  type NonSelfPartyInsertData,
  type PartyTaxIdInsertData,
  type UpdatablePartyRowFields,
  type PartyListFilters,
  type PartyCursor,
  type PartyPage,
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  SEARCH_MIN_LENGTH,
  insertParty,
  insertNonSelfParty,
  insertPartyTaxId,
  findPartyById,
  findPartyByOib,
  findPartyTaxIdById,
  deletePartyTaxId,
  updatePartyFields,
  replacePartyMetadata,
  deactivatePartyRow,
  reactivatePartyRow,
  isPartyTaxIdOibUniqueViolation,
  listParties,
} from './infrastructure/repositories/party-repository.js';

export {
  type AccountInsertData,
  type AccountListFilters,
  type AccountCursor,
  type AccountPage,
  type UpdatableAccountRowFields,
  insertAccount,
  findAccountById,
  findAccountsByIdsIncludingInactive,
  findAccountByCode,
  listAccounts,
  isAccountCodeUniqueViolation,
  getAccountDescendants,
  getAccountAncestors,
  getAccountRootPath,
  getAccountSubtree,
  updateAccountFields,
  replaceAccountMetadata,
  deactivateAccountRow,
  reactivateAccountRow,
} from './infrastructure/repositories/account-repository.js';

export {
  type BankAccountInsertData,
  type BankAccountListFilters,
  type BankAccountCursor,
  type BankAccountPage,
  type UpdatableBankAccountRowFields,
  insertBankAccount,
  findBankAccountById,
  findBankAccountByIban,
  listBankAccounts,
  updateBankAccountFields,
  replaceBankAccountMetadata,
  deactivateBankAccountRow,
  reactivateBankAccountRow,
  isBankAccountIbanUniqueViolation,
  isBankAccountPartyInLegalEntityFkViolation,
  isBankAccountLinkedAccountInLegalEntityFkViolation,
} from './infrastructure/repositories/bank-account-repository.js';

export {
  type PeriodInsertData,
  type PeriodListFilters,
  type PeriodCursor,
  type PeriodPage,
  insertPeriod,
  findPeriodById,
  findGoverningPeriod,
  lockPeriodsCoveringDate,
  findContainedFinerOpenPeriods,
  listPeriods,
  updatePeriodStatusToClosed,
  updatePeriodStatusToLocked,
  updatePeriodNotesField,
  replacePeriodMetadata,
  isPeriodOverlapViolation,
  dateToIsoDateString,
} from './infrastructure/repositories/period-repository.js';

export {
  type SourceRecordInsertData,
  type SourceRecordListFilters,
  type SourceRecordCursor,
  type SourceRecordPage,
  insertSourceRecord,
  findSourceRecordById,
  findSourceRecordByExternalId,
  listSourceRecords,
  updateSourceRecordNotesField,
  replaceSourceRecordMetadata,
  isSourceRecordExternalIdUniqueViolation,
  isSourceRecordSourceSystemCheckViolation,
  isSourceRecordRecordTypeFormatCheckViolation,
} from './infrastructure/repositories/source-record-repository.js';

export {
  type TransactionListFilters,
  type TransactionCursor,
  type TransactionPage,
  findTransactionById,
  findTransactionByNumber,
  findTransactionLegsByTransactionId,
  listTransactions,
} from './infrastructure/repositories/transaction-repository.js';

export {
  type TransactionLegCursor,
  type TransactionLegPage,
  listTransactionLegsByAccount,
  listTransactionLegsByParty,
  listTransactionLegsByTags,
} from './infrastructure/repositories/transaction-leg-repository.js';

export {
  type TaxClassInsertData,
  type TaxClassListFilters,
  type TaxClassCursor,
  type TaxClassPage,
  findTaxClassById,
  listTaxClasses,
} from './infrastructure/repositories/tax-class-repository.js';

export {
  type BusinessPremisesInsertData,
  type BusinessPremisesListFilters,
  type BusinessPremisesCursor,
  type BusinessPremisesPage,
  findBusinessPremisesById,
  listBusinessPremises,
} from './infrastructure/repositories/business-premises-repository.js';

export {
  type CashRegisterInsertData,
  type CashRegisterListFilters,
  type CashRegisterCursor,
  type CashRegisterPage,
  findCashRegisterById,
  listCashRegisters,
} from './infrastructure/repositories/cash-register-repository.js';

export {
  LEDGER_SUMMARY_GRANULARITIES,
  type LedgerSummaryGranularity,
  type RevenueAndExpensesQuery,
  type RevenueAndExpensesRow,
  summarizeRevenueAndExpenses,
} from './infrastructure/repositories/ledger-summary-repository.js';

// Services.
export {
  type CreateLegalEntityInput,
  type CreateLegalEntityError,
  createLegalEntity,
} from './services/create-legal-entity.js';
export {
  type CreateAccountInput,
  type CreateAccountError,
  createAccount,
} from './services/create-account.js';
export { type UpdateAccountError, updateAccount } from './services/update-account.js';
export {
  type DeactivateAccountError,
  deactivateAccount,
} from './services/deactivate-account.js';
export {
  type ReactivateAccountError,
  reactivateAccount,
} from './services/reactivate-account.js';
export {
  type KontniPlanEntry,
  type ImportKontniPlanInput,
  type ImportKontniPlanResult,
  type ImportKontniPlanError,
  importKontniPlan,
} from './services/import-kontni-plan.js';
export {
  type CreatePartyInput,
  type CreatePartyError,
  createParty,
} from './services/create-party.js';
export { type UpdatePartyError, updateParty } from './services/update-party.js';
export {
  type DeactivatePartyError,
  deactivateParty,
} from './services/deactivate-party.js';
export {
  type ReactivatePartyError,
  reactivateParty,
} from './services/reactivate-party.js';
export {
  type AddPartyTaxIdInput,
  type AddPartyTaxIdError,
  addPartyTaxId,
} from './services/add-party-tax-id.js';
export {
  type RemovePartyTaxIdError,
  removePartyTaxId,
} from './services/remove-party-tax-id.js';

export {
  type CreateBankAccountInput,
  type CreateBankAccountError,
  createBankAccount,
} from './services/create-bank-account.js';
export {
  type UpdateBankAccountError,
  updateBankAccount,
} from './services/update-bank-account.js';
export {
  type DeactivateBankAccountError,
  deactivateBankAccount,
} from './services/deactivate-bank-account.js';
export {
  type ReactivateBankAccountError,
  reactivateBankAccount,
} from './services/reactivate-bank-account.js';

export {
  type CreatePeriodInput,
  type CreatePeriodError,
  createPeriod,
} from './services/create-period.js';
export {
  type ClosePeriodDeps,
  type ClosePeriodError,
  PERIOD_CLOSE_MARGIN_DAYS,
  closePeriod,
} from './services/close-period.js';
export { type LockPeriodError, lockPeriod } from './services/lock-period.js';
export {
  type UpdatePeriodNotesError,
  updatePeriodNotes,
} from './services/update-period-notes.js';

export {
  type CreateTaxClassInput,
  type CreateTaxClassError,
  createTaxClass,
} from './services/create-tax-class.js';
export { type UpdateTaxClassError, updateTaxClass } from './services/update-tax-class.js';
export {
  type DeactivateTaxClassError,
  deactivateTaxClass,
} from './services/deactivate-tax-class.js';
export {
  type ReactivateTaxClassError,
  reactivateTaxClass,
} from './services/reactivate-tax-class.js';

export {
  type CreateBusinessPremisesInput,
  type CreateBusinessPremisesError,
  createBusinessPremises,
} from './services/create-business-premises.js';
export {
  type UpdateBusinessPremisesError,
  updateBusinessPremises,
} from './services/update-business-premises.js';
export {
  type DeactivateBusinessPremisesError,
  deactivateBusinessPremises,
} from './services/deactivate-business-premises.js';
export {
  type ReactivateBusinessPremisesError,
  reactivateBusinessPremises,
} from './services/reactivate-business-premises.js';

export {
  type CreateCashRegisterInput,
  type CreateCashRegisterError,
  createCashRegister,
} from './services/create-cash-register.js';
export {
  type UpdateCashRegisterError,
  updateCashRegister,
} from './services/update-cash-register.js';
export {
  type DeactivateCashRegisterError,
  deactivateCashRegister,
} from './services/deactivate-cash-register.js';
export {
  type ReactivateCashRegisterError,
  reactivateCashRegister,
} from './services/reactivate-cash-register.js';

// Ledger writes. These two take the caller's open TenantTx, not a
// Database: see the JSDoc on postTransaction.
export { type PostedTransaction, postTransaction } from './services/post-transaction.js';
export { reverseTransaction } from './services/reverse-transaction.js';
// Their input and error types are defined in @bi/financial-api, where
// other modules read them. Re-exported for the composition root, which
// imports this package and not the -api one.
export type {
  PeriodNotOpenError,
  PostTransactionSource,
  PostableSourceKind,
  PostTransactionError,
  PostTransactionInput,
  PostTransactionLegInput,
  ReverseTransactionError,
  ReverseTransactionInput,
} from '@bi/financial-api';

export {
  type IngestManualSourceRecordInput,
  type IngestManualSourceRecordError,
  ingestManualSourceRecord,
} from './services/ingest-manual-source-record.js';
export {
  type UpdateSourceRecordNotesError,
  updateSourceRecordNotes,
} from './services/update-source-record-notes.js';
