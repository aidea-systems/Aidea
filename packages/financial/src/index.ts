/**
 * Implementation of the financial module.
 *
 * LOB modules should import from @bi/financial-api, not from here.
 * apps/api imports from here at the composition root to wire up the
 * module registry.
 *
 * Exports will be added incrementally.
 */

export {
  type Database,
  type DbClientOptions,
  getUserModeDb,
  getServiceModeDb,
} from './infrastructure/db/client.js';
export {
  type TenantTx,
  withTenantTx,
  withExplicitTenant,
} from './infrastructure/db/with-tenant-tx.js';
export { userTenantAccess } from './infrastructure/db/tables/user-tenant-access.js';
export { tenants } from './infrastructure/db/tables/tenants.js';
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
export type { LifecycleHistoryEntry } from './domain/lifecycle-history.js';
export { buildMetadataWithLifecycleEntry } from './domain/lifecycle-history.js';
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
} from './domain/transaction.js';
export type { TransactionLeg } from './domain/transaction-leg.js';
export { parseLegDirection, rowToTransactionLeg } from './domain/transaction-leg.js';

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
export { type ClosePeriodError, closePeriod } from './services/close-period.js';
export { type LockPeriodError, lockPeriod } from './services/lock-period.js';
export {
  type UpdatePeriodNotesError,
  updatePeriodNotes,
} from './services/update-period-notes.js';

export {
  type IngestManualSourceRecordInput,
  type IngestManualSourceRecordError,
  ingestManualSourceRecord,
} from './services/ingest-manual-source-record.js';
export {
  type UpdateSourceRecordNotesError,
  updateSourceRecordNotes,
} from './services/update-source-record-notes.js';
