import {
  type BusinessUnitId,
  type ReceiptId,
  type Result,
  type TabId,
  type TillRegisterId,
  err,
  isOk,
  isValidUuid,
  ok,
} from '@bi/core';
import { type Database, withTenantTx } from '@bi/db';
import type { IssueReceiptError, PaymentMethod } from '@bi/till-api';
import { type Tab, type TabStatus, whatIsOnTab } from '../domain/tab.js';
import { lockDiningTableById } from '../infrastructure/repositories/dining-table-repository.js';
import {
  closeTab,
  findTabById,
  listTabLines,
} from '../infrastructure/repositories/tab-repository.js';
import { type StaffSessionError, requireLoggedIn } from './tab-steps.js';
import type { TableServiceDeps } from './table-service-deps.js';

/**
 * What a client sends when a table pays. No amount: the till reads the
 * prices. `version` is the tab's version as the client last saw it.
 */
export type PayTabInput = {
  businessUnitId: BusinessUnitId;
  staffSessionToken: string;
  tabId: TabId;
  version: number;
  tillRegisterId: TillRegisterId;
  paymentMethod: PaymentMethod;
  clientRequestId: string;
};

/**
 * Why a table's payment was refused.
 *
 *   - `TabNotOpen`: already paid by another request, or emptied.
 *   - `TabChanged`: something was put on or taken off since the client
 *     read the tab. `version` is the tab's version now; read it again.
 *   - `ClientRequestIdAlreadyUsed`: the id belongs to a receipt of
 *     another sale in this business unit.
 *   - `ReceiptRefused`: the till refused the sale, for any reason a
 *     sale over the counter can be refused. Nothing was written and the
 *     tab is still open.
 */
export type PayTabError =
  | StaffSessionError
  | { kind: 'TabNotFound'; id: TabId }
  | { kind: 'TabNotOpen'; id: TabId; status: TabStatus }
  | { kind: 'TabChanged'; id: TabId; version: number }
  | { kind: 'ClientRequestIdAlreadyUsed' }
  | { kind: 'ReceiptRefused'; error: IssueReceiptError };

/**
 * A table's payment as `payTab` hands it back: the tab, now `paid`, and
 * the id of its receipt, which is the till's to read.
 *
 * `repeated` is true when the tab had already been paid by this
 * request; nothing was done by this call.
 *
 * `fiscalizationFault` is set when the receipt was issued but the step
 * after the commit failed in a way the receipt could not even record.
 * The payment stands and the receipt is `pending`; the caller logs it.
 */
export type PaidTab = {
  readonly tab: Tab;
  readonly receiptId: ReceiptId;
  readonly repeated: boolean;
  readonly fiscalizationFault: { readonly error: unknown } | null;
};

/**
 * A table pays (docs/modules/table-service.md, "Paying"; ADR 0023,
 * decisions 6 to 8). Sole sanctioned way a tab becomes `paid`.
 *
 * What it guarantees:
 *
 *   - **One transaction.** The tab is marked paid and the till issues
 *     the receipt, with its number and its ledger entry, together or
 *     not at all. An `err` result means nothing was written.
 *   - **The total the guest was told.** A tab that changed since the
 *     client read it is refused (`TabChanged`).
 *   - **What was ordered is charged**, also an article taken off sale
 *     since. Everything else about the sale is the till's rule: who may
 *     issue a receipt, from which register, in which shift.
 *   - **Safe to repeat.** The same request sent again answers with the
 *     same receipt.
 *   - **Fiscalization never stops a payment.** It runs after the
 *     commit.
 *
 * Locks: the table's row first, then the register's numbering lock
 * inside the till, which is why the till is called last.
 *
 * A direct sale that uses this request's id at the very same moment
 * makes the till's own unique index fail this transaction; that is a
 * client using one id for two things, and it throws.
 *
 * `clientRequestId` must be a UUID; the HTTP layer validates it.
 * Tenant context required.
 */
export async function payTab(
  db: Database,
  deps: Pick<TableServiceDeps, 'clock' | 'staffSessions' | 'receipts'>,
  input: PayTabInput,
): Promise<Result<PaidTab, PayTabError>> {
  if (!isValidUuid(input.clientRequestId)) {
    throw new Error('payTab: clientRequestId must be a UUID');
  }
  const { businessUnitId, tabId } = input;
  // The database stores a UUID lower-cased; the same id in another
  // letter case is the same request.
  const clientRequestId = input.clientRequestId.toLowerCase();

  type InTx = { tab: Tab; receiptId: ReceiptId; repeated: boolean };
  const outcome = await withTenantTx(db, async (tx): Promise<Result<InTx, PayTabError>> => {
    const actor = await requireLoggedIn(tx, deps, businessUnitId, input.staffSessionToken);
    if (!isOk(actor)) return err(actor.error);

    const found = await findTabById(tx, businessUnitId, tabId);
    if (found === null) return err({ kind: 'TabNotFound', id: tabId });

    // The table's row, then the tab again: whatever was being written
    // to it has now been written.
    const table = await lockDiningTableById(tx, businessUnitId, found.diningTableId);
    if (table === null) {
      // tabs_table_in_business_unit_fk says it exists.
      throw new Error(`payTab: table of tab ${tabId} is missing`);
    }
    const tab = await findTabById(tx, businessUnitId, tabId);
    if (tab === null) {
      throw new Error(`payTab: tab ${tabId} disappeared mid-transaction`);
    }

    if (tab.status === 'paid' && tab.paymentClientRequestId === clientRequestId) {
      if (tab.receiptId === null) {
        throw new Error(`payTab: paid tab ${tabId} has no receipt`);
      }
      return ok({ tab, receiptId: tab.receiptId, repeated: true });
    }
    if (tab.status !== 'open') {
      return err({ kind: 'TabNotOpen', id: tabId, status: tab.status });
    }
    if (tab.version !== input.version) {
      return err({ kind: 'TabChanged', id: tabId, version: tab.version });
    }

    const lines = whatIsOnTab(await listTabLines(tx, tab.id));
    if (lines.length === 0) {
      // A tab from which everything was taken off is `emptied`.
      throw new Error(`payTab: open tab ${tabId} has nothing on it`);
    }

    // The till, last: it takes the register's numbering lock.
    const issued = await deps.receipts.issueSaleInTx(tx, {
      businessUnitId,
      staffSessionToken: input.staffSessionToken,
      tillRegisterId: input.tillRegisterId,
      paymentMethod: input.paymentMethod,
      clientRequestId,
      lines,
      offSaleArticles: 'charge',
    });
    if (!isOk(issued)) {
      return err({ kind: 'ReceiptRefused', error: issued.error });
    }
    if (issued.value.repeated) {
      // A receipt with this id exists and this tab was open: it is the
      // receipt of another sale. Closing the tab against it would lose
      // this table's sale.
      return err({ kind: 'ClientRequestIdAlreadyUsed' });
    }

    await closeTab(tx, tab.id, deps.clock(), actor.value, {
      status: 'paid',
      receiptId: issued.value.receiptId,
      paymentClientRequestId: clientRequestId,
    });

    const paid = await findTabById(tx, businessUnitId, tabId);
    if (paid === null) {
      throw new Error(`payTab: tab ${tabId} disappeared mid-transaction`);
    }
    return ok({ tab: paid, receiptId: issued.value.receiptId, repeated: false });
  });

  if (!isOk(outcome)) return err(outcome.error);
  if (outcome.value.repeated) {
    return ok({ ...outcome.value, fiscalizationFault: null });
  }

  const { fault } = await deps.receipts.fiscalizeAfterCommit(
    db,
    businessUnitId,
    outcome.value.receiptId,
  );
  return ok({ ...outcome.value, fiscalizationFault: fault });
}
