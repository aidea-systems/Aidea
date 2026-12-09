import { isOk, ok } from '@bi/core';
import type { ReceiptIssuing } from '@bi/till-api';
import { fiscalizeReceipt } from '../services/fiscalize-receipt.js';
import { issueSaleInTx } from '../services/issue-receipt.js';
import type { TillDeps } from '../services/till-deps.js';

/**
 * The till's implementation of `ReceiptIssuing` from `@bi/till-api`:
 * how a module that depends on the till has a receipt issued for a sale
 * it has kept until it was paid (ADR 0023, decision 6).
 *
 * It is the till's own sale step, run in the caller's transaction, and
 * the till's own fiscalization, run after the caller's commit. Built by
 * the composition root from the same dependencies the till's routes
 * use, so that a tab's receipt and a sale over the counter go through
 * one clock, one ledger and one fiscalization port.
 */
export function createReceiptIssuing(deps: Omit<TillDeps, 'accounts'>): ReceiptIssuing {
  return {
    async issueSaleInTx(tx, input) {
      const { offSaleArticles, ...sale } = input;
      const issued = await issueSaleInTx(tx, deps, sale, { offSaleArticles });
      if (!isOk(issued)) return issued;
      return ok({ receiptId: issued.value.details.receipt.id, repeated: issued.value.repeated });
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
