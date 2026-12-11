import { isOk, ok } from '@bi/core';
import type { ReceiptIssuing } from '@bi/till-api';
import { formatReceiptNumber } from '../domain/receipt.js';
import { cancelDocumentInTx } from '../services/cancel-receipt.js';
import { fiscalizeReceipt } from '../services/fiscalize-receipt.js';
import { issueDocumentInTx } from '../services/issue-document-receipt.js';
import { issueSaleInTx } from '../services/issue-receipt.js';
import type { TillDeps } from '../services/till-deps.js';

/**
 * The till's implementation of `ReceiptIssuing` from `@bi/till-api`:
 * how a module that depends on the till has a receipt issued, for a
 * sale it has kept until it was paid (a tab; ADR 0023, decision 6) or
 * for a document of its own (a guest's bill; ADR 0022, "Receipts for
 * another module's document"), and how it has such a receipt
 * cancelled.
 *
 * It is the till's own sale step, run in the caller's transaction, and
 * the till's own fiscalization, run after the caller's commit. Built by
 * the composition root from the same dependencies the till's routes
 * use, so that a tab's receipt and a sale over the counter go through
 * one clock, one ledger and one fiscalization port.
 */
export function createReceiptIssuing(deps: TillDeps): ReceiptIssuing {
  return {
    async issueSaleInTx(tx, input) {
      const { offSaleArticles, ...sale } = input;
      const issued = await issueSaleInTx(tx, deps, sale, { offSaleArticles });
      if (!isOk(issued)) return issued;
      return ok({ receiptId: issued.value.details.receipt.id, repeated: issued.value.repeated });
    },

    async issueDocumentInTx(tx, input) {
      const issued = await issueDocumentInTx(tx, deps, input);
      if (!isOk(issued)) return issued;
      const { receipt } = issued.value.details;
      return ok({
        receiptId: receipt.id,
        repeated: issued.value.repeated,
        number: formatReceiptNumber(receipt),
        issuedAt: receipt.issuedAt,
        total: receipt.total,
        paymentMethod: receipt.paymentMethod,
      });
    },

    async cancelDocumentInTx(tx, input) {
      const cancelled = await cancelDocumentInTx(tx, deps, input);
      if (!isOk(cancelled)) return cancelled;
      const { receipt } = cancelled.value.details;
      return ok({
        receiptId: receipt.id,
        repeated: cancelled.value.repeated,
        number: formatReceiptNumber(receipt),
        issuedAt: receipt.issuedAt,
        total: receipt.total,
      });
    },

    async fiscalizeAfterCommit(db, businessUnitId, receiptId) {
      try {
        const fiscalized = await fiscalizeReceipt(db, deps, businessUnitId, receiptId);
        if (!isOk(fiscalized)) {
          throw new Error(`till: receipt ${receiptId} not found after its commit`);
        }
        return { fault: null };
      } catch (e: unknown) {
        return { fault: { error: e } };
      }
    },
  };
}
