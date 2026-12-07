import {
  type AccountId,
  type LegalEntityId,
  type PartyId,
  type Result,
  isOk,
  parseOib,
  runWithTenantContext,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type {
  PostTransactionError,
  PostTransactionInput,
  ReverseTransactionError,
  ReverseTransactionInput,
} from '@bi/financial-api';
import { sql } from 'drizzle-orm';
import { type PostedTransaction, postTransaction, reverseTransaction } from '../../src/index.js';
import { createAccount } from '../../src/services/create-account.js';
import { createLegalEntity } from '../../src/services/create-legal-entity.js';
import {
  FINANCIAL_TENANT_A,
  FINANCIAL_TENANT_B,
  FINANCIAL_USER_A,
  FINANCIAL_USER_B,
} from './test-tenants.js';

/**
 * Shared fixture for the posting and reversal suites: a legal entity
 * with a small chart of accounts, and wrappers that run the two
 * services the way a caller does (inside its own tenant transaction).
 */

export const OIB_ONE = mustOib('18683136487');
export const OIB_TWO = mustOib('12345678903');

function mustOib(input: string) {
  const r = parseOib(input);
  if (!isOk(r)) throw new Error(`Test fixture OIB ${input} is invalid`);
  return r.value;
}

export type Actor = { tenantId: string; userId: string };
export const ACTOR_A: Actor = { tenantId: FINANCIAL_TENANT_A, userId: FINANCIAL_USER_A };
export const ACTOR_B: Actor = { tenantId: FINANCIAL_TENANT_B, userId: FINANCIAL_USER_B };

/** Run `fn` with the actor's tenant context set, as the HTTP layer does. */
export function as<T>(actor: Actor, fn: () => Promise<T>): Promise<T> {
  return runWithTenantContext({ tenantId: actor.tenantId, userId: actor.userId, roles: [] }, fn);
}

/** A calendar date at UTC midnight. */
export function day(yyyy: number, mm: number, dd: number): Date {
  return new Date(Date.UTC(yyyy, mm - 1, dd));
}

export type Ledger = {
  legalEntityId: LegalEntityId;
  selfPartyId: PartyId;
  /** Asset, postable, any currency. */
  cash: AccountId;
  /** Revenue, postable, any currency. */
  revenue: AccountId;
  /** Liability, postable, any currency. */
  vat: AccountId;
  /** Asset, not postable (a rollup). */
  rollup: AccountId;
  /** Asset, postable, pinned to USD. */
  usdCash: AccountId;
  /** Expense, postable, any currency. */
  expense: AccountId;
};

export async function setupLedger(
  userDb: Database,
  actor: Actor = ACTOR_A,
  oib = OIB_ONE,
  name = 'Posting Test Co',
): Promise<Ledger> {
  return as(actor, async () => {
    const le = await createLegalEntity(userDb, { name, oib });
    if (!isOk(le)) throw new Error(`setupLedger: ${JSON.stringify(le.error)}`);
    const legalEntityId = le.value.id;

    const account = async (
      code: string,
      accountType: 'asset' | 'liability' | 'revenue' | 'expense',
      extra: { isPostable?: boolean; currency?: 'USD' } = {},
    ): Promise<AccountId> => {
      const r = await createAccount(userDb, {
        legalEntityId,
        code,
        name: `Account ${code}`,
        accountType,
        ...extra,
      });
      if (!isOk(r)) throw new Error(`setupLedger account ${code}: ${JSON.stringify(r.error)}`);
      return r.value.id;
    };

    return {
      legalEntityId,
      selfPartyId: le.value.basePartyId,
      cash: await account('1000', 'asset'),
      revenue: await account('7500', 'revenue'),
      vat: await account('2400', 'liability'),
      rollup: await account('1', 'asset', { isPostable: false }),
      usdCash: await account('1001', 'asset', { currency: 'USD' }),
      expense: await account('4000', 'expense'),
    };
  });
}

/** `postTransaction` inside its own tenant transaction, as one caller. */
export function post(
  userDb: Database,
  input: PostTransactionInput,
  actor: Actor = ACTOR_A,
): Promise<Result<PostedTransaction, PostTransactionError>> {
  return as(actor, () => withTenantTx(userDb, (tx) => postTransaction(tx, input)));
}

/** `reverseTransaction` inside its own tenant transaction, as one caller. */
export function reverse(
  userDb: Database,
  input: ReverseTransactionInput,
  actor: Actor = ACTOR_A,
): Promise<Result<PostedTransaction, ReverseTransactionError>> {
  return as(actor, () => withTenantTx(userDb, (tx) => reverseTransaction(tx, input)));
}

/** Like `post`, for tests where the posting itself is only setup. */
export async function postOk(
  userDb: Database,
  input: PostTransactionInput,
  actor: Actor = ACTOR_A,
): Promise<PostedTransaction> {
  const r = await post(userDb, input, actor);
  if (!isOk(r)) throw new Error(`postOk: ${JSON.stringify(r.error)}`);
  return r.value;
}

/**
 * Row counts for the two test tenants, read with the service role so
 * that RLS cannot hide a row a test claims was never written.
 */
export async function countLedgerRows(
  serviceDb: Database,
): Promise<{ transactions: number; legs: number }> {
  const rows = (await serviceDb.execute(sql`
    select
      (select count(*)::int from app.transactions
        where tenant_id in (${FINANCIAL_TENANT_A}, ${FINANCIAL_TENANT_B})) as transactions,
      (select count(*)::int from app.transaction_legs
        where tenant_id in (${FINANCIAL_TENANT_A}, ${FINANCIAL_TENANT_B})) as legs
  `)) as unknown as Array<{ transactions: number; legs: number }>;
  const row = rows[0];
  if (!row) throw new Error('countLedgerRows: no row');
  return row;
}
