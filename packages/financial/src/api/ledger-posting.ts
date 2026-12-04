import { type Result, map } from '@bi/core';
import type { LedgerPosting, PostedTransactionRef } from '@bi/financial-api';
import { type PostedTransaction, postTransaction } from '../services/post-transaction.js';
import { reverseTransaction } from '../services/reverse-transaction.js';

/**
 * The financial module's implementation of `LedgerPosting` from
 * `@bi/financial-api`. The composition root hands this to modules that
 * post to the ledger; they never import it themselves.
 *
 * A thin adapter over `postTransaction` and `reverseTransaction`: the
 * same rules, with the result narrowed to the reference another module
 * is meant to keep.
 */
export const ledgerPosting: LedgerPosting = {
  async postTransaction(tx, input) {
    return toRef(await postTransaction(tx, input));
  },
  async reverseTransaction(tx, input) {
    return toRef(await reverseTransaction(tx, input));
  },
};

function toRef<E>(result: Result<PostedTransaction, E>): Result<PostedTransactionRef, E> {
  return map(result, ({ transaction }) => ({
    id: transaction.id,
    legalEntityId: transaction.legalEntityId,
    year: transaction.yearOfEffectiveDate,
    transactionNumber: transaction.transactionNumber,
    effectiveDate: transaction.effectiveDate,
    currency: transaction.currency,
  }));
}
