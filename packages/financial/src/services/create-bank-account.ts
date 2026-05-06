import {
  type AccountId,
  type Currency,
  type Iban,
  type LegalEntityId,
  type PartyId,
  type Result,
  err,
  getCurrentTenantContext,
  ok,
} from '@bi/core';
import type { BankAccount } from '../domain/bank-account.js';
import type { Database } from '../infrastructure/db/client.js';
import { withTenantTx } from '../infrastructure/db/with-tenant-tx.js';
import { findAccountById } from '../infrastructure/repositories/account-repository.js';
import {
  insertBankAccount,
  isBankAccountIbanUniqueViolation,
  isBankAccountLinkedAccountInLegalEntityFkViolation,
  isBankAccountPartyInLegalEntityFkViolation,
} from '../infrastructure/repositories/bank-account-repository.js';
import { findLegalEntityById } from '../infrastructure/repositories/legal-entity-repository.js';
import { findPartyById } from '../infrastructure/repositories/party-repository.js';

/**
 * Input shape for creating a BankAccount. Optional fields:
 *   - `swift` — defaults to null.
 *   - `linkedAccountId` — defaults to null (bank accounts can exist
 *     before being linked to a GL account).
 *   - `adapterConfig` — defaults to `{}`.
 *   - `openingBalance` — defaults to `0n` (negative is also valid for
 *     overdraft accounts).
 *   - `metadata` — defaults to `{}`.
 */
export type CreateBankAccountInput = {
  legalEntityId: LegalEntityId;
  partyId: PartyId;
  iban: Iban;
  swift?: string;
  bankName: string;
  currency: Currency;
  linkedAccountId?: AccountId;
  adapterConfig?: Record<string, unknown>;
  openingBalance?: bigint;
  metadata?: Record<string, unknown>;
};

export type CreateBankAccountError =
  | { kind: 'LegalEntityNotFound'; legalEntityId: LegalEntityId }
  | { kind: 'PartyNotFound'; partyId: PartyId }
  | { kind: 'PartyInactive'; partyId: PartyId }
  | {
      kind: 'PartyInDifferentLegalEntity';
      partyId: PartyId;
      expected: LegalEntityId;
      actual: LegalEntityId;
    }
  | { kind: 'LinkedAccountNotFound'; accountId: AccountId }
  | {
      kind: 'LinkedAccountInDifferentLegalEntity';
      accountId: AccountId;
      expected: LegalEntityId;
      actual: LegalEntityId;
    }
  | {
      kind: 'LinkedAccountCurrencyMismatch';
      accountId: AccountId;
      accountCurrency: Currency;
      bankAccountCurrency: Currency;
    }
  | { kind: 'BankAccountIbanAlreadyExists'; iban: Iban };

/**
 * Sole sanctioned entry point for creating BankAccounts. The flow:
 *
 *   1. Verify LE exists and is active. Inactive LE surfaces as
 *      `LegalEntityNotFound` for the existence-leak reason.
 *   2. Verify Party exists, is active, and belongs to the same LE.
 *      Active is required because creating a bank account on behalf of
 *      a closed customer is a workflow bug — get explicit re-activation.
 *   3. If `linkedAccountId` is set: verify the Account exists, shares
 *      the LE, and (if the Account has a non-null currency) matches the
 *      bank-account currency. `currency = null` on the Account means
 *      multi-currency / no constraint.
 *   4. Insert the row. Translate the unique-IBAN violation and the
 *      composite-FK violations to typed errors; rethrow anything else.
 *
 * Tenant context required.
 */
export async function createBankAccount(
  db: Database,
  input: CreateBankAccountInput,
): Promise<Result<BankAccount, CreateBankAccountError>> {
  try {
    type Outcome = Result<BankAccount, CreateBankAccountError>;
    const result = await withTenantTx(db, async (tx): Promise<Outcome> => {
      const ctx = getCurrentTenantContext();

      const legalEntity = await findLegalEntityById(tx, input.legalEntityId);
      if (legalEntity === null || !legalEntity.isActive) {
        return err({ kind: 'LegalEntityNotFound', legalEntityId: input.legalEntityId });
      }

      const party = await findPartyById(tx, input.partyId);
      if (party === null) {
        return err({ kind: 'PartyNotFound', partyId: input.partyId });
      }
      if (party.legalEntityId !== input.legalEntityId) {
        return err({
          kind: 'PartyInDifferentLegalEntity',
          partyId: input.partyId,
          expected: input.legalEntityId,
          actual: party.legalEntityId,
        });
      }
      if (!party.isActive) {
        return err({ kind: 'PartyInactive', partyId: input.partyId });
      }

      if (input.linkedAccountId !== undefined) {
        const linked = await findAccountById(tx, input.linkedAccountId);
        if (linked === null) {
          return err({ kind: 'LinkedAccountNotFound', accountId: input.linkedAccountId });
        }
        if (linked.legalEntityId !== input.legalEntityId) {
          return err({
            kind: 'LinkedAccountInDifferentLegalEntity',
            accountId: input.linkedAccountId,
            expected: input.legalEntityId,
            actual: linked.legalEntityId,
          });
        }
        if (linked.currency !== null && linked.currency !== input.currency) {
          return err({
            kind: 'LinkedAccountCurrencyMismatch',
            accountId: input.linkedAccountId,
            accountCurrency: linked.currency,
            bankAccountCurrency: input.currency,
          });
        }
      }

      const bankAccount = await insertBankAccount(tx, {
        tenantId: ctx.tenantId,
        legalEntityId: input.legalEntityId,
        partyId: input.partyId,
        iban: input.iban,
        swift: input.swift ?? null,
        bankName: input.bankName,
        currency: input.currency,
        linkedAccountId: input.linkedAccountId ?? null,
        adapterConfig: input.adapterConfig ?? {},
        openingBalance: input.openingBalance ?? 0n,
        metadata: input.metadata ?? {},
      });

      return ok(bankAccount);
    });
    return result;
  } catch (e: unknown) {
    if (isBankAccountIbanUniqueViolation(e)) {
      return err({ kind: 'BankAccountIbanAlreadyExists', iban: input.iban });
    }
    if (isBankAccountPartyInLegalEntityFkViolation(e)) {
      // The pre-check above already covers the explicit "different LE"
      // case; this catches the race-condition variant where the Party
      // disappeared between pre-check and insert.
      return err({ kind: 'PartyNotFound', partyId: input.partyId });
    }
    if (isBankAccountLinkedAccountInLegalEntityFkViolation(e)) {
      // Same reasoning — race-condition catcher for linked Account.
      const accountId = input.linkedAccountId;
      if (accountId !== undefined) {
        return err({ kind: 'LinkedAccountNotFound', accountId });
      }
    }
    throw e;
  }
}
