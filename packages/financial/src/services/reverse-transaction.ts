import { type Result, err, getCurrentTenantContext, ok } from '@bi/core';
import type { TenantTx } from '@bi/db';
import type { ReverseTransactionError, ReverseTransactionInput } from '@bi/financial-api';
import { assertCalendarDate, formatTransactionNumber } from '../domain/transaction.js';
import {
  findTransactionLegsByTransactionId,
  insertTransactionWithLegs,
  lockTransactionById,
  markTransactionReversed,
} from '../infrastructure/repositories/transaction-repository.js';
import { checkPostingPeriod } from './check-posting-period.js';
import type { PostedTransaction } from './post-transaction.js';

/**
 * Reverse a posted Transaction: post its mirror image and mark the
 * original as reversed. The only way to correct the ledger; see
 * docs/domain-model.md, Transaction, "Reversal".
 *
 * Like `postTransaction`, this runs on the caller's open tenant
 * transaction, returns `err` only when nothing was written, and throws
 * for anything unexpected.
 *
 * What the reversal looks like:
 *   - The original's legs with each direction flipped. Accounts,
 *     parties, bank accounts, amounts and tags are copied, so every
 *     total by account or by tag nets to zero.
 *   - Dated on the original's effective date unless the caller gives
 *     another. The Period rule applies to that date.
 *   - `source_kind = 'reversal'`, pointing back at the original; the
 *     reason, if any, in `metadata.reversal_reason`.
 *
 * Rules:
 *   - A Transaction is reversed at most once. The original's row is
 *     locked first, so of two concurrent reversals the second sees the
 *     first one's result and gets `TransactionAlreadyReversed`.
 *   - A reversal cannot be reversed. Doing so would leave the original
 *     pointing at a cancelled cancellation. To undo a reversal made by
 *     mistake, post the original's content again.
 *   - Accounts are deliberately not re-checked. A correction has to
 *     stay possible after an account was deactivated or made
 *     non-postable.
 *   - A Transaction caused by a module's document is reversed only by
 *     that module (`onBehalfOfModule`), as part of cancelling its own
 *     document. Anyone else gets `TransactionOwnedByModule`: a reversal
 *     from outside would take a sale out of the books while its
 *     receipt still stands.
 *
 * Returns the reversal, not the original.
 */
export async function reverseTransaction(
  tx: TenantTx,
  input: ReverseTransactionInput,
): Promise<Result<PostedTransaction, ReverseTransactionError>> {
  if (input.effectiveDate !== undefined) {
    assertCalendarDate(input.effectiveDate, 'reverseTransaction');
  }
  const ctx = getCurrentTenantContext();

  const original = await lockTransactionById(tx, input.transactionId);
  if (original === null) {
    return err({ kind: 'TransactionNotFound', transactionId: input.transactionId });
  }
  if (original.sourceKind === 'reversal') {
    return err({ kind: 'CannotReverseAReversal', transactionId: original.id });
  }
  if (original.sourceKind === 'module_document') {
    if (original.sourceModule === null) {
      // transactions_module_document_source_check says it is set.
      throw new Error(`reverseTransaction: module document ${original.id} names no module`);
    }
    if (input.onBehalfOfModule !== original.sourceModule) {
      return err({
        kind: 'TransactionOwnedByModule',
        transactionId: original.id,
        sourceModule: original.sourceModule,
      });
    }
  } else if (input.onBehalfOfModule !== undefined) {
    // A module only ever reverses what it posted for its own document.
    throw new Error(
      `reverseTransaction: module "${input.onBehalfOfModule}" asked to reverse ${original.id}, which is not a module's document`,
    );
  }
  if (original.reversedByTransactionId !== null) {
    return err({
      kind: 'TransactionAlreadyReversed',
      transactionId: original.id,
      reversedByTransactionId: original.reversedByTransactionId,
    });
  }

  const effectiveDate = input.effectiveDate ?? original.effectiveDate;
  const periodError = await checkPostingPeriod(tx, original.legalEntityId, effectiveDate);
  if (periodError !== null) {
    return err(periodError);
  }

  const originalLegs = await findTransactionLegsByTransactionId(tx, original.id);
  const originalNumber = formatTransactionNumber(
    original.yearOfEffectiveDate,
    original.transactionNumber,
  );

  const reversal = await insertTransactionWithLegs(tx, {
    tenantId: ctx.tenantId,
    legalEntityId: original.legalEntityId,
    effectiveDate,
    currency: original.currency,
    description: `Reversal of ${originalNumber}`,
    sourceKind: 'reversal',
    // A reversal is found through reverses_transaction_id. It does not
    // repeat the module and document of the original: a document causes
    // at most one Transaction, and the reversal is not that one.
    sourceModule: null,
    sourceId: null,
    reversesTransactionId: original.id,
    metadata: input.reason === undefined ? {} : { reversal_reason: input.reason },
    createdBy: ctx.userId,
    legs: originalLegs.map((leg) => ({
      accountId: leg.accountId,
      direction: leg.direction === 'debit' ? 'credit' : 'debit',
      amount: leg.amount,
      partyId: leg.partyId,
      bankAccountId: leg.bankAccountId,
      cashRegisterId: leg.cashRegisterId,
      tags: leg.tags,
      description: leg.description,
    })),
  });

  await markTransactionReversed(tx, original.id, reversal.transaction.id);
  return ok(reversal);
}
