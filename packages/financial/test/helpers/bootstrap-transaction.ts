import {
  type AccountId,
  type LegalEntityId,
  type TransactionId,
  unsafeTransactionId,
} from '@bi/core';
import type { TenantTx } from '@bi/db';
import { sql } from 'drizzle-orm';

/**
 * Test-only convenience that inserts a Transaction and its legs via raw
 * SQL, bypassing `postTransaction`. Used by the repository read-side and
 * schema tests, which need rows the service would refuse or would
 * number itself (a chosen transaction number, a pre-set status, legs
 * that do not balance). Tests of posting behaviour call the service.
 * The balance trigger fires at COMMIT; this helper inserts every leg
 * inside the active transaction so a balanced set commits.
 *
 * Returns the inserted Transaction's id.
 */
export type BootstrapTransactionInput = {
  tenantId: string;
  legalEntityId: LegalEntityId;
  transactionNumber: number;
  effectiveDate: string; // YYYY-MM-DD
  currency: string; // closed-enum constraint enforced at the DB
  description?: string | null;
  sourceKind: string; // closed-enum constraint enforced at the DB
  sourceId?: string | null;
  status?: 'posted' | 'reversed';
  reversesTransactionId?: TransactionId | null;
  reversedByTransactionId?: TransactionId | null;
  createdBy: string;
  legs: ReadonlyArray<{
    lineNumber: number;
    accountId: AccountId;
    direction: 'debit' | 'credit';
    amount: bigint;
    partyId?: string | null;
    bankAccountId?: string | null;
    cashRegisterId?: string | null;
    tags?: Record<string, unknown>;
    description?: string | null;
  }>;
};

export async function bootstrapTestTransaction(
  tx: TenantTx,
  input: BootstrapTransactionInput,
): Promise<TransactionId> {
  const status = input.status ?? 'posted';
  const description = input.description ?? null;
  const sourceId = input.sourceId ?? null;
  const reverses = input.reversesTransactionId ?? null;
  const reversedBy = input.reversedByTransactionId ?? null;

  const inserted = await tx.execute(sql`
    insert into app.transactions (
      tenant_id, legal_entity_id, transaction_number, effective_date,
      currency, description, source_kind, source_id, status,
      reverses_transaction_id, reversed_by_transaction_id, created_by
    ) values (
      ${input.tenantId}, ${input.legalEntityId}, ${input.transactionNumber}, ${input.effectiveDate}::date,
      ${input.currency}, ${description}, ${input.sourceKind}, ${sourceId}, ${status},
      ${reverses}, ${reversedBy}, ${input.createdBy}
    )
    returning id
  `);
  // postgres-js returns a result-array-like with row objects keyed by snake_case.
  const rows = (inserted as unknown as Array<{ id: string }>) ?? [];
  const txRow = rows[0];
  if (!txRow) throw new Error('bootstrapTestTransaction: insert returned no row');
  const txId = unsafeTransactionId(txRow.id);

  for (const leg of input.legs) {
    const tagsJson = JSON.stringify(leg.tags ?? {});
    await tx.execute(sql`
      insert into app.transaction_legs (
        tenant_id, legal_entity_id, transaction_id, line_number,
        account_id, direction, amount,
        party_id, bank_account_id, cash_register_id,
        tags, description
      ) values (
        ${input.tenantId}, ${input.legalEntityId}, ${txId}, ${leg.lineNumber},
        ${leg.accountId}, ${leg.direction}, ${leg.amount},
        ${leg.partyId ?? null}, ${leg.bankAccountId ?? null}, ${leg.cashRegisterId ?? null},
        ${tagsJson}::jsonb, ${leg.description ?? null}
      )
    `);
  }

  return txId;
}
