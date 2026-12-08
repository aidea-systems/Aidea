import {
  type Result,
  err,
  getCurrentTenantContext,
  isModuleKey,
  isOk,
  isValidUuid,
  ok,
} from '@bi/core';
import type { TenantTx } from '@bi/db';
import type { PostTransactionError, PostTransactionInput } from '@bi/financial-api';
import { checkPostingLegs } from '../domain/posting-legs.js';
import type { TransactionLeg } from '../domain/transaction-leg.js';
import { type Transaction, assertCalendarDate } from '../domain/transaction.js';
import { findAccountsByIdsIncludingInactive } from '../infrastructure/repositories/account-repository.js';
import { findBankAccountById } from '../infrastructure/repositories/bank-account-repository.js';
import { findCashRegisterById } from '../infrastructure/repositories/cash-register-repository.js';
import { findLegalEntityById } from '../infrastructure/repositories/legal-entity-repository.js';
import { findPartyById } from '../infrastructure/repositories/party-repository.js';
import {
  findTransactionByModuleDocument,
  insertTransactionWithLegs,
} from '../infrastructure/repositories/transaction-repository.js';
import { checkPostingPeriod } from './check-posting-period.js';

/** A Transaction together with its legs, in line-number order. */
export type PostedTransaction = {
  readonly transaction: Transaction;
  readonly legs: readonly TransactionLeg[];
};

/**
 * Post a Transaction to the ledger. The only way one is written; see
 * docs/domain-model.md, Transaction, "Posting" for the rules.
 *
 * Runs on the caller's open tenant transaction and opens none of its
 * own, so a module can store its own record and post it atomically
 * (ADR 0017). Unlike the other services in this package it therefore
 * takes a `TenantTx`, not a `Database`.
 *
 * The contract callers rely on:
 *   - `err` means nothing was written. Every rule below is checked
 *     before the first insert, so the caller's transaction is intact
 *     and may continue or commit.
 *   - Anything that goes wrong after the checks throws, which aborts
 *     the caller's transaction. That includes a foreign-key failure
 *     from a row deleted between check and insert: Postgres has already
 *     aborted the transaction by then, so there is nothing to recover.
 *
 * Order of work: leg rules that need no database, the legal entity,
 * whether the module's document was posted before, the accounts,
 * parties, bank accounts and cash registers, the Period rule (which
 * locks the covering Periods), then the number lock and the inserts.
 * The number lock comes last so that a refused posting never waits for
 * it.
 *
 * A `module_document` posting names the module and the document. A
 * malformed module key or document id is the calling module's bug and
 * throws. A document that already has its Transaction is refused with
 * `SourceDocumentAlreadyPosted`; two postings of one document that race
 * past that check meet the unique index, and the second one throws.
 *
 * Not done here: no event is published (there is no outbox yet) and tag
 * keys are not checked. A module that posts for a business unit is
 * responsible for the `org.unit_id` tag on every leg (ADR 0018).
 */
export async function postTransaction(
  tx: TenantTx,
  input: PostTransactionInput,
): Promise<Result<PostedTransaction, PostTransactionError>> {
  assertCalendarDate(input.effectiveDate, 'postTransaction');
  const source = sourceOf(input);
  const ctx = getCurrentTenantContext();

  const legsCheck = checkPostingLegs(input.legs);
  if (!isOk(legsCheck)) {
    return err(legsCheck.error);
  }
  const currency = legsCheck.value;

  // An inactive legal entity is reported as not found, like everywhere
  // else, so the answer does not reveal that it exists.
  const legalEntity = await findLegalEntityById(tx, input.legalEntityId);
  if (legalEntity === null || !legalEntity.isActive) {
    return err({ kind: 'LegalEntityNotFound', legalEntityId: input.legalEntityId });
  }

  if (source.sourceModule !== null && source.sourceId !== null) {
    const existing = await findTransactionByModuleDocument(
      tx,
      source.sourceModule,
      source.sourceId,
    );
    if (existing !== null) {
      return err({
        kind: 'SourceDocumentAlreadyPosted',
        sourceModule: source.sourceModule,
        sourceId: source.sourceId,
        transactionId: existing.id,
      });
    }
  }

  const accountIds = [...new Set(input.legs.map((leg) => leg.accountId))];
  const accounts = await findAccountsByIdsIncludingInactive(tx, accountIds);
  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  for (const [index, leg] of input.legs.entries()) {
    const lineNumber = index + 1;
    const account = accountsById.get(leg.accountId);
    if (account === undefined || account.legalEntityId !== input.legalEntityId) {
      return err({ kind: 'AccountNotFound', lineNumber, accountId: leg.accountId });
    }
    if (!account.isActive) {
      return err({ kind: 'AccountInactive', lineNumber, accountId: leg.accountId });
    }
    if (!account.isPostable) {
      return err({ kind: 'AccountNotPostable', lineNumber, accountId: leg.accountId });
    }
    if (account.currency !== null && account.currency !== currency) {
      return err({
        kind: 'AccountCurrencyMismatch',
        lineNumber,
        accountId: leg.accountId,
        accountCurrency: account.currency,
        transactionCurrency: currency,
      });
    }
  }

  // Parties, bank accounts and cash registers only have to exist in
  // this legal entity. They may be inactive: money still moves with a
  // customer we no longer trade with, and a shortage found in a closed
  // till is still booked against it.
  for (const [index, leg] of input.legs.entries()) {
    const lineNumber = index + 1;
    if (leg.partyId !== undefined) {
      const party = await findPartyById(tx, leg.partyId);
      if (party === null || party.legalEntityId !== input.legalEntityId) {
        return err({ kind: 'PartyNotFound', lineNumber, partyId: leg.partyId });
      }
    }
    if (leg.bankAccountId !== undefined) {
      const bankAccount = await findBankAccountById(tx, leg.bankAccountId);
      if (bankAccount === null || bankAccount.legalEntityId !== input.legalEntityId) {
        return err({ kind: 'BankAccountNotFound', lineNumber, bankAccountId: leg.bankAccountId });
      }
    }
    if (leg.cashRegisterId !== undefined) {
      const cashRegister = await findCashRegisterById(tx, leg.cashRegisterId);
      if (cashRegister === null || cashRegister.legalEntityId !== input.legalEntityId) {
        return err({
          kind: 'CashRegisterNotFound',
          lineNumber,
          cashRegisterId: leg.cashRegisterId,
        });
      }
    }
  }

  const periodError = await checkPostingPeriod(tx, input.legalEntityId, input.effectiveDate);
  if (periodError !== null) {
    return err(periodError);
  }

  const posted = await insertTransactionWithLegs(tx, {
    tenantId: ctx.tenantId,
    legalEntityId: input.legalEntityId,
    effectiveDate: input.effectiveDate,
    currency,
    description: input.description ?? null,
    sourceKind: input.sourceKind,
    sourceModule: source.sourceModule,
    sourceId: source.sourceId,
    reversesTransactionId: null,
    metadata: input.metadata ?? {},
    createdBy: ctx.userId,
    legs: input.legs.map((leg) => ({
      accountId: leg.accountId,
      direction: leg.direction,
      amount: leg.amount.amount,
      partyId: leg.partyId ?? null,
      bankAccountId: leg.bankAccountId ?? null,
      cashRegisterId: leg.cashRegisterId ?? null,
      tags: leg.tags ?? {},
      description: leg.description ?? null,
    })),
  });
  return ok(posted);
}

/**
 * The module and document a posting names, or two nulls for the kinds
 * that name nothing. Throws on a `module_document` posting whose module
 * key or document id is malformed: both come from the calling module's
 * own code, never from a user.
 */
function sourceOf(input: PostTransactionInput): {
  sourceModule: string | null;
  sourceId: string | null;
} {
  if (input.sourceKind !== 'module_document') {
    return { sourceModule: null, sourceId: null };
  }
  if (!isModuleKey(input.sourceModule)) {
    throw new Error(
      `postTransaction: sourceModule ${JSON.stringify(input.sourceModule)} is not a module key`,
    );
  }
  if (!isValidUuid(input.sourceId)) {
    throw new Error(`postTransaction: sourceId ${JSON.stringify(input.sourceId)} is not a UUID`);
  }
  return { sourceModule: input.sourceModule, sourceId: input.sourceId };
}
