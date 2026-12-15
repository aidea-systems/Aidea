/**
 * Public API of the till module.
 *
 * This package contains only types and interfaces - no implementation.
 * Other modules import from here. The implementation in @bi/till is
 * wired in at the composition root (apps/api).
 *
 * Entries are added when another module needs them.
 */

export type {
  BusinessUnitGateError,
  CancelDocumentInTxInput,
  CancelReceiptError,
  StaffNotPermittedError,
  CancelledDocumentRef,
  IssueDocumentError,
  IssueDocumentInTxInput,
  IssueDocumentLineInput,
  IssueReceiptError,
  IssueReceiptLineInput,
  IssueSaleInTxInput,
  IssuedDocumentRef,
  IssuedSaleRef,
  NoOpenShiftError,
  OperatorError,
  PaymentMethod,
  ReceiptIssuing,
  RegisterError,
  TillRegisterNotUsableReason,
} from './receipt-issuing.js';
