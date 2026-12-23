/**
 * Implementation of the till module: ringing up articles for a business
 * unit and issuing receipts. See docs/modules/till.md and ADR 0022.
 *
 * Other modules must not import from here. apps/api imports this package
 * at the composition root to register the module, run its migrations
 * and serve its routes.
 */

export { TILL_MODULE_KEY, tillModule } from './module.js';
export { tillMigrations } from './infrastructure/db/module-migrations.js';
export { tillSettings } from './infrastructure/db/tables/till-settings.js';
export { tillRegisters } from './infrastructure/db/tables/till-registers.js';
export { tillRegisterYears } from './infrastructure/db/tables/till-register-years.js';
export { receipts } from './infrastructure/db/tables/receipts.js';
export { tillShifts } from './infrastructure/db/tables/till-shifts.js';
export { tillCashMovements } from './infrastructure/db/tables/till-cash-movements.js';
export { receiptLines } from './infrastructure/db/tables/receipt-lines.js';
export { receiptTaxes } from './infrastructure/db/tables/receipt-taxes.js';

// Domain types.
export {
  TILL_ACCOUNT_ROLES,
  type TillAccountRole,
  type TillAccounts,
  type TillCashAccounts,
  type TillSettings,
} from './domain/till-settings.js';
export {
  CASH_MOVEMENT_DRAWER_SIGN,
  CASH_MOVEMENT_KINDS,
  CASH_MOVEMENT_TEXT_MAX_LENGTH,
  type CashMovement,
  type CashMovementKind,
  parseCashMovementKind,
} from './domain/cash-movement.js';
export {
  NUMBER_YEAR_MAX,
  NUMBER_YEAR_MIN,
  RECEIPT_FIRST_NUMBER_MAX,
  type RegisterYear,
  type TillRegister,
} from './domain/till-register.js';
export {
  CANCELLATION_REASON_MAX_LENGTH,
  FISCAL_MODES,
  FISCAL_STATUSES,
  type FiscalError,
  type FiscalMode,
  type FiscalStatus,
  NOT_FISCALIZED_NOTICE,
  PAYMENT_METHODS,
  type PaymentMethod,
  RECEIPT_KINDS,
  RECEIPT_LINE_QUANTITY_MAX,
  type Receipt,
  type ReceiptIssuer,
  type ReceiptKind,
  type ReceiptLine,
  type ReceiptReference,
  type ReceiptTax,
  type ReceiptWithDetails,
  formatReceiptNumber,
  isPassThroughLine,
  parsePaymentMethod,
} from './domain/receipt.js';
export {
  type PricedLine,
  type ReceiptAmounts,
  computeReceiptAmounts,
} from './domain/receipt-amounts.js';
export {
  TILL_SHIFT_CASH_MAX,
  TILL_SHIFT_NOTE_MAX_LENGTH,
  TILL_SHIFT_STATUSES,
  type TillShift,
  type TillShiftActor,
  type TillShiftClosing,
  type TillShiftStatus,
  type TillShiftTotals,
  type TillShiftWithTotals,
} from './domain/till-shift.js';

// The fiscalization port and its one implementation so far.
export type {
  FiscalizationOutcome,
  FiscalizationPort,
  FiscalizationRequest,
} from './domain/fiscalization.js';
export {
  SIMULATED_ALLOWED_VAT_RATES_BP,
  SIMULATED_MAX_CONSUMPTION_TAX_RATE_BP,
  SIMULATED_MAX_RECEIPT_AGE_DAYS,
  createSimulatedFiscalization,
} from './infrastructure/adapters/simulated-fiscalization.js';

// Reads.
export { findTillSettings } from './infrastructure/repositories/till-settings-repository.js';
export { findTillRegisterById } from './infrastructure/repositories/till-register-repository.js';
export {
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  type ReceiptCursor,
  type ReceiptListFilters,
  type ReceiptPage,
  findReceiptById,
  listReceipts,
} from './infrastructure/repositories/receipt-repository.js';
export {
  type TillRegisterDetails,
  describeTillRegisters,
} from './services/describe-till-registers.js';
export { readReceiptIssuer } from './services/read-receipt-issuer.js';
export {
  DEFAULT_SHIFT_LIST_LIMIT,
  MAX_SHIFT_LIST_LIMIT,
  type TillShiftCursor,
  type TillShiftListFilters,
  type TillShiftPage,
  computeTillShiftTotals,
  findOpenTillShift,
  findTillShiftById,
  listTillShifts,
} from './infrastructure/repositories/till-shift-repository.js';
export type { ArticleSales } from './domain/article-sales.js';
export {
  ARTICLE_SALES_MAX_DAYS,
  type ArticleSalesRange,
  readArticleSales,
} from './infrastructure/repositories/article-sales-repository.js';
export type {
  TradingDay,
  TradingDayOfCurrency,
  TradingFigures,
  TradingHour,
} from './domain/trading-day.js';
export { readTradingDay } from './services/read-trading-day.js';
export type {
  SalesOfDay,
  SalesOfHour,
  SalesOverTime,
} from './domain/sales-over-time.js';
export {
  SALES_OVER_TIME_MAX_DAYS,
  readSalesOverTime,
} from './services/read-sales-over-time.js';
export {
  CASH_DIFFERENCE_DAYS,
  type FindingRegister,
  type TillFindings,
  readTillFindings,
} from './services/read-till-findings.js';

// Services.
export type { TillDeps } from './services/till-deps.js';
export type { BusinessUnitGateError } from './services/require-active-business-unit.js';
export {
  type SetTillSettingsError,
  type SetTillSettingsInput,
  TILL_ACCOUNT_TYPES,
  type TillAccountError,
  setTillSettings,
} from './services/set-till-settings.js';
export {
  type AttachTillRegisterError,
  type AttachTillRegisterInput,
  attachTillRegister,
} from './services/attach-till-register.js';
export {
  type TillRegisterLifecycleError,
  deactivateTillRegister,
  reactivateTillRegister,
} from './services/change-till-register-lifecycle.js';
export {
  type SetRegisterFirstNumberError,
  type SetRegisterFirstNumberInput,
  setRegisterFirstNumber,
} from './services/set-register-first-number.js';
export type {
  IssuedReceipt,
  NoOpenShiftError,
  OperatorError,
  RegisterError,
  TillRegisterNotUsableReason,
} from './services/issuing-steps.js';
export {
  type OpenTillShiftError,
  type OpenTillShiftInput,
  openTillShift,
} from './services/open-till-shift.js';
export {
  type CloseTillShiftError,
  type CloseTillShiftInput,
  closeTillShift,
} from './services/close-till-shift.js';
export {
  DEFAULT_CASH_MOVEMENT_LIST_LIMIT,
  MAX_CASH_MOVEMENT_LIST_LIMIT,
  type CashMovementCursor,
  type CashMovementListFilters,
  type CashMovementPage,
  findCashMovementById,
  listCashMovements,
} from './infrastructure/repositories/cash-movement-repository.js';
export {
  type RecordCashMovementError,
  type RecordCashMovementInput,
  type RecordedCashMovement,
  recordCashMovement,
} from './services/record-cash-movement.js';
export {
  type ReverseCashMovementError,
  type ReverseCashMovementInput,
  reverseCashMovement,
} from './services/reverse-cash-movement.js';
export {
  type IssueReceiptError,
  type IssueReceiptInput,
  type IssueReceiptLineInput,
  issueReceipt,
} from './services/issue-receipt.js';
export {
  type CancelReceiptError,
  type CancelReceiptInput,
  cancelReceipt,
} from './services/cancel-receipt.js';
export { type FiscalizeReceiptError, fiscalizeReceipt } from './services/fiscalize-receipt.js';

// For modules that depend on the till: the implementation of `ReceiptIssuing`
// from `@bi/till-api`.
export { createReceiptIssuing } from './api/receipt-issuing.js';
// Why a receipt for another module's document is refused, defined in
// `@bi/till-api` and re-exported for `apps/api`, which answers it.
export type { IssueDocumentError, ReceiptBuyer, StaffNotPermittedError } from '@bi/till-api';
export { RECEIPT_BUYER_ADDRESS_MAX_LENGTH, RECEIPT_BUYER_NAME_MAX_LENGTH } from '@bi/till-api';
export { BUSINESS_CASH_LIMIT } from './domain/business-cash-limit.js';
